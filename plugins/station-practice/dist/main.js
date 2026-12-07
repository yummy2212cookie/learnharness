// src/practice-launcher.js
var MAX_PRACTICE_PROPOSITIONS = 64;
async function launchPracticeSession(ctx, { title, propositions, autoStart = false, openingPrompt = "" }) {
  const unique = [];
  const seen = /* @__PURE__ */ new Set();
  for (const p of propositions || []) {
    if (!p || !p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    unique.push({ id: p.id, name: p.name, statement: p.statement });
    if (unique.length >= MAX_PRACTICE_PROPOSITIONS) break;
  }
  if (unique.length === 0) {
    throw new Error("Select at least one proposition to start a practice session.");
  }
  const res = await fetch("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: title || "Station Practice",
      kind: "practice",
      graphContext: { propositions: unique }
    })
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Failed to create practice session (${res.status})${text ? `: ${text}` : ""}`);
  }
  const created = await res.json();
  if (!created || typeof created.id !== "string") {
    throw new Error("Server returned an invalid session id.");
  }
  if (autoStart) {
    const promptText = (openingPrompt || `Let's practice ${title}. Start with a targeted question.`).trim();
    try {
      sessionStorage.setItem(
        `lh.openingPrompt.${created.id}`,
        JSON.stringify({ text: promptText, attempted: false })
      );
    } catch {
    }
  }
  ctx.app.openSession(created.id);
  return created;
}
function formatOpeningPrompt(template, stationTitle) {
  const base = template || `Let's practice the concepts from "{station}". Start with a targeted problem.`;
  return base.replace(/\{station\}/g, stationTitle);
}
var STATION_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.59 7.41 15.42 16.59"/><circle cx="18" cy="6" r="3"/><path d="M9 6h6"/></svg>';
var PLAY_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
var EDIT_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/></svg>';

// src/reassign-dialog.js
function openReassignDialog(ctx, { plan, node, signal, onUpdated }) {
  let selectedStationId = Array.isArray(node.stationIds) && node.stationIds[0] ? node.stationIds[0] : "";
  let busy = false;
  let dialogHandle = null;
  const content = (container, contentSignal) => {
    container.innerHTML = "";
    const root = document.createElement("div");
    root.className = "sp-dialog";
    const title = document.createElement("h3");
    title.className = "sp-dialog-title";
    title.textContent = "Assign proposition to a station";
    root.appendChild(title);
    const nodeCard = document.createElement("div");
    nodeCard.className = "sp-dialog-node";
    const nodeName = document.createElement("div");
    nodeName.className = "sp-dialog-node-name";
    nodeName.textContent = node.name;
    const nodeStmt = document.createElement("div");
    nodeStmt.className = "sp-dialog-node-stmt";
    nodeStmt.textContent = node.statement;
    nodeCard.appendChild(nodeName);
    nodeCard.appendChild(nodeStmt);
    root.appendChild(nodeCard);
    const list = document.createElement("div");
    list.className = "sp-dialog-list";
    const radioName = `sp-station-pick-${node.id}`;
    for (const station of plan.stations) {
      const row = document.createElement("label");
      row.className = "sp-dialog-option";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = radioName;
      radio.value = station.id;
      radio.checked = selectedStationId === station.id;
      radio.addEventListener("change", () => {
        if (radio.checked) selectedStationId = station.id;
      });
      const info = document.createElement("div");
      info.className = "sp-dialog-option-info";
      const stTitle = document.createElement("div");
      stTitle.className = "sp-dialog-option-title";
      stTitle.textContent = `${station.order}. ${station.title}`;
      info.appendChild(stTitle);
      if (station.summary) {
        const stSummary = document.createElement("div");
        stSummary.className = "sp-dialog-option-summary";
        stSummary.textContent = station.summary;
        info.appendChild(stSummary);
      }
      row.appendChild(radio);
      row.appendChild(info);
      list.appendChild(row);
    }
    root.appendChild(list);
    const errorEl = document.createElement("div");
    errorEl.className = "sp-error sp-hidden";
    root.appendChild(errorEl);
    const footer = document.createElement("div");
    footer.className = "sp-dialog-footer";
    const leftActions = document.createElement("div");
    if (node.hasOverride) {
      ctx.ui.mountButton(
        leftActions,
        {
          label: "Reset to auto",
          variant: "ghost",
          size: "sm",
          onClick: async () => {
            if (busy) return;
            busy = true;
            try {
              const updated = await ctx.call("clearNodeOverride", { chatId: plan.chatId, nodeId: node.id });
              dialogHandle?.dispose();
              onUpdated(updated);
            } catch (err) {
              errorEl.textContent = err instanceof Error ? err.message : String(err);
              errorEl.classList.remove("sp-hidden");
              busy = false;
            }
          }
        },
        { signal: contentSignal }
      );
    }
    footer.appendChild(leftActions);
    const rightActions = document.createElement("div");
    rightActions.className = "sp-dialog-actions";
    ctx.ui.mountButton(
      rightActions,
      {
        label: "Cancel",
        variant: "outline",
        size: "sm",
        onClick: () => dialogHandle?.dispose()
      },
      { signal: contentSignal }
    );
    ctx.ui.mountButton(
      rightActions,
      {
        label: "Save assignment",
        variant: "default",
        size: "sm",
        onClick: async () => {
          if (busy) return;
          busy = true;
          try {
            const updated = await ctx.call("setNodeStations", {
              chatId: plan.chatId,
              nodeId: node.id,
              stationIds: selectedStationId ? [selectedStationId] : []
            });
            dialogHandle?.dispose();
            onUpdated(updated);
          } catch (err) {
            errorEl.textContent = err instanceof Error ? err.message : String(err);
            errorEl.classList.remove("sp-hidden");
            busy = false;
          }
        }
      },
      { signal: contentSignal }
    );
    footer.appendChild(rightActions);
    root.appendChild(footer);
    container.appendChild(root);
  };
  dialogHandle = ctx.ui.openDialog(
    {
      title: `Assign "${node.name}" to stations`,
      content
    },
    { signal }
  );
}

