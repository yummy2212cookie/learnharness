'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { orderStations, buildSessionStationMap } = require('../src/tracer.cjs');
const { scanPracticeSessions, enrichPlanWithPracticeStats } = require('../src/practice-stats.cjs');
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

test('traceTranscript, buildSessionStationMap, and enrichPlanWithPracticeStats compute node & station progress', () => {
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
      { id: 'm_plan', role: 'assistant', content: [{ type: 'toolCall', id: 'tc_plan', name: 'plan_init', arguments: { mermaid: 'graph TD' } }] },
      { id: 'm_plan_res', role: 'toolResult', toolCallId: 'tc_plan', toolName: 'plan_init' },
      {
        id: 'm_clocks_quiz',
        role: 'assistant',
        content: [
          { type: 'text', text: 'Lamport and vector clocks.' },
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
    ],
  };

  const graph = {
    propositions: [
      { id: 'n_lamport', name: 'Lamport clock', statement: 'C(A) < C(B).', aliases: [], provenance: [{ chatId: 'chat_exam', messageId: 'm_clocks_quiz' }] },
      { id: 'n_vector', name: 'Vector clock', statement: 'Detects concurrency.', aliases: [], provenance: [{ chatId: 'chat_exam', messageId: 'm_clocks_ans' }] },
      { id: 'n_raft_1', name: 'Raft term', statement: 'One leader per term.', aliases: [], provenance: [{ chatId: 'chat_exam', messageId: 'm_raft_quiz' }] },
      { id: 'n_raft_2', name: 'Raft log', statement: 'Log matching.', aliases: [], provenance: [{ chatId: 'chat_exam', messageId: 'm_raft_quiz' }] },
    ],
  };

  const practiceChats = [
    {
      id: 'prac_clocks_1',
      title: 'Practice: Logical Clocks',
      kind: 'practice',
      updatedAt: '2026-12-06T19:00:00.000Z',
      messages: [
        { role: 'custom', customType: 'graph-context', details: { propositions: [{ id: 'n_lamport' }, { id: 'n_vector' }] } },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'p1', name: 'problem', arguments: { target: ['n_lamport', 'n_vector'] } }] },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'conclude', arguments: { outcome: 'solved' } }] },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'p2', name: 'problem', arguments: { target: ['n_lamport', 'n_vector'] } }] },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'conclude', arguments: { outcome: 'solvedWithHints' } }] },
      ],
    },
    {
      id: 'prac_raft_1',
      title: 'Practice: Consensus & Raft',
      kind: 'practice',
      updatedAt: '2026-12-06T19:30:00.000Z',
      messages: [
        { role: 'custom', customType: 'graph-context', details: { propositions: [{ id: 'n_raft_1' }, { id: 'n_raft_2' }] } },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'p3', name: 'problem', arguments: { target: ['n_raft_1'] } }] },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'c3', name: 'conclude', arguments: { outcome: 'solved' } }] },
      ],
    },
  ];

  const basePlan = buildSessionStationMap({ chat, graph });
  const practiceData = scanPracticeSessions(practiceChats);
  const enriched = enrichPlanWithPracticeStats(basePlan, practiceData, {});

  const clocks = enriched.stations.find((s) => s.id === 'clocks');
  const consensus = enriched.stations.find((s) => s.id === 'consensus');
  const sharding = enriched.stations.find((s) => s.id === 'sharding');

  assert.equal(clocks.practiceStatus, 'completed');
  assert.equal(clocks.completedPasses, 2);
  assert.equal(clocks.nodes[0].practice.solved, 2);

  assert.equal(consensus.practiceStatus, 'in_progress');
  assert.equal(consensus.nodesSolvedInCurrentPass, 1);
  assert.equal(consensus.lastPracticeChatId, 'prac_raft_1');

  assert.equal(sharding.practiceStatus, 'upcoming');
});

