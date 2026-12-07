(() => {
  const table = document.getElementById('contractsTable');
  let nextMenuId = 0;
  let openMenu;
  const dayMillis = 86400000;
  const statusText = {
    started: 'Início passou',
    overdue: 'Prazo vencido',
    cancelled: 'Cancelado'
  };

  function dateMillis(date) {
    return /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? Date.parse(date + 'T00:00:00Z') : NaN;
  }

  function closeActions(event) {
    if (openMenu?.isConnected && (event.target === window || !openMenu.contains(event.target))) {
      openMenu.hidePopover();
    }
  }

  function compactActions(cell, order) {
    let summary = cell.querySelector('.contract-list-summary');
    if (summary) return summary;
    const actions = Array.from(cell.querySelectorAll('button'));
    const menu = document.createElement('div');
    menu.id = 'contract-actions-' + ++nextMenuId;
    menu.className = 'contract-action-menu';
    menu.setAttribute('popover', 'auto');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Ações do contrato ' + order);
    menu.append(...actions);

    const trigger = document.createElement('button');
    trigger.className = 'btn contract-action-trigger';
    trigger.type = 'button';
    trigger.textContent = '⋯';
    trigger.title = 'Ações do contrato ' + order;
    trigger.setAttribute('aria-label', trigger.title);
    trigger.setAttribute('popovertarget', menu.id);
    trigger.setAttribute('data-no-translate', '');

    menu.addEventListener('toggle', event => {
      if (event.newState === 'open') {
        const bounds = trigger.getBoundingClientRect();
        const left = Math.max(8, Math.min(bounds.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8));
        const below = bounds.bottom + 4;
        const top = below + menu.offsetHeight <= window.innerHeight - 8
          ? below : Math.max(8, bounds.top - menu.offsetHeight - 4);
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
        openMenu = menu;
      } else if (openMenu === menu) {
        openMenu = null;
      }
    });
    menu.addEventListener('click', event => {
      if (event.target.closest('button:not(:disabled)')) menu.hidePopover();
    }, true);

    summary = document.createElement('div');
    summary.className = 'contract-list-summary';
    summary.setAttribute('data-no-translate', '');
    for (const name of ['age', 'deadline']) {
      const text = document.createElement('small');
      text.className = 'contract-list-' + name;
      summary.append(text);
    }
    cell.replaceChildren(trigger, menu, summary);
    return summary;
  }

  function refreshContractListPresentation() {
    const today = contractIssueDateInCuiaba();
    const todayMillis = dateMillis(today);
    for (const row of table.tBodies[0].rows) {
      if (row.cells.length < 16) continue;
      const [startCell, endCell, actionCell] = Array.from(row.cells).slice(13, 16);
      const order = row.cells[0].textContent.trim();
      const summary = compactActions(actionCell, order);
      const [age, deadline] = summary.children;
      const registered = row.dataset.registeredDate || row.dataset.date;
      const days = Math.max(0, (todayMillis - dateMillis(registered)) / dayMillis);
      age.hidden = !Number.isFinite(days);
      if (!age.hidden) {
        age.textContent = days === 0 ? 'Hoje' : days + (days === 1 ? ' dia' : ' dias');
        age.title = days === 0 ? 'Contrato cadastrado hoje' : 'Contrato cadastrado há ' + age.textContent;
        age.setAttribute('aria-label', age.title);
      }

      const start = parseShippingForecast(row.dataset.forecastStart || startCell.textContent);
      const end = parseShippingForecast(row.dataset.forecastEnd || endCell.textContent);
      const cancelled = row.dataset.cancelled === 'yes';
      const started = !cancelled && Boolean(start && today > start.start);
      const overdue = !cancelled && Boolean(end && today > end.deadline);
      const state = cancelled ? 'cancelled' : overdue ? 'overdue' : started ? 'started' : '';
      startCell.classList.toggle('contract-forecast-started', started);
      endCell.classList.toggle('contract-forecast-overdue', overdue);
      deadline.hidden = !state;
      deadline.dataset.state = state;
      deadline.textContent = statusText[state] || '';
      deadline.title = overdue ? 'Data final prevista: ' + end.dateLabel
        : started ? 'Data inicial prevista: ' + start.label : '';
    }
  }

  window.refreshContractListPresentation = refreshContractListPresentation;
  window.addEventListener('scroll', closeActions, true);
  window.addEventListener('resize', closeActions);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshContractListPresentation();
  });
  refreshContractListPresentation();
})();
