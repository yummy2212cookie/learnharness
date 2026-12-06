'use strict';

const { buildSessionStationMap } = require('./tracer.cjs');
const { scanPracticeSessions, enrichPlanWithPracticeStats } = require('./practice-stats.cjs');
const { openStore } = require('./store.cjs');

function pickModelFromCatalog(catalog) {
  if (!catalog || !catalog.slots) return null;
  const slot = catalog.slots.cheap || catalog.slots.strong;
  if (!slot || !slot.model || !slot.model.provider || !slot.model.id) return null;
  return { provider: slot.model.provider, id: slot.model.id };
}

function extractTextFromAssistant(message) {
  if (!message || !Array.isArray(message.content)) return '';
  return message.content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

function parseJsonObject(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Model response did not contain a JSON object.');
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

function computePlanSignature(tree) {
  if (!tree || !Array.isArray(tree.nodes)) return '';
  const ids = tree.nodes.map((n) => n.id).sort().join(',');
  return `v${tree.version ?? 0}:${ids}`;
}

function activate(ctx) {
  const store = openStore(ctx.dataDirectory);
  const aiInFlight = new Set(); // chatId currently running background AI mapping
  const openEndedInFlight = new Set(); // chatId currently checking open-ended capstone stations

  function applyOpenEndedFilter(enriched, saved) {
    const openEndedSet = new Set(saved.openEndedStationIds || []);
    const restoredSet = new Set(saved.restoredStationIds || []);
    const hiddenStations = [];
    const visibleStations = [];

    for (const st of enriched.stations) {
      // Never hide a station that actually has mapped nodes or was manually restored by the learner
      if (openEndedSet.has(st.id) && !restoredSet.has(st.id) && st.nodeCount === 0) {
        hiddenStations.push(st);
      } else {
        visibleStations.push(st);
      }
    }

    // Re-number visible stations cleanly (1..K) and mark restored open-ended goals
    const renumbered = visibleStations.map((st, idx) => ({
      ...st,
      order: idx + 1,
      isOpenEndedGoal: openEndedSet.has(st.id),
    }));
    return {
      ...enriched,
      stations: renumbered,
      hiddenStations,
      stats: {
        ...enriched.stats,
        totalStations: renumbered.length,
        practicedStations: renumbered.filter((s) => s.practiceStatus === 'completed').length,
        inProgressStations: renumbered.filter((s) => s.practiceStatus === 'in_progress').length,
        readyStations: renumbered.filter((s) => s.practiceStatus === 'ready').length,
      },
    };
  }

  function readPracticeData(allSessions) {
    const list = allSessions || ctx.learning.listSessions();
    const existingChatIds = new Set(list.map((s) => s.id));
    const practiceChats = [];
    for (const item of list) {
      if (item.kind !== 'practice') continue;
      const rec = ctx.learning.getSession(item.id);
      if (rec) practiceChats.push(rec);
    }
    return {
      practiceData: scanPracticeSessions(practiceChats),
      existingChatIds,
    };
  }

  function loadSessionPlan(chatId, preloaded) {
    if (typeof chatId !== 'string' || !chatId.trim()) {
      throw new Error('chatId is required.');
    }
    const chat = ctx.learning.getSession(chatId);
    if (!chat) throw new Error(`Session not found: ${chatId}`);
    const graph = (preloaded && preloaded.graph) || ctx.learning.graph();
    const { practiceData, existingChatIds } =
      preloaded && preloaded.practiceData
        ? preloaded
        : readPracticeData();

    const planSig = computePlanSignature(chat.tree);
    const validIds = chat.tree && Array.isArray(chat.tree.nodes) ? chat.tree.nodes.map((n) => n.id) : [];
    const saved = store.syncPlanSignature(chatId, planSig, validIds);
    const traced = buildSessionStationMap({
      chat,
      graph,
      aiMappings: saved.aiMappings,
      manualOverrides: saved.manualOverrides,
    });
    const enriched = enrichPlanWithPracticeStats(
      traced,
      practiceData,
      saved.stationLaunches,
      existingChatIds,
    );
    const filtered = applyOpenEndedFilter(enriched, saved);

    const settings = store.getSettings();
    if (settings.autoAiMap) {
      maybeScheduleBackgroundAiMap(chatId, filtered, saved.aiAttempted, planSig);
      maybeScheduleOpenEndedCheck(chatId, enriched, saved.openEndedCheckedSignature, planSig);
    }

    return {
      ...filtered,
      aiMappingInProgress: aiInFlight.has(chatId),
      settings,
    };
  }

  function maybeScheduleBackgroundAiMap(chatId, plan, aiAttempted, planSig) {
    if (aiInFlight.has(chatId) || ctx.signal.aborted) return;
    if (!plan || plan.stations.length === 0 || plan.unmapped.length === 0) return;

    const attemptedSet = new Set(aiAttempted || []);
    const pending = plan.unmapped.filter((n) => !n.hasOverride && !attemptedSet.has(n.id));
    if (pending.length === 0) return;

    aiInFlight.add(chatId);
    void runBackgroundAiMap(chatId, plan.stations, pending, planSig)
      .catch(() => {
        // Silent background fallback (e.g., no model configured yet)
      })
      .finally(() => {
        aiInFlight.delete(chatId);
      });
  }

  async function runBackgroundAiMap(chatId, stations, targets, planSig) {
    if (ctx.signal.aborted) return;
    const catalog = await ctx.inference.catalog();
    const model = pickModelFromCatalog(catalog);
    if (!model) return;

    const stationList = stations
      .map((s) => `- id: "${s.id}" | title: "${s.title}"${s.summary ? ` | summary: ${s.summary}` : ''}`)
      .join('\n');

    const validStationIds = new Set(stations.map((s) => s.id));
    const batchSize = 40;
    const collected = {};
    const attemptedIds = [];

    for (let offset = 0; offset < targets.length; offset += batchSize) {
      if (ctx.signal.aborted) return;
      const batch = targets.slice(offset, offset + batchSize);
      const nodeList = batch
        .map((n) => `- id: "${n.id}" | name: "${n.name}" | statement: ${n.statement}`)
        .join('\n');

      const prompt = [
        'Map each extracted knowledge graph proposition to the SINGLE best-matching learning plan station ID.',
        'Pick EXACTLY ONE primary station ID from the plan list (the station that directly teaches this concept), or [] if none genuinely fit.',
        'Respond with ONLY a valid JSON object: { "mappings": { "<propositionId>": ["<stationId>"] } }.',
        '',
        'PLAN STATIONS:',
        stationList,
        '',
        'PROPOSITIONS:',
        nodeList,
      ].join('\n');

      const response = await ctx.inference.complete({
        model,
        purpose: 'background',
        signal: ctx.signal,
        context: {
          systemPrompt: 'Return strict JSON only.',
          messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
        },
        options: { temperature: 0, maxTokens: 2048 },
      });

      if (response.stopReason === 'error' || response.stopReason === 'aborted') {
        return;
      }

      const parsed = parseJsonObject(extractTextFromAssistant(response));
      const rawMap = parsed && typeof parsed.mappings === 'object' && parsed.mappings !== null ? parsed.mappings : parsed;
      for (const node of batch) {
        attemptedIds.push(node.id);
        const assigned = rawMap[node.id];
        if (Array.isArray(assigned)) {
          const firstValid = assigned.find((sid) => typeof sid === 'string' && validStationIds.has(sid));
          if (firstValid) collected[node.id] = [firstValid];
        } else if (typeof assigned === 'string' && validStationIds.has(assigned)) {
          collected[node.id] = [assigned];
        }
      }
    }

    if (attemptedIds.length > 0) {
      store.saveAiMappings(chatId, collected, attemptedIds, planSig);
      ctx.events.emit('mappings-updated', { chatId });
    }
  }

  function maybeScheduleOpenEndedCheck(chatId, enriched, checkedSig, planSig) {
    if (openEndedInFlight.has(chatId) || ctx.signal.aborted) return;
    if (!planSig || checkedSig === planSig) return;
    if (!enriched || !Array.isArray(enriched.stations) || enriched.stations.length < 2) return;

    // Only inspect the last station if it has 0 mapped nodes (a capstone / meta-goal node never finishes)
    const lastStation = enriched.stations[enriched.stations.length - 1];
    if (!lastStation || lastStation.nodeCount > 0) {
      store.saveOpenEndedStations(chatId, [], planSig);
      return;
    }

    openEndedInFlight.add(chatId);
    void runOpenEndedCheck(chatId, enriched.stations, lastStation, planSig)
      .catch(() => {
        // Silent background fallback
      })
      .finally(() => {
        openEndedInFlight.delete(chatId);
      });
  }

  async function runOpenEndedCheck(chatId, allStations, lastStation, planSig) {
    if (ctx.signal.aborted) return;
    const catalog = await ctx.inference.catalog();
    const model = pickModelFromCatalog(catalog);
    if (!model) return;

    const overview = allStations
      .map((s) => `${s.order}. [${s.id}] ${s.title}${s.summary ? ` — ${s.summary}` : ''}`)
      .join('\n');

    const prompt = [
      'Analyze the FINAL station of this learning plan.',
      'Sometimes a tutor adds an open-ended meta-goal or capstone at the end of a plan (for example: "Klausur: das Skript beherrschen", "Master the full exam syllabus", "Exam readiness", "Overall mastery") rather than a concrete, self-contained topic.',
      'Decide whether the final station is such an open-ended meta-goal that should be excluded from individual station practice.',
      'Respond with ONLY a JSON object: { "isOpenEndedGoal": true | false }.',
      '',
      'FULL LEARNING PLAN:',
      overview,
      '',
      `FINAL STATION TO EVALUATE: [${lastStation.id}] "${lastStation.title}"${lastStation.summary ? ` — ${lastStation.summary}` : ''}`,
    ].join('\n');

    const response = await ctx.inference.complete({
      model,
      purpose: 'background',
      signal: ctx.signal,
      context: {
        systemPrompt: 'Return strict JSON only.',
        messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
      },
      options: { temperature: 0, maxTokens: 128 },
    });

    if (response.stopReason === 'error' || response.stopReason === 'aborted') return;
    const parsed = parseJsonObject(extractTextFromAssistant(response));
    const openEndedIds = parsed && parsed.isOpenEndedGoal === true ? [lastStation.id] : [];
    store.saveOpenEndedStations(chatId, openEndedIds, planSig);
    if (openEndedIds.length > 0) {
      ctx.events.emit('mappings-updated', { chatId });
    }
  }

  ctx.handle('getSessions', () => {
    const list = ctx.learning.listSessions();
    const graph = ctx.learning.graph();
    const { practiceData, existingChatIds } = readPracticeData(list);
    const sessions = [];

    for (const item of list) {
      if (item.kind === 'practice') continue;
      const chat = ctx.learning.getSession(item.id);
      if (!chat || !chat.tree || !Array.isArray(chat.tree.nodes) || chat.tree.nodes.length === 0) {
        continue;
      }
      const planSig = computePlanSignature(chat.tree);
      const validIds = chat.tree.nodes.map((n) => n.id);
      const saved = store.syncPlanSignature(chat.id, planSig, validIds);
      const traced = buildSessionStationMap({
        chat,
        graph,
        aiMappings: saved.aiMappings,
        manualOverrides: saved.manualOverrides,
      });
      const enriched = enrichPlanWithPracticeStats(
        traced,
        practiceData,
        saved.stationLaunches,
        existingChatIds,
      );
      const filtered = applyOpenEndedFilter(enriched, saved);
      const pinnedSet = new Set(store.getPinnedSessions());
      sessions.push({
        id: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        createdAt: chat.createdAt,
        pinned: pinnedSet.has(chat.id),
        stats: filtered.stats,
      });
    }

    const pinOrder = store.getPinnedSessions();
    sessions.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) return pinOrder.indexOf(a.id) - pinOrder.indexOf(b.id);
      return a.updatedAt < b.updatedAt ? 1 : -1;
    });
    return { sessions, settings: store.getSettings() };
  });

  ctx.handle('getSessionPlan', (input) => {
    const chatId = input && typeof input === 'object' ? input.chatId : undefined;
    return loadSessionPlan(chatId);
  });

  ctx.handle('setNodeStations', (input) => {
    const { chatId, nodeId, stationIds } = input || {};
    if (typeof chatId !== 'string' || !chatId) throw new Error('chatId is required.');
    if (typeof nodeId !== 'string' || !nodeId) throw new Error('nodeId is required.');
    if (!Array.isArray(stationIds)) throw new Error('stationIds must be an array.');

    const chat = ctx.learning.getSession(chatId);
    if (!chat || !chat.tree) throw new Error(`Session plan not found: ${chatId}`);
    const validIds = new Set(chat.tree.nodes.map((n) => n.id));
    const firstValid = stationIds.find((id) => typeof id === 'string' && validIds.has(id));
    const filtered = firstValid ? [firstValid] : [];

    store.setManualOverride(chatId, nodeId, filtered);
    ctx.events.emit('mappings-updated', { chatId });
    return loadSessionPlan(chatId);
  });

  ctx.handle('clearNodeOverride', (input) => {
    const { chatId, nodeId } = input || {};
    if (typeof chatId !== 'string' || !chatId) throw new Error('chatId is required.');
    if (typeof nodeId !== 'string' || !nodeId) throw new Error('nodeId is required.');
    store.clearManualOverride(chatId, nodeId);
    ctx.events.emit('mappings-updated', { chatId });
    return loadSessionPlan(chatId);
  });

  ctx.handle('togglePinSession', (input) => {
    const chatId = input && typeof input === 'object' ? input.chatId : undefined;
    if (typeof chatId !== 'string' || !chatId) throw new Error('chatId is required.');
    const res = store.togglePinSession(chatId);
    ctx.events.emit('pins-updated', res);
    return res;
  });

  ctx.handle('restoreHiddenStation', (input) => {
    const { chatId, stationId } = input || {};
    if (typeof chatId !== 'string' || !chatId || typeof stationId !== 'string' || !stationId) {
      throw new Error('chatId and stationId are required.');
    }
    store.setStationRestored(chatId, stationId, true);
    ctx.events.emit('mappings-updated', { chatId });
    return loadSessionPlan(chatId);
  });

  ctx.handle('hideOpenEndedStation', (input) => {
    const { chatId, stationId } = input || {};
    if (typeof chatId !== 'string' || !chatId || typeof stationId !== 'string' || !stationId) {
      throw new Error('chatId and stationId are required.');
    }
    store.setStationRestored(chatId, stationId, false);
    ctx.events.emit('mappings-updated', { chatId });
    return loadSessionPlan(chatId);
  });

  ctx.handle('recordPracticeLaunch', (input) => {
    const { chatId, stationId, practiceChatId } = input || {};
    if (typeof chatId === 'string' && typeof stationId === 'string' && typeof practiceChatId === 'string') {
      store.recordStationLaunch(chatId, stationId, practiceChatId);
      ctx.events.emit('data-changed', { sourceEvent: 'practice-launched', chatId });
    }
    return { ok: true };
  });

  ctx.handle('getSettings', () => store.getSettings());

  ctx.handle('saveSettings', (input) => {
    const next = store.saveSettings(input || {});
    ctx.events.emit('settings-updated', next);
    return next;
  });

  const unsubEvents = ctx.events.on((event) => {
    if (
      event.type === 'turn-settled' ||
      event.type === 'activity-changed' ||
      event.type === 'record-changed' ||
      event.type === 'chats-changed'
    ) {
      ctx.events.emit('data-changed', {
        sourceEvent: event.type,
        chatId: 'chatId' in event ? event.chatId : undefined,
      });
    }
  });

  ctx.cleanup(() => {
    unsubEvents();
  });
}

module.exports = { activate };
