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

  function getSessionState(chatId) {
    const data = read();
    const s = data.sessions[chatId];
    return {
      aiMappings: s && typeof s.aiMappings === 'object' ? s.aiMappings : {},
      manualOverrides: s && typeof s.manualOverrides === 'object' ? s.manualOverrides : {},
    };
  }

  function setManualOverride(chatId, nodeId, stationIds) {
    const data = read();
    if (!data.sessions[chatId]) data.sessions[chatId] = { aiMappings: {}, manualOverrides: {} };
    if (!data.sessions[chatId].manualOverrides) data.sessions[chatId].manualOverrides = {};
    data.sessions[chatId].manualOverrides[nodeId] = {
      stationIds: [...new Set(stationIds)],
      updatedAt: new Date().toISOString(),
    };
    write(data);
    return data.sessions[chatId];
  }

  function clearManualOverride(chatId, nodeId) {
    const data = read();
    if (data.sessions[chatId] && data.sessions[chatId].manualOverrides) {
      delete data.sessions[chatId].manualOverrides[nodeId];
      write(data);
    }
  }

  function saveAiMappings(chatId, mappings) {
    const data = read();
    if (!data.sessions[chatId]) data.sessions[chatId] = { aiMappings: {}, manualOverrides: {} };
    if (!data.sessions[chatId].aiMappings) data.sessions[chatId].aiMappings = {};
    for (const [nodeId, stationIds] of Object.entries(mappings)) {
      data.sessions[chatId].aiMappings[nodeId] = [...new Set(stationIds)];
    }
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
    getSettings,
    saveSettings,
  };
}

module.exports = { openStore };
