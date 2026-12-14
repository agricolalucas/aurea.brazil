(() => {
  const dialog = document.getElementById('brokerVgmDialog');
  const form = document.getElementById('brokerVgmForm');
  const title = document.getElementById('brokerVgmTitle');
  const status = document.getElementById('brokerVgmStatus');
  const rows = document.getElementById('brokerVgmContainers');
  const fields = document.getElementById('brokerVgmFields');
  const generate = document.getElementById('brokerVgmGenerate');
  const cancel = document.getElementById('brokerVgmCancel');
  const submitter = form.elements.namedItem('submitter');
  const documentType = form.elements.namedItem('documentType');
  const documentNumber = form.elements.namedItem('documentNumber');
  const commonDate = form.elements.namedItem('verificationDate');
  const confirmed = form.elements.namedItem('confirmed');
  const routeFields = ['booking', 'vessel', 'voyage', 'origin', 'destination'];
  const weightFormat = new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 3, maximumFractionDigits: 3
  });
  let shipment;
  let containerRows = [];
  let request = 0;
  let saving = false;

  function savedWeight(value) {
    let text = String(value ?? '').trim();
    if (text.includes(',') && text.includes('.')) {
      text = text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replace(/\./g, '') : text.replace(/,/g, '');
    }
    const kg = Number(text.replace(',', '.'));
    return Number.isFinite(kg) && kg > 0 ? Math.round(kg * 1000) / 1000 : '';
  }

  function mass(tare, cargo) {
    if (!tare.value || !cargo.value || !tare.validity.valid || !cargo.validity.valid) return null;
    return (Math.round(tare.valueAsNumber * 1000) + Math.round(cargo.valueAsNumber * 1000)) / 1000;
  }

  function containerRow(container) {
    const row = rows.insertRow();
    row.insertCell().textContent = container.number;
    function input(type, label) {
      const field = document.createElement('input');
      field.type = type;
      field.setAttribute('aria-label', label + ' · ' + container.number);
      row.insertCell().append(field);
      return field;
    }
    const tare = input('number', 'Tara em kg');
    const cargo = input('number', 'Peso da carga em kg');
    for (const field of [tare, cargo]) {
      field.required = true;
      field.min = '0.001';
      field.step = '0.001';
      field.max = '999999.999';
    }
    tare.value = savedWeight(container.tareKg ?? container.tare);
    cargo.value = savedWeight(container.grossWeightKg ?? container.grossWeight ?? container.gross);
    const date = input('date', 'Data de verificação');
    const total = row.insertCell();
    const update = () => {
      const vgm = mass(tare, cargo);
      total.textContent = vgm == null ? '—' : weightFormat.format(vgm);
    };
    tare.addEventListener('input', update);
    cargo.addEventListener('input', update);
    update();
    return { number: container.number, tare, cargo, date };
  }

  function buildPdf(Pdf, data) {
    const doc = new Pdf({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    doc.setProperties({ title: 'VGM declaration - ' + data.order });
    doc.setLineWidth(0.18);
    const left = 12;
    const right = 198;
    const widths = [33, 26, 24, 29, 30, 12, 32];
    let y = 12;
    function text(value, x, top, { size = 9, bold = false, align = 'left' } = {}) {
      doc.setFont('courier', bold ? 'bold' : 'normal').setFontSize(size).setTextColor('#182530');
      doc.text(value, x, top, { align });
    }
    function heading() {
      text('VGM declaration', left, y + 6, { size: 18, bold: true });
      text('DRAFT', right, y + 6, { align: 'right', bold: true });
      y += 13;
      text('Booking: ' + data.booking + '   |   PO: ' + data.order, left, y, { bold: true });
      y += 5;
    }
    function fieldsRow(items) {
      let x = left;
      let height = 0;
      for (const [label, value, width] of items) {
        text(label, x, y + 4, { bold: true });
        doc.setFont('courier', 'normal').setFontSize(9);
        const lines = doc.splitTextToSize(String(value || '—'), width - 4);
        text(lines, x, y + 9);
        height = Math.max(height, 9 + lines.length * 4);
        x += width;
      }
      y += height;
      doc.line(left, y, right, y);
      y += 2;
    }
    function tableRow(values, header = false) {
      if (header) doc.setFillColor('#eff4f7').rect(left, y, right - left, 7, 'F');
      let x = left;
      values.forEach((value, index) => {
        const numeric = [1, 3, 4].includes(index);
        text(value, numeric ? x + widths[index] - 2 : x + 2, y + 4.6,
          { size: 8.4, bold: header || index === 4, align: numeric ? 'right' : 'left' });
        x += widths[index];
      });
      y += 7;
      doc.line(left, y, right, y);
    }
    function tableHeading() {
      text('Containers', left, y + 4, { bold: true });
      y += 7;
      tableRow(['Number', 'Tare', 'Method', 'Cargo weight', 'Total (VGM)', 'Unit', 'Verified at'], true);
    }

    doc.setDrawColor('#cad3db');
    heading();
    doc.line(left, y, right, y);
    fieldsRow([['Vessel', data.vessel, 47], ['Voyage', data.voyage, 24],
      ['Port of loading', data.origin, 55], ['Port of discharge', data.destination, 60]]);
    fieldsRow([['Submitter', data.submitter, 82], ['Document type', data.documentType, 43],
      ['Document number', data.documentNumber, 61]]);
    y += 4;
    tableHeading();
    for (const item of data.containers) {
      if (y + 7 > 263) {
        doc.addPage();
        y = 12;
        heading();
        tableHeading();
      }
      tableRow([item.number, weightFormat.format(item.tare), 'Method 2',
        weightFormat.format(item.cargo), weightFormat.format(item.total), 'kg', item.date]);
    }
    y += 6;
    text('Number format: period for thousands, comma for decimals.', left, y);
    for (let page = 1; page <= doc.getNumberOfPages(); page++) {
      doc.setPage(page);
      text(String(page) + ' / ' + doc.getNumberOfPages(), right, 285, { align: 'right', size: 8 });
    }
    return doc.output('blob');
  }

  window.openBrokerVgm = async () => {
    if (dialog.open) return;
    const order = brokerOrderData();
    if (!order.order) return notify('Selecione uma ordem para emitir a declaração VGM.');
    const version = ++request;
    shipment = null;
    form.reset();
    rows.replaceChildren();
    fields.hidden = true;
    generate.disabled = true;
    title.textContent = 'Declaração VGM · ' + order.order;
    status.textContent = 'Carregando booking e contêineres…';
    dialog.showModal();
    try {
      const [data, { containers }, savedVersion] = await Promise.all([
        loadPackingShipment(order), aesLoadBrokerDocumentCargo(order),
        window.aesBrokerPdfEditor.loadDraft(order.order, 'vgm')
      ]);
      if (!dialog.open || request !== version) return;
      if (!containers.length) throw Error('Cadastre os contêineres da ordem para emitir a declaração VGM.');
      const saved = savedVersion?.fields || {};
      const booking = String(saved.booking ?? data.booking ?? '').trim();
      if (!booking || /^(—|-|pending|aguardando booking)$/i.test(booking)) {
        throw Error('Cadastre o número do booking desta ordem.');
      }
      shipment = {
        order: order.order, booking, vessel: data.vessel,
        voyage: data.booked.brVoyage || data.booked.voyage || data.savedBL.blf_voyage,
        origin: data.booked.brPOL || order.origin,
        destination: data.booked.brPOD || order.destiny
      };
      routeFields.forEach(key => { form.elements.namedItem(key).value = saved[key] ?? shipment[key] ?? ''; });
      submitter.value = saved.submitter || '';
      documentType.value = saved.documentType || 'CPF';
      documentNumber.value = saved.documentNumber || '';
      commonDate.value = saved.commonDate || '';
      const stored = saved.containers || {};
      containerRows = containers.map(container => {
        const previous = stored[container.number];
        const row = containerRow(previous ? {...container, tareKg: previous.tare, grossWeightKg: previous.cargo} : container);
        row.date.value = previous?.date || '';
        return row;
      });
      status.textContent = 'Booking ' + booking;
      fields.hidden = false;
      generate.disabled = false;
    } catch (error) {
      if (dialog.open && request === version) status.textContent = error.message;
    }
  };

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (!dialog.open) form.reset();
  });
  form.addEventListener('input', event => {
    if (event.target !== confirmed) confirmed.checked = false;
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!shipment || saving) return;
    const route = Object.fromEntries(routeFields.map(key => [key, form.elements.namedItem(key).value.trim()]));
    if (!route.booking || !submitter.value.trim() || !documentNumber.value.trim()) {
      status.textContent = 'Informe o booking, o responsável e o número do documento.';
      return;
    }
    const missingDate = containerRows.find(item => !item.date.value && !commonDate.value);
    if (missingDate) {
      status.textContent = 'Informe a data de verificação de ' + missingDate.number + ' ou a data comum.';
      missingDate.date.focus();
      return;
    }
    const containers = containerRows.map(({ number, tare, cargo, date }) => ({
      number, tare: tare.valueAsNumber, cargo: cargo.valueAsNumber, total: mass(tare, cargo),
      date: date.value || commonDate.value
    }));
    const data = {
      order: shipment.order, ...route, containers, submitter: submitter.value.trim(),
      documentType: documentType.value, documentNumber: documentNumber.value.trim()
    };
    const savedContainers = Object.fromEntries(containers.map((item, index) => [item.number, {
      tare: item.tare, cargo: item.cargo, date: containerRows[index].date.value
    }]));
    saving = true;
    generate.disabled = cancel.disabled = fields.inert = true;
    status.textContent = 'Salvando última versão…';
    try {
      await window.aesBrokerPdfEditor.saveDraft(data.order, 'vgm', {
        ...route, submitter: data.submitter, documentType: data.documentType,
        documentNumber: data.documentNumber, commonDate: commonDate.value, containers: savedContainers
      });
    } catch (error) {
      status.textContent = error.message;
      return;
    } finally {
      saving = false;
      generate.disabled = cancel.disabled = fields.inert = false;
    }
    status.textContent = 'Última versão salva · Booking ' + route.booking;
    window.aesPreviewPdf('Declaração VGM', ['vgm', data.order], Pdf => buildPdf(Pdf, data), (_, closePreview) => {
      closePreview();
      submitter.focus();
    });
  });
})();