// src/main.js
var CHEVRON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
var RESUME_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';
var PIN_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
var PIN_FILLED_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
function statusBadgeMeta(station) {
  if (station.practiceStatus === "completed") {
    return {
      text: `Completed \xB7 ${station.completedPasses}\xD7`,
      color: "#16a34a"
    };
  }
  if (station.practiceStatus === "in_progress") {
    return {
      text: `In progress \xB7 ${station.nodesSolvedInCurrentPass}/${station.nodeCount}`,
      color: "#2563eb"
    };
  }
  if (station.practiceStatus === "ready") {
    return {
      text: "Ready to practice",
      color: "#0d9488"
    };
  }
  return {
    text: "Upcoming",
    color: "#64748b"
  };
}
function activate(ctx) {
  let pendingSessionId = null;
  ctx.registerSettings((container, signal) => {
    let settings = {
      autoStartPractice: false,
      autoAiMap: true,
      openingPromptTemplate: `Let's practice the concepts from "{station}". Start with a targeted problem.`
    };
    let statusMsg = "";
    let disposed = false;
    container.innerHTML = "";
    const root = document.createElement("div");
    root.className = "sp-settings";
    container.appendChild(root);
    async function load() {
      try {
        const res = await ctx.call("getSettings");
        if (!disposed && !signal.aborted && res) {
          settings = { ...settings, ...res };
          render();
        }
      } catch {
        render();
      }
    }
    async function persist(patch, message) {
      try {
        const updated = await ctx.call("saveSettings", patch);
        if (!disposed && !signal.aborted) {
          settings = { ...settings, ...updated };
          statusMsg = message || "Saved.";
          render();
        }
      } catch (err) {
        if (!disposed && !signal.aborted) {
          statusMsg = err instanceof Error ? err.message : String(err);
          render();
        }
      }
    }
    function render() {
      root.innerHTML = "";
      const row1 = document.createElement("label");
      row1.className = "sp-settings-row";
      const r1Info = document.createElement("div");
      const r1Title = document.createElement("div");
      r1Title.className = "sp-settings-title";
      r1Title.textContent = "Auto-send opening prompt";
      const r1Desc = document.createElement("div");
      r1Desc.className = "sp-settings-desc";
      r1Desc.textContent = "When enabled, clicking Practice automatically sends the opening prompt below so the practice agent poses the first problem immediately.";
      r1Info.appendChild(r1Title);
      r1Info.appendChild(r1Desc);
      const r1Cb = document.createElement("input");
      r1Cb.type = "checkbox";
      r1Cb.checked = Boolean(settings.autoStartPractice);
      r1Cb.addEventListener("change", () => persist({ autoStartPractice: r1Cb.checked }, "Updated opener setting."));
      row1.appendChild(r1Info);
      row1.appendChild(r1Cb);
      root.appendChild(row1);
      const row2 = document.createElement("div");
      row2.className = "sp-settings-block";
      const r2Title = document.createElement("div");
      r2Title.className = "sp-settings-title";
      r2Title.textContent = "Opening prompt template";
      const r2Desc = document.createElement("div");
      r2Desc.className = "sp-settings-desc";
      r2Desc.textContent = "Use {station} as a placeholder for the station title.";
      const r2InputRow = document.createElement("div");
      r2InputRow.className = "sp-settings-input-row";
      const r2Input = document.createElement("input");
      r2Input.type = "text";
      r2Input.className = "sp-settings-input";
      r2Input.value = settings.openingPromptTemplate || "";
      r2InputRow.appendChild(r2Input);
      ctx.ui.mountButton(
        r2InputRow,
        {
          label: "Save",
          variant: "outline",
          size: "sm",
          onClick: () => persist({ openingPromptTemplate: r2Input.value }, "Saved opening prompt.")
        },
        { signal }
      );
      row2.appendChild(r2Title);
      row2.appendChild(r2Desc);
      row2.appendChild(r2InputRow);
      root.appendChild(row2);
      const row3 = document.createElement("label");
      row3.className = "sp-settings-row";
      const r3Info = document.createElement("div");
      const r3Title = document.createElement("div");
      r3Title.className = "sp-settings-title";
      r3Title.textContent = "Automatic background AI mapping";
      const r3Desc = document.createElement("div");
      r3Desc.className = "sp-settings-desc";
      r3Desc.textContent = "Automatically classify legacy or pre-plan nodes that deterministic transcript tracing cannot place, using your configured LearnHarness model.";
      r3Info.appendChild(r3Title);
      r3Info.appendChild(r3Desc);
      const r3Cb = document.createElement("input");
      r3Cb.type = "checkbox";
      r3Cb.checked = Boolean(settings.autoAiMap);
      r3Cb.addEventListener("change", () => persist({ autoAiMap: r3Cb.checked }, "Updated AI mapping setting."));
      row3.appendChild(r3Info);
      row3.appendChild(r3Cb);
      root.appendChild(row3);
      if (statusMsg) {
        const note = document.createElement("div");
        note.className = "sp-settings-status";
        note.textContent = statusMsg;
        root.appendChild(note);
      }
    }
    load();
    return () => {
      disposed = true;
    };
  });
  ctx.registerView({
    id: "station-practice",
    name: "Station Practice",
    mount(container, signal) {
      const state = {
        sessions: [],
        sidebarQuery: "",
        selectedChatId: pendingSessionId,
        plan: null,
        settings: { autoStartPractice: false, autoAiMap: true, openingPromptTemplate: "" },
        expandedStations: /* @__PURE__ */ new Set(),
        selectedNodeIds: /* @__PURE__ */ new Set(),
        loading: true,
        launching: false,
        error: null
      };
      pendingSessionId = null;
      let disposed = false;
      container.innerHTML = "";
      const shell = document.createElement("div");
      shell.className = "sp-v4-shell";
      container.appendChild(shell);
      const sidebar = document.createElement("aside");
      sidebar.className = "sp-v4-sidebar";
      const main = document.createElement("main");
      main.className = "sp-v4-main";
      shell.appendChild(sidebar);
      shell.appendChild(main);
      const sidebarHeader = document.createElement("div");
      sidebarHeader.className = "sp-v4-sidebar-head";
      const sidebarTitle = document.createElement("div");
      sidebarTitle.className = "sp-v4-sidebar-title";
      sidebarTitle.textContent = "Teaching Plans";
      const searchInput = document.createElement("input");
      searchInput.type = "search";
      searchInput.className = "sp-v4-search";
      searchInput.placeholder = "Search plans\u2026";
      searchInput.addEventListener("input", () => {
        state.sidebarQuery = searchInput.value;
        renderSessionList();
      });
      sidebarHeader.appendChild(sidebarTitle);
      sidebarHeader.appendChild(searchInput);
      sidebar.appendChild(sidebarHeader);
      const sessionListEl = document.createElement("div");
      sessionListEl.className = "sp-v4-session-list";
      sidebar.appendChild(sessionListEl);
      function getAllNodes(plan) {
        const map = /* @__PURE__ */ new Map();
        if (!plan) return map;
        for (const s of plan.stations) for (const n of s.nodes) map.set(n.id, n);
        for (const n of plan.unmapped) map.set(n.id, n);
        return map;
      }
      async function loadSessions(preserve = true) {
        state.loading = true;
        state.error = null;
        render();
        try {
          const data = await ctx.call("getSessions");
          if (disposed || signal.aborted) return;
          state.sessions = data.sessions || [];
          state.settings = data.settings || state.settings;
          if (!preserve || !state.selectedChatId || !state.sessions.some((s) => s.id === state.selectedChatId)) {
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
        renderMain();
        try {
          const plan = await ctx.call("getSessionPlan", { chatId });
          if (disposed || signal.aborted) return;
          state.plan = plan;
          state.settings = plan.settings || state.settings;
          state.selectedNodeIds.clear();
          state.expandedStations.clear();
          state.loading = false;
          render();
        } catch (err) {
          if (disposed || signal.aborted) return;
          state.error = err instanceof Error ? err.message : String(err);
          state.loading = false;
          render();
        }
      }
      async function runPractice(title, nodes, stationId = null) {
        if (state.launching) return;
        state.launching = true;
        state.error = null;
        renderMain();
        try {
          const prompt = formatOpeningPrompt(state.settings.openingPromptTemplate, title);
          const created = await launchPracticeSession(ctx, {
            title: `Practice: ${title}`,
            propositions: nodes,
            autoStart: Boolean(state.settings.autoStartPractice),
            openingPrompt: prompt
          });
          if (stationId && state.plan && created && created.id) {
            await ctx.call("recordPracticeLaunch", {
              chatId: state.plan.chatId,
              stationId,
              practiceChatId: created.id
            });
          }
        } catch (err) {
          state.error = err instanceof Error ? err.message : String(err);
        } finally {
          if (!disposed && !signal.aborted) {
            state.launching = false;
            renderMain();
          }
        }
      }
      function applyUpdatedPlanInPlace(updated) {
        const prevScroll = main.scrollTop;
        state.plan = updated;
        const entry = state.sessions.find((s) => s.id === updated.chatId);
        if (entry && updated.stats) {
          entry.stats = updated.stats;
        }
        renderSessionList();
        renderMain();
        main.scrollTop = prevScroll;
      }
      async function silentRefresh() {
        try {
          const data = await ctx.call("getSessions");
          if (disposed || signal.aborted) return;
          state.sessions = data.sessions || [];
          state.settings = data.settings || state.settings;
          renderSessionList();
          if (state.selectedChatId) {
            const updated = await ctx.call("getSessionPlan", { chatId: state.selectedChatId });
            if (disposed || signal.aborted) return;
            applyUpdatedPlanInPlace(updated);
          }
        } catch {
        }
      }
      function applyPinOrder(pinnedIds) {
        const pinSet = new Set(pinnedIds || []);
        for (const s of state.sessions) {
          s.pinned = pinSet.has(s.id);
        }
        state.sessions.sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          if (a.pinned && b.pinned) return pinnedIds.indexOf(a.id) - pinnedIds.indexOf(b.id);
          return a.updatedAt < b.updatedAt ? 1 : -1;
        });
      }
      function renderSessionList() {
        sessionListEl.innerHTML = "";
        const q = state.sidebarQuery.trim().toLowerCase();
        const filtered = q ? state.sessions.filter((s) => s.title.toLowerCase().includes(q)) : state.sessions;
        if (filtered.length === 0 && !state.loading) {
          const empty = document.createElement("div");
          empty.className = "sp-empty-muted";
          empty.textContent = q ? "No matching teaching plans." : "No teaching plans yet.";
          sessionListEl.appendChild(empty);
          return;
        }
        const pinnedItems = filtered.filter((s) => s.pinned);
        const unpinnedItems = filtered.filter((s) => !s.pinned);
        function appendRow(sess) {
          const itemWrap = document.createElement("div");
          itemWrap.className = `sp-v4-session-item${sess.id === state.selectedChatId ? " is-active" : ""}${sess.pinned ? " is-pinned" : ""}`;
          itemWrap.addEventListener("click", () => {
            if (sess.id === state.selectedChatId) return;
            state.selectedChatId = sess.id;
            renderSessionList();
            loadPlan(sess.id);
          });
          const info = document.createElement("div");
          info.className = "sp-v4-session-info";
          const titleEl = document.createElement("div");
          titleEl.className = "sp-v4-session-title";
          titleEl.title = sess.title;
          titleEl.textContent = sess.title;
          info.appendChild(titleEl);
          const meta = document.createElement("div");
          meta.className = "sp-v4-session-meta";
          meta.textContent = `${sess.stats.practicedStations}/${sess.stats.totalStations} practiced \xB7 ${sess.stats.totalNodes} nodes`;
          info.appendChild(meta);
          itemWrap.appendChild(info);
          const pinBtn = document.createElement("button");
          pinBtn.type = "button";
          pinBtn.className = `sp-v4-pin-btn${sess.pinned ? " is-pinned" : ""}`;
          pinBtn.title = sess.pinned ? "Unpin teaching plan" : "Pin teaching plan";
          pinBtn.setAttribute("aria-label", sess.pinned ? `Unpin ${sess.title}` : `Pin ${sess.title}`);
          pinBtn.innerHTML = sess.pinned ? PIN_FILLED_ICON_SVG : PIN_ICON_SVG;
          pinBtn.addEventListener("click", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            try {
              const res = await ctx.call("togglePinSession", { chatId: sess.id });
              if (res && Array.isArray(res.pinnedSessions)) {
                applyPinOrder(res.pinnedSessions);
                renderSessionList();
              }
            } catch {
            }
          });
          itemWrap.appendChild(pinBtn);
          sessionListEl.appendChild(itemWrap);
        }
        if (pinnedItems.length > 0) {
          const pinHead = document.createElement("div");
          pinHead.className = "sp-v4-group-label";
          pinHead.textContent = "Pinned";
          sessionListEl.appendChild(pinHead);
          for (const sess of pinnedItems) appendRow(sess);
        }
        if (unpinnedItems.length > 0) {
          if (pinnedItems.length > 0) {
            const allHead = document.createElement("div");
            allHead.className = "sp-v4-group-label";
            allHead.textContent = "All plans";
            sessionListEl.appendChild(allHead);
          }
          for (const sess of unpinnedItems) appendRow(sess);
        }
      }
      function renderStationCard(station, plan, isLast) {
        const isUpcoming = station.practiceStatus === "upcoming";
        const expanded = state.expandedStations.has(station.id);
        const canExpand = station.nodeCount > 0;
        const rowWrap = document.createElement("div");
        rowWrap.className = `sp-v4-station-row is-${station.practiceStatus}`;
        const rail = document.createElement("div");
        rail.className = "sp-v4-rail";
        const dot = document.createElement("div");
        dot.className = `sp-v4-dot is-${station.practiceStatus}`;
        dot.textContent = station.practiceStatus === "completed" ? "\u2713" : String(station.order);
        rail.appendChild(dot);
        if (!isLast) {
          const line = document.createElement("div");
          line.className = "sp-v4-line";
          rail.appendChild(line);
        }
        rowWrap.appendChild(rail);
        const card = document.createElement("article");
        card.className = `sp-v4-card${isUpcoming ? " is-upcoming" : ""}${expanded ? " is-expanded" : ""}`;
        const header = document.createElement("div");
        header.className = "sp-v4-card-header";
        const left = document.createElement("div");
        left.className = "sp-v4-card-left";
        const arrowBtn = document.createElement("button");
        arrowBtn.type = "button";
        arrowBtn.className = `sp-v4-chevron${expanded ? " is-open" : ""}`;
        arrowBtn.setAttribute("aria-label", expanded ? `Collapse ${station.title}` : `Expand ${station.title}`);
        arrowBtn.setAttribute("aria-expanded", String(expanded));
        arrowBtn.disabled = !canExpand;
        arrowBtn.innerHTML = CHEVRON_SVG;
        arrowBtn.addEventListener("click", () => {
          if (!canExpand) return;
          if (expanded) state.expandedStations.delete(station.id);
          else state.expandedStations.add(station.id);
          renderMain();
        });
        left.appendChild(arrowBtn);
        const titleBtn = document.createElement("button");
        titleBtn.type = "button";
        titleBtn.className = "sp-v4-card-title-btn";
        titleBtn.disabled = !canExpand;
        titleBtn.addEventListener("click", () => {
          if (!canExpand) return;
          if (expanded) state.expandedStations.delete(station.id);
          else state.expandedStations.add(station.id);
          renderMain();
        });
        const titleSpan = document.createElement("span");
        titleSpan.className = "sp-v4-card-title";
        titleSpan.title = station.title;
        titleSpan.textContent = station.title;
        titleBtn.appendChild(titleSpan);
        left.appendChild(titleBtn);
        const badgeHost = document.createElement("span");
        badgeHost.className = "sp-v4-badge-host";
        const badge = statusBadgeMeta(station);
        ctx.ui.mountBadge(badgeHost, { text: badge.text, color: badge.color }, { signal });
        left.appendChild(badgeHost);
        const countSpan = document.createElement("span");
        countSpan.className = "sp-v4-card-count";
        countSpan.textContent = `${station.nodeCount} node${station.nodeCount === 1 ? "" : "s"}`;
        left.appendChild(countSpan);
        header.appendChild(left);
        const right = document.createElement("div");
        right.className = "sp-v4-card-actions";
        if (station.isOpenEndedGoal && station.nodeCount === 0) {
          ctx.ui.mountButton(
            right,
            {
              label: "Hide",
              variant: "ghost",
              size: "sm",
              title: "Hide this open-ended goal station again",
              onClick: async () => {
                try {
                  const updated = await ctx.call("hideOpenEndedStation", {
                    chatId: plan.chatId,
                    stationId: station.id
                  });
                  applyUpdatedPlanInPlace(updated);
                } catch {
                }
              }
            },
            { signal }
          );
        }
        if (station.practiceStatus === "in_progress" && station.lastPracticeChatId) {
          ctx.ui.mountButton(
            right,
            {
              label: "Resume",
              icon: RESUME_ICON_SVG,
              variant: "ghost",
              size: "sm",
              onClick: () => ctx.app.openSession(station.lastPracticeChatId)
            },
            { signal }
          );
        }
        if (!isUpcoming) {
          ctx.ui.mountButton(
            right,
            {
              label: station.practiceStatus === "completed" ? "Practice again" : "Practice",
              icon: PLAY_ICON_SVG,
              variant: station.practiceStatus === "ready" ? "default" : "outline",
              size: "sm",
              disabled: station.nodeCount === 0 || state.launching,
              onClick: () => runPractice(station.title, station.nodes, station.id)
            },
            { signal }
          );
        }
        header.appendChild(right);
        card.appendChild(header);
        if (expanded && canExpand) {
          const body = document.createElement("div");
          body.className = "sp-v4-card-body";
          if (station.summary) {
            const sum = document.createElement("p");
            sum.className = "sp-v4-card-summary";
            sum.textContent = station.summary;
            body.appendChild(sum);
          }
          const list = document.createElement("div");
          list.className = "sp-v4-node-list";
          for (const node of station.nodes) {
            list.appendChild(renderNodeRow(node, plan));
          }
          body.appendChild(list);
          card.appendChild(body);
        }
        rowWrap.appendChild(card);
        return rowWrap;
      }
      function renderNodeRow(node, plan) {
        const row = document.createElement("div");
        row.className = "sp-v4-node-row";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = state.selectedNodeIds.has(node.id);
        cb.addEventListener("change", () => {
          if (cb.checked) state.selectedNodeIds.add(node.id);
          else state.selectedNodeIds.delete(node.id);
          renderMain();
        });
        row.appendChild(cb);
        const info = document.createElement("div");
        info.className = "sp-v4-node-info";
        const name = document.createElement("div");
        name.className = "sp-v4-node-name";
        name.textContent = node.name;
        const stmt = document.createElement("div");
        stmt.className = "sp-v4-node-stmt";
        stmt.textContent = node.statement;
        info.appendChild(name);
        info.appendChild(stmt);
        row.appendChild(info);
        const right = document.createElement("div");
        right.className = "sp-v4-node-right";
        const solved = node.practice ? node.practice.solved : 0;
        const countPill = document.createElement("span");
        countPill.className = `sp-v4-practice-count${solved > 0 ? " is-practiced" : ""}`;
        countPill.title = node.practice && node.practice.attempted > 0 ? `Solved ${solved}\xD7 (${node.practice.attempted} total attempts)` : "Not practiced yet";
        countPill.textContent = `${solved}\xD7`;
        right.appendChild(countPill);
        ctx.ui.mountButton(
          right,
          {
            label: "Reassign",
            icon: EDIT_ICON_SVG,
            iconOnly: true,
            variant: "ghost",
            size: "icon-xs",
            title: "Assign to different station(s)",
            onClick: () => openReassignDialog(ctx, {
              plan,
              node,
              signal,
              onUpdated: (updated) => {
                state.plan = updated;
                render();
              }
            })
          },
          { signal }
        );
        row.appendChild(right);
        return row;
      }
      function renderMain() {
        main.innerHTML = "";
        if (state.loading) {
          const el = document.createElement("div");
          el.className = "sp-empty-state";
          el.textContent = "Loading learning plan\u2026";
          main.appendChild(el);
          return;
        }
        if (!state.plan) {
          const el = document.createElement("div");
          el.className = "sp-empty-state";
          el.textContent = "Select a teaching plan from the sidebar to practice its stations.";
          main.appendChild(el);
          return;
        }
        const plan = state.plan;
        const inner = document.createElement("div");
        inner.className = "sp-v4-inner";
        main.appendChild(inner);
        const top = document.createElement("header");
        top.className = "sp-v4-header";
        const titleWrap = document.createElement("div");
        const h1 = document.createElement("h1");
        h1.className = "sp-v4-title";
        h1.textContent = plan.title;
        const sub = document.createElement("div");
        sub.className = "sp-v4-subtitle";
        sub.textContent = `${plan.stats.practicedStations} of ${plan.stats.totalStations} stations practiced \xB7 ${plan.stats.totalNodes} propositions`;
        titleWrap.appendChild(h1);
        titleWrap.appendChild(sub);
        top.appendChild(titleWrap);
        if (state.selectedNodeIds.size > 0) {
          const allNodes = getAllNodes(plan);
          const selectedNodes = [...state.selectedNodeIds].map((id) => allNodes.get(id)).filter(Boolean);
          const selActions = document.createElement("div");
          selActions.className = "sp-v4-card-actions";
          ctx.ui.mountButton(
            selActions,
            {
              label: "Clear",
              variant: "ghost",
              size: "sm",
              onClick: () => {
                state.selectedNodeIds.clear();
                renderMain();
              }
            },
            { signal }
          );
          ctx.ui.mountButton(
            selActions,
            {
              label: `Practice Selected (${Math.min(selectedNodes.length, MAX_PRACTICE_PROPOSITIONS)})`,
              icon: PLAY_ICON_SVG,
              variant: "default",
              size: "sm",
              disabled: state.launching,
              onClick: () => runPractice(`${plan.title} \u2014 Custom Selection`, selectedNodes)
            },
            { signal }
          );
          top.appendChild(selActions);
        }
        inner.appendChild(top);
        if (state.error) {
          const err = document.createElement("div");
          err.className = "sp-banner sp-banner-error";
          err.textContent = state.error;
          inner.appendChild(err);
        }
        const cards = document.createElement("div");
        cards.className = "sp-v4-cards";
        plan.stations.forEach((station, idx) => {
          cards.appendChild(renderStationCard(station, plan, idx === plan.stations.length - 1));
        });
        if (plan.unmapped.length > 0) {
          const expanded = state.expandedStations.has("__unmapped__");
          const uCard = document.createElement("article");
          uCard.className = `sp-v4-card is-unmapped${expanded ? " is-expanded" : ""}`;
          const uHead = document.createElement("div");
          uHead.className = "sp-v4-card-header";
          const uLeft = document.createElement("div");
          uLeft.className = "sp-v4-card-left";
          const uArrow = document.createElement("button");
          uArrow.type = "button";
          uArrow.className = `sp-v4-chevron${expanded ? " is-open" : ""}`;
          uArrow.innerHTML = CHEVRON_SVG;
          uArrow.addEventListener("click", () => {
            if (expanded) state.expandedStations.delete("__unmapped__");
            else state.expandedStations.add("__unmapped__");
            renderMain();
          });
          uLeft.appendChild(uArrow);
          const uTitleBtn = document.createElement("button");
          uTitleBtn.type = "button";
          uTitleBtn.className = "sp-v4-card-title-btn";
          uTitleBtn.addEventListener("click", () => {
            if (expanded) state.expandedStations.delete("__unmapped__");
            else state.expandedStations.add("__unmapped__");
            renderMain();
          });
          const uTitle = document.createElement("span");
          uTitle.className = "sp-v4-card-title";
          uTitle.textContent = "Unassigned nodes";
          uTitleBtn.appendChild(uTitle);
          uLeft.appendChild(uTitleBtn);
          const uCount = document.createElement("span");
          uCount.className = "sp-v4-card-count";
          uCount.textContent = `${plan.unmapped.length} node${plan.unmapped.length === 1 ? "" : "s"}`;
          uLeft.appendChild(uCount);
          uHead.appendChild(uLeft);
          uCard.appendChild(uHead);
          if (expanded) {
            const uBody = document.createElement("div");
            uBody.className = "sp-v4-card-body";
            const uList = document.createElement("div");
            uList.className = "sp-v4-node-list";
            for (const node of plan.unmapped) {
              uList.appendChild(renderNodeRow(node, plan));
            }
            uBody.appendChild(uList);
            uCard.appendChild(uBody);
          }
          cards.appendChild(uCard);
        }
        inner.appendChild(cards);
        if (Array.isArray(plan.hiddenStations) && plan.hiddenStations.length > 0) {
          const hiddenNote = document.createElement("div");
          hiddenNote.className = "sp-v4-hidden-note";
          const names = plan.hiddenStations.map((s) => `"${s.title}"`).join(", ");
          const text = document.createElement("span");
          text.textContent = `Open-ended goal excluded: ${names}`;
          hiddenNote.appendChild(text);
          for (const hs of plan.hiddenStations) {
            const restoreBtn = document.createElement("button");
            restoreBtn.type = "button";
            restoreBtn.className = "sp-v4-link-btn";
            restoreBtn.textContent = "Show";
            restoreBtn.addEventListener("click", async () => {
              try {
                const updated = await ctx.call("restoreHiddenStation", {
                  chatId: plan.chatId,
                  stationId: hs.id
                });
                applyUpdatedPlanInPlace(updated);
              } catch {
              }
            });
            hiddenNote.appendChild(restoreBtn);
          }
          inner.appendChild(hiddenNote);
        }
      }
      function render() {
        renderSessionList();
        renderMain();
      }
      const unsubNotif = ctx.onNotification((event) => {
        if (event.topic === "pins-updated" && event.data && Array.isArray(event.data.pinnedSessions)) {
          applyPinOrder(event.data.pinnedSessions);
          renderSessionList();
          return;
        }
        if (event.topic === "data-changed" || event.topic === "mappings-updated") {
          silentRefresh();
        }
      });
      loadSessions(true);
      return () => {
        disposed = true;
        unsubNotif();
      };
    }
  });
  ctx.registerAction({
    id: "open-station-practice",
    name: "Station Practice",
    icon: STATION_ICON_SVG,
    run(context) {
      if (context.surface === "session" && context.sessionId) {
        pendingSessionId = context.sessionId;
      }
      ctx.app.openView("station-practice");
    }
  });
  ctx.placeAction({ id: "sp-v4-sidebar", actionId: "open-station-practice", location: "sidebar" });
  ctx.placeAction({ id: "sp-v4-graph", actionId: "open-station-practice", location: "graph" });
  ctx.placeAction({
    id: "sp-v4-teach-topbar",
    actionId: "open-station-practice",
    location: "top-bar",
    sessions: ["teaching"]
  });
}
export {
  activate
};
