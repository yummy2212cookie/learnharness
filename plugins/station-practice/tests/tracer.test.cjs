'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { orderStations, traceTranscript, buildSessionStationMap } = require('../src/tracer.cjs');
const { openStore } = require('../src/store.cjs');

test('orderStations sorts topologically with declaration-order tie-breaker', () => {
  const tree = {
    version: 1,
    nodes: [
      { id: 'advanced', title: 'Advanced' },
      { id: 'basics', title: 'Basics' },
      { id: 'mid', title: 'Mid' },
    ],
    edges: [
      { from: 'basics', to: 'mid' },
      { from: 'mid', to: 'advanced' },
    ],
  };
  const ordered = orderStations(tree);
  assert.deepEqual(
    ordered.map((n) => n.id),
    ['basics', 'mid', 'advanced'],
  );
});

test('traceTranscript and buildSessionStationMap trace existing nodes retroactively', () => {
  const chat = {
    id: 'chat_exam',
    title: 'Distributed Systems Exam Prep',
    updatedAt: '2026-12-06T18:00:00.000Z',
    tree: {
      version: 1,
      nodes: [
        { id: 'clocks', title: 'Logical Clocks', summary: 'Lamport and vector clocks' },
        { id: 'consensus', title: 'Consensus & Raft', summary: 'Leader election and log replication' },
        { id: 'sharding', title: 'Sharding', summary: 'Partitioning strategies' },
      ],
      edges: [
        { from: 'clocks', to: 'consensus' },
        { from: 'consensus', to: 'sharding' },
      ],
    },
    messages: [
      { id: 'm_probe_1', role: 'user', content: 'Help me study distributed systems.' },
      { id: 'm_probe_2', role: 'assistant', content: [{ type: 'text', text: 'Let us check your baseline.' }] },
      {
        id: 'm_plan',
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc_plan', name: 'plan_init', arguments: { mermaid: 'graph TD' } }],
      },
      { id: 'm_plan_res', role: 'toolResult', toolCallId: 'tc_plan', toolName: 'plan_init' },
      { id: 'm_clocks_intro', role: 'assistant', content: [{ type: 'text', text: 'Lamport timestamps...' }] },
      {
        id: 'm_clocks_quiz',
        role: 'assistant',
        content: [
          { type: 'text', text: 'Vector clocks detect concurrency.' },
          { type: 'toolCall', id: 'tc_q1', name: 'quiz', arguments: { nodeId: 'clocks', question: 'Q1' } },
        ],
      },
      { id: 'm_clocks_ans', role: 'toolResult', toolCallId: 'tc_q1', toolName: 'quiz' },
      {
        id: 'm_raft_quiz',
        role: 'assistant',
        content: [
          { type: 'text', text: 'Raft elects one leader per term.' },
          { type: 'toolCall', id: 'tc_q2', name: 'explain', arguments: { nodeId: 'consensus', prompt: 'Explain Raft' } },
        ],
      },
      { id: 'm_raft_ans', role: 'toolResult', toolCallId: 'tc_q2', toolName: 'explain' },
    ],
  };

  const graph = {
    propositions: [
      {
        id: 'n_probe',
        name: 'Distributed system',
        statement: 'Multiple nodes communicate over a network.',
        aliases: [],
        provenance: [{ chatId: 'chat_exam', messageId: 'm_probe_2' }],
      },
      {
        id: 'n_lamport',
        name: 'Lamport clock',
        statement: 'If A happens before B, then C(A) < C(B).',
        aliases: [],
        provenance: [{ chatId: 'chat_exam', messageId: 'm_clocks_intro' }],
      },
      {
        id: 'n_vector',
        name: 'Vector clock',
        statement: 'Vector clocks identify concurrent events.',
        aliases: [],
        provenance: [{ chatId: 'chat_exam', messageId: 'm_clocks_quiz' }],
      },
      {
        id: 'n_raft',
        name: 'Raft term',
        statement: 'At most one leader can be elected in a given Raft term.',
        aliases: [],
        provenance: [{ chatId: 'chat_exam', messageId: 'm_raft_quiz' }],
      },
      {
        id: 'n_legacy',
        name: 'Split brain',
        statement: 'Network partitions can cause two leaders if quorums do not overlap.',
        aliases: [],
        provenance: [{ chatId: 'chat_exam', messageId: '' }],
      },
    ],
  };

  const result = buildSessionStationMap({
    chat,
    graph,
    aiMappings: { n_legacy: ['consensus'] },
    manualOverrides: {},
  });

  assert.equal(result.stats.totalStations, 3);
  assert.equal(result.stats.visitedStations, 1);
  assert.equal(result.stats.currentStationId, 'consensus');
  assert.equal(result.stats.totalNodes, 5);
  assert.equal(result.stats.mappedNodes, 4);
  assert.equal(result.stats.unmappedNodes, 1);

  const clocks = result.stations.find((s) => s.id === 'clocks');
  const consensus = result.stations.find((s) => s.id === 'consensus');
  const sharding = result.stations.find((s) => s.id === 'sharding');

  assert.equal(clocks.status, 'visited');
  assert.deepEqual(
    clocks.nodes.map((n) => n.id),
    ['n_lamport', 'n_vector'],
  );
  assert.equal(consensus.status, 'current');
  assert.deepEqual(
    consensus.nodes.map((n) => n.id),
    ['n_raft', 'n_legacy'],
  );
  assert.equal(consensus.nodes.find((n) => n.id === 'n_legacy').source, 'ai');
  assert.equal(sharding.status, 'upcoming');
  assert.equal(result.unmapped[0].id, 'n_probe');
  assert.equal(result.unmapped[0].reason, 'probe-phase');
});

test('openStore persists manual overrides, AI mappings, and settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-store-'));
  try {
    const store = openStore(dir);
    store.setManualOverride('c1', 'n1', ['s1', 's2']);
    store.saveAiMappings('c1', { n2: ['s2'] });
    store.saveSettings({ autoStartPractice: true });

    const reloaded = openStore(dir);
    const st = reloaded.getSessionState('c1');
    assert.deepEqual(st.manualOverrides.n1.stationIds, ['s1', 's2']);
    assert.deepEqual(st.aiMappings.n2, ['s2']);
    assert.equal(reloaded.getSettings().autoStartPractice, true);

    reloaded.clearManualOverride('c1', 'n1');
    assert.equal(reloaded.getSessionState('c1').manualOverrides.n1, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
