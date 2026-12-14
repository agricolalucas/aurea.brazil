(() => {
  const styleId = 'broker-pdf-editor-style';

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
      [data-broker-edited] { white-space:pre-wrap; overflow-wrap:anywhere }
      @media print { .broker-pdf-editor, .broker-pdf-edit { display:none !important } }
    `;
    doc.head.append(css);
  }

  function editFields(doc, fields, onApply, onSave) {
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
    header.append(make('h2', 'Editar campos do PDF'), make('p', 'As alterações são aplicadas à minuta em exibição.'));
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
    const apply = make('button', 'Aplicar alterações');
    apply.type = 'submit';
    footer.append(cancel, apply);
    const save = make('button', 'Aplicar e salvar PDF');
    if (onSave) {
      save.type = 'submit';
      footer.append(save);
    }
    form.append(header, body, footer);
    dialog.append(form);
    doc.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    form.addEventListener('submit', event => {
      event.preventDefault();
      const changed = fields.filter(field => field.input.value !== field.value);
      changed.forEach(field => field.update(field.input.value));
      dialog.close();
      if (changed.length) onApply?.();
      if (event.submitter === save) onSave();
    });
    dialog.showModal();
  }

  function readValue(node) {
    return node.innerText.trim();
  }

  function attach(preview, {toolbar, onApply, openEditor = false} = {}) {
    const doc = preview.document;
    const printBar = doc.querySelector(toolbar);
    if (!printBar) return;
    style(doc);
    const edit = doc.createElement('button');
    edit.type = 'button';
    edit.className = 'broker-pdf-edit';
    edit.textContent = 'Editar campos';
    printBar.prepend(edit);
    edit.addEventListener('click', () => {
      const fields = [];
      const links = new Map();
      const add = (node, label, group) => {
        const key = node.dataset.brokerLink;
        if (key && links.has(key)) {
          links.get(key).push(node);
          return;
        }
        const nodes = [node];
        const field = {
          label, group, value: readValue(node),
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
          add(node, node.dataset.brokerField, node.dataset.brokerGroup);
          continue;
        }
        const headers = node.tHead?.rows[0]?.cells;
        const first = Number(node.dataset.brokerFirstColumn || 0);
        const group = node.dataset.brokerTable;
        const rows = [...node.tBodies].flatMap(body => [...body.rows]);
        rows.forEach((row, index) => [...row.cells].forEach((cell, column) => {
          if (cell.tagName !== 'TD' || column < first || cell.querySelector('[data-broker-field]')) return;
          const label = headers?.[column]?.textContent.trim() || row.cells[column - 1]?.textContent.trim();
          if (label) add(cell, rows.length > 1 ? `${index + 1} · ${label}` : label, group);
        }));
      }
      editFields(doc, fields, onApply, () => preview.print());
    });
    if (openEditor) edit.click();
  }

  window.aesBrokerPdfEditor = {attach, editFields};
})();
