(() => {
  const templateUrl = page => new URL(`assets/house-bl/house-bl-${page}.svg?v=20261206-title`, document.baseURI).href;
  const esc = value => escContract(value ?? '');
  const lines = (...values) => values.filter(value => value != null && String(value).trim()).join('\n');
  const label = (title, value) => value ? title + ': ' + value : '';
  const party = (contact = {}) => typeof contact === 'string' ? contact : lines(
    contact.company, contact.address, contact.country, label('E-MAIL', contact.email),
    [label('TEL.', contact.phone), label('TAX ID', contact.tax)].filter(Boolean).join(' / '),
    label('PERSON OF CONTACT', contact.contact)
  );
  const format = (value, digits = 0) => new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  }).format(value);
  const withUnit = (number, unit) => number === '' ? '' : `${number} ${unit}`;
  const date = value => {
    const iso = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/);
    if (!iso) return value;
    const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
    return `${iso[3]} ${months[Number(iso[2]) - 1]} ${iso[1]}`;
  };
  function number(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return NaN;
    return Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) ? raw.replace(/,/g, '') : raw.replace(',', '.'));
  }
  function total(containers, field, digits, fallback) {
    if (!containers.length) {
      const value = number(fallback);
      return Number.isFinite(value) && value > 0 ? format(value, digits) : '';
    }
    const values = containers.map(container => number(container[field]));
    return values.every(value => Number.isFinite(value) && value > 0)
      ? format(values.reduce((sum, value) => sum + value, 0), digits) : '';
  }
  function containerValue(value, unit, digits) {
    const amount = number(value);
    return Number.isFinite(amount) && amount > 0 ? withUnit(format(amount, digits), unit) : '';
  }

  function customsReferences(details, savedBL, hsCode) {
    const reference = (title, ...values) => {
      const value = values.map(v => String(v ?? '').trim()).find(Boolean);
      return title + ':' + (value ? ' ' + value : '');
    };
    const productCodes = Array.isArray(details._products) ? [...new Set(details._products.map(row => String(row?.[2] ?? '').trim()).filter(Boolean))].join(' / ') : '';
    return lines(
      reference('HS CODE', productCodes, hsCode, savedBL.blf_ncm),
      'BRAZIL CUSTOMS REFERENCES:',
      reference('DU-E', details.due_number, details.due, savedBL.blf_due),
      reference('LPCO', details.lpco_number, details.lpco, savedBL.blf_lpco),
      reference('RUC', details.ruc, savedBL.blf_ruc)
    );
  }

  async function houseData(order) {
    const [weights, shipment] = await Promise.all([
      aesLoadBrokerDocumentCargo(order), loadPackingShipment(order)
    ]);
    const {details, booked, savedBL} = shipment;
    const exporter = lookupUserDetails(details.cExporter || order.exporter?.company, shipment.exporterId);
    const shipper = details.siShipper?.trim() ? lookupUserDetails(details.siShipper.trim()) : exporter;
    const carrierName = shipment.shippingLine || booked.brCarrierLegalName || booked.brLine || booked.carrier;
    const carrier = carrierName ? lookupUserDetails(carrierName) : {};
    const consignee = ({to_order:'TO ORDER',bank:'TO ORDER OF BANK'})[savedBL.blf_consignee_type]
      || (shipment.consignee.company ? shipment.consignee : lookupUserDetails(savedBL.blf_importer || order.importer?.company));
    const notify = shipment.notify1.company ? shipment.notify1 : lookupUserDetails(savedBL.blf_notify);
    const loading = booked.brPOL || savedBL.blf_port_loading || order.origin;
    const discharge = booked.brPOD || savedBL.blf_port_discharge || order.destiny;
    const containers = weights.containers.map(container => ({
        number: container.number || container.container,
        mark: [container.number || container.container, container.seal || container.carrierSeal, container.otherSeal].filter(Boolean).join(' / '),
        type: container.sizeType || container.containerType || order.containerType,
        bags: container.bagCount ?? container.items, net: container.netWeightKg ?? container.netWeight,
        gross: container.grossWeightKg ?? container.grossWeight, cbm: container.cbm
      }));
    const type = order.containerType || containers[0]?.type;
    const count = containers.length || order.containerQty || savedBL.blf_container_quantity;
    const packageType = savedBL.blf_package_type || 'BAGS';
    const packageCount = weights.bags == null ? '' : format(weights.bags);
    const packages = withUnit(packageCount, packageType);
    const gross = withUnit(weights.gross == null ? '' : format(weights.gross, 3), 'KG');
    const net = withUnit(weights.net == null ? '' : format(weights.net, 3), 'KG');
    const volume = withUnit(total(containers, 'cbm', 4, savedBL.blf_cbm), 'CBM');
    const removeIncoterms = value => String(value ?? '')
      .replace(/\b(?:incoterm\s*[:=]?\s*)?(?:EXW|FCA|FAS|FOB|CFR|CIF|CPT|CIP|DAP|DPU|DDP)\b/gi, '')
      .trim();
    const product = removeIncoterms(shipment.contractProduct || details.contractProduct || order.product);
    // Keep additional shipping instructions, but not duplicate product lines or
    // the separately generated customs reference block.
    const supplemental = removeIncoterms(details.siGoods)
      .split(/\r?\n/)
      .filter(line => !/^\s*(?:BRAZIL CUSTOMS REFERENCES|(?:NCM\s*\/\s*)?H\.?S\.?\s*CODE|NCM|DU-E|LPCO|RUC)\s*:/i.test(line))
      .map(line => line.trim())
      .filter(line => line && line.toUpperCase() !== product.toUpperCase())
      .join('\n');
    const cargo = lines(product, supplemental)
      .replace(/\b(?:(?:gross|net) weight total|total (?:gross|net) weight)\s*:?\s*[\d.,]+(?:\s*kgs?\b)?/gi,'')
      .replace(/\b(?:total (?:number of )?(?:bags|packages)|(?:bags|packages) total)\s*:?\s*[\d.,]+/gi,'').trim();
    const permit = details.siImportPermit || details.phytosanitary_import_permit || details.import_permit;
    const trade = String(savedBL.blf_freight_status || booked.freightStatus || '').trim().toUpperCase();
    const description = [
      lines(count && type ? String(count).padStart(2, '0') + 'x' + type : '', cargo),
      lines(packages, !details.siGoods ? order.packing : ''),
      lines(!/gross weight total/i.test(cargo) && gross ? lines('GROSS WEIGHT TOTAL:', gross) : '',
        !/net weight total/i.test(cargo) && net ? lines('NET WEIGHT TOTAL:', net) : ''),
      lines(!/acid (?:number|no\.?)/i.test(cargo) && details.siAcid ? lines('ACID NUMBER:', details.siAcid) : '',
        !/import permit/i.test(cargo) && permit ? lines('IMPORT PERMIT:', permit) : ''),
      !/\b(?:po\s*\/\s*lot|lot no)\b/i.test(cargo) ? label('PO / LOT NO.', savedBL.blf_po || order.order) : '',
      customsReferences(details, savedBL, shipment.hsCode),
      !/freight (?:prepaid|collect)/i.test(cargo) && /^(PREPAID|COLLECT)$/.test(trade) ? 'FREIGHT ' + trade : '',
      savedBL.blf_notes
    ].filter(Boolean).join('\n\n');
    const movement = booked.movementType || savedBL.blf_movement_type;
    return {
      exporter, movement, shipper:party(shipper), carrier:party(carrier), consignee:party(consignee),
      notify:party(notify), notify2:party(shipment.notify2), loading, discharge, description,
      booking:shipment.booking, bill:shipment.blNumber,
      receipt:savedBL.blf_place_receipt || booked.placeOfReceipt || loading,
      delivery:savedBL.blf_place_delivery || booked.placeOfDelivery || discharge,
      vessel:shipment.vessel, voyage:shipment.voyage,
      boardDate:date(savedBL.blf_onboard_date || booked.onBoardDate),
      issueDate:date(shipment.blDate), issuePlace:savedBL.blf_original_issue_place || booked.placeOfIssue,
      marks:lines(savedBL.blf_shipping_marks, ...containers.slice(0, 6).map(container => container.mark)),
      packages,gross,volume,containers,count,packageType,
      wood:label('WOOD PACKAGE', details.wood_packaging || savedBL.blf_wood_package),
      footer:[/^(PREPAID|COLLECT)$/.test(trade) ? 'OCEAN FREIGHT ' + trade : '', booked.serviceTerms || movement].filter(Boolean).join(' · '),
      packagesInWords:savedBL.blf_packages_in_words || (count ? count + ' CONTAINERS' : '')
    };
  }

  const field = (name, value, x, y, width, height, style = '', group = 'Conhecimento de embarque', row = '') =>
    `<div class="field ${style}" data-field="${esc(name)}" data-broker-field="${esc(name)}" data-broker-group="${esc(group)}" data-broker-row="${esc(row)}" style="left:${x}pt;top:${y}pt;width:${width}pt;height:${height}pt">${esc(value ?? '')}</div>`;
  const page = (index, body = '') => `<section class="sheet">
    <img class="template" alt="Bill of Lading template, page ${index}" src="${esc(templateUrl(index))}">${body}
  </section>`;
  const columns = [[40,108],[154,62],[221,183],[410,73],[487,69]];
  const continuationColumns = ['Marks and Numbers','Quantity and Type of Packages','Description of Goods','Gross Weight','Measurement'];
  const rowValues = (container, d) => [container.mark, containerValue(container.bags, d.packageType, 0), [d.movement, container.type].filter(Boolean).join(' / '),
    containerValue(container.gross, 'KG', 3), containerValue(container.cbm, 'CBM', 4)];

  function face(d) {
    const logo = aesExporterLogo(d.exporter.company);
    return page(1, [
      field('Bill of Lading No.', d.bill, 412, 55.5, 143, 10.5, 'bold'),
      field('Booking Ref.', d.booking, 412, 67, 143, 8, 'bold'),
      field('Shipper', d.shipper, 41, 71, 221, 61, 'middle'),
      field('Carrier', d.carrier, 272, 78, 281, 24, 'carrier'),
      field('Consignee', d.consignee, 41, 145, 221, 52, 'middle'),
      field('Notify Party', d.notify, 41, 209, 221, 51, 'middle'),
      field('Second Notify Party', d.notify2, 272, 273, 281, 47),
      field('Place of Receipt', d.receipt, 41, 271.7, 108, 6.4, 'single'),
      field('Port of Loading', d.loading, 156, 271.7, 107, 6.4, 'single'),
      field('Ocean Vessel', d.vessel, 41, 286.4, 108, 6.4, 'single'),
      field('Voyage No.', d.voyage, 156, 286.4, 107, 6.4, 'single'),
      field('Port of Discharge', d.discharge, 41, 302.9, 108, 6.4, 'single'),
      field('Place of Delivery', d.delivery, 156, 302.9, 107, 6.4, 'single'),
      '<div class="field center bold single" style="left:40pt;top:355pt;width:108pt;height:6.7pt">CONTAINER NO. / SEAL NO.:</div>',
      field('Marks and Numbers', d.marks, 40, 362, 108, 314, 'center bold'),
      field('Packages', d.packages, 154, 355, 62, 323, 'center bold'),
      field('Description of Goods', d.description, 223, 355, 180, 326, 'bold'),
      field('Gross Weight', d.gross, 410, 355, 73, 323, 'center bold'),
      field('Measurement', d.volume, 487, 355, 69, 323, 'center bold'),
      field('Wood Packaging', d.wood, 222, 682.5, 181, 6.6, 'center bold single'),
      field('Carrier Seal', d.carrier.split('\n')[0], 222, 690.4, 181, 6.2, 'center single'),
      field('Date Laden on Board', d.boardDate, 410, 697.5, 146, 6.2, 'center single'),
      field('Date of Issue', d.issueDate, 410, 782.4, 72, 6.2, 'center single'),
      field('Place of Issue', d.issuePlace, 486, 782.4, 70, 6.2, 'center single'),
      field('Freight and movement terms', d.footer, 40, 789.8, 515, 6.4, 'center bold single'),
      logo ? `<img class="company-logo" alt="Registered exporter logo" src="${esc(logo)}">` : ''
    ].join(''));
  }

  function continuation(d) {
    const table = d.containers.slice(0, 18).map((container, index) =>
      rowValues(container, d).map((value, column) => {
        const [left,width] = columns[column];
        return field(continuationColumns[column], value, left, 74 + index * 7, width, 6.7, 'center bold single', 'Contêiner ' + (index + 1), container.number);
      }).join('')
    ).join('');
    return page(2, table + field('Total Number of Containers and/or Packages', d.packagesInWords, 42, 246, 220, 26, 'bold'));
  }

  function appendix(d) {
    const extraRows = d.containers.slice(18).map(container =>
      `<tr data-broker-row="${esc(container.number)}">` + rowValues(container, d).map(value => '<td>' + esc(value) + '</td>').join('') + '</tr>'
    ).join('');
    return `<section class="appendix" data-has-containers="${extraRows ? 'yes' : 'no'}" ${extraRows ? '' : 'hidden'}><h2>Bill of Lading · Continuation</h2>
      <p>${esc(d.bill || d.booking)}</p>${extraRows ?
      '<table data-broker-table="Contêineres adicionais"><thead><tr>' + continuationColumns.map(title => '<th>' + title + '</th>').join('') + '</tr></thead><tbody>' + extraRows + '</tbody></table>' : ''}
      <div data-overflow-fields></div>
    </section>`;
  }

  function billHtml(order, data) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bill of Lading ${esc(order)}</title>
    <style>
    @page{size:A4;margin:0}
    *{box-sizing:border-box}
    body{margin:0;background:#e9edf2;color:#111;font-family:Arial,Helvetica,sans-serif}
    .sheet{position:relative;width:595.27pt;height:841.8pt;margin:12px auto;background:white;break-after:page}
    .template{position:absolute;inset:0;width:100%;height:100%}
    .field{position:absolute;font-size:5.1pt;line-height:6.9pt;letter-spacing:.49pt;white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden}
    .field.middle{align-content:center}
    .field.center{text-align:center}
    .field.bold{font-weight:700}
    .field.carrier{font-size:4.2pt;line-height:5.6pt}
    .field.single{line-height:6.15pt;white-space:pre}
    .company-logo{position:absolute;left:415pt;top:135pt;width:136pt;height:96pt;object-fit:contain}
    .appendix{width:595.27pt;margin:12px auto;padding:36pt;background:white;font-size:9pt;overflow-wrap:anywhere}
    .appendix p{white-space:pre-wrap}
    .appendix table{width:100%;border-collapse:collapse;table-layout:fixed}
    .appendix th,.appendix td{border:1px solid #bbb;padding:4px;text-align:left}
    .appendix thead{display:table-header-group}
    .appendix tr{break-inside:avoid}
    .print-bar{text-align:center;margin:10px}
    .print-bar button{padding:8px 14px}
    @media print{
      body{background:white}
      .sheet,.appendix{margin:0}
      .sheet:last-child{break-after:auto}
      .print-bar{display:none}
    }
    </style></head><body>
    <div class="print-bar"><button type="button" disabled>Salvar PDF</button></div>
    <main>${face(data)}${continuation(data)}${page(3)}${appendix(data)}</main>
    </body></html>`;
  }

  function fitFields(document) {
    const extra = document.querySelector('[data-overflow-fields]');
    extra.replaceChildren();
    extra.parentElement.hidden = extra.parentElement.dataset.hasContainers !== 'yes';
    for (const field of document.querySelectorAll('.field[data-field]')) {
      field.style.removeProperty('font-size');
      field.style.removeProperty('letter-spacing');
      const size = parseFloat(document.defaultView.getComputedStyle(field).fontSize);
      if (field.scrollHeight > field.clientHeight + 1 || field.scrollWidth > field.clientWidth + 1) {
        field.style.fontSize = (size * .88) + 'px';
        field.style.letterSpacing = '.15pt';
      }
      if (field.scrollHeight <= field.clientHeight + 1 && field.scrollWidth <= field.clientWidth + 1) continue;
      const heading = document.createElement('h3');
      heading.textContent = field.dataset.field;
      const text = document.createElement('p');
      text.textContent = field.textContent;
      extra.append(heading, text);
      extra.parentElement.hidden = false;
    }
  }

  window.generateCarrierStyleBL = async function (openEditor = false) {
    const order = brokerOrderData();
    if (!order.order) return notify('Selecione uma ordem para gerar a minuta do BL.');
    const preview = window.open('', '_blank');
    if (!preview) return notify('Permita pop-ups para visualizar a minuta do BL.');
    preview.document.body.textContent = 'Carregando Bill of Lading…';
    try {
      const data = await houseData(order);
      if (preview.closed) return;
      const doc = preview.document;
      doc.open();
      doc.write(billHtml(order.order, data));
      doc.close();
      await Promise.all([...doc.querySelectorAll('.template')].map(template => template.decode()));
      if (preview.closed) return;
      fitFields(doc);
      const button = doc.querySelector('.print-bar button');
      button.disabled = false;
      button.onclick = () => preview.print();
      await window.aesBrokerPdfEditor.attach(preview, {toolbar: '.print-bar', order: order.order, kind: 'bl', openEditor, onApply: () => fitFields(doc)});
    } catch (error) {
      if (!preview.closed) preview.document.body.textContent = 'Não foi possível abrir a minuta do BL. ' + error.message;
    }
  };
})();
