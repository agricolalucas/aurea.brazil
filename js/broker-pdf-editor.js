(() => {
  const styleId = 'broker-pdf-editor-style';
  const draftKey = 'broker_pdf_drafts';

  async function loadDraft(order, kind) {
    const client = window.aesSharedClient;
    if (!client || !order) throw Error('Conexão com a ordem indisponível.');
    const { data, error } = await client.from('contracts')
      .select('drafts:details->broker_pdf_drafts').eq('order_number', order).single();
    if (error) throw Error('Não foi possível carregar a última versão salva.');
    return data.drafts?.[kind] || null;
  }

  async function saveDraft(order, kind, fields, calculation) {
    const client = window.aesSharedClient;
    if (!client || !order) throw Error('Conexão com a ordem indisponível.');
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data: contract, error: readError } = await client.from('contracts')
        .select('id,status,details,save_revision').eq('order_number', order).single();
      if (readError) throw Error('Não foi possível consultar a ordem para salvar a minuta.');
      if (isCancelledExportContract(contract)) throw Error('Esta ordem foi cancelada.');
      const drafts = contract.details?.[draftKey] || {};
      const version = {
        ...drafts[kind],
        savedAt: new Date().toISOString(),
        fields: {...drafts[kind]?.fields, ...fields},
        ...(kind==='invoice'&&calculation?{calculation}: {})
      };
      const details = {...contract.details, [draftKey]: {...drafts, [kind]: version}};
      const update = client.from('contracts').update({details}).eq('id', contract.id);
      if (contract.save_revision == null) update.is('save_revision', null);
      else update.eq('save_revision', contract.save_revision);
      const { data, error } = await update.select('id');
      if (error) throw Error('Não foi possível salvar a minuta. Confira sua permissão de edição.');
      if (data?.length) return version;
    }
    throw Error('A ordem foi alterada ou o acesso foi bloqueado. Tente salvar novamente.');
  }

  function style(doc) {
    if (doc.getElementById(styleId)) return;
    const css = doc.createElement('style');
    css.id = styleId;
    css.textContent = `
      .broker-pdf-edit { margin-inline-end: .6rem }
      .broker-pdf-editor { box-sizing:border-box; color:#172033; background:white; border:1px solid #b8c5d4; border-radius:.65rem;
        width:min(780px, calc(100vw - 2rem)); max-height:calc(100dvh - 2rem); padding:0; font:14px/1.4 Arial,sans-serif; text-align:left }
      .broker-pdf-editor::backdrop { background:#17203380 }
      .broker-pdf-editor form { margin:0 }
      .broker-pdf-editor header, .broker-pdf-editor footer { padding:1rem 1.25rem; background:#f5f8fb }
      .broker-pdf-editor h2 { font-size:19px; margin:0 0 .25rem }
      .broker-pdf-editor p { margin:.25rem 0 0 }
      .broker-pdf-editor .editor-body { padding:.5rem 1.25rem 1rem; display:grid; gap:.5rem }
      .broker-pdf-editor details { border:1px solid #d1d9e3; border-radius:.4rem; padding:.65rem }
      .broker-pdf-editor summary { cursor:pointer; font-weight:700 }
      .broker-pdf-editor .editor-fields { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap:.65rem; margin-top:.65rem }
      .broker-pdf-editor label { display:block; font:inherit; margin:0; color:inherit; letter-spacing:normal; text-transform:none }
      .broker-pdf-editor textarea { resize:vertical; display:block; width:100%; min-height:2.5rem; box-sizing:border-box; margin:.15rem 0 0;
        padding:.45rem; color:#172033; background:white; border:1px solid #a7b6c8; border-radius:.3rem; font:inherit }
      .broker-pdf-editor footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:.65rem; position:sticky; bottom:0; border-top:1px solid #d1d9e3 }
      .broker-pdf-editor button, .broker-pdf-edit { cursor:pointer; padding:.46rem .7rem; border:1px solid #173b66; border-radius:.35rem; font:inherit }
      .broker-pdf-editor button[type=submit], .broker-pdf-edit { background:#173b66; color:white }
      .broker-pdf-editor button[type=button] { background:white; color:#173b66 }
      .broker-pdf-editor .editor-status { flex:1 0 100%; margin:0 }
      .broker-pdf-saved { display:block; margin:.4rem 0; color:#173b66; font:13px/1.4 Arial,sans-serif }
      [data-broker-edited] { white-space:pre-wrap; overflow-wrap:anywhere }
      @media print { .broker-pdf-editor, .broker-pdf-edit { display:none !important } }
    `;
    doc.head.append(css);
  }

  function editFields(doc, fields, {persist, onApply, onSave} = {}) {
    style(doc);
    const make = (tag, text) => {
      const node = doc.createElement(tag);
      if (text != null) node.textContent = text;
      return node;
    };
    const dialog = make('dialog');
    dialog.className = 'broker-pdf-editor';
    dialog.setAttribute('aria-label', 'Editar campos do PDF');
    const form = make('form');
    const header = make('header');
    header.append(make('h2', 'Editar campos do PDF'), make('p', 'Salve as alterações para usar esta versão ao reabrir o documento.'));
    const body = make('div');
    body.className = 'editor-body';
    const groups = new Map();
    for (const field of fields) {
      const group = field.group || 'Dados do documento';
      if (!groups.has(group)) {
        const details = make('details');
        details.open = groups.size === 0;
        const items = make('div');
        items.className = 'editor-fields';
        details.append(make('summary', group), items);
        body.append(details);
        groups.set(group, items);
      }
      const label = make('label', field.label);
      const input = make('textarea');
      input.rows = Math.min(6, Math.max(1, field.value.split('\n').length));
      input.value = field.value;
      label.append(input);
      groups.get(group).append(label);
      field.input = input;
    }
    const footer = make('footer');
    const cancel = make('button', 'Cancelar');
    cancel.type = 'button';
    cancel.addEventListener('click', () => dialog.close());
    const apply = make('button', 'Aplicar e salvar versão');
    apply.type = 'submit';
    const status = make('p');
    status.className = 'editor-status';
    status.setAttribute('role', 'status');
    status.hidden = true;
    footer.append(status, cancel, apply);
    const save = make('button', 'Aplicar e salvar PDF');
    if (onSave) {
      save.type = 'submit';
      footer.append(save);
    }
    form.append(header, body, footer);
    dialog.append(form);
    doc.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    let writing = false;
    dialog.addEventListener('cancel', event => {
      if (writing) event.preventDefault();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (writing) return;
      const changed = fields.filter(field => field.input.value !== field.value);
      let version;
      if (changed.length) {
        writing = true;
        const patch = Object.fromEntries(changed.map(field => [field.key, field.input.value]));
        const controls = [cancel, apply, save, ...fields.map(field => field.input)];
        controls.forEach(control => { control.disabled = true; });
        status.hidden = false;
        status.textContent = 'Salvando última versão…';
        try {
          version = await persist(patch);
        } catch (error) {
          status.textContent = error.message;
          return;
        } finally {
          writing = false;
          controls.forEach(control => { control.disabled = false; });
        }
        for (const field of changed) {
          field.value = patch[field.key];
          field.update(field.value);
        }
      }
      dialog.close();
      if (version) onApply?.(version);
      if (event.submitter === save) onSave();
    });
    dialog.showModal();
  }

  function readValue(node) {
    return node.innerText.trim();
  }

  async function attach(preview, {toolbar, order, kind, onApply, openEditor = false, calculation}) {
    const doc = preview.document;
    const printBar = doc.querySelector(toolbar);
    if (!printBar) return;
    style(doc);
    const print = printBar.querySelector('button');
    if (print) print.disabled = true;
    const edit = doc.createElement('button');
    edit.type = 'button';
    edit.className = 'broker-pdf-edit';
    edit.textContent = 'Editar campos';
    edit.disabled = true;
    const saved = doc.createElement('span');
    saved.className = 'broker-pdf-saved';
    saved.setAttribute('role', 'status');
    printBar.prepend(edit);
    printBar.append(saved);
    const showVersion = version => {
      saved.textContent = version?.savedAt
        ? 'Última versão salva em ' + new Date(version.savedAt).toLocaleString('pt-BR', {timeZone:'America/Cuiaba'})
        : '';
    };
    const fields = [];
    const links = new Map();
    const add = (node, label, group, identity) => {
      // Keep automatically calculated fiscal amounts from the current note, not old PDF edits.
      const cargoLabel=String(label||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
      if(/(?:\b(?:net|gross)\s*(?:weight|kg)|\b(?:weight|bags|sacas|sacos|peso|packages?|quantity|quantidade)\b)/.test(cargoLabel)||(kind==='invoice'&&/^(?:total amount|total|balance|unit price|unit|currency|advance)$/.test(cargoLabel))||(kind==='bl'&&cargoLabel==='description of goods')||(kind==='origin'&&/remarks|goods description|tariff item number/.test(cargoLabel)))return;
      const key = node.dataset.brokerLink;
      if (key && links.has(key)) {
        links.get(key).push(node);
        return;
      }
      const nodes = [node];
      const field = {
        label, group, key: key || JSON.stringify(identity), value: readValue(node),
        update(value) {
          for (const target of nodes) {
            target.textContent = value;
            target.dataset.brokerEdited = '';
            const optional = target.closest('[data-broker-optional]');
            if (optional) optional.hidden = !value.trim();
          }
        }
      };
      if (key) links.set(key, nodes);
      fields.push(field);
    };
    for (const node of doc.querySelectorAll('[data-broker-field], table[data-broker-table]')) {
      if (!node.matches('table')) {
        const {brokerField, brokerGroup, brokerRow} = node.dataset;
        add(node, brokerField, brokerGroup, [brokerRow || brokerGroup || '', brokerField]);
        continue;
      }
      const headers = node.tHead?.rows[0]?.cells;
      const first = Number(node.dataset.brokerFirstColumn || 0);
      const group = node.dataset.brokerTable;
      const rows = [...node.tBodies].flatMap(body => [...body.rows]);
      rows.forEach((row, index) => [...row.cells].forEach((cell, column) => {
        if (cell.tagName !== 'TD' || column < first || cell.querySelector('[data-broker-field]')) return;
        const label = headers?.[column]?.textContent.trim() || row.cells[column - 1]?.textContent.trim();
        if (label) add(cell, rows.length > 1 ? `${index + 1} · ${label}` : label, group,
          [group, row.dataset.brokerRow || index, column]);
      }));
    }
    const paint = version => {
      for (const field of fields) {
        if (!Object.hasOwn(version?.fields || {}, field.key)) continue;
        const value = version.fields[field.key];
        if (typeof value !== 'string') continue;
        const shipmentVoyage = (kind === 'invoice' || kind === 'packing') && field.label === 'Voyage';
        if (shipmentVoyage && /^[\s–—-]*$/.test(value) && !/^[\s–—-]*$/.test(field.value)) continue;
        if (value !== field.value) field.update(value);
        field.value = value;
      }
      showVersion(version);
    };
    let version = await loadDraft(order, kind);
    if (preview.closed) return;
    paint(version);
    if (version) onApply?.();
    // Recalculate existing saved versions from the live export NF-e data, never from the old PDF amount.
    const fiscalInvoice=kind==='invoice'&&calculation;
    const calculationChanged=()=>!version?.calculation||Object.keys(calculation||{}).some(key=>version.calculation[key]!==calculation[key]);
    const persistCalculation=async()=>{
      if(!fiscalInvoice||!calculationChanged())return;
      version=await saveDraft(order,kind,{},calculation);
      paint(version);
    };
    if(fiscalInvoice&&version&&calculationChanged()){
      try{await persistCalculation()}catch(error){saved.textContent='Valores recalculados na tela, mas não foi possível atualizar a versão salva: '+error.message}
      if(preview.closed)return;
    }
    edit.disabled = false;
    if (print) print.disabled = false;
    const saveAndPrint=async()=>{
      if(!fiscalInvoice){preview.print();return}
      if(print)print.disabled=true;
      edit.disabled=true;
      try{
        await persistCalculation();
        if(!preview.closed)preview.print();
      }catch(error){saved.textContent='Não foi possível salvar os valores atualizados: '+error.message}
      finally{if(!preview.closed){edit.disabled=false;if(print)print.disabled=false}}
    };
    if(fiscalInvoice&&print)print.onclick=saveAndPrint;
    edit.addEventListener('click', () => editFields(doc, fields, {
      persist: patch => saveDraft(order, kind, patch, calculation),
      onApply: latest => { version=latest;paint(latest); onApply?.(); },
      onSave: saveAndPrint
    }));
    if (openEditor) edit.click();
  }

  window.aesBrokerPdfEditor = {attach, editFields, loadDraft, saveDraft};
})();
