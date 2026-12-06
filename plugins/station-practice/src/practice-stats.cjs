'use strict';

/**
 * Pure scanner for LearnHarness native practice sessions (`kind === "practice"`).
 *
 * Extracts per-proposition practice telemetry from `problem` -> `conclude` pairs
 * and identifies which practice sessions correspond to which stations (for Resume).
 */

const SOLVED_OUTCOMES = new Set(['solved', 'solvedWithHints']);

function extractGraphContextNodeIds(messages) {
  const ids = new Set();
  for (const m of messages || []) {
    if (!m || m.role !== 'custom' || m.customType !== 'graph-context') continue;
    const props = m.details && Array.isArray(m.details.propositions) ? m.details.propositions : [];
    for (const p of props) {
      if (p && typeof p.id === 'string' && p.id) ids.add(p.id);
    }
  }
  return [...ids];
}

function scanPracticeSessions(practiceChats) {
  const nodeStats = Object.create(null); // nodeId -> { attempted, solved, lastPracticedAt }
  const sessions = [];

  for (const chat of practiceChats || []) {
    if (!chat || chat.kind !== 'practice') continue;
    const messages = Array.isArray(chat.messages) ? chat.messages : [];
    const contextIds = extractGraphContextNodeIds(messages);
    const touchedIds = new Set(contextIds);

    let activeTargets = null;
    let attemptedCount = 0;
    let solvedCount = 0;

    for (const m of messages) {
      if (!m || m.role !== 'assistant' || !Array.isArray(m.content)) continue;
      for (const block of m.content) {
        if (!block || block.type !== 'toolCall') continue;

        if (block.name === 'problem' || (block.arguments && Array.isArray(block.arguments.target) && block.name !== 'conclude')) {
          const targets = Array.isArray(block.arguments && block.arguments.target)
            ? block.arguments.target.filter((t) => typeof t === 'string' && t.length > 0)
            : [];
          if (targets.length > 0) {
            activeTargets = targets;
            for (const id of targets) touchedIds.add(id);
          } else if (block.name === 'problem') {
            activeTargets = [];
          }
        } else if (block.name === 'conclude') {
          const outcome = block.arguments && typeof block.arguments.outcome === 'string' ? block.arguments.outcome : '';
          if (outcome && outcome !== 'dismissed') {
            attemptedCount++;
            const isSolved = SOLVED_OUTCOMES.has(outcome);
            if (isSolved) solvedCount++;

            const targets = Array.isArray(activeTargets) && activeTargets.length > 0 ? activeTargets : [];
            const ts = typeof m.timestamp === 'number' ? new Date(m.timestamp).toISOString() : chat.updatedAt;
            for (const nodeId of targets) {
              if (!nodeStats[nodeId]) {
                nodeStats[nodeId] = { attempted: 0, solved: 0, lastPracticedAt: null };
              }
              nodeStats[nodeId].attempted++;
              if (isSolved) nodeStats[nodeId].solved++;
              if (!nodeStats[nodeId].lastPracticedAt || (ts && ts > nodeStats[nodeId].lastPracticedAt)) {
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
      solvedCount,
    });
  }

  sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return { nodeStats, sessions };
}

/**
 * Enrich a `buildSessionStationMap` output with per-node and per-station practice telemetry.
 *
 * Practice status rules:
 *   - upcoming: not yet taught in the teaching session (status === 'upcoming' && 0 nodes)
 *   - completed: 100% of station nodes have been solved at least N >= 1 times (`completedPasses = min(solved)`)
 *   - in_progress: some nodes solved/attempted OR a practice session has been started for this station,
 *                  but not all nodes have completed the first pass
 *   - ready: taught in the teaching session, 0 practice so far
 */
function enrichPlanWithPracticeStats(plan, practiceData, stationLaunches = {}, existingChatIds = null) {
  const nodeStats = (practiceData && practiceData.nodeStats) || {};
  const practiceSessions = (practiceData && practiceData.sessions) || [];

  function decorateNode(node) {
    const st = nodeStats[node.id] || { attempted: 0, solved: 0, lastPracticedAt: null };
    return {
      ...node,
      practice: {
        attempted: st.attempted,
        solved: st.solved,
        lastPracticedAt: st.lastPracticedAt,
      },
    };
  }

  function findLatestPracticeChatId(stationId, stationNodeIds) {
    const recorded = stationLaunches[stationId];
    if (recorded && typeof recorded.practiceChatId === 'string') {
      if (!existingChatIds || existingChatIds.has(recorded.practiceChatId)) {
        return recorded.practiceChatId;
      }
    }
    if (stationNodeIds.length === 0) return null;
    const nodeSet = new Set(stationNodeIds);
    // Fallback: match any existing practice session whose propositions are a non-empty subset of this station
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

    const completedPasses =
      nodes.length > 0 ? Math.min(...nodes.map((n) => n.practice.solved)) : 0;
    const nodesSolvedInCurrentPass =
      nodes.length > 0 ? nodes.filter((n) => n.practice.solved > completedPasses).length : 0;
    const totalAttempts = nodes.reduce((sum, n) => sum + n.practice.attempted, 0);

    let practiceStatus;
    if (station.status === 'upcoming' && nodes.length === 0) {
      practiceStatus = 'upcoming';
    } else if (nodes.length > 0 && completedPasses >= 1) {
      practiceStatus = 'completed';
    } else if (nodesSolvedInCurrentPass > 0 || totalAttempts > 0 || Boolean(lastPracticeChatId)) {
      practiceStatus = 'in_progress';
    } else if (nodes.length === 0) {
      practiceStatus = 'upcoming';
    } else {
      practiceStatus = 'ready';
    }

    return {
      ...station,
      teachingStatus: station.status,
      nodes,
      practiceStatus,
      completedPasses,
      nodesSolvedInCurrentPass,
      totalAttempts,
      lastPracticeChatId,
    };
  });

  const unmapped = plan.unmapped.map(decorateNode);

  return {
    ...plan,
    stations,
    unmapped,
    stats: {
      ...plan.stats,
      practicedStations: stations.filter((s) => s.practiceStatus === 'completed').length,
      inProgressStations: stations.filter((s) => s.practiceStatus === 'in_progress').length,
      readyStations: stations.filter((s) => s.practiceStatus === 'ready').length,
    },
  };
}

module.exports = {
  scanPracticeSessions,
  enrichPlanWithPracticeStats,
};
