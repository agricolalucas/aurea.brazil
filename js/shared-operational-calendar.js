(() => {
  const kinds = { aesShippingPrograms: 'program', aes_schedule_tasks_v1: 'task' };
  const recordKey = (kind, row) => String((kind === 'program' ? row?.order : row?.id) || '');
  const compositeKey = row => row.kind + ':' + row.record_key;
  // GitHub Pages repositories share an origin. Keep each site's calendar keys under its own path.
  const sitePath = new URL('../', document.currentScript.src).pathname;
  const scopedKey = key => 'aes_calendar:' + sitePath + ':' + key;
  const legacyPendingKey = user => 'aes_calendar_pending_v1:' + user;
  const pendingKey = user => scopedKey(legacyPendingKey(user));
  const orderKey = value => String(value ?? '').trim().toUpperCase();
  let contractOrders;
  const belongsToSite = row => contractOrders?.has(orderKey(row?.order));
  let admin = null;
  let shared = new Map();
  let pending = new Map();
  let imported = false;
  let request = null;
  let saveTimer;

  function local(key) {
    try {
      const data = JSON.parse(localStorage.getItem(key));
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  function read(key) {
    const kind = kinds[key];
    const entries = new Map(local(scopedKey(key)).filter(row => belongsToSite(row) && recordKey(kind, row))
      .map(row => [recordKey(kind, row), row]));
    for (const source of [shared, pending]) {
      for (const row of source.values()) {
        if (row.kind !== kind || !belongsToSite(row.payload)) continue;
        if (row.removed) entries.delete(row.record_key);
        else entries.set(row.record_key, source === pending && entries.has(row.record_key)
          ? { ...entries.get(row.record_key), ...row.patch } : row.payload);
      }
    }
    return structuredClone([...entries.values()]);
  }

  function status(message) {
    const node = document.getElementById('aesCalendarSyncStatus');
    if (node) node.textContent = message;
  }

  function save(key, rows) {
    if (!contractOrders) throw Error('Aguarde o carregamento dos contratos antes de salvar a programação.');
    const siteRows = rows.filter(belongsToSite);
    if (!admin) {
      localStorage.setItem(scopedKey(key), JSON.stringify(siteRows));
      return;
    }
    const kind = kinds[key];
    const before = new Map(read(key).map(row => [recordKey(kind, row), row]));
    const after = new Map(siteRows.filter(row => recordKey(kind, row)).map(row => [recordKey(kind, row), row]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const previous = before.get(id);
      const next = after.get(id);
      if (JSON.stringify(previous) === JSON.stringify(next)) continue;
      const entry = { kind, record_key: id, payload: next || previous, removed: !next, legacy: false };
      const index = compositeKey(entry);
      const patch = Object.fromEntries(Object.entries(next || {})
        .filter(([field, value]) => JSON.stringify(previous?.[field]) !== JSON.stringify(value)));
      entry.patch = { ...pending.get(index)?.patch, ...patch };
      pending.set(index, entry);
    }
    if ([...pending.values()].some(row => belongsToSite(row.payload))) {
      localStorage.setItem(pendingKey(admin), JSON.stringify([...pending.values()]));
      status('Sincronizando programação…');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(refresh, 180);
    }
  }

  function updateViews() {
    window.dispatchEvent(new Event('aes-shipping-program-updated'));
    window.syncAllStartTruckLoading?.();
    window.updateShipDateLoadAlert?.();
    window.renderShippingCalendar?.();
    window.refreshOperationalCalendars?.();
  }

  async function sync(user) {
    const client = window.aesSharedClient;
    if (!imported) {
      const records = Object.entries(kinds).flatMap(([key, kind]) => local(scopedKey(key))
        .filter(row => belongsToSite(row) && recordKey(kind, row))
        .map(payload => ({ kind, record_key: recordKey(kind, payload), payload, legacy: true })));
      for (let offset = 0; offset < records.length; offset += 100) {
        const { error } = await client.rpc('aes_save_operational_calendar', { changes: records.slice(offset, offset + 100) });
        if (error) throw error;
        if (admin !== user) return;
      }
      imported = true;
    }

    const batch = [...pending.values()].filter(row => belongsToSite(row.payload));
    if (batch.length) {
      const { error } = await client.rpc('aes_save_operational_calendar', { changes: batch });
      if (error) throw error;
      if (admin !== user) return;
    }

    const next = new Map();
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await client.from('aes_operational_calendar')
        .select('kind,record_key,payload,removed').order('kind').order('record_key').range(offset, offset + pageSize - 1);
      if (error) throw error;
      if (admin !== user) return;
      for (const row of data) next.set(compositeKey(row), row);
      if (data.length < pageSize) break;
    }
    const changed = JSON.stringify([...shared.values()]) !== JSON.stringify([...next.values()]);
    shared = next;
    for (const row of batch) {
      const key = compositeKey(row);
      if (pending.get(key) === row) pending.delete(key);
    }
    if (batch.length) localStorage.setItem(pendingKey(user), JSON.stringify([...pending.values()]));
    status([...pending.values()].some(row => belongsToSite(row.payload)) ? 'Sincronizando programação…' : '');
    if (changed) updateViews();
    if ([...pending.values()].some(row => belongsToSite(row.payload))) saveTimer = setTimeout(refresh, 180);
  }

  function refresh() {
    if (!admin || !contractOrders || request) return request;
    const user = admin;
    const activeRequest = sync(user).catch(error => {
      if (admin === user) {
        status('Falha ao sincronizar. A programação será atualizada ao reconectar.');
        console.error('Falha ao sincronizar o calendário operacional:', error);
      }
    }).finally(() => {
      if (request === activeRequest) request = null;
    });
    request = activeRequest;
    return request;
  }

  function setAdmin(user) {
    if (user === admin) return;
    clearTimeout(saveTimer);
    admin = user;
    shared.clear();
    imported = false;
    request = null;
    pending = user && contractOrders ? loadPending(user) : new Map();
    status(user ? 'Carregando programação compartilhada…' : '');
    updateViews();
    refresh();
  }

  function loadPending(user) {
    const key = pendingKey(user);
    if (localStorage.getItem(key) === null) {
      const previous = local(legacyPendingKey(user)).filter(row => belongsToSite(row.payload));
      localStorage.setItem(key, JSON.stringify(previous));
    }
    return new Map(local(key).map(row => [compositeKey(row), row]));
  }

  window.aesOperationalCalendar = { read, save, setAdmin, refresh };
  window.addEventListener('aes-contracts-updated', event => {
    if (!Array.isArray(event.detail?.contracts)) return;
    const firstLoad = !contractOrders;
    contractOrders = new Set(event.detail.contracts.map(contract => orderKey(contract.order_number)).filter(Boolean));
    for (const key of Object.keys(kinds)) {
      const target = scopedKey(key);
      if (localStorage.getItem(target) === null) {
        localStorage.setItem(target, JSON.stringify(local(key).filter(belongsToSite)));
      }
    }
    if (firstLoad && admin) pending = loadPending(admin);
    updateViews();
    refresh();
  });
  window.addEventListener('storage', event => {
    if (Object.keys(kinds).some(key => event.key === scopedKey(key))) updateViews();
  });
  window.addEventListener('online', refresh);
  window.addEventListener('focus', refresh);
  setInterval(() => {
    if (!document.hidden && (pending.size || document.getElementById('schedule')?.classList.contains('active'))) refresh();
  }, 15000);
})();
