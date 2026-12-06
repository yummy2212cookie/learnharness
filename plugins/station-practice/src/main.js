import {
  EDIT_ICON_SVG,
  MAX_PRACTICE_PROPOSITIONS,
  PLAY_ICON_SVG,
  SPARKLES_ICON_SVG,
  STATION_ICON_SVG,
  formatOpeningPrompt,
  launchPracticeSession,
} from './practice-launcher.js';
import { openReassignDialog } from './reassign-dialog.js';

const STATUS_META = {
  visited: { label: 'Completed', color: '#16a34a' },
  current: { label: 'Current', color: '#2563eb' },
  upcoming: { label: 'Upcoming', color: '#64748b' },
};

const SOURCE_META = {
  traced: { label: 'Traced', color: '#0d9488' },
  ai: { label: 'AI', color: '#7c3aed' },
  manual: { label: 'Manual', color: '#d97706' },
  unmapped: { label: 'Unmapped', color: '#64748b' },
};

export function activate(ctx) {
  let pendingSessionId = null;

  ctx.registerView({
    id: 'station-practice',
    name: 'Station Practice',
    mount(container, signal) {
      const state = {
        sessions: [],
        selectedChatId: pendingSessionId,
        plan: null,
        settings: { autoStartPractice: false, openingPromptTemplate: '' },
        expandedStations: new Set(),
        selectedNodeIds: new Set(),
        filterStatus: 'all', // 'all' | 'visited' | 'current' | 'upcoming'
        loading: true,
        classifying: false,
        launching: false,
        error: null,
        notice: null,
      };
      pendingSessionId = null;

      let treeHandle = null;
      let disposed = false;

      container.innerHTML = '';
      const root = document.createElement('div');
      root.className = 'sp-v1-shell';
      container.appendChild(root);

      const sidebar = document.createElement('aside');
      sidebar.className = 'sp-v1-sidebar';
      const main = document.createElement('section');
      main.className = 'sp-v1-main';
      root.appendChild(sidebar);
      root.appendChild(main);

      function getAllPlanNodes(plan) {
        const map = new Map();
        if (!plan) return map;
        for (const st of plan.stations) {
          for (const n of st.nodes) map.set(n.id, n);
        }
        for (const n of plan.unmapped) map.set(n.id, n);
        return map;
      }

      async function loadSessions(preserveSelection = true) {
        state.loading = true;
        state.error = null;
        render();
        try {
          const data = await ctx.call('getSessions');
          if (disposed || signal.aborted) return;
          state.sessions = data.sessions || [];
          state.settings = data.settings || state.settings;
          if (!preserveSelection || !state.selectedChatId || !state.sessions.some((s) => s.id === state.selectedChatId)) {
            state.selectedChatId = state.sessions[0]?.id ?? null;
          }
          if (state.selectedChatId) {
            await loadPlan(state.selectedChatId);
          } else {
            state.plan = null;
            state.loading = false;
            render();
          }
        } catch (err) {
          if (disposed || signal.aborted) return;
          state.error = err instanceof Error ? err.message : String(err);
          state.loading = false;
          render();
        }
      }

      async function loadPlan(chatId) {
        state.loading = true;
        state.error = null;
        state.notice = null;
        render();
        try {
          const plan = await ctx.call('getSessionPlan', { chatId });
          if (disposed || signal.aborted) return;
          state.plan = plan;
          state.settings = plan.settings || state.settings;
          state.selectedNodeIds.clear();
          state.expandedStations = new Set(
            plan.stations.filter((s) => s.status === 'visited' || s.status === 'current').slice(0, 2).map((s) => s.id),
          );
          if (plan.unmapped.length > 0) state.expandedStations.add('__unmapped__');
          state.loading = false;
          render();
        } catch (err) {
          if (disposed || signal.aborted) return;
          state.error = err instanceof Error ? err.message : String(err);
          state.loading = false;
          render();
        }
      }

      async function runPractice(title, nodes) {
        if (state.launching) return;
        state.launching = true;
        state.error = null;
        render();
        try {
          const prompt = formatOpeningPrompt(state.settings.openingPromptTemplate, title);
          await launchPracticeSession(ctx, {
            title: `Practice: ${title}`,
            propositions: nodes,
            autoStart: Boolean(state.settings.autoStartPractice),
            openingPrompt: prompt,
          });
        } catch (err) {
          state.error = err instanceof Error ? err.message : String(err);
        } finally {
          if (!disposed && !signal.aborted) {
            state.launching = false;
            render();
          }
        }
      }

      async function runAiClassify() {
        if (!state.plan || state.classifying) return;
        state.classifying = true;
        state.error = null;
        state.notice = null;
        render();
        try {
          const res = await ctx.call('classifyUnmapped', { chatId: state.plan.chatId });
          if (disposed || signal.aborted) return;
          state.plan = res.plan;
          state.notice =
            res.classifiedCount > 0
              ? `AI mapped ${res.classifiedCount} previously unmapped proposition${res.classifiedCount === 1 ? '' : 's'} to stations.`
              : 'No unmapped propositions could be matched to a station.';
          await refreshSessionCounts();
        } catch (err) {
          if (!disposed && !signal.aborted) {
            state.error = err instanceof Error ? err.message : String(err);
          }
        } finally {
          if (!disposed && !signal.aborted) {
            state.classifying = false;
            render();
          }
        }
      }

      async function refreshSessionCounts() {
        try {
          const data = await ctx.call('getSessions');
          if (!disposed && !signal.aborted) {
            state.sessions = data.sessions || [];
          }
        } catch {
          // ignore secondary refresh errors
        }
      }

      function renderSidebar() {
        sidebar.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'sp-v1-sidebar-header';
        const hTitle = document.createElement('div');
        hTitle.className = 'sp-v1-sidebar-title';
        hTitle.textContent = 'Teaching Plans';
        const hSub = document.createElement('div');
        hSub.className = 'sp-v1-sidebar-sub';
        hSub.textContent = `${state.sessions.length} session${state.sessions.length === 1 ? '' : 's'} with plans`;
        header.appendChild(hTitle);
        header.appendChild(hSub);
        sidebar.appendChild(header);

        const list = document.createElement('div');
        list.className = 'sp-v1-session-list';

        if (state.sessions.length === 0 && !state.loading) {
          const empty = document.createElement('div');
          empty.className = 'sp-empty-muted';
          empty.textContent = 'No teaching sessions with a learning plan yet.';
          list.appendChild(empty);
        }

        for (const sess of state.sessions) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `sp-v1-session-item${sess.id === state.selectedChatId ? ' is-active' : ''}`;
          btn.addEventListener('click', () => {
            if (sess.id === state.selectedChatId) return;
            state.selectedChatId = sess.id;
            loadPlan(sess.id);
          });

          const titleEl = document.createElement('div');
          titleEl.className = 'sp-v1-session-title';
          titleEl.textContent = sess.title;
          btn.appendChild(titleEl);

          const meta = document.createElement('div');
          meta.className = 'sp-v1-session-meta';
          meta.textContent = `${sess.stats.visitedStations}/${sess.stats.totalStations} completed · ${sess.stats.mappedNodes}/${sess.stats.totalNodes} nodes mapped`;
          btn.appendChild(meta);

          if (sess.stats.unmappedNodes > 0) {
            const unmappedTag = document.createElement('div');
            unmappedTag.className = 'sp-v1-session-unmapped';
            unmappedTag.textContent = `${sess.stats.unmappedNodes} unmapped`;
            btn.appendChild(unmappedTag);
          }

          list.appendChild(btn);
        }

        sidebar.appendChild(list);
      }

      function buildTreeRows(plan) {
        const rows = [];
        const visibleStations =
          state.filterStatus === 'all'
            ? plan.stations
            : plan.stations.filter((s) => s.status === state.filterStatus);

        for (const station of visibleStations) {
          const nodeIds = station.nodes.map((n) => n.id);
          const selectedCount = nodeIds.filter((id) => state.selectedNodeIds.has(id)).length;
          const allSelected = nodeIds.length > 0 && selectedCount === nodeIds.length;
          const someSelected = selectedCount > 0 && selectedCount < nodeIds.length;
          const expanded = state.expandedStations.has(station.id);

          const children = expanded
            ? station.nodes.map((node) => ({
                key: `node:${station.id}:${node.id}`,
                selection: {
                  label: `Select ${node.name}`,
                  checked: state.selectedNodeIds.has(node.id),
                  onChange: (checked) => {
                    if (checked) state.selectedNodeIds.add(node.id);
                    else state.selectedNodeIds.delete(node.id);
                    renderMain();
                  },
                },
                content: (el) => {
                  const wrap = document.createElement('div');
                  wrap.className = 'sp-node-row';
                  const name = document.createElement('div');
                  name.className = 'sp-node-name';
                  name.textContent = node.name;
                  const stmt = document.createElement('div');
                  stmt.className = 'sp-node-stmt';
                  stmt.textContent = node.statement;
                  wrap.appendChild(name);
                  wrap.appendChild(stmt);
                  el.appendChild(wrap);
                },
                cells: {
                  status: (el, cellSignal) => {
                    const meta = SOURCE_META[node.source] || SOURCE_META.traced;
                    ctx.ui.mountBadge(el, { text: meta.label, color: meta.color }, { signal: cellSignal });
                  },
                  actions: (el, cellSignal) => {
                    ctx.ui.mountButton(
                      el,
                      {
                        label: 'Reassign',
                        icon: EDIT_ICON_SVG,
                        variant: 'ghost',
                        size: 'xs',
                        onClick: () =>
                          openReassignDialog(ctx, {
                            plan,
                            node,
                            signal,
                            onUpdated: (updated) => {
                              state.plan = updated;
                              refreshSessionCounts().then(() => render());
                            },
                          }),
                      },
                      { signal: cellSignal },
                    );
                  },
                },
              }))
            : [];

          rows.push({
            key: `station:${station.id}`,
            disclosure:
              station.nodes.length > 0
                ? {
                    label: `Toggle ${station.title}`,
                    expanded,
                    onChange: (next) => {
                      if (next) state.expandedStations.add(station.id);
                      else state.expandedStations.delete(station.id);
                      renderMain();
                    },
                  }
                : undefined,
            selection: {
              label: `Select all nodes in ${station.title}`,
              checked: allSelected,
              indeterminate: someSelected,
              disabled: station.nodes.length === 0,
              onChange: (checked) => {
                for (const id of nodeIds) {
                  if (checked) state.selectedNodeIds.add(id);
                  else state.selectedNodeIds.delete(id);
                }
                renderMain();
              },
            },
            content: (el) => {
              const wrap = document.createElement('div');
              wrap.className = 'sp-station-row';
              const top = document.createElement('div');
              top.className = 'sp-station-title';
              top.textContent = `${station.order}. ${station.title}`;
              const count = document.createElement('span');
              count.className = 'sp-station-count';
              count.textContent = `${station.nodeCount} node${station.nodeCount === 1 ? '' : 's'}`;
              top.appendChild(count);
              wrap.appendChild(top);
              if (station.summary) {
                const sub = document.createElement('div');
                sub.className = 'sp-station-summary';
                sub.textContent = station.summary;
                wrap.appendChild(sub);
              }
              el.appendChild(wrap);
            },
            cells: {
              status: (el, cellSignal) => {
                const meta = STATUS_META[station.status] || STATUS_META.upcoming;
                ctx.ui.mountBadge(el, { text: meta.label, color: meta.color }, { signal: cellSignal });
              },
              actions: (el, cellSignal) => {
                ctx.ui.mountButton(
                  el,
                  {
                    label: 'Practice',
                    icon: PLAY_ICON_SVG,
                    variant: station.status === 'visited' ? 'default' : 'outline',
                    size: 'xs',
                    disabled: station.nodes.length === 0 || state.launching,
                    onClick: () => runPractice(station.title, station.nodes),
                  },
                  { signal: cellSignal },
                );
              },
            },
            children,
          });
        }

        if (plan.unmapped.length > 0) {
          const expanded = state.expandedStations.has('__unmapped__');
          rows.push({
            key: 'station:__unmapped__',
            disclosure: {
              label: 'Toggle unmapped propositions',
              expanded,
              onChange: (next) => {
                if (next) state.expandedStations.add('__unmapped__');
                else state.expandedStations.delete('__unmapped__');
                renderMain();
              },
            },
            content: (el) => {
              const wrap = document.createElement('div');
              wrap.className = 'sp-station-row';
              const top = document.createElement('div');
              top.className = 'sp-station-title';
              top.textContent = 'Unmapped / Pre-plan nodes';
              const count = document.createElement('span');
              count.className = 'sp-station-count';
              count.textContent = `${plan.unmapped.length} node${plan.unmapped.length === 1 ? '' : 's'}`;
              top.appendChild(count);
              wrap.appendChild(top);
              const sub = document.createElement('div');
              sub.className = 'sp-station-summary';
              sub.textContent = 'Legacy nodes without messageId or extracted during probe phase — map with AI or assign manually.';
              wrap.appendChild(sub);
              el.appendChild(wrap);
            },
            cells: {
              status: (el, cellSignal) => {
                ctx.ui.mountBadge(el, { text: 'Needs mapping', color: '#d97706' }, { signal: cellSignal });
              },
              actions: (el, cellSignal) => {
                ctx.ui.mountButton(
                  el,
                  {
                    label: state.classifying ? 'Mapping…' : 'AI Map',
                    icon: SPARKLES_ICON_SVG,
                    variant: 'secondary',
                    size: 'xs',
                    disabled: state.classifying,
                    onClick: () => runAiClassify(),
                  },
                  { signal: cellSignal },
                );
              },
            },
            children: expanded
              ? plan.unmapped.map((node) => ({
                  key: `unmapped:${node.id}`,
                  selection: {
                    label: `Select ${node.name}`,
                    checked: state.selectedNodeIds.has(node.id),
                    onChange: (checked) => {
                      if (checked) state.selectedNodeIds.add(node.id);
                      else state.selectedNodeIds.delete(node.id);
                      renderMain();
                    },
                  },
                  content: (el) => {
                    const wrap = document.createElement('div');
                    wrap.className = 'sp-node-row';
                    const name = document.createElement('div');
                    name.className = 'sp-node-name';
                    name.textContent = node.name;
                    const stmt = document.createElement('div');
                    stmt.className = 'sp-node-stmt';
                    stmt.textContent = node.statement;
                    wrap.appendChild(name);
                    wrap.appendChild(stmt);
                    el.appendChild(wrap);
                  },
                  cells: {
                    status: (el, cellSignal) => {
                      const label =
                        node.reason === 'probe-phase'
                          ? 'Probe'
                          : node.reason === 'legacy-no-message-id'
                            ? 'Legacy'
                            : 'Unmapped';
                      ctx.ui.mountBadge(el, { text: label, color: '#64748b' }, { signal: cellSignal });
                    },
                    actions: (el, cellSignal) => {
                      ctx.ui.mountButton(
                        el,
                        {
                          label: 'Assign',
                          icon: EDIT_ICON_SVG,
                          variant: 'outline',
                          size: 'xs',
                          onClick: () =>
                            openReassignDialog(ctx, {
                              plan,
                              node,
                              signal,
                              onUpdated: (updated) => {
                                state.plan = updated;
                                refreshSessionCounts().then(() => render());
                              },
                            }),
                        },
                        { signal: cellSignal },
                      );
                    },
                  },
                }))
              : [],
          });
        }

        return rows;
      }

      function renderMain() {
        treeHandle?.dispose();
        treeHandle = null;
        main.innerHTML = '';

        if (state.loading) {
          const loading = document.createElement('div');
          loading.className = 'sp-empty-state';
          loading.textContent = 'Tracing plan stations and graph propositions…';
          main.appendChild(loading);
          return;
        }

        if (!state.plan) {
          const empty = document.createElement('div');
          empty.className = 'sp-empty-state';
          empty.textContent = 'Select a teaching session with a learning plan to inspect its stations and start isolated practice.';
          main.appendChild(empty);
          return;
        }

        const plan = state.plan;

        const topBar = document.createElement('div');
        topBar.className = 'sp-v1-header';

        const titleCol = document.createElement('div');
        const h1 = document.createElement('h2');
        h1.className = 'sp-v1-title';
        h1.textContent = plan.title;
        const subtitle = document.createElement('div');
        subtitle.className = 'sp-v1-subtitle';
        subtitle.textContent = `${plan.stats.visitedStations} of ${plan.stats.totalStations} stations completed · ${plan.stats.mappedNodes} of ${plan.stats.totalNodes} propositions traced`;
        titleCol.appendChild(h1);
        titleCol.appendChild(subtitle);
        topBar.appendChild(titleCol);

        const actionsCol = document.createElement('div');
        actionsCol.className = 'sp-v1-header-actions';

        // Quick-start toggle
        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'sp-toggle';
        const toggleCb = document.createElement('input');
        toggleCb.type = 'checkbox';
        toggleCb.checked = Boolean(state.settings.autoStartPractice);
        toggleCb.addEventListener('change', async () => {
          state.settings.autoStartPractice = toggleCb.checked;
          try {
            await ctx.call('saveSettings', { autoStartPractice: toggleCb.checked });
          } catch {
            // ignore
          }
        });
        const toggleText = document.createElement('span');
        toggleText.textContent = 'Auto-send opener';
        toggleLabel.appendChild(toggleCb);
        toggleLabel.appendChild(toggleText);
        actionsCol.appendChild(toggleLabel);

        if (plan.unmapped.length > 0) {
          ctx.ui.mountButton(
            actionsCol,
            {
              label: state.classifying ? 'Mapping…' : `AI Map (${plan.unmapped.length})`,
              icon: SPARKLES_ICON_SVG,
              variant: 'secondary',
              size: 'sm',
              disabled: state.classifying,
              onClick: () => runAiClassify(),
            },
            { signal },
          );
        }

        const selectedNodes = [...state.selectedNodeIds]
          .map((id) => getAllPlanNodes(plan).get(id))
          .filter(Boolean);

        ctx.ui.mountButton(
          actionsCol,
          {
            label:
              selectedNodes.length > 0
                ? `Practice Selected (${Math.min(selectedNodes.length, MAX_PRACTICE_PROPOSITIONS)})`
                : 'Practice Selected',
            icon: PLAY_ICON_SVG,
            variant: 'default',
            size: 'sm',
            disabled: selectedNodes.length === 0 || state.launching,
            onClick: () => runPractice(`${plan.title} — Custom Selection`, selectedNodes),
          },
          { signal },
        );

        topBar.appendChild(actionsCol);
        main.appendChild(topBar);

        if (state.error) {
          const err = document.createElement('div');
          err.className = 'sp-banner sp-banner-error';
          err.textContent = state.error;
          main.appendChild(err);
        }

        if (state.notice) {
          const note = document.createElement('div');
          note.className = 'sp-banner sp-banner-info';
          note.textContent = state.notice;
          main.appendChild(note);
        }

        if (selectedNodes.length > MAX_PRACTICE_PROPOSITIONS) {
          const warn = document.createElement('div');
          warn.className = 'sp-banner sp-banner-warn';
          warn.textContent = `LearnHarness supports up to ${MAX_PRACTICE_PROPOSITIONS} propositions per practice session (${selectedNodes.length} selected; first ${MAX_PRACTICE_PROPOSITIONS} will be included).`;
          main.appendChild(warn);
        }

        // Filter bar
        const filterRow = document.createElement('div');
        filterRow.className = 'sp-filter-row';
        for (const opt of [
          { id: 'all', label: `All (${plan.stations.length})` },
          { id: 'visited', label: `Completed (${plan.stats.visitedStations})` },
          { id: 'current', label: 'Current' },
          { id: 'upcoming', label: 'Upcoming' },
        ]) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `sp-chip${state.filterStatus === opt.id ? ' is-active' : ''}`;
          chip.textContent = opt.label;
          chip.addEventListener('click', () => {
            state.filterStatus = opt.id;
            renderMain();
          });
          filterRow.appendChild(chip);
        }
        main.appendChild(filterRow);

        const treeContainer = document.createElement('div');
        treeContainer.className = 'sp-v1-tree-wrap';
        main.appendChild(treeContainer);

        treeHandle = ctx.ui.mountTree(
          treeContainer,
          {
            label: `${plan.title} plan stations`,
            header: 'Station / Proposition',
            columns: [
              { key: 'status', header: 'Status', width: 120, align: 'left' },
              { key: 'actions', header: '', width: 115, align: 'right' },
            ],
            rows: buildTreeRows(plan),
          },
          { signal },
        );
      }

      function render() {
        renderSidebar();
        renderMain();
      }

      const unsubNotif = ctx.onNotification((event) => {
        if (event.topic === 'data-changed' || event.topic === 'mappings-updated') {
          loadSessions(true);
        }
      });

      loadSessions(true);

      return () => {
        disposed = true;
        unsubNotif();
        treeHandle?.dispose();
      };
    },
  });

  ctx.registerAction({
    id: 'open-station-practice',
    name: 'Station Practice',
    icon: STATION_ICON_SVG,
    run(context) {
      if (context.surface === 'session' && context.sessionId) {
        pendingSessionId = context.sessionId;
      }
      ctx.app.openView('station-practice');
    },
  });

  ctx.placeAction({ id: 'sp-sidebar', actionId: 'open-station-practice', location: 'sidebar' });
  ctx.placeAction({ id: 'sp-graph', actionId: 'open-station-practice', location: 'graph' });
  ctx.placeAction({
    id: 'sp-teach-topbar',
    actionId: 'open-station-practice',
    location: 'top-bar',
    sessions: ['teaching'],
  });
}
