"use strict";
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// src/tracer.cjs
var require_tracer = __commonJS({
  "src/tracer.cjs"(exports2, module2) {
    "use strict";
    function readPluginQuestionAnnotation(message, contentIndex) {
      const meta = message && message.lhPluginQuestions;
      if (!meta || typeof meta !== "object") return null;
      const entry = meta[String(contentIndex)];
      if (!entry || typeof entry !== "object") return null;
      return entry;
    }
    function inspectAssistantMessage(message, validStationIds) {
      const stationIds = [];
      const toolCallStations = /* @__PURE__ */ new Map();
      let hasPlanInit = false;
      if (!message || message.role !== "assistant" || !Array.isArray(message.content)) {
        return { stationIds, toolCallStations, hasPlanInit };
      }
      for (let i = 0; i < message.content.length; i++) {
        const block = message.content[i];
        if (!block || block.type !== "toolCall") continue;
        if (block.name === "plan_init") {
          hasPlanInit = true;
          continue;
        }
        const annotation = readPluginQuestionAnnotation(message, i);
        let input = null;
        if (annotation) {
          if (annotation.status === "posed" && annotation.snapshot && annotation.snapshot.variant === "teach") {
            input = annotation.snapshot.input;
          } else {
            continue;
          }
        } else if (block.name === "quiz" || block.name === "explain") {
          input = block.arguments;
        } else {
          continue;
        }
        const nodeId = input && typeof input === "object" ? input.nodeId : void 0;
        if (typeof nodeId === "string" && validStationIds.has(nodeId)) {
          if (!stationIds.includes(nodeId)) stationIds.push(nodeId);
          if (typeof block.id === "string" && block.id) {
            toolCallStations.set(block.id, nodeId);
          }
        }
      }
      return { stationIds, toolCallStations, hasPlanInit };
    }
    function orderStations(tree) {
      if (!tree || !Array.isArray(tree.nodes) || tree.nodes.length === 0) return [];
      const nodes = tree.nodes;
      const edges = Array.isArray(tree.edges) ? tree.edges : [];
      const indexById = new Map(nodes.map((n, idx) => [n.id, idx]));
      const inDegree = new Map(nodes.map((n) => [n.id, 0]));
      const adj = new Map(nodes.map((n) => [n.id, []]));
      for (const edge of edges) {
        if (!indexById.has(edge.from) || !indexById.has(edge.to) || edge.from === edge.to) continue;
        adj.get(edge.from).push(edge.to);
        inDegree.set(edge.to, (inDegree.get(edge.to) || 0) + 1);
      }
      const ready = nodes.filter((n) => (inDegree.get(n.id) || 0) === 0).map((n) => n.id);
      ready.sort((a, b) => indexById.get(a) - indexById.get(b));
      const orderedIds = [];
      const visited = /* @__PURE__ */ new Set();
      while (ready.length > 0) {
        const id = ready.shift();
        if (visited.has(id)) continue;
        visited.add(id);
        orderedIds.push(id);
        for (const next of adj.get(id) || []) {
          const deg = (inDegree.get(next) || 1) - 1;
          inDegree.set(next, deg);
          if (deg === 0 && !visited.has(next)) {
            ready.push(next);
            ready.sort((a, b) => indexById.get(a) - indexById.get(b));
          }
        }
      }
      for (const n of nodes) {
        if (!visited.has(n.id)) orderedIds.push(n.id);
      }
      const byId = new Map(nodes.map((n) => [n.id, n]));
      return orderedIds.map((id) => byId.get(id));
    }
    function traceTranscript(tree, messages) {
      const orderedStations = orderStations(tree);
      const validIds = new Set(orderedStations.map((s) => s.id));
      const msgList = Array.isArray(messages) ? messages : [];
      const runs = [];
      const toolCallToStation = /* @__PURE__ */ new Map();
      const explicitByIndex = /* @__PURE__ */ new Map();
      let planInitIndex = -1;
      for (let i = 0; i < msgList.length; i++) {
        const m = msgList[i];
        if (!m || typeof m !== "object") continue;
        if (m.role === "assistant") {
          const info = inspectAssistantMessage(m, validIds);
          if (info.hasPlanInit && planInitIndex === -1) planInitIndex = i;
          for (const [tcId, stId] of info.toolCallStations.entries()) {
            toolCallToStation.set(tcId, stId);
          }
          if (info.stationIds.length > 0) {
            explicitByIndex.set(i, info.stationIds);
            for (const stId of info.stationIds) {
              if (runs[runs.length - 1] !== stId) runs.push(stId);
            }
          }
        } else if (m.role === "toolResult") {
          if (m.toolName === "plan_init" && planInitIndex === -1) planInitIndex = i;
          const stId = m.toolCallId ? toolCallToStation.get(m.toolCallId) : void 0;
          if (stId) {
            explicitByIndex.set(i, [stId]);
          }
        }
      }
      const current = runs.length > 0 ? runs[runs.length - 1] : null;
      const visitedSet = new Set(runs.slice(0, -1));
      const statuses = /* @__PURE__ */ new Map();
      for (const s of orderedStations) {
        if (s.id === current) statuses.set(s.id, "current");
        else if (visitedSet.has(s.id)) statuses.set(s.id, "visited");
        else statuses.set(s.id, "upcoming");
      }
      const prevStation = new Array(msgList.length).fill(null);
      const nextStation = new Array(msgList.length).fill(null);
      let last = null;
      for (let i = 0; i < msgList.length; i++) {
        const exp = explicitByIndex.get(i);
        if (exp && exp.length > 0) last = exp[exp.length - 1];
        prevStation[i] = last;
      }
      let next = null;
      for (let i = msgList.length - 1; i >= 0; i--) {
        const exp = explicitByIndex.get(i);
        if (exp && exp.length > 0) next = exp[0];
        nextStation[i] = next;
      }
      const messageMap = /* @__PURE__ */ new Map();
      const firstTaggedIndex = msgList.findIndex((_, idx) => explicitByIndex.has(idx));
      for (let i = 0; i < msgList.length; i++) {
        const m = msgList[i];
        if (!m || typeof m.id !== "string" || !m.id) continue;
        const exp = explicitByIndex.get(i);
        if (exp && exp.length > 0) {
          messageMap.set(m.id, { stationIds: exp, reason: "explicit-tag" });
          continue;
        }
        if (planInitIndex !== -1 && i <= planInitIndex) {
          messageMap.set(m.id, { stationIds: [], reason: "probe-phase" });
          continue;
        }
        if (firstTaggedIndex !== -1 && i < firstTaggedIndex) {
          if (planInitIndex !== -1 && nextStation[i]) {
            messageMap.set(m.id, { stationIds: [nextStation[i]], reason: "station-intro" });
          } else {
            messageMap.set(m.id, { stationIds: [], reason: "probe-phase" });
          }
          continue;
        }
        const prev = prevStation[i];
        const nxt = nextStation[i];
        if (prev && nxt && prev === nxt) {
          messageMap.set(m.id, { stationIds: [prev], reason: "within-station" });
          continue;
        }
        if (prev && !nxt) {
          messageMap.set(m.id, { stationIds: [prev], reason: "trailing-station" });
          continue;
        }
        if (prev && nxt && prev !== nxt) {
          if (m.role === "assistant") {
            messageMap.set(m.id, { stationIds: [nxt], reason: "transition-to-next" });
          } else {
            messageMap.set(m.id, { stationIds: [prev], reason: "transition-followup" });
          }
          continue;
        }
        messageMap.set(m.id, { stationIds: [], reason: "unmatched" });
      }
      return {
        orderedStations,
        statuses,
        currentStationId: current,
        visitedStationIds: [...visitedSet],
        messageMap
      };
    }
    function buildSessionStationMap2({ chat, graph, aiMappings = {}, manualOverrides = {} }) {
      const tree = chat && chat.tree;
      const trace = traceTranscript(tree, chat ? chat.messages : []);
      const validIds = new Set(trace.orderedStations.map((s) => s.id));
      const props = Array.isArray(graph && graph.propositions) ? graph.propositions : [];
      const stationNodes = new Map(trace.orderedStations.map((s) => [s.id, []]));
      const unmapped = [];
      let totalSessionNodes = 0;
      for (const prop of props) {
        const prov = Array.isArray(prop.provenance) ? prop.provenance : [];
        const chatPoints = prov.filter((pt) => pt && pt.chatId === chat.id);
        if (chatPoints.length === 0) continue;
        totalSessionNodes++;
        let tracedStationId = null;
        let sawEmptyMessageId = false;
        let sawProbe = false;
        for (const pt of chatPoints) {
          if (!pt.messageId) {
            sawEmptyMessageId = true;
            continue;
          }
          const hit = trace.messageMap.get(pt.messageId);
          if (hit && hit.stationIds.length > 0) {
            for (const sid of hit.stationIds) {
              if (validIds.has(sid) && !tracedStationId) {
                tracedStationId = sid;
                break;
              }
            }
          } else if (hit && hit.reason === "probe-phase") {
            sawProbe = true;
          }
        }
        const tracedList = tracedStationId ? [tracedStationId] : [];
        const manual = manualOverrides[prop.id];
        const ai = aiMappings[prop.id];
        let assignedStationIds = [];
        let source = "unmapped";
        if (manual && Array.isArray(manual.stationIds)) {
          const firstValid = manual.stationIds.find((id) => validIds.has(id));
          assignedStationIds = firstValid ? [firstValid] : [];
          source = "manual";
        } else if (tracedList.length > 0) {
          assignedStationIds = tracedList;
          source = "traced";
        } else if (Array.isArray(ai) && ai.length > 0) {
          const firstValid = ai.find((id) => validIds.has(id));
          assignedStationIds = firstValid ? [firstValid] : [];
          source = assignedStationIds.length > 0 ? "ai" : "unmapped";
        }
        const nodeEntry = {
          id: prop.id,
          name: prop.name,
          statement: prop.statement,
          aliases: Array.isArray(prop.aliases) ? prop.aliases : [],
          source,
          hasOverride: Boolean(manual),
          tracedStationIds: tracedList,
          stationIds: assignedStationIds
        };
        if (assignedStationIds.length > 0) {
          for (const sid of assignedStationIds) {
            stationNodes.get(sid).push(nodeEntry);
          }
        } else {
          const reason = manual ? "manually-unassigned" : sawProbe ? "probe-phase" : sawEmptyMessageId ? "legacy-no-message-id" : "unmatched";
          unmapped.push({ ...nodeEntry, reason });
        }
      }
      const prereqsByStation = new Map(trace.orderedStations.map((s) => [s.id, []]));
      const edges = tree && Array.isArray(tree.edges) ? tree.edges : [];
      for (const e of edges) {
        if (prereqsByStation.has(e.to) && validIds.has(e.from)) {
          prereqsByStation.get(e.to).push(e.from);
        }
      }
      const stations = trace.orderedStations.map((s, index) => {
        const nodes = stationNodes.get(s.id) || [];
        return {
          id: s.id,
          title: s.title,
          summary: s.summary || "",
          order: index + 1,
          status: trace.statuses.get(s.id) || "upcoming",
          prerequisites: prereqsByStation.get(s.id) || [],
          nodes,
          nodeCount: nodes.length
        };
      });
      const mappedUnique = totalSessionNodes - unmapped.length;
      return {
        chatId: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        stations,
        edges,
        unmapped,
        stats: {
          totalStations: stations.length,
          visitedStations: stations.filter((s) => s.status === "visited").length,
          currentStationId: trace.currentStationId,
          totalNodes: totalSessionNodes,
          mappedNodes: mappedUnique,
          unmappedNodes: unmapped.length
        }
      };
    }
    module2.exports = {
      orderStations,
      traceTranscript,
      buildSessionStationMap: buildSessionStationMap2
    };
  }
});

