'use strict';

const { buildSessionStationMap } = require('./tracer.cjs');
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

function activate(ctx) {
  const store = openStore(ctx.dataDirectory);

  function loadSessionPlan(chatId) {
    if (typeof chatId !== 'string' || !chatId.trim()) {
      throw new Error('chatId is required.');
    }
    const chat = ctx.learning.getSession(chatId);
    if (!chat) throw new Error(`Session not found: ${chatId}`);
    const graph = ctx.learning.graph();
    const saved = store.getSessionState(chatId);
    const plan = buildSessionStationMap({
      chat,
      graph,
      aiMappings: saved.aiMappings,
      manualOverrides: saved.manualOverrides,
    });
    return {
      ...plan,
      settings: store.getSettings(),
    };
  }

  ctx.handle('getSessions', () => {
    const list = ctx.learning.listSessions();
    const graph = ctx.learning.graph();
    const sessions = [];

    for (const item of list) {
      if (item.kind === 'practice') continue;
      const chat = ctx.learning.getSession(item.id);
      if (!chat || !chat.tree || !Array.isArray(chat.tree.nodes) || chat.tree.nodes.length === 0) {
        continue;
      }
      const saved = store.getSessionState(chat.id);
      const mapped = buildSessionStationMap({
        chat,
        graph,
        aiMappings: saved.aiMappings,
        manualOverrides: saved.manualOverrides,
      });
      sessions.push({
        id: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        createdAt: chat.createdAt,
        stats: mapped.stats,
      });
    }

    sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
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
    const filtered = stationIds.filter((id) => typeof id === 'string' && validIds.has(id));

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

  ctx.handle('classifyUnmapped', async (input) => {
    const { chatId, includeAll = false } = input || {};
    if (typeof chatId !== 'string' || !chatId) throw new Error('chatId is required.');
    const plan = loadSessionPlan(chatId);
    if (plan.stations.length === 0) throw new Error('This session has no learning plan stations.');

    const targets = includeAll
      ? [
          ...plan.unmapped,
          ...plan.stations.flatMap((s) => s.nodes).filter((n, idx, arr) => arr.findIndex((x) => x.id === n.id) === idx),
        ].filter((n) => !n.hasOverride)
      : plan.unmapped.filter((n) => !n.hasOverride);

    if (targets.length === 0) {
      return { classifiedCount: 0, plan };
    }

    const catalog = await ctx.inference.catalog();
    const model = pickModelFromCatalog(catalog);
    if (!model) {
      throw new Error('No model is configured in LearnHarness settings. Configure a model first to run AI station mapping.');
    }

    const stationList = plan.stations
      .map((s) => `- id: "${s.id}" | title: "${s.title}"${s.summary ? ` | summary: ${s.summary}` : ''}`)
      .join('\n');

    const validStationIds = new Set(plan.stations.map((s) => s.id));
    const batchSize = 40;
    const collected = {};

    for (let offset = 0; offset < targets.length; offset += batchSize) {
      if (ctx.signal.aborted) throw new Error('Classification cancelled.');
      const batch = targets.slice(offset, offset + batchSize);
      const nodeList = batch
        .map((n) => `- id: "${n.id}" | name: "${n.name}" | statement: ${n.statement}`)
        .join('\n');

      const prompt = [
        'You are mapping extracted knowledge graph propositions to the learning plan stations of a teaching session.',
        'For each proposition, pick 1 (or at most 2 if truly spanning two stations) matching station IDs from the plan list.',
        'If a proposition genuinely does not belong to any station, map it to an empty array [].',
        'Respond with ONLY a valid JSON object of the form: { "mappings": { "<propositionId>": ["<stationId>"] } }.',
        '',
        'PLAN STATIONS:',
        stationList,
        '',
        'PROPOSITIONS TO CLASSIFY:',
        nodeList,
      ].join('\n');

      const response = await ctx.inference.complete({
        model,
        purpose: 'interactive',
        signal: ctx.signal,
        context: {
          systemPrompt: 'Return strict JSON only. No markdown commentary outside the JSON object.',
          messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
        },
        options: { temperature: 0, maxTokens: 2048 },
      });

      if (response.stopReason === 'error' || response.stopReason === 'aborted') {
        throw new Error(response.errorMessage || `Model call ended with ${response.stopReason}.`);
      }

      const parsed = parseJsonObject(extractTextFromAssistant(response));
      const rawMap = parsed && typeof parsed.mappings === 'object' && parsed.mappings !== null ? parsed.mappings : parsed;
      for (const node of batch) {
        const assigned = rawMap[node.id];
        if (Array.isArray(assigned)) {
          const clean = assigned.filter((sid) => typeof sid === 'string' && validStationIds.has(sid));
          if (clean.length > 0) collected[node.id] = clean;
        }
      }
    }

    if (Object.keys(collected).length > 0) {
      store.saveAiMappings(chatId, collected);
    }
    ctx.events.emit('mappings-updated', { chatId });
    return {
      classifiedCount: Object.keys(collected).length,
      plan: loadSessionPlan(chatId),
    };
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
