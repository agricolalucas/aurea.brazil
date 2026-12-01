(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const client = () => window.aesSharedClient;
  const table = 'aes_export_email_alerts';
  const PAGE_SIZE = 30;
  const roles = {importer: 'Importador', exporter: 'Exportador'};
  const labels = {
    operational: 'Tarefa operacional',
    advance_receivable: 'Adiantamento a cobrar',
    advance_payable: 'Adiantamento a pagar'
  };
  const statuses = {
    draft: 'Rascunho', pending: 'Agendado', sending: 'Enviando', sent: 'Enviado',
    failed: 'Falha no envio', cancelled: 'Cancelado'
  };
  const timeZone = 'America/Cuiaba';
  const displayDate = new Intl.DateTimeFormat('pt-BR', {timeZone, dateStyle: 'short', timeStyle: 'short'});
  const offsetFormat = new Intl.DateTimeFormat('en', {timeZone, timeZoneName: 'longOffset'});
  const feedback = message => { $('aesEmailFeedback').textContent = message; };
  let contracts = new Map();
  let companies = new Map();
  let draft = {};
  let page = 0;
  let request = 0;
  let busy = false;
  let mailReady = false;
  let batchId = null;
  let paymentRequest = 0;
  let paymentBank = '';
  const pdfLimit = 5 * 1024 * 1024;

  function scheduledInstant(value) {
    const wallTime = new Date(value + 'Z');
    if (Number.isNaN(wallTime.getTime())) return null;
    const offset = offsetFormat.formatToParts(wallTime).find(part => part.type === 'timeZoneName').value.replace('GMT', '');
    const date = new Date(value + (offset || 'Z'));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function addresses(company) {
    const contacts = Array.isArray(company?.contacts) ? company.contacts : [];
    return [...new Set([company?.email, ...contacts.map(contact => contact?.email)]
      .map(value => String(value || '').trim().toLowerCase())
      .filter(value => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value)))];
  }

  function setParty(role, company) {
    const field = role === 'importer' ? 'aesEmailImporter' : 'aesEmailExporter';
    const select = $(field);
    const name = $(field + 'Name');
    const previous = select.value;
    const emails = String(company?.status || '').toLowerCase() === 'inactive' ? [] : addresses(company);
    name.textContent = company?.name || '—';
    select.replaceChildren(new Option(company ? 'Sem e-mail ativo cadastrado' : 'Selecione a ordem', ''));
    if (emails.length) {
      select.options[0].textContent = 'Não enviar para este destinatário';
      select.append(...emails.map(email => new Option(email, email)));
    }
    select.disabled = !emails.length;
    if (emails.includes(previous)) select.value = previous;
    return select;
  }

  function applyDraft() {
    const contract = contracts.get($('aesEmailOrder').value);
    const order = contract?.order_number || '';
    const type = $('aesEmailType').value;
    const advance = type !== 'operational';
    const shipmentStatus = type === 'advance_receivable';
    $('aesEmailAdvanceFields').hidden = !advance;
    $('aesEmailAmount').required = advance;
    $('aesEmailAttachmentField').hidden = !shipmentStatus;
    $('aesEmailAttachment').required = shipmentStatus;
    $('aesEmailMessage').readOnly = shipmentStatus;
    const subject = order ? (shipmentStatus ? 'Shipment Process Status · Order ' + order : order + ' · ' + labels[type]) : '';
    const importer = companies.get(String(contract?.importer_id))?.name;
    const messages = {
      operational: '',
      advance_receivable: shipmentStatusMessage(order, importer, emailAdvanceAmount(), paymentBank),
      advance_payable: 'Hello,\n\nThis is a reminder about the advance payment payable for order ' + order + '.\n\nThank you.'
    };
    const message = order ? messages[type] : '';
    if (!$('aesEmailSubject').value || $('aesEmailSubject').value === draft.subject) $('aesEmailSubject').value = subject;
    if (shipmentStatus || !$('aesEmailMessage').value || $('aesEmailMessage').value === draft.message) $('aesEmailMessage').value = message;
    draft = {subject, message};
  }

  function emailAdvanceAmount() {
    const amount = $('aesEmailAmount').valueAsNumber;
    const currency = $('aesEmailCurrency').value;
    return amount > 0 ? new Intl.NumberFormat('en', {style: 'currency', currency, currencyDisplay: 'code'}).format(amount) : '';
  }

  function shipmentStatusMessage(order, importer, amount, bank) {
    return [
      importer ? 'Dear ' + importer + ' team,' : 'Dear Customer,',
      'Please complete the following steps for shipment order ' + order + ':',
      '1. Advance payment\nPlease arrange the advance payment of ' + (amount || '[amount]') + ' using the bank details below.',
      bank || '[Bank details from the order]',
      '2. Shipping Instruction\nPlease review the attached Shipping Instruction and confirm that your company details are correct. Let us know if any information needs to be updated before we prepare the shipping documents.',
      'Please complete both steps promptly so we can keep your shipment on schedule.',
      'Best regards,\nExport Team'
    ].join('\n\n');
  }

  function bankDetails(bank) {
    if (!bank?.bank_name || !bank.beneficiary_name || !(bank.account_number || bank.iban)) return '';
    return [
      ['Beneficiary', bank.beneficiary_name], ['Beneficiary address', bank.beneficiary_address],
      ['Bank', bank.bank_name], ['Bank address', bank.bank_address], ['Account number', bank.account_number],
      ['IBAN', bank.iban], ['SWIFT/BIC', bank.swift], ['ABA number', bank.aba_number], ['Routing number', bank.routing_number]
    ].filter(([, value]) => value).map(([label, value]) => label + ': ' + value).join('\n');
  }

  async function loadPaymentBank(contract, token) {
    const {trade_id, contract_id} = contract.reference;
    const response = trade_id
      ? await client().from('aes_trader_deals').select('sale_flow,currency').eq('id', trade_id).single()
      : await client().from('contracts').select('details,currency').eq('id', contract_id).single();
    if (token !== paymentRequest) return;
    if (response.error) throw response.error;
    const record = response.data;
    const bankId = trade_id ? record.sale_flow?.model?.bank_id : record.details?._selectedBankData?.id;
    let bank;
    if (bankId) {
      const result = await client().from('bank_accounts')
        .select('beneficiary_name,beneficiary_address,bank_name,bank_address,account_number,iban,swift,aba_number,routing_number,status')
        .eq('id', bankId).maybeSingle();
      if (token !== paymentRequest) return;
      if (result.error) throw result.error;
      if (result.data?.status?.toLowerCase() !== 'inactive') bank = result.data;
    } else if (!trade_id) {
      const saved = record.details?._selectedBankData;
      if (saved?.status?.toLowerCase() !== 'inactive') {
        bank = {
          beneficiary_name: saved?.beneficiary, beneficiary_address: saved?.beneficiaryAddress,
          bank_name: saved?.bank, bank_address: saved?.address, account_number: saved?.accountNumber,
          iban: saved?.iban, swift: saved?.swift, aba_number: saved?.abaNumber, routing_number: saved?.routingNumber
        };
      }
    }
    paymentBank = bankDetails(bank);
    const currency = $('aesEmailCurrency');
    if (Array.from(currency.options).some(option => option.value === record.currency)) currency.value = record.currency;
    applyDraft();
    feedback(paymentBank ? '' : 'Vincule uma conta com beneficiário e número de conta ou IBAN à venda ou ao contrato.');
    updateButton();
  }

  function selectedOrder(suggestRole = false) {
    const contract = contracts.get($('aesEmailOrder').value);
    const shipmentStatus = $('aesEmailType').value === 'advance_receivable';
    const token = ++paymentRequest;
    paymentBank = '';
    if (shipmentStatus) feedback('');
    const importer = setParty('importer', companies.get(String(contract?.importer_id)));
    const exporter = setParty('exporter', companies.get(String(contract?.exporter_id)));
    if (suggestRole) {
      importer.value = $('aesEmailType').value === 'advance_payable' ? '' : importer.options[1]?.value || '';
      exporter.value = $('aesEmailType').value === 'advance_payable' ? exporter.options[1]?.value || '' : '';
    }
    if (shipmentStatus) {
      exporter.value = '';
      exporter.disabled = true;
    }
    applyDraft();
    updateButton();
    if (shipmentStatus && contract) loadPaymentBank(contract, token).catch(error => {
      if (token === paymentRequest) feedback('Não foi possível carregar a conta da ordem. ' + error.message);
    });
  }

  function updateButton() {
    $('aesEmailSubmit').textContent = mailReady ? 'Agendar envio' : 'Salvar rascunho';
    $('aesEmailSubmit').disabled = busy || !$('aesEmailOrder').value
      || !($('aesEmailImporter').value || $('aesEmailExporter').value)
      || ($('aesEmailType').value === 'advance_receivable' && !paymentBank);
  }

  async function loadAll(name, fields, onlyActiveOrders = false) {
    const rows = [];
    for (let first = 0; ; first += 500) {
      let query = client().from(name).select(fields).order('id').range(first, first + 499);
      if (onlyActiveOrders) query = query.neq('status', 'cancelled');
      const {data, error} = await query;
      if (error) throw error;
      rows.push(...data);
      if (data.length < 500) return rows;
    }
  }

  async function loadOrders() {
    const [tradeRows, exportRows, companyRows] = await Promise.all([
      loadAll('aes_email_alert_trade_orders', 'id,order_number,importer_id,exporter_id'),
      loadAll('contracts', 'id,order_number,importer_id,exporter_id', true),
      loadAll('companies', 'id,name,email,contacts,status')
    ]);
    contracts = new Map();
    companies = new Map(companyRows.map(row => [String(row.id), row]));
    const select = $('aesEmailOrder');
    const existing = select.value;
    select.replaceChildren(new Option('Selecione a ordem', ''));
    for (const [field, label, rows] of [
      ['trade_id','Compra e revenda',tradeRows],
      ['contract_id','Ordens de exportação',exportRows]
    ]) {
      if (!rows.length) continue;
      const group = document.createElement('optgroup');
      group.label = label;
      rows.sort((a, b) => a.order_number.localeCompare(b.order_number, 'pt-BR', {numeric: true}));
      for (const row of rows) {
        const key = field + ':' + row.id;
        const importer = companies.get(String(row.importer_id))?.name;
        contracts.set(key, {...row, reference: {[field]: row.id}});
        group.append(new Option([row.order_number, importer].filter(Boolean).join(' · '), key));
      }
      select.append(group);
    }
    select.value = contracts.has(existing) ? existing : '';
    selectedOrder(Boolean(select.value) && select.value !== existing);
  }

  function addText(cell, text, secondary) {
    const strong = document.createElement('strong');
    strong.textContent = text;
    cell.append(strong);
    if (!secondary) return;
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = secondary;
    cell.append(sub);
  }

  async function changeStatus(row, button, status) {
    const scheduling = status === 'pending';
    const question = scheduling ? 'Agendar o envio automático para ' : 'Cancelar o alerta para ';
    if (!window.confirm(question + row.email + '?')) return;
    button.disabled = true;
    try {
      const {data, error} = await client().from(table).update({status})
        .eq('id', row.id).eq('status', row.status).select('id');
      if (error) throw error;
      feedback(data.length ? (scheduling ? 'Alerta agendado.' : 'Alerta cancelado.') : 'O alerta já mudou de situação.');
      await loadHistory();
    } catch (error) {
      feedback(error.message);
      button.disabled = false;
    }
  }

  function renderHistory(rows, count) {
    const body = $('aesEmailHistory');
    body.replaceChildren();
    if (!rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 6;
      cell.textContent = 'Nenhum alerta agendado.';
    }
    for (const alert of rows) {
      const row = body.insertRow();
      row.insertCell().textContent = alert.order_number;
      addText(row.insertCell(), roles[alert.party] + ' · ' + alert.company_name, alert.email);
      const summary = row.insertCell();
      addText(summary, labels[alert.alert_type], alert.subject);
      const details = document.createElement('details');
      const title = document.createElement('summary');
      const message = document.createElement('p');
      title.textContent = 'Ver mensagem';
      message.style.whiteSpace = 'pre-wrap';
      message.textContent = alert.message;
      details.append(title, message);
      summary.append(details);
      row.insertCell().textContent = displayDate.format(new Date(alert.send_at));
      addText(row.insertCell(), statuses[alert.status], alert.sent_at
        ? displayDate.format(new Date(alert.sent_at)) : alert.failure_reason);
      const actions = row.insertCell();
      const available = alert.status === 'draft' || alert.status === 'pending';
      if (available) {
        const button = document.createElement('button');
        button.className = 'btn';
        button.type = 'button';
        button.textContent = 'Cancelar';
        button.onclick = () => changeStatus(alert, button, 'cancelled');
        actions.append(button);
        if (alert.status === 'draft' && mailReady && new Date(alert.send_at) > new Date()) {
          const schedule = document.createElement('button');
          schedule.className = 'btn';
          schedule.type = 'button';
          schedule.textContent = 'Agendar';
          schedule.onclick = () => changeStatus(alert, schedule, 'pending');
          actions.prepend(schedule);
        }
      }
    }
    $('aesEmailPrevious').disabled = page === 0;
    $('aesEmailNext').disabled = (page + 1) * PAGE_SIZE >= count;
    $('aesEmailPage').textContent = count ? 'Página ' + (page + 1) + ' de ' + Math.ceil(count / PAGE_SIZE) : '';
  }

  async function loadHistory() {
    const token = ++request;
    const first = page * PAGE_SIZE;
    const {data, count, error} = await client().from(table)
      .select('id,order_number,company_name,party,email,alert_type,subject,message,send_at,status,sent_at,failure_reason', {count: 'exact'})
      .order('created_at', {ascending: false}).order('id').range(first, first + PAGE_SIZE - 1);
    if (token !== request) return;
    if (error) throw error;
    renderHistory(data, count);
  }

  async function loadService() {
    const {data, error} = await client().from('aes_export_email_settings').select('ready').single();
    if (error) throw error;
    mailReady = data.ready;
    $('aesEmailService').textContent = mailReady
      ? 'Os alertas são enviados no horário de Cuiabá, mesmo com o sistema fechado.'
      : 'Salve rascunhos enquanto o remetente de e-mail aguarda configuração.';
    updateButton();
  }

  async function reload() {
    if (!client()) return;
    feedback('');
    const results = await Promise.allSettled([loadOrders(), loadService()]);
    results.push(...await Promise.allSettled([loadHistory()]));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) feedback('Falha ao atualizar os alertas. ' + failure.reason.message);
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const order = contracts.get($('aesEmailOrder').value);
    const instant = scheduledInstant($('aesEmailDate').value);
    if (!order || !instant || instant <= new Date()) return feedback('Selecione uma ordem e escolha um horário futuro.');
    const type = $('aesEmailType').value;
    const subject = $('aesEmailSubject').value.trim();
    let message = $('aesEmailMessage').value.trim();
    if (!subject || !message) return feedback('Preencha o assunto e a mensagem.');
    let file;
    if (type !== 'operational') {
      const amount = emailAdvanceAmount();
      if (!amount) return feedback('Informe o valor do adiantamento.');
      if (type === 'advance_receivable') {
        if (!paymentBank) return feedback('Vincule os dados bancários à ordem.');
        file = $('aesEmailAttachment').files[0];
        if (!file || !/\.pdf$/i.test(file.name) || file.size > pdfLimit) return feedback('Anexe a Shipping Instruction em PDF de até 5 MB.');
        message = shipmentStatusMessage(order.order_number, companies.get(String(order.importer_id))?.name, amount, paymentBank);
      } else {
        message += '\n\nAdvance amount: ' + amount;
      }
    }
    const emails = new Set();
    const rows = [];
    batchId ||= crypto.randomUUID();
    for (const [party, field] of [['importer', 'aesEmailImporter'], ['exporter', 'aesEmailExporter']]) {
      if (file && party !== 'importer') continue;
      const email = $(field).value;
      if (!email || emails.has(email)) continue;
      emails.add(email);
      rows.push({batch_id: batchId, ...order.reference, party, email, alert_type: type, subject, message, send_at: instant.toISOString(), schedule_requested: mailReady});
    }
    if (!rows.length) return feedback('Selecione pelo menos um e-mail cadastrado.');
    if (mailReady && !window.confirm('Agendar o envio automático para ' + [...emails].join(' e ') + '?')) return;
    busy = true;
    updateButton();
    try {
      if (file) {
        if (await file.slice(0, 5).text() !== '%PDF-') throw Error('Selecione um arquivo PDF válido.');
        const content = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(Error('Não foi possível ler o PDF.'));
          reader.readAsDataURL(file);
        });
        rows[0].attachment_name = file.name.replace(/[\\/\r\n]/g, '_').slice(-180);
        rows[0].attachment_content = content;
      }
      const {data, error} = await client().from(table).insert(rows).select('status');
      if (error && error.code !== '23505') throw error;
      batchId = null;
      $('aesEmailDate').value = '';
      $('aesEmailAttachment').value = '';
      feedback((data?.[0]?.status === 'draft' || !mailReady) ? 'Rascunho salvo.' : 'Alerta agendado.');
      page = 0;
      await loadHistory();
    } catch (error) {
      feedback(error.message);
    } finally {
      busy = false;
      updateButton();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!$('aesEmailAlertsTab')) return;
    $('aesEmailAlertsTab').addEventListener('click', reload);
    $('aesEmailRefresh').addEventListener('click', reload);
    $('aesEmailOrder').addEventListener('change', () => {
      $('aesEmailSubject').value = '';
      $('aesEmailMessage').value = '';
      $('aesEmailAmount').value = '';
      $('aesEmailAttachment').value = '';
      selectedOrder(true);
    });
    $('aesEmailType').addEventListener('change', () => {
      $('aesEmailAttachment').value = '';
      feedback('');
      selectedOrder(true);
    });
    $('aesEmailAmount').addEventListener('input', applyDraft);
    $('aesEmailCurrency').addEventListener('change', applyDraft);
    $('aesEmailAlertForm').addEventListener('input', () => { if (!busy) batchId = null; });
    for (const id of ['aesEmailImporter', 'aesEmailExporter']) $(id).addEventListener('change', updateButton);
    $('aesEmailAlertForm').addEventListener('submit', submit);
    for (const [id, direction] of [['aesEmailPrevious', -1], ['aesEmailNext', 1]]) {
      $(id).addEventListener('click', async () => {
        page += direction;
        try { await loadHistory(); } catch (error) { page -= direction; feedback(error.message); }
      });
    }
  });
})();