// src/practice-stats.cjs
var require_practice_stats = __commonJS({
  "src/practice-stats.cjs"(exports2, module2) {
    "use strict";
    var SOLVED_OUTCOMES = /* @__PURE__ */ new Set(["solved", "solvedWithHints"]);
    function extractGraphContextNodeIds(messages) {
      const ids = /* @__PURE__ */ new Set();
      for (const m of messages || []) {
        if (!m || m.role !== "custom" || m.customType !== "graph-context") continue;
        const props = m.details && Array.isArray(m.details.propositions) ? m.details.propositions : [];
        for (const p of props) {
          if (p && typeof p.id === "string" && p.id) ids.add(p.id);
        }
      }
      return [...ids];
    }
    function scanPracticeSessions2(practiceChats) {
      const nodeStats = /* @__PURE__ */ Object.create(null);
      const sessions = [];
      for (const chat of practiceChats || []) {
        if (!chat || chat.kind !== "practice") continue;
        const messages = Array.isArray(chat.messages) ? chat.messages : [];
        const contextIds = extractGraphContextNodeIds(messages);
        const touchedIds = new Set(contextIds);
        let activeTargets = null;
        let attemptedCount = 0;
        let solvedCount = 0;
        for (const m of messages) {
          if (!m || m.role !== "assistant" || !Array.isArray(m.content)) continue;
          for (const block of m.content) {
            if (!block || block.type !== "toolCall") continue;
            if (block.name === "problem" || block.arguments && Array.isArray(block.arguments.target) && block.name !== "conclude") {
              const targets = Array.isArray(block.arguments && block.arguments.target) ? block.arguments.target.filter((t) => typeof t === "string" && t.length > 0) : [];
              if (targets.length > 0) {
                activeTargets = targets;
                for (const id of targets) touchedIds.add(id);
              } else if (block.name === "problem") {
                activeTargets = [];
              }
            } else if (block.name === "conclude") {
              const outcome = block.arguments && typeof block.arguments.outcome === "string" ? block.arguments.outcome : "";
              if (outcome && outcome !== "dismissed") {
                attemptedCount++;
                const isSolved = SOLVED_OUTCOMES.has(outcome);
                if (isSolved) solvedCount++;
                const targets = Array.isArray(activeTargets) && activeTargets.length > 0 ? activeTargets : [];
                const ts = typeof m.timestamp === "number" ? new Date(m.timestamp).toISOString() : chat.updatedAt;
                for (const nodeId of targets) {
                  if (!nodeStats[nodeId]) {
                    nodeStats[nodeId] = { attempted: 0, solved: 0, lastPracticedAt: null };
                  }
                  nodeStats[nodeId].attempted++;
                  if (isSolved) nodeStats[nodeId].solved++;
                  if (!nodeStats[nodeId].lastPracticedAt || ts && ts > nodeStats[nodeId].lastPracticedAt) {
                    nodeStats[nodeId].lastPracticedAt = ts;
                  }
                }
              }
              activeTargets = null;
            }
          }
        }
        sessions.push({
          id: chat.id,
          title: chat.title,
          updatedAt: chat.updatedAt,
          propositionIds: [...touchedIds],
          attemptedCount,
          solvedCount
        });
      }
      sessions.sort((a, b) => a.updatedAt < b.updatedAt ? 1 : -1);
      return { nodeStats, sessions };
    }
    function enrichPlanWithPracticeStats2(plan, practiceData, stationLaunches = {}, existingChatIds = null) {
      const nodeStats = practiceData && practiceData.nodeStats || {};
      const practiceSessions = practiceData && practiceData.sessions || [];
      function decorateNode(node) {
        const st = nodeStats[node.id] || { attempted: 0, solved: 0, lastPracticedAt: null };
        return {
          ...node,
          practice: {
            attempted: st.attempted,
            solved: st.solved,
            lastPracticedAt: st.lastPracticedAt
          }
        };
      }
      function findLatestPracticeChatId(stationId, stationNodeIds) {
        const recorded = stationLaunches[stationId];
        if (recorded && typeof recorded.practiceChatId === "string") {
          if (!existingChatIds || existingChatIds.has(recorded.practiceChatId)) {
            return recorded.practiceChatId;
          }
        }
        if (stationNodeIds.length === 0) return null;
        const nodeSet = new Set(stationNodeIds);
        for (const ps of practiceSessions) {
          if (ps.propositionIds.length === 0) continue;
          const overlap = ps.propositionIds.filter((id) => nodeSet.has(id)).length;
          if (overlap > 0 && overlap >= Math.ceil(ps.propositionIds.length * 0.7)) {
            return ps.id;
          }
        }
        return null;
      }
      const stations = plan.stations.map((station) => {
        const nodes = station.nodes.map(decorateNode);
        const nodeIds = nodes.map((n) => n.id);
        const lastPracticeChatId = findLatestPracticeChatId(station.id, nodeIds);
        const completedPasses = nodes.length > 0 ? Math.min(...nodes.map((n) => n.practice.solved)) : 0;
        const nodesSolvedInCurrentPass = nodes.length > 0 ? nodes.filter((n) => n.practice.solved > completedPasses).length : 0;
        const totalAttempts = nodes.reduce((sum, n) => sum + n.practice.attempted, 0);
        let practiceStatus;
        if (station.status === "upcoming" && nodes.length === 0) {
          practiceStatus = "upcoming";
        } else if (nodes.length > 0 && completedPasses >= 1) {
          practiceStatus = "completed";
        } else if (nodesSolvedInCurrentPass > 0 || totalAttempts > 0 || Boolean(lastPracticeChatId)) {
          practiceStatus = "in_progress";
        } else if (nodes.length === 0) {
          practiceStatus = "upcoming";
        } else {
          practiceStatus = "ready";
        }
        return {
          ...station,
          teachingStatus: station.status,
          nodes,
          practiceStatus,
          completedPasses,
          nodesSolvedInCurrentPass,
          totalAttempts,
          lastPracticeChatId
        };
      });
      const unmapped = plan.unmapped.map(decorateNode);
      return {
        ...plan,
        stations,
        unmapped,
        stats: {
          ...plan.stats,
          practicedStations: stations.filter((s) => s.practiceStatus === "completed").length,
          inProgressStations: stations.filter((s) => s.practiceStatus === "in_progress").length,
          readyStations: stations.filter((s) => s.practiceStatus === "ready").length
        }
      };
    }
    module2.exports = {
      scanPracticeSessions: scanPracticeSessions2,
      enrichPlanWithPracticeStats: enrichPlanWithPracticeStats2
    };
  }
});

