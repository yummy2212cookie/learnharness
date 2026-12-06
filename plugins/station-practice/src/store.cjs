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
      data.sessions[chatId] = { aiMappings: {}, manualOverrides: {}, aiAttempted: [], stationLaunches: {} };
    }
    const s = data.sessions[chatId];
    if (!s.aiMappings) s.aiMappings = {};
    if (!s.manualOverrides) s.manualOverrides = {};
    if (!Array.isArray(s.aiAttempted)) s.aiAttempted = [];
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
      stationLaunches: s && typeof s.stationLaunches === 'object' ? s.stationLaunches : {},
    };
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

  function saveAiMappings(chatId, mappings, attemptedIds = []) {
    const data = read();
    const s = ensureSession(data, chatId);
    for (const [nodeId, stationIds] of Object.entries(mappings)) {
      s.aiMappings[nodeId] = [...new Set(stationIds)];
    }
    if (attemptedIds.length > 0) {
      s.aiAttempted = [...new Set([...s.aiAttempted, ...attemptedIds])];
    }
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
    setManualOverride,
    clearManualOverride,
    saveAiMappings,
    recordStationLaunch,
    getSettings,
    saveSettings,
  };
}

module.exports = { openStore };
