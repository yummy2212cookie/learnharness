'use strict';

/**
 * Pure deterministic transcript-to-station tracer for LearnHarness teaching sessions.
 *
 * Works retroactively on existing teaching sessions without any core changes:
 * - Reads `chat.tree` (PlanTree: nodes + edges)
 * - Walks `chat.messages` to find `nodeId`-tagged teaching check calls (`quiz`, `explain`,
 *   or `teach`-variant plugin questions) — exact parity with core `derivePlanStatusesLh`
 * - Assigns each message in `chat.messages` to its active plan station span
 * - Traces `GraphNode.provenance` `{ chatId, messageId }` points back to stations
 */

/**
 * Extract plugin-question annotation for a content block if present (matches core
 * `readPluginQuestionMessageAnnotation` without importing private host modules).
 */
function readPluginQuestionAnnotation(message, contentIndex) {
  const meta = message && message.lhPluginQuestions;
  if (!meta || typeof meta !== 'object') return null;
  const entry = meta[String(contentIndex)];
  if (!entry || typeof entry !== 'object') return null;
  return entry;
}

/**
 * Extract all valid `nodeId` tags from an assistant message's toolCalls.
 * Also detects `plan_init` calls so we know where the plan phase starts.
 */
function inspectAssistantMessage(message, validStationIds) {
  const stationIds = [];
  const toolCallStations = new Map(); // toolCallId -> stationId
  let hasPlanInit = false;

  if (!message || message.role !== 'assistant' || !Array.isArray(message.content)) {
    return { stationIds, toolCallStations, hasPlanInit };
  }

  for (let i = 0; i < message.content.length; i++) {
    const block = message.content[i];
    if (!block || block.type !== 'toolCall') continue;

    if (block.name === 'plan_init') {
      hasPlanInit = true;
      continue;
    }

    const annotation = readPluginQuestionAnnotation(message, i);
    let input = null;
    if (annotation) {
      if (annotation.status === 'posed' && annotation.snapshot && annotation.snapshot.variant === 'teach') {
        input = annotation.snapshot.input;
      } else {
        continue;
      }
    } else if (block.name === 'quiz' || block.name === 'explain') {
      input = block.arguments;
    } else {
      continue;
    }

    const nodeId = input && typeof input === 'object' ? input.nodeId : undefined;
    if (typeof nodeId === 'string' && validStationIds.has(nodeId)) {
      if (!stationIds.includes(nodeId)) stationIds.push(nodeId);
      if (typeof block.id === 'string' && block.id) {
        toolCallStations.set(block.id, nodeId);
      }
    }
  }

  return { stationIds, toolCallStations, hasPlanInit };
}

/**
 * Topologically order plan stations by `tree.edges` (prerequisite -> dependent),
 * preserving declaration order as tie-breaker and safely handling cycles.
 */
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
  const visited = new Set();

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

  // Fallback for any nodes in a cycle
  for (const n of nodes) {
    if (!visited.has(n.id)) orderedIds.push(n.id);
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  return orderedIds.map((id) => byId.get(id));
}

/**
 * Derive station statuses (`visited`, `current`, `upcoming`) and map every
 * transcript `messageId` to its station(s).
 */
