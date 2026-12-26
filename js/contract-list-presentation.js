(() => {
  const table = document.getElementById('contractsTable');
  let nextMenuId = 0;
  let openMenu;
  const dayMillis = 86400000;

  function dateMillis(date) {
    return /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? Date.parse(date + 'T00:00:00Z') : NaN;
  }

  function closeActions(event) {
    if (openMenu?.isConnected && (event.target === window || !openMenu.contains(event.target))) {
      openMenu.hidePopover();
    }
  }

  function compactActions(cell, order) {
    let cancellation = cell.querySelector('.contract-list-deadline');
    if (cancellation) return cancellation;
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

    cancellation = document.createElement('small');
    cancellation.className = 'contract-list-deadline';
    cancellation.setAttribute('data-no-translate', '');
    const controls = document.createElement('div');
    controls.className = 'contract-list-controls';
    controls.append(trigger, cancellation);
    cell.replaceChildren(controls, menu);
    return cancellation;
  }

  function compactDescription(cell, product = false) {
    if (cell.firstElementChild) return;
    const value = cell.textContent;
    const lines = product ? /^(\S+(?:\s+\S+){2})(\s+)([\s\S]+)$/.exec(value) : null;
    const description = document.createElement('span');
    description.className = product ? 'contract-product-text' : 'contract-party-text';
    description.title = value;
    if (lines) {
      const first = document.createElement('span');
      const second = document.createElement('span');
      first.textContent = lines[1];
      second.textContent = lines[3];
      description.append(first, lines[2], second);
    } else {
      description.textContent = value;
    }
    cell.replaceChildren(description);
  }

  function showForecastAlert(cell, active, label, explanation) {
    if (active) {
      cell.dataset.forecastAlert = label;
      cell.title = explanation;
      cell.setAttribute('aria-label', cell.textContent.trim() + ' · ' + explanation);
    } else if (cell.dataset.forecastAlert) {
      delete cell.dataset.forecastAlert;
      cell.removeAttribute('title');
      cell.removeAttribute('aria-label');
    }
  }

  function refreshContractListPresentation() {
    const today = contractIssueDateInCuiaba();
    const todayMillis = dateMillis(today);
    for (const row of table.tBodies[0].rows) {
      if (row.cells.length < 16) continue;
      for (const index of [2, 3, 9]) compactDescription(row.cells[index], index === 9);
      const startCell = row.cells[13];
      const endCell = row.cells[14];
      const actionCell = row.cells[row.cells.length - 1];
      const orderCell = row.cells[0];
      const order = orderCell.textContent.trim();
      const cancellation = compactActions(actionCell, order);
      const registered = row.dataset.registeredDate || row.dataset.date;
      const days = Math.max(0, (todayMillis - dateMillis(registered)) / dayMillis);
      if (Number.isFinite(days)) {
        const elapsed = days + (days === 1 ? ' dia' : ' dias');
        orderCell.title = days === 0 ? 'Contrato cadastrado hoje' : 'Contrato cadastrado há ' + elapsed;
      }

      const start = parseShippingForecast(row.dataset.forecastStart || startCell.textContent);
      const end = parseShippingForecast(row.dataset.forecastEnd || endCell.textContent);
      const cancelled = row.dataset.cancelled === 'yes';
      const booked = window.aesContractHasBooking?.(row) || false;
      const started = !cancelled && !booked && Boolean(start && today > start.start);
      const overdue = !cancelled && !booked && Boolean(end && today > end.deadline);
      startCell.classList.toggle('contract-forecast-started', started);
      endCell.classList.toggle('contract-forecast-overdue', overdue);
      showForecastAlert(startCell, started && !overdue, 'Início já passou',
        started ? 'A data inicial prevista para o embarque já passou: ' + start.label : '');
      showForecastAlert(endCell, overdue, 'Embarque vencido',
        overdue ? 'O prazo final previsto para o embarque venceu em ' + end.dateLabel : '');
      cancellation.hidden = !cancelled;
      cancellation.textContent = cancelled ? 'Cancelado' : '';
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
