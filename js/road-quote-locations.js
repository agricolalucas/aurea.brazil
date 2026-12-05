(() => {
  const $ = id => document.getElementById(id);
  const profile = 'Porto / Terminal / Local';
  const columns = 'id,name,address,country,status';
  const dialog = $('fqRoadLocationDialog');
  const form = $('fqRoadLocationForm');
  const nameField = $('fqRoadLocationName');
  const status = $('fqRoadLocationStatus');
  const save = $('fqRoadLocationSave');
  const cancel = $('fqRoadLocationCancel');
  const normalize = value => String(value ?? '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();

  const fields = [
    { key: 'origin', label: 'origem', input: $('fqRoadOrigin') },
    { key: 'destination', label: 'destino', input: $('fqRoadDestination') }
  ];
  let locations = [];
  let request;
  let openField;
  let registrationField;
  let loadFailed = false;

  function refresh() {
    if (request) return request;
    const client = window.aesSharedClient;
    request = (async () => {
      if (!client) throw new Error('Cadastro de locais indisponível.');
      const rows = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await client.from('companies').select(columns)
          .eq('profile_type', profile).order('id').range(offset, offset + pageSize - 1);
        if (error) throw error;
        rows.push(...data);
        if (data.length < pageSize) break;
      }
      locations = rows;
      loadFailed = false;
    })().catch(error => {
      loadFailed = true;
      throw error;
    }).finally(() => {
      request = undefined;
      if (openField) render(openField);
    });
    return request;
  }

  function exactMatches(value) {
    return locations.filter(row => normalize(row.name) === normalize(value));
  }

  function active(row) {
    return !['inactive', 'inativo'].includes(normalize(row.status));
  }

  function select(field, row) {
    field.input.value = row.name;
    field.id = String(row.id);
    field.input.focus();
    close();
  }

  function close() {
    if (!openField) return;
    openField.menu.hidden = true;
    openField.input.setAttribute('aria-expanded', 'false');
    openField = undefined;
  }

  function openRegistration(field) {
    close();
    registrationField = field;
    form.reset();
    $('fqRoadLocationTitle').textContent = 'Cadastrar local de ' + field.label;
    nameField.value = field.input.value.trim();
    status.hidden = true;
    dialog.showModal();
    nameField.focus();
  }

  function render(field) {
    const value = field.input.value;
    const query = normalize(value);
    const exact = exactMatches(value);
    const rows = locations.filter(row => active(row) &&
      normalize([row.name, row.address, row.country].filter(Boolean).join(' ')).includes(query));
    rows.sort((a, b) => Number(exact.includes(b)) - Number(exact.includes(a)) ||
      a.name.localeCompare(b.name, 'pt-BR'));
    field.menu.replaceChildren();

    function addButton(label, onClick, detail) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      button.textContent = label;
      if (detail) {
        const note = document.createElement('small');
        note.textContent = detail;
        button.append(note);
      }
      button.onclick = onClick;
      field.menu.append(button);
    }

    for (const row of rows.slice(0, 12)) {
      addButton(row.name, () => select(field, row), [row.address, row.country].filter(Boolean).join(' · '));
    }
    if (request || loadFailed || !rows.length || (exact.length && exact.every(row => !active(row)))) {
      const message = document.createElement('div');
      message.className = 'sub';
      message.textContent = request ? 'Buscando locais cadastrados…' : loadFailed ?
        'Falha ao consultar o cadastro de locais.' : exact.length && exact.every(row => !active(row)) ?
          'Há um cadastro inativo com esse nome.' : 'Nenhum local encontrado.';
      field.menu.append(message);
    }
    if (loadFailed && !request) addButton('Tentar novamente', () => refresh().catch(() => {}));
    if (!request && !loadFailed && query && !exact.length) {
      addButton('+ Cadastrar novo local', () => openRegistration(field));
    }
  }

  for (const field of fields) {
    const { input } = field;
    const wrapper = input.parentElement;
    const menu = field.menu = $(input.id + 'Results');
    function show() {
      if (openField !== field) close();
      openField = field;
      menu.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      render(field);
    }
    input.addEventListener('focus', show);
    input.addEventListener('click', () => { if (menu.hidden) show(); });
    input.addEventListener('input', () => {
      field.id = undefined;
      show();
    });
    wrapper.addEventListener('focusout', event => {
      if (openField === field && !wrapper.contains(event.relatedTarget)) close();
    });
    wrapper.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !menu.hidden) {
        event.preventDefault();
        input.focus();
        close();
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (menu.hidden && event.key === 'ArrowDown') show();
        const buttons = [...menu.querySelectorAll('button')];
        if (menu.hidden || !buttons.length) return;
        event.preventDefault();
        const index = buttons.indexOf(event.target);
        if (event.key === 'ArrowDown') buttons[(index + 1) % buttons.length].focus();
        else if (index === 0) input.focus();
        else if (index > 0) buttons[index - 1].focus();
      }
      if (event.key === 'Enter' && event.target === input && !menu.hidden) {
        event.preventDefault();
        menu.querySelector('button')?.click();
      }
    });
  }

  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (save.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => close());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    const name = nameField.value.trim();
    if (!name) {
      nameField.focus();
      return;
    }
    save.disabled = cancel.disabled = true;
    status.hidden = true;
    try {
      await refresh();
      const matches = exactMatches(name);
      if (matches.length > 1 || (matches.length && !active(matches[0]))) {
        throw new Error('Já existe um cadastro com esse nome. Consulte a lista de locais.');
      }
      let row = matches[0];
      if (!row) {
        const record = {
          name: name.toLocaleUpperCase('pt-BR'),
          address: $('fqRoadLocationAddress').value.trim(),
          country: $('fqRoadLocationCountry').value.trim(),
          profile_type: profile,
          status: 'Active'
        };
        const { data, error } = await window.aesSharedClient.from('companies').insert(record).select(columns).single();
        if (error) throw error;
        row = data;
        locations.push(row);
        document.dispatchEvent(new CustomEvent('aes-user-saved', { detail: { ...record, ...row } }));
        window.aesReloadCadastro?.().catch(() => {});
      }
      dialog.close();
      select(registrationField, row);
      window.notify?.('Local selecionado na proposta.');
    } catch (error) {
      status.hidden = false;
      status.textContent = 'Não foi possível cadastrar: ' + error.message;
    } finally {
      save.disabled = cancel.disabled = false;
    }
  });

  window.aesRoadQuoteLocations = {
    reset() {
      close();
      for (const field of fields) field.id = undefined;
      refresh().catch(() => {});
    },
    restore(quote) {
      for (const field of fields) field.id = quote[field.key + 'Id'];
    },
    close,
    apply(quote, previous) {
      for (const field of fields) {
        const { key, input, label } = field;
        const idKey = key + 'Id';
        const matches = exactMatches(quote[key]).filter(active);
        const row = matches.find(candidate => String(candidate.id) === field.id) ||
          (matches.length === 1 ? matches[0] : undefined);
        if (row) {
          quote[key] = row.name;
          quote[idKey] = String(row.id);
        } else if (previous?.[key]?.trim() !== quote[key]) {
          input.focus();
          window.notify?.('Selecione ou cadastre o local de ' + label + '.');
          return false;
        }
      }
      return true;
    }
  };
})();
