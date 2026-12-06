/**
 * Opens a host-managed modal dialog (`ctx.ui.openDialog`) allowing the learner
 * to manually assign a proposition to one or more plan stations, or revert to
 * the automatic (traced / AI) mapping.
 */
export function openReassignDialog(ctx, { plan, node, signal, onUpdated }) {
  const selected = new Set(node.stationIds || []);
  let busy = false;
  let dialogHandle = null;

  const content = (container, contentSignal) => {
    container.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'sp-dialog';

    const title = document.createElement('h3');
    title.className = 'sp-dialog-title';
    title.textContent = 'Assign proposition to stations';
    root.appendChild(title);

    const nodeCard = document.createElement('div');
    nodeCard.className = 'sp-dialog-node';
    const nodeName = document.createElement('div');
    nodeName.className = 'sp-dialog-node-name';
    nodeName.textContent = node.name;
    const nodeStmt = document.createElement('div');
    nodeStmt.className = 'sp-dialog-node-stmt';
    nodeStmt.textContent = node.statement;
    nodeCard.appendChild(nodeName);
    nodeCard.appendChild(nodeStmt);
    root.appendChild(nodeCard);

    const list = document.createElement('div');
    list.className = 'sp-dialog-list';

    for (const station of plan.stations) {
      const row = document.createElement('label');
      row.className = 'sp-dialog-option';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = selected.has(station.id);
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(station.id);
        else selected.delete(station.id);
      });

      const info = document.createElement('div');
      info.className = 'sp-dialog-option-info';
      const stTitle = document.createElement('div');
      stTitle.className = 'sp-dialog-option-title';
      stTitle.textContent = `${station.order}. ${station.title}`;
      info.appendChild(stTitle);

      if (station.summary) {
        const stSummary = document.createElement('div');
        stSummary.className = 'sp-dialog-option-summary';
        stSummary.textContent = station.summary;
        info.appendChild(stSummary);
      }

      row.appendChild(cb);
      row.appendChild(info);
      list.appendChild(row);
    }
    root.appendChild(list);

    const errorEl = document.createElement('div');
    errorEl.className = 'sp-error sp-hidden';
    root.appendChild(errorEl);

    const footer = document.createElement('div');
    footer.className = 'sp-dialog-footer';

    const leftActions = document.createElement('div');
    if (node.hasOverride) {
      ctx.ui.mountButton(
        leftActions,
        {
          label: 'Reset to auto',
          variant: 'ghost',
          size: 'sm',
          onClick: async () => {
            if (busy) return;
            busy = true;
            try {
              const updated = await ctx.call('clearNodeOverride', { chatId: plan.chatId, nodeId: node.id });
              dialogHandle?.dispose();
              onUpdated(updated);
            } catch (err) {
              errorEl.textContent = err instanceof Error ? err.message : String(err);
              errorEl.classList.remove('sp-hidden');
              busy = false;
            }
          },
        },
        { signal: contentSignal },
      );
    }
    footer.appendChild(leftActions);

    const rightActions = document.createElement('div');
    rightActions.className = 'sp-dialog-actions';

    ctx.ui.mountButton(
      rightActions,
      {
        label: 'Cancel',
        variant: 'outline',
        size: 'sm',
        onClick: () => dialogHandle?.dispose(),
      },
      { signal: contentSignal },
    );

    ctx.ui.mountButton(
      rightActions,
      {
        label: 'Save assignment',
        variant: 'default',
        size: 'sm',
        onClick: async () => {
          if (busy) return;
          busy = true;
          try {
            const updated = await ctx.call('setNodeStations', {
              chatId: plan.chatId,
              nodeId: node.id,
              stationIds: [...selected],
            });
            dialogHandle?.dispose();
            onUpdated(updated);
          } catch (err) {
            errorEl.textContent = err instanceof Error ? err.message : String(err);
            errorEl.classList.remove('sp-hidden');
            busy = false;
          }
        },
      },
      { signal: contentSignal },
    );

    footer.appendChild(rightActions);
    root.appendChild(footer);
    container.appendChild(root);
  };

  dialogHandle = ctx.ui.openDialog(
    {
      title: `Assign "${node.name}" to stations`,
      content,
    },
    { signal },
  );
}