function traceTranscript(tree, messages) {
  const orderedStations = orderStations(tree);
  const validIds = new Set(orderedStations.map((s) => s.id));
  const msgList = Array.isArray(messages) ? messages : [];

  const runs = []; // consecutive distinct stationIds in call order
  const toolCallToStation = new Map();
  const explicitByIndex = new Map(); // msgIndex -> stationId[]
  let planInitIndex = -1;

  for (let i = 0; i < msgList.length; i++) {
    const m = msgList[i];
    if (!m || typeof m !== 'object') continue;

    if (m.role === 'assistant') {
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
    } else if (m.role === 'toolResult') {
      if (m.toolName === 'plan_init' && planInitIndex === -1) planInitIndex = i;
      const stId = m.toolCallId ? toolCallToStation.get(m.toolCallId) : undefined;
      if (stId) {
        explicitByIndex.set(i, [stId]);
      }
    }
  }

  const current = runs.length > 0 ? runs[runs.length - 1] : null;
  const visitedSet = new Set(runs.slice(0, -1));
  const statuses = new Map();
  for (const s of orderedStations) {
    if (s.id === current) statuses.set(s.id, 'current');
    else if (visitedSet.has(s.id)) statuses.set(s.id, 'visited');
    else statuses.set(s.id, 'upcoming');
  }

  // Build nearest previous and next explicit station for every message index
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

  // Map messageId -> { stationIds: string[], reason: string }
  const messageMap = new Map();
  const firstTaggedIndex = msgList.findIndex((_, idx) => explicitByIndex.has(idx));

  for (let i = 0; i < msgList.length; i++) {
    const m = msgList[i];
    if (!m || typeof m.id !== 'string' || !m.id) continue;

    const exp = explicitByIndex.get(i);
    if (exp && exp.length > 0) {
      messageMap.set(m.id, { stationIds: exp, reason: 'explicit-tag' });
      continue;
    }

    // Before plan_init -> probe phase (pre-plan)
    if (planInitIndex !== -1 && i <= planInitIndex) {
      messageMap.set(m.id, { stationIds: [], reason: 'probe-phase' });
      continue;
    }

    // After plan_init, before the very first tagged check -> opening explanation for first station
    if (firstTaggedIndex !== -1 && i < firstTaggedIndex) {
      if (planInitIndex !== -1 && nextStation[i]) {
        messageMap.set(m.id, { stationIds: [nextStation[i]], reason: 'station-intro' });
      } else {
        messageMap.set(m.id, { stationIds: [], reason: 'probe-phase' });
      }
      continue;
    }

    const prev = prevStation[i];
    const nxt = nextStation[i];

    // Sandwiched inside the SAME station
    if (prev && nxt && prev === nxt) {
      messageMap.set(m.id, { stationIds: [prev], reason: 'within-station' });
      continue;
    }

    // After the last tagged station in the session -> belongs to that active station
    if (prev && !nxt) {
      messageMap.set(m.id, { stationIds: [prev], reason: 'trailing-station' });
      continue;
    }

    // Between station A (prev) and station B (nxt):
    // Assistant explanations after A's toolResult usually introduce B; user turns wrap up A or ask about B.
    if (prev && nxt && prev !== nxt) {
      if (m.role === 'assistant') {
        messageMap.set(m.id, { stationIds: [nxt], reason: 'transition-to-next' });
      } else {
        messageMap.set(m.id, { stationIds: [prev], reason: 'transition-followup' });
      }
      continue;
    }

    messageMap.set(m.id, { stationIds: [], reason: 'unmatched' });
  }

  return {
    orderedStations,
    statuses,
    currentStationId: current,
    visitedStationIds: [...visitedSet],
    messageMap,
  };
}

/**
 * Map all graph propositions touching `chat.id` to plan stations, layering:
 *   1. Manual overrides (highest priority)
 *   2. AI-assisted mappings (saved in store)
 *   3. Deterministic transcript tracing (free, instant, retroactive)
 */
function buildSessionStationMap({ chat, graph, aiMappings = {}, manualOverrides = {} }) {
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

    // Deterministic trace: pick the earliest (birth) station in transcript order
    // so each proposition belongs to at most ONE station.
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
      } else if (hit && hit.reason === 'probe-phase') {
        sawProbe = true;
      }
    }

    const tracedList = tracedStationId ? [tracedStationId] : [];
    const manual = manualOverrides[prop.id];
    const ai = aiMappings[prop.id];

    let assignedStationIds = [];
    let source = 'unmapped';

    if (manual && Array.isArray(manual.stationIds)) {
      const firstValid = manual.stationIds.find((id) => validIds.has(id));
      assignedStationIds = firstValid ? [firstValid] : [];
      source = 'manual';
    } else if (tracedList.length > 0) {
      assignedStationIds = tracedList;
      source = 'traced';
    } else if (Array.isArray(ai) && ai.length > 0) {
      const firstValid = ai.find((id) => validIds.has(id));
      assignedStationIds = firstValid ? [firstValid] : [];
      source = assignedStationIds.length > 0 ? 'ai' : 'unmapped';
    }

    const nodeEntry = {
      id: prop.id,
      name: prop.name,
      statement: prop.statement,
      aliases: Array.isArray(prop.aliases) ? prop.aliases : [],
      source,
      hasOverride: Boolean(manual),
      tracedStationIds: tracedList,
      stationIds: assignedStationIds,
    };

    if (assignedStationIds.length > 0) {
      for (const sid of assignedStationIds) {
        stationNodes.get(sid).push(nodeEntry);
      }
    } else {
      const reason = manual
        ? 'manually-unassigned'
        : sawProbe
          ? 'probe-phase'
          : sawEmptyMessageId
            ? 'legacy-no-message-id'
            : 'unmatched';
      unmapped.push({ ...nodeEntry, reason });
    }
  }

  // Prerequisites map for UI display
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
      summary: s.summary || '',
      order: index + 1,
      status: trace.statuses.get(s.id) || 'upcoming',
      prerequisites: prereqsByStation.get(s.id) || [],
      nodes,
      nodeCount: nodes.length,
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
      visitedStations: stations.filter((s) => s.status === 'visited').length,
      currentStationId: trace.currentStationId,
      totalNodes: totalSessionNodes,
      mappedNodes: mappedUnique,
      unmappedNodes: unmapped.length,
    },
  };
}

module.exports = {
  orderStations,
  traceTranscript,
  buildSessionStationMap,
};
