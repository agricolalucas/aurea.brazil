(() => {
  const esc = value => escContract(value ?? '');
  const lines = (...values) => values.filter(value => value != null && String(value).trim()).join('\n');
  const labeled = (label, value) => value ? label + ': ' + value : '';
  const party = (company = {}, ...extra) => lines(
    company.company, company.address, company.country, labeled('TAX ID', company.tax),
    labeled('TEL.', company.phone), labeled('EMAIL', company.email), labeled('CONTACT', company.contact), ...extra
  );
  const number = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
  const format = value => Number(value) > 0 ? number.format(value) : '';
  const date = value => {
    const match = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
  };

  function contractCrop(details) {
    const clean=value=>{const text=String(value??'').trim().replace(/^(?:crop|safra)\s*:?\s*/i,'');return /^(?:19|20)\d{2}(?:[ /-](?:(?:19|20)?\d{2}))?$/.test(text)?text:''};
    for(const key of ['contractCropYear','contractCrop','contractYear','crop','cropYear','safra','year']){
      const value=clean(details[key]);if(value)return value;
    }
    // Older contract snapshots stored the Year input at one of these field positions.
    const legacy=[...new Set(['field_29','field_33','field_34'].map(key=>clean(details[key])).filter(Boolean))];
    if(legacy.length===1)return legacy[0];
    const text=String(details.contractDescription||'').match(/\b(?:crop|safra)\s*:?\s*((?:19|20)\d{2}(?:[ /-](?:(?:19|20)?\d{2}))?)/i)?.[1];
    return clean(text);
  }

  async function certificateData(order) {
    const [shipment, weights] = await Promise.all([
      loadPackingShipment(order), aesLoadBrokerDocumentCargo(order)
    ]);
    const {details, booked, savedBL, program} = shipment;
    await window.aesOperationalCalendar?.refresh?.();
    const sharedProgram=window.aesOperationalCalendar?.read?.('aesShippingPrograms')?.find(item=>item.order===order.order)||{};
    const currentProgram={...program,...sharedProgram};
    const fumigation=window.aesFumigationTaskData?.(order.order,currentProgram)||{};
    const effectiveProgram={...currentProgram,...fumigation};
    const containers = weights.containers;
    const sum = (keys, fallback) => {
      if (!containers.length) return format(fallback);
      const values = containers.map(item => Number(keys.map(key => item[key]).find(value => value != null && value !== '')));
      return values.every(value => Number.isFinite(value) && value > 0)
        ? format(values.reduce((total, value) => total + value, 0))
        : '';
    };
    const acid = details.siAcid;
    const permit = details.siImportPermit || details.phytosanitary_import_permit || details.import_permit;
    const exporter = details.siShipper?.trim()
      ? lookupUserDetails(details.siShipper.trim())
      : lookupUserDetails(details.cExporter || order.exporter?.company, shipment.exporterId);
    const consigneeType = savedBL.blf_consignee_type;
    const bags = weights.bags == null ? '' : format(weights.bags);
    const loading = booked.brPOL || order.origin;
    const discharge = booked.brPOD || order.destiny;
    return {
      order, details, program: effectiveProgram, exporter, importer: order.importer,
      consigneeName: consigneeType === 'to_order' ? 'TO ORDER' : consigneeType === 'bank' ? 'TO ORDER OF BANK' : party(shipment.consignee),
      notify: party(shipment.notify1, labeled('ACID NO.', acid), labeled('IMPORT PERMIT', permit)),
      alsoNotify: party(shipment.notify2), acid, permit, loading, discharge,
      originCountry: details.country_of_origin || exporter?.country,
      destinationCountry: details.country_of_destination || details.destination_country || details.contractDestinationCountry || order.importer?.country,
      vessel: shipment.vessel, voyage: shipment.voyage,
      bill: shipment.blNumber,
      product: order.description || order.product || details.siGoods,
      originProduct: shipment.contractProduct || details.contractProduct || order.product || '',
      originHsCode: details.contractHsCode || '',
      crop: contractCrop(details),
      hsCode: shipment.hsCode || savedBL.blf_ncm,
      packages: [bags && bags + ' BAGS', order.packing].filter(Boolean).join(' · '),
      containerCount: containers.length || order.containerQty,
      containerList: containers.map(item => item.number || item.container).join(' / '),
      gross: weights.gross == null ? '' : format(weights.gross),
      net: weights.net == null ? '' : format(weights.net),
      lpco: String(details.lpco_number ?? '').trim()
    };
  }

  const field = (label, value, className = '') => `<div class="field ${className}"><b>${label}</b><div data-broker-field="${esc(label || 'Additional declaration')}">${esc(value)}</div></div>`;
  const band = label => `<div class="band">${label}</div>`;
  const kg = value => value && value + ' KG';
  const row = (label, value) => `<tr><th scope="row">${label}</th><td>${esc(value)}</td></tr>`;
  const rows = values => values.map(([label, value]) => row(label, value)).join('');

  function originTitle(d) {
    const explicitCountry = d.details.country_of_destination || d.details.destination_country || d.details.contractDestinationCountry;
    const egypt = /(?:\b(?:egypt|egito|egy|damietta|alexandria|dekheila|port said)\b|\bEG\s?[A-Z]{3}\b|مصر)/i;
    const port = String(d.discharge || '').trim();
    const destination = explicitCountry || (egypt.test(port) ? port : '') || port.split(',').slice(1).pop()?.trim() || d.destinationCountry;
    return egypt.test(destination || '') || /^eg$/i.test(destination || '')
      ? 'MERCOSUR - EGYPT CERTIFICATE OF ORIGIN'
      : 'CERTIFICATE OF ORIGIN';
  }

  function origin(d) {
    const {details, order} = d;
    const issuer = 'Federação das Indústrias do Estado do Paraná\nAv. Cândido de Abreu, 200 Térreo\nPARANAGUÁ PR BRAZIL\nZip Code: 80530-902\nPhone: 41 32719112\nFax: 41 32719121';
    const remarks = [
      labeled('PORT OF LOADING', d.loading), labeled('PORT OF DISCHARGE', d.discharge), labeled('VESSEL', d.vessel), labeled('VOYAGE', d.voyage),
      labeled('B/L', d.bill), labeled('ACID NO.', d.acid), labeled('IMPORT PERMIT', d.permit),
      labeled('TOTAL NUMBER OF BAGS', d.packages), labeled('TOTAL NET WEIGHT', kg(d.net)),
      labeled('TOTAL GROSS WEIGHT', kg(d.gross)), labeled('LIST OF CONTAINERS', d.containerList), order.notes
    ].filter(Boolean).join(' / ');
    return `<main class="origin">
      <h1>${originTitle(d)}</h1>
      <div class="form">
        <div class="origin-watermark" aria-hidden="true">NÃO VÁLIDO</div>
        <div class="grid two origin-shipper">
          ${field('1. Exporter (name, address, country)', party(d.exporter))}
          ${field('Certificate #', details.origin_certificate_number)}
        </div>
        <div class="grid two origin-importer">
          ${field('2. Importer (name, address, country)', party(d.importer))}
          ${field('Certifying Authority', issuer)}
        </div>
        <div class="grid two origin-routing">
          ${field('3. Port of Shipment (Optional)', d.loading)}
          <div>
            <div class="grid two">
              ${field('4. Country of Origin', d.originCountry)}
              ${field('5. Country of Destination', d.destinationCountry)}
            </div>
            ${field('6. Commercial Invoice', [labeled('Number', details.commercial_invoice_number || order.order),
              labeled('Date', date(details.commercial_invoice_date))].filter(Boolean).join('     '))}
          </div>
        </div>
        <table class="origin-goods" data-broker-table="Mercadoria">
          <colgroup><col style="width:10%"><col style="width:62%"><col style="width:11%"><col style="width:17%"></colgroup>
          <thead><tr><th>7. Tariff item number</th><th>8. Goods Description</th><th>9. Origin Criteria</th><th>10. Gross Mass (Kg) or other Measure (litres, m³, etc)</th></tr></thead>
          <tbody><tr><td>${esc(String(d.originHsCode || '').replace(/\D/g, '').slice(0, 6))}</td><td>${esc(lines(d.originProduct, 'HS Code : '+(d.originHsCode||'—')+'  CROP : '+(d.crop||'—')))}</td><td>${esc(details.origin_criterion)}</td><td>${esc(kg(d.gross))}</td></tr></tbody>
        </table>
        ${field('11. Remarks:', remarks, 'origin-remarks')}
        ${band('CERTIFICATE OF ORIGIN')}
        <div class="grid two signatures">
          <div class="field"><b>12. Statement by exporter:</b><p>I, the undersigned, declare that the goods described above meet the conditions required for the issuance of this Certificate of Origin.</p><p>Place and Date:</p><span>Stamp and Signature</span></div>
          <div class="field"><b>13. Certification Authority certifies that:</b><p>This is to certify the authenticity of the preceding statement in accordance with the applicable regulations.</p><p>Place and Date:</p><span>Stamp and Signature</span></div>
        </div>
      </div>
    </main>`;
  }

  // Resolve botanical species against the contract product, not the Incoterm.
  // A manually supplied botanical name is retained; ambiguous names stay blank.
  function contractBotanicalName(product, explicit) {
    const manual = String(explicit ?? '').trim();
    if (manual) return manual;
    const name = String(product ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!name) return '';
    const blackMung = /\b(?:black matpe|black mapte|black gram|black mung|urad|vigna mungo)\b/.test(name);
    const species = [
      [/\b(?:popcorn|pop corn|milho|maize|corn|zea mays)\b/.test(name), 'Zea mays L.'],
      [/\b(?:peanuts?|penauts?|amendoim|mani|groundnuts?|arachis hypogaea)\b/.test(name), 'Arachis hypogaea L.'],
      [/\b(?:sesame|gergelim|sesamum indicum|k3 variety)\b/.test(name), 'Sesamum indicum L.'],
      [/\b(?:chia|salvia hispanica)\b/.test(name), 'Salvia hispanica L.'],
      [!blackMung && /\b(?:mung beans?|green mung|green gram|feijao mungo|vigna radiata)\b/.test(name), 'Vigna radiata (L.) R.Wilczek'],
      [blackMung, 'Vigna mungo (L.) Hepper'],
      [/\b(?:adzuki|azuki|aduki|vigna angularis)\b/.test(name), 'Vigna angularis (Willd.) Ohwi & H.Ohashi'],
      [/\b(?:cowpea|cowpeas|cow pea|black eyed peas?|black eye beans?|feijao caupi|feijao de corda|feijao fradinho|vigna unguiculata)\b/.test(name), 'Vigna unguiculata (L.) Walp.'],
      [/\b(?:carioca|kidney beans?|red dark beans?|dark red beans?|black beans?|feijao preto|feijao vermelho|cranberry beans?|common beans?|phaseolus vulgaris)\b/.test(name), 'Phaseolus vulgaris L.']
    ].filter(([matched]) => matched);
    return species.length === 1 ? species[0][1] : '';
  }


  // Translate only recognized product names; never infer a different commodity.
  const phytoNameKey = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
  const phytoCountryPairs = [
    ['EGYPT','EGITO','EG'],['BRAZIL','BRASIL','BR'],['TURKEY','TURQUIA','TR','TÜRKIYE'],
    ['UNITED ARAB EMIRATES','EMIRADOS ÁRABES UNIDOS','AE','UAE'],['INDIA','ÍNDIA','IN'],
    ['CHINA','CHINA','CN'],['VIETNAM','VIETNÃ','VN','VIET NAM','VIETNAME'],
    ['SPAIN','ESPANHA','ES'],['GERMANY','ALEMANHA','DE'],['FRANCE','FRANÇA','FR'],
    ['UNITED STATES','ESTADOS UNIDOS','US','USA','UNITED STATES OF AMERICA'],
    ['PORTUGAL','PORTUGAL','PT'],['KUWAIT','KUWAIT','KW','KUAIT'],
    ['PERU','PERU','PE'],['INDONESIA','INDONÉSIA','ID'],['ARGENTINA','ARGENTINA','AR'],
    ['PARAGUAY','PARAGUAI','PY'],['URUGUAY','URUGUAI','UY'],['CHILE','CHILE','CL'],
    ['UNITED KINGDOM','REINO UNIDO','GB','UK'],['SAUDI ARABIA','ARÁBIA SAUDITA','SA'],
    ['SOUTH AFRICA','ÁFRICA DO SUL','ZA'],['SOUTH KOREA','COREIA DO SUL','KR'],
    ['JAPAN','JAPÃO','JP'],['MEXICO','MÉXICO','MX'],['NETHERLANDS','PAÍSES BAIXOS','NL','HOLLAND','HOLANDA']
  ];
  const phytoCountry = value => {
    const raw=String(value??'').trim(); if(!raw)return '';
    const key=phytoNameKey(raw);
    const pair=phytoCountryPairs.find(row=>row.some(name=>phytoNameKey(name)===key));
    if(pair)return pair[0]+'/'+pair[1];
    if(raw.includes('/'))return raw;
    // Match other country names in either language using locale region data.
    try {
      const en=new Intl.DisplayNames(['en'],{type:'region',fallback:'none'});
      const pt=new Intl.DisplayNames(['pt-BR'],{type:'region',fallback:'none'});
      for(let a=65;a<=90;a++)for(let b=65;b<=90;b++){
        const code=String.fromCharCode(a,b), english=en.of(code), portuguese=pt.of(code);
        if(english&&portuguese&&[code,english,portuguese].some(name=>phytoNameKey(name)===key))
          return english.toUpperCase()+'/'+portuguese.toUpperCase();
      }
    } catch (_) {}
    return raw;
  };
  const phytoProductPairs = [
    ['POPCORN','MILHO PIPOCA','POP CORN','POPCORN MAIZE','MILHO DE PIPOCA','MILHO PARA PIPOCA'],
    ['PEANUTS','AMENDOIM','PEANUT','PENAUTS','GROUNDNUTS'],
    ['BRAZILIAN RAW PEANUT','AMENDOIM CRU BRASILEIRO','BRAZILIAN RAW PEANUTS'],
    ['RAW PEANUTS','AMENDOIM CRU','RAW PEANUT'],
    ['BLANCHED PEANUTS','AMENDOIM BLANCHEADO','BLANCHED PEANUT'],
    ['IN-SHELL PEANUTS','AMENDOIM COM CASCA','INSHELL PEANUTS','PEANUTS IN SHELL'],
    ['SESAME','GERGELIM','SESAME SEEDS','SEMENTES DE GERGELIM'],
    ['HULLED SESAME','GERGELIM DESCASCADO','HULLED SESAME SEEDS'],
    ['NATURAL SESAME','GERGELIM NATURAL','NATURAL SESAME SEEDS'],
    ['ROASTED SESAME','GERGELIM TORRADO','ROASTED SESAME SEEDS'],
    ['BLACK SESAME','GERGELIM PRETO','BLACK SESAME SEEDS'],
    ['CHIA','CHIA','CHIA SEEDS','SEMENTES DE CHIA'],
    ['GREEN MUNG BEANS','FEIJÃO MUNGO VERDE','GREEN MUNG','MUNG BEANS','MUNG BEAN','FEIJÃO MUNGO'],
    ['BLACK MATPE','FEIJÃO MUNGO PRETO','BLACK MAPTE','BLACK GRAM','BLACK MUNG'],
    ['COWPEA','FEIJÃO CAUPI','COWPEAS','FEIJÃO DE CORDA'],
    ['BLACK EYE BEANS','FEIJÃO FRADINHO','BLACK EYED PEAS','BLACK EYE BEAN'],
    ['BROWN EYE BEANS','FEIJÃO CAUPI OLHO MARROM','BROWN EYE BEAN'],
    ['BLACK BEANS','FEIJÃO PRETO','BLACK BEAN'],
    ['DARK BEANS','FEIJÃO ESCURO','DARK BEAN'],
    ['RED KIDNEY BEANS','FEIJÃO VERMELHO','RED KIDNEY BEAN'],
    ['DARK RED KIDNEY BEANS','FEIJÃO VERMELHO ESCURO','DARK RED KIDNEY BEAN'],
    ['LIGHT SPECKLED KIDNEY BEANS','FEIJÃO RAJADO CLARO','LSKB'],
    ['LIGHT KIDNEY BEANS','FEIJÃO CLARO'],
    ['CRANBERRY BEANS','FEIJÃO CRANBERRY','CRANBERRY BEAN'],
    ['ADZUKI BEANS','FEIJÃO AZUKI','ADZUKI','AZUKI','ADUKI'],
    ['CARIOCA BEANS','FEIJÃO CARIOCA','CARIOCA']
  ];
  const phytoProduct = value => {
    const raw=String(value??'').trim(); if(!raw)return '';
    const key=phytoNameKey(raw);
    const pair=phytoProductPairs.find(row=>row.some(name=>phytoNameKey(name)===key));
    return pair ? pair[0]+' / '+pair[1] : raw;
  };
  const phytoPdfTitle = order => '06. PHYTOSANITARY CERTIFICATE_PO '+String(order??'').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-');

  function phyto(d, language='bilingual') {
    const {details, program} = d;
    const pt = language === 'pt';
    const label = text => pt ? text.split(' / ')[0] : text;
    const phytoField = (name,value,cls='') => {
      const markup=field(label(name),value,cls);
      return /^1\. Para:/.test(name) ? markup.replace('data-broker-field="'+esc(label(name))+'"','data-broker-field="País de destino (EN/PT)"') : markup;
    };
    const phytoBand = name => band(label(name));
    const portugueseCountry = phytoCountry;
    const localizedParty = (company={}, ...extra) => pt ? lines(company.company,company.address,portugueseCountry(company.country),labeled('IDENTIFICAÇÃO FISCAL',company.tax),labeled('TEL.',company.phone),labeled('E-MAIL',company.email),labeled('CONTATO',company.contact),...extra) : party(company,...extra);
    const transport = details.transport_mode || (d.containerCount || d.vessel ? 'MARITIME' : '');
    const localTransport = pt ? ({MARITIME:'MARÍTIMO',SEA:'MARÍTIMO',ROAD:'RODOVIÁRIO',AIR:'AÉREO',RAIL:'FERROVIÁRIO'}[String(transport).trim().toUpperCase()]||transport) : transport;
    const localNumber = value => {
      if(!pt||!value)return value;
      const amount=Number(String(value).replace(/,/g,''));
      return Number.isFinite(amount)?amount.toLocaleString('pt-BR',{maximumFractionDigits:3}):value;
    };
    const packages=pt?String(d.packages||'').replace(/^([\d,.]+)\s+BAGS\b/i,(_,amount)=>localNumber(amount)+' SACAS').replace(/\bBAGS\b/gi,'SACAS'):d.packages;
    const net=kg(localNumber(d.net));

    const emblem = new URL('assets/certificates/phyto-emblem.png', document.baseURI).href;
    const showTreatment=program.fumigationDocumentType==='certificate';
    const fumigationDuration = showTreatment?[program.fumigationExposureTime, program.fumigationTemperature].filter(Boolean).join(' / '):'';
    // Treatment fields are sourced only from the saved fumigation task.
    // Do not expose them to saved PDF overrides, especially for declarations.
    const treatmentField=(label,value)=>`<div class="field"><b>${pt?label.split(' / ')[0]:label}</b><div>${esc(showTreatment?value:'')}</div></div>`;
    return `<main class="phyto">
      <div class="form government">
        <img class="phyto-logo" alt="Brasão do Brasil" src="${esc(emblem)}">
        <h1>CERTIFICADO FITOSSANITÁRIO${pt?'':'<br><strong>PHYTOSANITARY CERTIFICATE</strong>'}</h1>
        <div class="serial">Nº <span data-broker-field="LPCO Nº">${esc(d.lpco)}</span></div>
        <p>MINISTÉRIO DA AGRICULTURA, PECUÁRIA E ABASTECIMENTO<br>DEPARTAMENTO DE SANIDADE VEGETAL<br>
          ORGANIZAÇÃO NACIONAL DE PROTEÇÃO FITOSSANITÁRIA DO BRASIL${pt?'':'<br><b>PLANT PROTECTION ORGANIZATION OF BRAZIL</b>'}</p>
      </div>
      <div class="form">${phytoField('1. Para: Organização Nacional de Proteção Fitossanitária de: / To: Plant Protection Organization(s) of', portugueseCountry(d.destinationCountry))}</div>
      ${phytoBand('DESCRIÇÃO DO ENVIO / DESCRIPTION OF CONSIGNMENT')}
      <div class="form">
        <div class="grid two phyto-parties">
          ${phytoField('2. Nome e endereço do exportador / Name and address of exporter', localizedParty(d.exporter))}
          ${phytoField('3. Nome e endereço do destinatário declarado / Declared name and address of consignee', localizedParty(d.importer, labeled(pt?'Nº ACID':'ACID NO.', d.acid)))}
        </div>
        <div class="grid three">
          ${phytoField('4. Lugar de Origem / Place of Origin', portugueseCountry(details.place_of_origin || d.originCountry))}
          ${phytoField('5. Meios de transporte declarados / Declared means of conveyance', localTransport)}
          ${phytoField('6. Ponto de ingresso declarado / Declared point of entry', d.discharge)}
        </div>
        <div class="grid two consignments">
          ${phytoField('7. Número e descrição dos volumes / Number and description of packages', packages)}
          ${phytoField('8. Nome do produto e quantidade declarada / Name of produce and quantity declared', lines(d.phytoRegisteredName || phytoProduct(d.originProduct), labeled(label('PESO LÍQUIDO / NET WEIGHT'), net)))}
          ${phytoField('9. Marcas distintivas / Distinguishing marks', lines([labeled(label('NAVIO / VESSEL'), d.vessel), labeled(label('VIAGEM / VOYAGE'), d.voyage), labeled('BL', d.bill)].filter(Boolean).join(' · '), labeled(pt?'CONTÊINERES':'CONTAINERS', d.containerList)))}
          ${phytoField('10. Nome científico dos vegetais / Botanical name of plants', contractBotanicalName(d.originProduct, details.botanical_name))}
        </div>
        <div class="field phyto-statement"><b>${label('11. Declaração / Statement')}</b>
          Pelo presente certifica-se que os vegetais, seus produtos ou outros artigos regulamentados aqui descritos foram inspecionados e/ou analisados de acordo com os procedimentos oficiais adequados e cumprem os requisitos fitossanitários da parte contratante importadora.${pt?'':'<br>This is to certify that the plants, plant products or other regulated articles described herein have been inspected and/or tested according to appropriate official procedures and conform with the current phytosanitary requirements of the importing contracting party.'}
        </div>
      </div>
      ${phytoBand('DECLARAÇÃO ADICIONAL / ADDITIONAL DECLARATION')}
      <div class="form phyto-declaration">${phytoField('', lines(details.siAdditionalDeclaration, labeled(label('Licença de Importação / Import Permit'), d.permit)))}</div>
      ${phytoBand('TRATAMENTO DE DESINFESTAÇÃO E/OU DESINFECÇÃO / DISINFESTATION AND/OR DISINFECTION TREATMENT')}
      <div class="form">
        <div class="grid treatment">
          ${treatmentField('12. Data do tratamento / Date of treatment', date(program.fumigationDate))}
          ${treatmentField('13. Produto Químico (ingrediente ativo) / Chemical (active ingredient)', details.fumigation_active_ingredient || program.fumigationTreatment)}
          ${treatmentField('14. Concentração / Concentration', program.fumigationDosage)}
          ${treatmentField('15. Duração e Temperatura / Duration and Temperature', fumigationDuration)}
        </div>
        <div class="grid two">
          ${treatmentField('16. Tratamento / Treatment', program.fumigationTreatment ? label('FUMIGAÇÃO / FUMIGATION') : '')}
          ${treatmentField('17. Informação Adicional / Additional Information', details.fumigation_additional_information)}
        </div>
      </div>
      <div class="form phyto-issue">
        ${phytoField('18. Carimbo da Organização / Stamp of Organization', '', 'stamp')}
        ${phytoField('19. Lugar de Expedição / Place of Issue', '')}
        ${phytoField('20. Data de Emissão / Date of Issue', '')}
        ${phytoField('21. Nome do Fiscal Federal Agropecuário Autorizado / Name of Authorized Officer', '', 'officer')}
        ${phytoField('22. Assinatura do Fiscal Federal Agropecuário Autorizado / Signature of Authorized Officer', '')}
        ${phytoField('23. Nº de Registro COSAVE / COSAVE Registration Number', '')}
        <div class="field phyto-legal">O Departamento de Sanidade Vegetal, seus funcionários e representantes isentam-se de responsabilidade econômica e/ou comercial resultante deste certificado.${pt?'':'<br><b>No financial liability with respect to this certificate shall attach to Departamento de Sanidade Vegetal or to any of its officers or representatives.</b>'}</div>
      </div>
    </main>`;
  }

  function fumigation(d, declaration = false) {
    const {details, order, program} = d;
    if (declaration && program.fumigationDocumentType !== 'declaration') throw Error('Selecione Declaração na tarefa de fumigação desta ordem.');
    const treatmentLocation = details.fumigation_location || program.fumigationLocation;
    const endDate = program.conclusionDate || program.fumigationConclusionDate;
    const endTime = program.conclusionTime || program.fumigationConclusionTime;
    const conclusion = [endDate !== program.fumigationDate ? date(endDate) : '', endTime].filter(Boolean).join(' ');
    const timeRow = (start, end) => `<tr class="times"><th scope="row">START TIME</th><td>${esc(start)}</td><th scope="row">CONCLUSION</th><td>${esc(end)}</td></tr>`;
    const treatmentRow = (label, value) => `<tr><th scope="row">${label}</th><td colspan="3">${esc(value)}</td></tr>`;
    return `<main class="fumigation">
      <h1>${declaration?'FUMIGATION DECLARATION / DECLARAÇÃO DE FUMIGAÇÃO':'FUMIGATION / FUMIGAÇÃO'}</h1>
      <p class="fumigation-number"><b>No <span data-broker-field="${declaration?'Número da declaração':'Número do certificado'}">${esc(declaration?details.fumigation_declaration_number:details.fumigation_certificate_number)}</span></b></p>
      ${declaration?'<p><b>Fumigation details for the shipment identified below — draft for verification and signature by the responsible company.</b></p>':'<p><b>We hereby certify that the undermentioned goods, installations or accommodations are treated according to international regulations and under the supervision of the Ministry of Agriculture.</b></p>'}
      <table class="fumigation-shipment" data-broker-table="Embarque"><tbody>${rows([
        ['VESSEL', d.vessel], ['VOYAGE', d.voyage], ['SHIPPER', party(d.exporter)], ['DESCRIPTION OF GOODS', d.product],
        ['QUANTITY OF PACKAGES', [d.packages, d.containerCount && 'IN ' + d.containerCount + ' CONTAINERS'].filter(Boolean).join(', ')],
        ['GROSS WEIGHT', kg(d.gross)], ['NET WEIGHT', kg(d.net)], ['PORT OF LOADING', d.loading],
        ['PORT OF DISCHARGE', d.discharge], ['CONSIGNEE', d.consigneeName], ['NOTIFY', d.notify],
        ['ALSO NOTIFY', d.alsoNotify], ['HOUSE BILL OF LADING', d.bill], ['LOT NUMBER', order.order], ['H.S. CODE', d.hsCode]
      ])}</tbody></table>
      <table class="fumigation-treatment" data-broker-table="Tratamento"><colgroup><col style="width:27.5%"><col style="width:26%"><col style="width:20%"><col style="width:26.5%"></colgroup><tbody>
        ${declaration?treatmentRow('FUMIGATION COMPANY',program.fumigationCompany):''}
        ${treatmentRow('DATE OF FUMIGATION', date(program.fumigationDate))}
        ${timeRow(program.fumigationTime, conclusion)}
        ${treatmentRow('DATE OF VENTILATION', date(details.fumigation_ventilation_date || program.fumigationVentilationDate || program.conclusionDate))}
        ${timeRow(details.fumigation_ventilation_start || program.fumigationVentilationTime, details.fumigation_ventilation_end || program.fumigationVentilationConclusionTime)}
        ${treatmentRow('LOCAL OF TREATMENT', treatmentLocation)}
        ${treatmentRow('PLACE', details.fumigation_address || program.fumigationAddress)}
        ${treatmentRow('TYPE OF FUMIGANT', program.fumigationTreatment)}
        ${treatmentRow('DOSAGE', program.fumigationDosage)}
        ${treatmentRow('TEMPERATURE', program.fumigationTemperature)}
        ${treatmentRow('EXPOSURE TIME', program.fumigationExposureTime)}
        ${treatmentRow('CONTAINERS NUMBERS', d.containerList)}
      </tbody></table>
      <p class="fumigation-issue">Place and date: <span data-broker-field="Place and date">${esc([details.fumigation_issue_place, date(details.fumigation_issue_date)].filter(Boolean).join(', '))}</span></p>
      ${declaration?'<p style="margin-top:28px;text-align:right">____________________________________<br>Responsible company / Authorized signature</p>':''}
    </main>`;
  }

  function certificateHtml(title, markup, paper, language='en') {
    return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      @page{size:${paper};margin:8mm 10mm}
      *{box-sizing:border-box}
      body{margin:12px auto;width:min(190mm,calc(100% - 24px));font:9px/1.22 Arial,Helvetica,sans-serif;color:#111}
      h1{font-size:12px;text-align:center;margin:0 0 4px}
      p{margin:6px 0}
      table{border-collapse:collapse;width:100%;table-layout:fixed}
      th,td{border:1px solid #111;padding:3px 5px;overflow-wrap:anywhere}
      td,.field>div{white-space:pre-wrap;overflow-wrap:anywhere}
      .form{border:1px solid #111}
      .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
      .grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}
      .grid>.field+.field{border-left:1px solid #111}
      .field{min-width:0;padding:4px 7px}
      .field>b{display:block;font-size:8px;margin-bottom:3px}
      .field>b:empty{display:none}
      .band{text-align:center;font:bold 9px/1.3 Arial}
      .origin{font-size:8px;padding-top:12px}
      .origin .form{position:relative;outline:1px solid #111}
      .origin-watermark{position:absolute;top:44%;left:8%;right:8%;text-align:center;font:bold 72px/1 Arial;color:rgba(190,35,45,.23);transform:rotate(-40deg);pointer-events:none}
      .origin-shipper{min-height:83px}
      .origin-importer{min-height:128px}
      .origin-routing{min-height:80px}
      .origin .grid,.origin-remarks,.origin .band{border-bottom:1px solid #111}
      .origin .grid>div+div{border-left:1px solid #111}
      .origin .field>b{font-style:italic}
      .origin-goods th,.origin-goods td{text-align:center}
      .origin-goods td{height:320px;vertical-align:top;padding-top:7px}
      .origin-goods td:nth-child(2){text-align:left}
      .origin-goods :is(th,td):first-child{border-left:0}
      .origin-goods :is(th,td):last-child{border-right:0}
      .origin-goods th{border-top:0}
      .origin-remarks{min-height:72px}
      .origin .signatures{border-bottom:0}
      .signatures .field{position:relative;min-height:251px;padding-bottom:23px}
      .signatures span{position:absolute;bottom:5px;left:22%;right:22%;text-align:center;border-top:1px dotted #111;padding-top:2px}
      .phyto .form{border-radius:8px;overflow:hidden;margin-bottom:3px}
      .government{position:relative;text-align:center;padding:8px 87px 4px;letter-spacing:1.3px}
      .phyto-logo{position:absolute;left:10px;top:50%;width:62px;max-height:66px;object-fit:contain;transform:translateY(-50%)}
      .government h1{font:15px/1.1 'Courier New',monospace}
      .government p{margin:6px 0 1px}
      .serial{position:absolute;right:10px;top:25px;letter-spacing:.6px}
      .phyto .grid{border-bottom:1px solid #111}
      .phyto-parties .field{min-height:120px}
      .consignments .field{min-height:48px}
      .consignments .field:nth-child(3){border-left:0}
      .consignments .field:nth-child(n+3){border-top:1px solid #111}
      .phyto-statement,.phyto-legal{font-size:7.5px}
      .phyto-declaration{min-height:145px}
      .treatment{grid-template-columns:17% 33% 17% 33%;min-height:46px}
      .phyto-issue{display:grid;grid-template-columns:18% 49% 33%}
      .phyto-issue>.field{min-height:58px;border-bottom:1px solid #111}
      .phyto-issue>.field:not(.stamp,.phyto-legal){border-left:1px solid #111}
      .phyto-issue .stamp{grid-row:span 3}
      .phyto-issue .officer{grid-column:span 2}
      .phyto-issue .phyto-legal{grid-column:1/-1;min-height:0;border-bottom:0}
      .fumigation{padding:12mm 2mm 0;font-size:10px}
      .fumigation h1{font-size:11px;font-weight:400}
      .fumigation-number{text-align:center;margin:22px 0 14px}
      .fumigation th{text-align:left;vertical-align:middle}
      .fumigation-shipment th{width:27.5%}
      .fumigation th,.fumigation td{padding:2px 5px}
      .fumigation-treatment{margin-top:14px}
      .fumigation-treatment .times th{font-weight:400}
      .fumigation-issue{text-align:right;font-size:8px;margin-top:12px}
      .print{margin-top:10px;text-align:right}
      @media print{body{width:auto;margin:0}.print{display:none}thead{display:table-header-group}tr{break-inside:avoid}}
    </style></head><body>${markup}<div class="print"><button type="button" onclick="window.print()">Salvar PDF</button></div></body></html>`;
  }

  async function showCertificate(kind, title, render, openEditor, paper = 'A4') {
    const order = brokerOrderData();
    if (!order.order) return notify('Selecione uma ordem para gerar o certificado.');
    const preview = window.open('', '_blank');
    if (!preview) return notify('Permita pop-ups para visualizar o certificado.');
    preview.document.body.textContent = 'Carregando certificado…';
    try {
      const data = await certificateData(order);
      if((kind==='phyto'||kind==='phyto_pt')&&window.aesProductNames) data.phytoRegisteredName=await window.aesProductNames.resolve(data.originProduct||data.details.contractProduct||order.product||data.product);
      if (preview.closed) return;
      preview.document.open();
      preview.document.write(certificateHtml(kind==='phyto'||kind==='phyto_pt'?phytoPdfTitle(order.order):title + ' ' + order.order, render(data), paper, kind==='phyto_pt'?'pt-BR':'en'));
      preview.document.close();
      await window.aesBrokerPdfEditor.attach(preview, {toolbar: '.print', order: order.order, kind, openEditor});
    } catch (error) {
      if (!preview.closed) preview.document.body.textContent = 'Não foi possível gerar o certificado. ' + error.message;
    }
  }

  window.generateFiepOriginDraft = openEditor => showCertificate('origin', 'Certificate of Origin', origin, openEditor);
  window.generateMapaPhytoDraft = (openEditor, language='bilingual') => showCertificate(language==='pt'?'phyto_pt':'phyto', language==='pt'?'Certificado Fitossanitário':'Phytosanitary Certificate', data=>phyto(data,language), openEditor);
  function refreshFumigationDocuments() {
    const row=document.getElementById('brokerFumigationDeclarationRow');
    if(!row)return;
    const order=document.getElementById('brokerOrder')?.value;
    const program=window.aesOperationalCalendar?.read?.('aesShippingPrograms')?.find(item=>item.order===order)||{};
    const task=window.aesFumigationTaskData?.(order,program);
    const visible=(task?.fumigationDocumentType??program.fumigationDocumentType)==='declaration';
    row.hidden=!visible;
    row.style.display=visible?'':'none';
  }
  window.aesRefreshFumigationDocuments=refreshFumigationDocuments;
  window.addEventListener('aes-shipping-program-updated',refreshFumigationDocuments);
  window.addEventListener('aes-contracts-updated',refreshFumigationDocuments);
  window.generateFumigationDeclaration = openEditor => showCertificate('fumigation-declaration', 'Fumigation Declaration', data=>fumigation(data,true), openEditor, 'letter');
  window.generateFumigationCertificate = openEditor => showCertificate('fumigation', 'Fumigation Certificate', data=>fumigation(data,false), openEditor, 'letter');
})();
