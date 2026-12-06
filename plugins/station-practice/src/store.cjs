'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SCHEMA_VERSION = 1;

function defaultData() {
  return {
    version: SCHEMA_VERSION,
    settings: {
      autoStartPractice: false,
      openingPromptTemplate: 'Let\'s practice the concepts from "{station}". Start with a targeted problem.',
      autoAiMap: true,
    },
    pinnedSessions: [],
    sessions: {},
  };
}

function openStore(dataDirectory) {
  const filePath = path.join(dataDirectory, 'station-practice.json');

  function read() {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.version === 'number' && parsed.version > SCHEMA_VERSION) {
        throw new Error(`Station Practice data format v${parsed.version} is newer than supported v${SCHEMA_VERSION}.`);
      }
      const base = defaultData();
      return {
        version: SCHEMA_VERSION,
        settings: {
          ...base.settings,
          ...(parsed && typeof parsed.settings === 'object' ? parsed.settings : {}),
        },
        pinnedSessions: parsed && Array.isArray(parsed.pinnedSessions) ? parsed.pinnedSessions.filter((id) => typeof id === 'string') : [],
        sessions: parsed && typeof parsed.sessions === 'object' && parsed.sessions !== null ? parsed.sessions : {},
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') return defaultData();
      throw err;
    }
  }

  function write(data) {
    fs.mkdirSync(dataDirectory, { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  function ensureSession(data, chatId) {
    if (!data.sessions[chatId]) {
      data.sessions[chatId] = {
        aiMappings: {},
        manualOverrides: {},
        aiAttempted: [],
        planSignature: '',
        openEndedCheckedSignature: '',
        openEndedStationIds: [],
        restoredStationIds: [],
        stationLaunches: {},
      };
    }
    const s = data.sessions[chatId];
    if (!s.aiMappings) s.aiMappings = {};
    if (!s.manualOverrides) s.manualOverrides = {};
    if (!Array.isArray(s.aiAttempted)) s.aiAttempted = [];
    if (typeof s.planSignature !== 'string') s.planSignature = '';
    if (typeof s.openEndedCheckedSignature !== 'string') s.openEndedCheckedSignature = '';
    if (!Array.isArray(s.openEndedStationIds)) s.openEndedStationIds = [];
    if (!Array.isArray(s.restoredStationIds)) s.restoredStationIds = [];
    if (!s.stationLaunches) s.stationLaunches = {};
    return s;
  }

  function getSessionState(chatId) {
    const data = read();
    const s = data.sessions[chatId];
    return {
      aiMappings: s && typeof s.aiMappings === 'object' ? s.aiMappings : {},
      manualOverrides: s && typeof s.manualOverrides === 'object' ? s.manualOverrides : {},
      aiAttempted: s && Array.isArray(s.aiAttempted) ? s.aiAttempted : [],
      planSignature: s && typeof s.planSignature === 'string' ? s.planSignature : '',
      openEndedCheckedSignature: s && typeof s.openEndedCheckedSignature === 'string' ? s.openEndedCheckedSignature : '',
      openEndedStationIds: s && Array.isArray(s.openEndedStationIds) ? s.openEndedStationIds : [],
      restoredStationIds: s && Array.isArray(s.restoredStationIds) ? s.restoredStationIds : [],
      stationLaunches: s && typeof s.stationLaunches === 'object' ? s.stationLaunches : {},
    };
  }

  /**
   * Reconcile saved plugin state when a teaching session's learning plan changes
   * (e.g. a station was split into two, renamed, added, or removed via plan_init).
   * - Resets `aiAttempted` so newly unmapped/split nodes are automatically re-classified.
   * - Prunes deleted station IDs from `aiMappings`, `manualOverrides`, and `stationLaunches`.
   */
  function syncPlanSignature(chatId, planSignature, validStationIds) {
    const data = read();
    const s = data.sessions[chatId];
    if (!s) return getSessionState(chatId);
    if (s.planSignature === planSignature) return getSessionState(chatId);

    const valid = new Set(validStationIds);
    const nextAi = {};
    for (const [nodeId, ids] of Object.entries(s.aiMappings || {})) {
      const kept = Array.isArray(ids) ? ids.filter((id) => valid.has(id)) : [];
      if (kept.length > 0) nextAi[nodeId] = kept;
    }
    const nextManual = {};
    for (const [nodeId, entry] of Object.entries(s.manualOverrides || {})) {
      const kept = entry && Array.isArray(entry.stationIds) ? entry.stationIds.filter((id) => valid.has(id)) : [];
      // Preserve explicit empty overrides only if they were already empty; if old station IDs disappeared, let the node be re-mapped.
      if (kept.length > 0 || (entry && Array.isArray(entry.stationIds) && entry.stationIds.length === 0)) {
        nextManual[nodeId] = { ...entry, stationIds: kept };
      }
    }
    const nextLaunches = {};
    for (const [stationId, launch] of Object.entries(s.stationLaunches || {})) {
      if (valid.has(stationId)) nextLaunches[stationId] = launch;
    }

    s.aiMappings = nextAi;
    s.manualOverrides = nextManual;
    s.stationLaunches = nextLaunches;
    s.aiAttempted = [];
    s.openEndedStationIds = (s.openEndedStationIds || []).filter((id) => valid.has(id));
    s.restoredStationIds = (s.restoredStationIds || []).filter((id) => valid.has(id));
    s.openEndedCheckedSignature = '';
    s.planSignature = planSignature;
    write(data);
    return getSessionState(chatId);
  }

  function saveOpenEndedStations(chatId, stationIds, planSignature) {
    const data = read();
    const s = ensureSession(data, chatId);
    s.openEndedStationIds = [...new Set(stationIds)];
    s.openEndedCheckedSignature = planSignature;
    write(data);
  }

  function setStationRestored(chatId, stationId, restored) {
    const data = read();
    const s = ensureSession(data, chatId);
    const set = new Set(s.restoredStationIds);
    if (restored) set.add(stationId);
    else set.delete(stationId);
    s.restoredStationIds = [...set];
    write(data);
  }

  function getPinnedSessions() {
    return read().pinnedSessions;
  }

  function togglePinSession(chatId) {
    const data = read();
    const idx = data.pinnedSessions.indexOf(chatId);
    let pinned;
    if (idx >= 0) {
      data.pinnedSessions.splice(idx, 1);
      pinned = false;
    } else {
      data.pinnedSessions.unshift(chatId);
      pinned = true;
    }
    write(data);
    return { pinned, pinnedSessions: data.pinnedSessions };
  }

  function setManualOverride(chatId, nodeId, stationIds) {
    const data = read();
    const s = ensureSession(data, chatId);
    s.manualOverrides[nodeId] = {
      stationIds: [...new Set(stationIds)],
      updatedAt: new Date().toISOString(),
    };
    write(data);
    return s;
  }

  function clearManualOverride(chatId, nodeId) {
    const data = read();
    if (data.sessions[chatId] && data.sessions[chatId].manualOverrides) {
      delete data.sessions[chatId].manualOverrides[nodeId];
      write(data);
    }
  }

  function saveAiMappings(chatId, mappings, attemptedIds = [], planSignature = '') {
    const data = read();
    const s = ensureSession(data, chatId);
    for (const [nodeId, stationIds] of Object.entries(mappings)) {
      s.aiMappings[nodeId] = [...new Set(stationIds)];
    }
    if (attemptedIds.length > 0) {
      s.aiAttempted = [...new Set([...s.aiAttempted, ...attemptedIds])];
    }
    if (planSignature) s.planSignature = planSignature;
    write(data);
  }

  function recordStationLaunch(chatId, stationId, practiceChatId) {
    const data = read();
    const s = ensureSession(data, chatId);
    s.stationLaunches[stationId] = {
      practiceChatId,
      launchedAt: new Date().toISOString(),
    };
    write(data);
  }

  function getSettings() {
    return read().settings;
  }

  function saveSettings(patch) {
    const data = read();
    const next = { ...data.settings };
    if (typeof patch.autoStartPractice === 'boolean') {
      next.autoStartPractice = patch.autoStartPractice;
    }
    if (typeof patch.autoAiMap === 'boolean') {
      next.autoAiMap = patch.autoAiMap;
    }
    if (typeof patch.openingPromptTemplate === 'string' && patch.openingPromptTemplate.trim()) {
      next.openingPromptTemplate = patch.openingPromptTemplate.trim();
    }
    data.settings = next;
    write(data);
    return next;
  }

  return {
    read,
    getSessionState,
    syncPlanSignature,
    setManualOverride,
    clearManualOverride,
    saveAiMappings,
    saveOpenEndedStations,
    setStationRestored,
    getPinnedSessions,
    togglePinSession,
    recordStationLaunch,
    getSettings,
    saveSettings,
  };
}

module.exports = { openStore };