test('openStore persists settings, autoAiMap, and stationLaunches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-store-v4-'));
  try {
    const store = openStore(dir);
    assert.equal(store.getSettings().autoAiMap, true);
    store.saveSettings({ autoAiMap: false, autoStartPractice: true, openingPromptTemplate: 'Quiz me on {station}' });
    store.recordStationLaunch('c1', 's1', 'prac_99');

    const reloaded = openStore(dir);
    assert.equal(reloaded.getSettings().autoAiMap, false);
    assert.equal(reloaded.getSettings().autoStartPractice, true);
    assert.equal(reloaded.getSettings().openingPromptTemplate, 'Quiz me on {station}');
    assert.equal(reloaded.getSessionState('c1').stationLaunches.s1.practiceChatId, 'prac_99');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncPlanSignature reconciles split and newly added stations cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-plan-sync-'));
  try {
    const store = openStore(dir);
    // Initial plan v1: clocks, consensus
    store.saveAiMappings('c1', { n_old: ['consensus'], n_keep: ['clocks'] }, ['n_old', 'n_keep'], 'v1:clocks,consensus');
    store.setManualOverride('c1', 'n_manual_split', ['consensus']);
    store.setManualOverride('c1', 'n_manual_keep', ['clocks']);
    store.recordStationLaunch('c1', 'consensus', 'prac_old_consensus');
    store.recordStationLaunch('c1', 'clocks', 'prac_clocks');

    // Teacher splits `consensus` into `raft-election` + `raft-log` and adds `sharding` (v2)
    const synced = store.syncPlanSignature(
      'c1',
      'v2:clocks,raft-election,raft-log,sharding',
      ['clocks', 'raft-election', 'raft-log', 'sharding'],
    );

    // Unchanged station mappings/launches survive
    assert.deepEqual(synced.aiMappings.n_keep, ['clocks']);
    assert.deepEqual(synced.manualOverrides.n_manual_keep.stationIds, ['clocks']);
    assert.equal(synced.stationLaunches.clocks.practiceChatId, 'prac_clocks');

    // Split/removed station references are pruned and aiAttempted is cleared so AI re-maps orphaned nodes
    assert.equal(synced.aiMappings.n_old, undefined);
    assert.equal(synced.manualOverrides.n_manual_split, undefined);
    assert.equal(synced.stationLaunches.consensus, undefined);
    assert.deepEqual(synced.aiAttempted, []);
    assert.equal(synced.planSignature, 'v2:clocks,raft-election,raft-log,sharding');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('openStore persists pinned teaching plans and open-ended capstone filtering', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-pin-capstone-'));
  try {
    const store = openStore(dir);
    assert.deepEqual(store.getPinnedSessions(), []);
    assert.equal(store.togglePinSession('chat_a').pinned, true);
    assert.equal(store.togglePinSession('chat_b').pinned, true);
    assert.deepEqual(store.getPinnedSessions(), ['chat_b', 'chat_a']);
    assert.equal(store.togglePinSession('chat_b').pinned, false);
    assert.deepEqual(store.getPinnedSessions(), ['chat_a']);

    store.saveOpenEndedStations('chat_a', ['klausur-beherrschen'], 'v1:s1,s2,klausur-beherrschen');
    assert.deepEqual(store.getSessionState('chat_a').openEndedStationIds, ['klausur-beherrschen']);
    store.setStationRestored('chat_a', 'klausur-beherrschen', true);
    assert.deepEqual(store.getSessionState('chat_a').restoredStationIds, ['klausur-beherrschen']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildSessionStationMap assigns every node to at most ONE station', () => {
  const chat = {
    id: 'c_one',
    title: 'Single Station Test',
    updatedAt: '2026-12-06T23:00:00.000Z',
    tree: {
      version: 1,
      nodes: [
        { id: 's1', title: 'Station 1' },
        { id: 's2', title: 'Station 2' },
      ],
      edges: [{ from: 's1', to: 's2' }],
    },
    messages: [
      { id: 'm1', role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'quiz', arguments: { nodeId: 's1' } }] },
      { id: 'm2', role: 'assistant', content: [{ type: 'toolCall', id: 'tc2', name: 'quiz', arguments: { nodeId: 's2' } }] },
    ],
  };

  const graph = {
    propositions: [
      {
        id: 'n_multi_prov',
        name: 'Shared concept',
        statement: 'Mentioned in both s1 and s2.',
        aliases: [],
        provenance: [
          { chatId: 'c_one', messageId: 'm1' },
          { chatId: 'c_one', messageId: 'm2' },
        ],
      },
      {
        id: 'n_multi_ai',
        name: 'Legacy AI multi',
        statement: 'Previously had 2 AI stations saved.',
        aliases: [],
        provenance: [{ chatId: 'c_one', messageId: '' }],
      },
    ],
  };

  const res = buildSessionStationMap({
    chat,
    graph,
    aiMappings: { n_multi_ai: ['s1', 's2'] },
  });

  const s1 = res.stations.find((s) => s.id === 's1');
  const s2 = res.stations.find((s) => s.id === 's2');
  assert.deepEqual(s1.nodes.map((n) => n.id), ['n_multi_prov', 'n_multi_ai']);
  assert.deepEqual(s2.nodes.map((n) => n.id), []);
});
