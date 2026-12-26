(() => {
  const title = 'DRAFT PARA UNITIZAÇÃO DE CARGA';
  const format = digits => new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  });
  const tareFormat = format(2);
  const weightFormat = format(3);
  const bagsFormat = new Intl.NumberFormat('pt-BR', {useGrouping: false, maximumFractionDigits: 0});

  function amount(value, formatter) {
    let raw = String(value ?? '').trim();
    if (raw.includes(',') && raw.includes('.')) {
      raw = raw.lastIndexOf(',') > raw.lastIndexOf('.') ? raw.replace(/\./g, '') : raw.replace(/,/g, '');
    }
    const number = Number(raw.replace(',', '.'));
    return Number.isFinite(number) && number > 0 ? formatter.format(number) : '';
  }

  async function issuedInvoices(order) {
    const client = window.aesSharedClient;
    if (!client) return [];
    const { data, error } = await client.from('aes_export_invoices')
      .select('container_numbers,invoice_number')
      .eq('order_number', order).eq('status', 'issued').order('invoice_number');
    if (error) throw Error('Não foi possível consultar as NF-e de exportação da ordem.');
    return data;
  }

  async function unitizationData(order) {
    const [shipment, {containers}, invoices] = await Promise.all([
      loadPackingShipment(order), aesLoadBrokerDocumentCargo(order), issuedInvoices(order.order)
    ]);
    if (!containers.length) throw Error('Cadastre os contêineres da ordem para emitir a minuta de unitização.');

    const { details, savedBL } = shipment;
    const exporter = lookupUserDetails(details.cExporter || order.exporter?.company, shipment.exporterId);
    const invoiceByContainer = new Map();
    for (const invoice of invoices) {
      if (!invoice.invoice_number) continue;
      for (const number of invoice.container_numbers || []) {
        if (!invoiceByContainer.has(number)) invoiceByContainer.set(number, new Set());
        invoiceByContainer.get(number).add(invoice.invoice_number);
      }
    }
    return {
      exporter,
      references: [
        ['BOOKING', shipment.booking], ['PO', order.order], ['PRODUTO', order.product || details.contractProduct],
        ['DU-E', details.due_number ?? details.due ?? savedBL.blf_due],
        ['CHAVE DE ACESSO', details.due_access_key ?? details.due_key],
        ['RUC', details.ruc ?? savedBL.blf_ruc]
      ],
      containers: containers.map(container => ({
        sourceNumber: container.number,
        number: container.number,
        tare: amount(container.tareKg ?? container.tare, tareFormat),
        seal: container.seal || container.carrierSeal,
        invoice: [...(invoiceByContainer.get(container.number) || [])].join(' / '),
        weight: amount(container.netWeightKg, weightFormat),
        gross: amount(container.grossWeightKg, weightFormat),
        bags: amount(container.bagCount ?? container.items ?? container.bags, bagsFormat)
      }))
    };
  }

  function buildPdf(Pdf, { exporter, references, containers }, order) {
    const doc = new Pdf({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    doc.setProperties({ title: title + ' - ' + order });
    const left = 12;
    const right = 198;
    const bottom = 285;
    const lineHeight = 3.1;
    const widths = [29, 23, 26, 25, 29, 29, 25];
    const referenceWidths = [34, 152];
    const columns = ['CONTÊINER', 'TARA', 'LACRE', 'NF-e', 'P. LÍQUIDO', 'P. BRUTO', 'SACAS'];
    let y = 12;

    function font(bold = false) {
      doc.setFont('courier', bold ? 'bold' : 'normal').setFontSize(8);
    }

    function wrap(value, width) {
      return doc.splitTextToSize(String(value ?? ''), width - 3);
    }

    function row(values, cellWidths, { bold = false, rightFrom = values.length, border = true } = {}) {
      font(bold);
      const cells = values.map((value, index) => wrap(value, cellWidths[index]));
      const height = Math.max(1, ...cells.map(lines => lines.length)) * lineHeight + 1;
      let x = left;
      cells.forEach((lines, index) => {
        const width = cellWidths[index];
        const alignRight = index >= rightFrom;
        if (border) doc.rect(x, y, width, height);
        doc.text(lines, alignRight ? x + width - 1.5 : x + 1.5, y + 3, { align: alignRight ? 'right' : 'left', lineHeightFactor: 1.1 });
        x += width;
      });
      y += height;
    }

    function heading() {
      doc.setFillColor('#fff176').rect(left, y, right - left, 4.6, 'F');
      font(true);
      doc.text(title, (left + right) / 2, y + 3.2, { align: 'center' });
      y += 6.5;
    }

    doc.setDrawColor('#151515').setLineWidth(0.18);
    heading();
    const contact = [exporter.email && 'E-MAIL: ' + exporter.email, exporter.phone && 'TEL.: ' + exporter.phone].filter(Boolean).join('   ');
    const address = [exporter.company, exporter.address, exporter.country, contact, exporter.tax && 'CNPJ: ' + exporter.tax].filter(Boolean).join('\n');
    row(['EXPORTADOR:', address], referenceWidths, { border: false });
    y += 3;
    for (const [label, value] of references) row([label + ':', value], referenceWidths);
    y += 4;

    row(columns, widths, { bold: true });
    for (const container of containers) {
      const values = [container.number, container.tare, container.seal, container.invoice, container.weight, container.gross, container.bags];
      font();
      const lines = Math.max(1, ...values.map((value, index) => wrap(value, widths[index]).length));
      if (y + (lines + 1) * lineHeight + 2 > bottom) {
        doc.addPage();
        y = 12;
        heading();
        row(references.find(([label]) => label === 'PO'), referenceWidths);
        y += 4;
        row(columns, widths, { bold: true });
      }
      row(values, widths, { rightFrom: 4 });
      row(['TOTAL', container.weight, container.gross, container.bags], [103, 29, 29, 25], { bold: true, rightFrom: 0 });
    }
    return doc.output('blob');
  }

  function editableUnitizationFields({exporter, references, containers}) {
    const field = (label, value, update, group, identity = group) => ({
      label, value: String(value ?? ''), update, group, key: JSON.stringify([identity, label])
    });
    return [
      ...[['Empresa', 'company'], ['Endereço', 'address'], ['País', 'country'], ['E-mail', 'email'],
        ['Telefone', 'phone'], ['CNPJ', 'tax']].map(([label, key]) =>
          field(label, exporter[key], value => { exporter[key] = value; }, 'Exportador')),
      ...references.map(reference =>
        field(reference[0], reference[1], value => { reference[1] = value; }, 'Referências')),
      ...containers.flatMap((container, index) =>
        [['Número', 'number'], ['Tara', 'tare'], ['Lacre', 'seal'], ['NF-e', 'invoice']].map(([label, key]) =>
            field(label, container[key], value => { container[key] = value; },
              'Contêiner ' + (index + 1), container.sourceNumber)))
    ];
  }

  window.generateBrokerUnitization = () => {
    const { loadDraft, saveDraft, editFields } = window.aesBrokerPdfEditor;
    const order = brokerOrderData();
    if (!order.order) return notify('Selecione uma ordem para emitir a minuta de unitização.');
    const kind = 'unitization';
    const data = Promise.all([unitizationData(order), loadDraft(order.order, kind)]).then(([record, version]) => {
      for (const field of editableUnitizationFields(record)) {
        if (Object.hasOwn(version?.fields || {}, field.key)) field.update(version.fields[field.key]);
      }
      return record;
    });
    return window.aesPreviewPdf('Minuta de unitização', ['unitizacao', order.order],
      async Pdf => buildPdf(Pdf, await data, order.order), async refresh => {
        editFields(document, editableUnitizationFields(await data), {
          persist: changes => saveDraft(order.order, kind, changes),
          onApply: refresh
        });
      });
  };
})();