// src/store.cjs
var require_store = __commonJS({
  "src/store.cjs"(exports2, module2) {
    "use strict";
    var fs = require("node:fs");
    var path = require("node:path");
    var SCHEMA_VERSION = 1;
    function defaultData() {
      return {
        version: SCHEMA_VERSION,
        settings: {
          autoStartPractice: false,
          openingPromptTemplate: `Let's practice the concepts from "{station}". Start with a targeted problem.`,
          autoAiMap: true
        },
        pinnedSessions: [],
        sessions: {}
      };
    }
    function openStore2(dataDirectory) {
      const filePath = path.join(dataDirectory, "station-practice.json");
      function read() {
        try {
          const raw = fs.readFileSync(filePath, "utf8");
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.version === "number" && parsed.version > SCHEMA_VERSION) {
            throw new Error(`Station Practice data format v${parsed.version} is newer than supported v${SCHEMA_VERSION}.`);
          }
          const base = defaultData();
          return {
            version: SCHEMA_VERSION,
            settings: {
              ...base.settings,
              ...parsed && typeof parsed.settings === "object" ? parsed.settings : {}
            },
            pinnedSessions: parsed && Array.isArray(parsed.pinnedSessions) ? parsed.pinnedSessions.filter((id) => typeof id === "string") : [],
            sessions: parsed && typeof parsed.sessions === "object" && parsed.sessions !== null ? parsed.sessions : {}
          };
        } catch (err) {
          if (err && err.code === "ENOENT") return defaultData();
          throw err;
        }
      }
      function write(data) {
        fs.mkdirSync(dataDirectory, { recursive: true });
        const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
        fs.renameSync(tmp, filePath);
      }
      function ensureSession(data, chatId) {
        if (!data.sessions[chatId]) {
          data.sessions[chatId] = {
            aiMappings: {},
            manualOverrides: {},
            aiAttempted: [],
            planSignature: "",
            openEndedCheckedSignature: "",
            openEndedStationIds: [],
            restoredStationIds: [],
            stationLaunches: {}
          };
        }
        const s = data.sessions[chatId];
        if (!s.aiMappings) s.aiMappings = {};
        if (!s.manualOverrides) s.manualOverrides = {};
        if (!Array.isArray(s.aiAttempted)) s.aiAttempted = [];
        if (typeof s.planSignature !== "string") s.planSignature = "";
        if (typeof s.openEndedCheckedSignature !== "string") s.openEndedCheckedSignature = "";
        if (!Array.isArray(s.openEndedStationIds)) s.openEndedStationIds = [];
        if (!Array.isArray(s.restoredStationIds)) s.restoredStationIds = [];
        if (!s.stationLaunches) s.stationLaunches = {};
        return s;
      }
      function getSessionState(chatId) {
        const data = read();
        const s = data.sessions[chatId];
        return {
          aiMappings: s && typeof s.aiMappings === "object" ? s.aiMappings : {},
          manualOverrides: s && typeof s.manualOverrides === "object" ? s.manualOverrides : {},
          aiAttempted: s && Array.isArray(s.aiAttempted) ? s.aiAttempted : [],
          planSignature: s && typeof s.planSignature === "string" ? s.planSignature : "",
          openEndedCheckedSignature: s && typeof s.openEndedCheckedSignature === "string" ? s.openEndedCheckedSignature : "",
          openEndedStationIds: s && Array.isArray(s.openEndedStationIds) ? s.openEndedStationIds : [],
          restoredStationIds: s && Array.isArray(s.restoredStationIds) ? s.restoredStationIds : [],
          stationLaunches: s && typeof s.stationLaunches === "object" ? s.stationLaunches : {}
        };
      }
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
          if (kept.length > 0 || entry && Array.isArray(entry.stationIds) && entry.stationIds.length === 0) {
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
        s.openEndedCheckedSignature = "";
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
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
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
      function saveAiMappings(chatId, mappings, attemptedIds = [], planSignature = "") {
        const data = read();
        const s = ensureSession(data, chatId);
        for (const [nodeId, stationIds] of Object.entries(mappings)) {
          s.aiMappings[nodeId] = [...new Set(stationIds)];
        }
        if (attemptedIds.length > 0) {
          s.aiAttempted = [.../* @__PURE__ */ new Set([...s.aiAttempted, ...attemptedIds])];
        }
        if (planSignature) s.planSignature = planSignature;
        write(data);
      }
      function recordStationLaunch(chatId, stationId, practiceChatId) {
        const data = read();
        const s = ensureSession(data, chatId);
        s.stationLaunches[stationId] = {
          practiceChatId,
          launchedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        write(data);
      }
      function getSettings() {
        return read().settings;
      }
      function saveSettings(patch) {
        const data = read();
        const next = { ...data.settings };
        if (typeof patch.autoStartPractice === "boolean") {
          next.autoStartPractice = patch.autoStartPractice;
        }
        if (typeof patch.autoAiMap === "boolean") {
          next.autoAiMap = patch.autoAiMap;
        }
        if (typeof patch.openingPromptTemplate === "string" && patch.openingPromptTemplate.trim()) {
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
        saveSettings
      };
    }
    module2.exports = { openStore: openStore2 };
  }
});

// src/backend.cjs
var { buildSessionStationMap } = require_tracer();
var { scanPracticeSessions, enrichPlanWithPracticeStats } = require_practice_stats();
var { openStore } = require_store();
function pickModelFromCatalog(catalog) {
  if (!catalog || !catalog.slots) return null;
  const slot = catalog.slots.cheap || catalog.slots.strong;
  if (!slot || !slot.model || !slot.model.provider || !slot.model.id) return null;
  return { provider: slot.model.provider, id: slot.model.id };
}
function extractTextFromAssistant(message) {
  if (!message || !Array.isArray(message.content)) return "";
  return message.content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();
}
function parseJsonObject(text) {
  const trimmed = String(text || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Model response did not contain a JSON object.");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}
function computePlanSignature(tree) {
  if (!tree || !Array.isArray(tree.nodes)) return "";
  const ids = tree.nodes.map((n) => n.id).sort().join(",");
  return `v${tree.version ?? 0}:${ids}`;
}
function activate(ctx) {
  const store = openStore(ctx.dataDirectory);
  const aiInFlight = /* @__PURE__ */ new Set();
  const openEndedInFlight = /* @__PURE__ */ new Set();
  function applyOpenEndedFilter(enriched, saved) {
    const openEndedSet = new Set(saved.openEndedStationIds || []);
    const restoredSet = new Set(saved.restoredStationIds || []);
    const hiddenStations = [];
    const visibleStations = [];
    for (const st of enriched.stations) {
      if (openEndedSet.has(st.id) && !restoredSet.has(st.id) && st.nodeCount === 0) {
        hiddenStations.push(st);
      } else {
        visibleStations.push(st);
      }
    }
    const renumbered = visibleStations.map((st, idx) => ({
      ...st,
      order: idx + 1,
      isOpenEndedGoal: openEndedSet.has(st.id)
    }));
    return {
      ...enriched,
      stations: renumbered,
      hiddenStations,
      stats: {
        ...enriched.stats,
        totalStations: renumbered.length,
        practicedStations: renumbered.filter((s) => s.practiceStatus === "completed").length,
        inProgressStations: renumbered.filter((s) => s.practiceStatus === "in_progress").length,
        readyStations: renumbered.filter((s) => s.practiceStatus === "ready").length
      }
    };
  }
  function readPracticeData(allSessions) {
    const list = allSessions || ctx.learning.listSessions();
    const existingChatIds = new Set(list.map((s) => s.id));
    const practiceChats = [];
    for (const item of list) {
      if (item.kind !== "practice") continue;
      const rec = ctx.learning.getSession(item.id);
      if (rec) practiceChats.push(rec);
    }
    return {
      practiceData: scanPracticeSessions(practiceChats),
      existingChatIds
    };
  }
  function loadSessionPlan(chatId, preloaded) {
    if (typeof chatId !== "string" || !chatId.trim()) {
      throw new Error("chatId is required.");
    }
    const chat = ctx.learning.getSession(chatId);
    if (!chat) throw new Error(`Session not found: ${chatId}`);
    const graph = preloaded && preloaded.graph || ctx.learning.graph();
    const { practiceData, existingChatIds } = preloaded && preloaded.practiceData ? preloaded : readPracticeData();
    const planSig = computePlanSignature(chat.tree);
    const validIds = chat.tree && Array.isArray(chat.tree.nodes) ? chat.tree.nodes.map((n) => n.id) : [];
    const saved = store.syncPlanSignature(chatId, planSig, validIds);
    const traced = buildSessionStationMap({
      chat,
      graph,
      aiMappings: saved.aiMappings,
      manualOverrides: saved.manualOverrides
    });
    const enriched = enrichPlanWithPracticeStats(
      traced,
      practiceData,
      saved.stationLaunches,
      existingChatIds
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
      settings
    };
  }
  function maybeScheduleBackgroundAiMap(chatId, plan, aiAttempted, planSig) {
    if (aiInFlight.has(chatId) || ctx.signal.aborted) return;
    if (!plan || plan.stations.length === 0 || plan.unmapped.length === 0) return;
    const attemptedSet = new Set(aiAttempted || []);
    const pending = plan.unmapped.filter((n) => !n.hasOverride && !attemptedSet.has(n.id));
    if (pending.length === 0) return;
    aiInFlight.add(chatId);
    void runBackgroundAiMap(chatId, plan.stations, pending, planSig).catch(() => {
    }).finally(() => {
      aiInFlight.delete(chatId);
    });
  }
  async function runBackgroundAiMap(chatId, stations, targets, planSig) {
    if (ctx.signal.aborted) return;
    const catalog = await ctx.inference.catalog();
    const model = pickModelFromCatalog(catalog);
    if (!model) return;
    const stationList = stations.map((s) => `- id: "${s.id}" | title: "${s.title}"${s.summary ? ` | summary: ${s.summary}` : ""}`).join("\n");
    const validStationIds = new Set(stations.map((s) => s.id));
    const batchSize = 40;
    const collected = {};
    const attemptedIds = [];
    for (let offset = 0; offset < targets.length; offset += batchSize) {
      if (ctx.signal.aborted) return;
      const batch = targets.slice(offset, offset + batchSize);
      const nodeList = batch.map((n) => `- id: "${n.id}" | name: "${n.name}" | statement: ${n.statement}`).join("\n");
      const prompt = [
        "Map each extracted knowledge graph proposition to the SINGLE best-matching learning plan station ID.",
        "Pick EXACTLY ONE primary station ID from the plan list (the station that directly teaches this concept), or [] if none genuinely fit.",
        'Respond with ONLY a valid JSON object: { "mappings": { "<propositionId>": ["<stationId>"] } }.',
        "",
        "PLAN STATIONS:",
        stationList,
        "",
        "PROPOSITIONS:",
        nodeList
      ].join("\n");
      const response = await ctx.inference.complete({
        model,
        purpose: "background",
        signal: ctx.signal,
        context: {
          systemPrompt: "Return strict JSON only.",
          messages: [{ role: "user", content: prompt, timestamp: Date.now() }]
        },
        options: { temperature: 0, maxTokens: 2048 }
      });
      if (response.stopReason === "error" || response.stopReason === "aborted") {
        return;
      }
      const parsed = parseJsonObject(extractTextFromAssistant(response));
      const rawMap = parsed && typeof parsed.mappings === "object" && parsed.mappings !== null ? parsed.mappings : parsed;
      for (const node of batch) {
        attemptedIds.push(node.id);
        const assigned = rawMap[node.id];
        if (Array.isArray(assigned)) {
          const firstValid = assigned.find((sid) => typeof sid === "string" && validStationIds.has(sid));
          if (firstValid) collected[node.id] = [firstValid];
        } else if (typeof assigned === "string" && validStationIds.has(assigned)) {
          collected[node.id] = [assigned];
        }
      }
    }
    if (attemptedIds.length > 0) {
      store.saveAiMappings(chatId, collected, attemptedIds, planSig);
      ctx.events.emit("mappings-updated", { chatId });
    }
  }
  function maybeScheduleOpenEndedCheck(chatId, enriched, checkedSig, planSig) {
    if (openEndedInFlight.has(chatId) || ctx.signal.aborted) return;
    if (!planSig || checkedSig === planSig) return;
    if (!enriched || !Array.isArray(enriched.stations) || enriched.stations.length < 2) return;
    const lastStation = enriched.stations[enriched.stations.length - 1];
    if (!lastStation || lastStation.nodeCount > 0) {
      store.saveOpenEndedStations(chatId, [], planSig);
      return;
    }
    openEndedInFlight.add(chatId);
    void runOpenEndedCheck(chatId, enriched.stations, lastStation, planSig).catch(() => {
    }).finally(() => {
      openEndedInFlight.delete(chatId);
    });
  }
  async function runOpenEndedCheck(chatId, allStations, lastStation, planSig) {
    if (ctx.signal.aborted) return;
    const catalog = await ctx.inference.catalog();
    const model = pickModelFromCatalog(catalog);
    if (!model) return;
    const overview = allStations.map((s) => `${s.order}. [${s.id}] ${s.title}${s.summary ? ` \u2014 ${s.summary}` : ""}`).join("\n");
    const prompt = [
      "Analyze the FINAL station of this learning plan.",
      'Sometimes a tutor adds an open-ended meta-goal or capstone at the end of a plan (for example: "Klausur: das Skript beherrschen", "Master the full exam syllabus", "Exam readiness", "Overall mastery") rather than a concrete, self-contained topic.',
      "Decide whether the final station is such an open-ended meta-goal that should be excluded from individual station practice.",
      'Respond with ONLY a JSON object: { "isOpenEndedGoal": true | false }.',
      "",
      "FULL LEARNING PLAN:",
      overview,
      "",
      `FINAL STATION TO EVALUATE: [${lastStation.id}] "${lastStation.title}"${lastStation.summary ? ` \u2014 ${lastStation.summary}` : ""}`
    ].join("\n");
    const response = await ctx.inference.complete({
      model,
      purpose: "background",
      signal: ctx.signal,
      context: {
        systemPrompt: "Return strict JSON only.",
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }]
      },
      options: { temperature: 0, maxTokens: 128 }
    });
    if (response.stopReason === "error" || response.stopReason === "aborted") return;
    const parsed = parseJsonObject(extractTextFromAssistant(response));
    const openEndedIds = parsed && parsed.isOpenEndedGoal === true ? [lastStation.id] : [];
    store.saveOpenEndedStations(chatId, openEndedIds, planSig);
    if (openEndedIds.length > 0) {
      ctx.events.emit("mappings-updated", { chatId });
    }
  }
  ctx.handle("getSessions", () => {
    const list = ctx.learning.listSessions();
    const graph = ctx.learning.graph();
    const { practiceData, existingChatIds } = readPracticeData(list);
    const sessions = [];
    for (const item of list) {
      if (item.kind === "practice") continue;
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
        manualOverrides: saved.manualOverrides
      });
      const enriched = enrichPlanWithPracticeStats(
        traced,
        practiceData,
        saved.stationLaunches,
        existingChatIds
      );
      const filtered = applyOpenEndedFilter(enriched, saved);
      const pinnedSet = new Set(store.getPinnedSessions());
      sessions.push({
        id: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        createdAt: chat.createdAt,
        pinned: pinnedSet.has(chat.id),
        stats: filtered.stats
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
  ctx.handle("getSessionPlan", (input) => {
    const chatId = input && typeof input === "object" ? input.chatId : void 0;
    return loadSessionPlan(chatId);
  });
  ctx.handle("setNodeStations", (input) => {
    const { chatId, nodeId, stationIds } = input || {};
    if (typeof chatId !== "string" || !chatId) throw new Error("chatId is required.");
    if (typeof nodeId !== "string" || !nodeId) throw new Error("nodeId is required.");
    if (!Array.isArray(stationIds)) throw new Error("stationIds must be an array.");
    const chat = ctx.learning.getSession(chatId);
    if (!chat || !chat.tree) throw new Error(`Session plan not found: ${chatId}`);
    const validIds = new Set(chat.tree.nodes.map((n) => n.id));
    const firstValid = stationIds.find((id) => typeof id === "string" && validIds.has(id));
    const filtered = firstValid ? [firstValid] : [];
    store.setManualOverride(chatId, nodeId, filtered);
    ctx.events.emit("mappings-updated", { chatId });
    return loadSessionPlan(chatId);
  });
  ctx.handle("clearNodeOverride", (input) => {
    const { chatId, nodeId } = input || {};
    if (typeof chatId !== "string" || !chatId) throw new Error("chatId is required.");
    if (typeof nodeId !== "string" || !nodeId) throw new Error("nodeId is required.");
    store.clearManualOverride(chatId, nodeId);
    ctx.events.emit("mappings-updated", { chatId });
    return loadSessionPlan(chatId);
  });
  ctx.handle("togglePinSession", (input) => {
    const chatId = input && typeof input === "object" ? input.chatId : void 0;
    if (typeof chatId !== "string" || !chatId) throw new Error("chatId is required.");
    const res = store.togglePinSession(chatId);
    ctx.events.emit("pins-updated", res);
    return res;
  });
  ctx.handle("restoreHiddenStation", (input) => {
    const { chatId, stationId } = input || {};
    if (typeof chatId !== "string" || !chatId || typeof stationId !== "string" || !stationId) {
      throw new Error("chatId and stationId are required.");
    }
    store.setStationRestored(chatId, stationId, true);
    return loadSessionPlan(chatId);
  });
  ctx.handle("hideOpenEndedStation", (input) => {
    const { chatId, stationId } = input || {};
    if (typeof chatId !== "string" || !chatId || typeof stationId !== "string" || !stationId) {
      throw new Error("chatId and stationId are required.");
    }
    store.setStationRestored(chatId, stationId, false);
    return loadSessionPlan(chatId);
  });
  ctx.handle("recordPracticeLaunch", (input) => {
    const { chatId, stationId, practiceChatId } = input || {};
    if (typeof chatId === "string" && typeof stationId === "string" && typeof practiceChatId === "string") {
      store.recordStationLaunch(chatId, stationId, practiceChatId);
      ctx.events.emit("data-changed", { sourceEvent: "practice-launched", chatId });
    }
    return { ok: true };
  });
  ctx.handle("getSettings", () => store.getSettings());
  ctx.handle("saveSettings", (input) => {
    const next = store.saveSettings(input || {});
    ctx.events.emit("settings-updated", next);
    return next;
  });
  const unsubEvents = ctx.events.on((event) => {
    if (event.type === "turn-settled" || event.type === "activity-changed" || event.type === "record-changed" || event.type === "chats-changed") {
      ctx.events.emit("data-changed", {
        sourceEvent: event.type,
        chatId: "chatId" in event ? event.chatId : void 0
      });
    }
  });
  ctx.cleanup(() => {
    unsubEvents();
  });
}
module.exports = { activate };
