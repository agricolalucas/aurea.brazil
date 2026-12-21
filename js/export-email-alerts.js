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
  // Booking customer notification: reuse the existing customer report and the
  // confirmed-save event; do not send anything until the operator chooses.
  function installBookingNotification() {
    const openBooking = window.aesOpenConfirmedBookingFromList;
    const saveBooking = window.aesBookingSaveConfirmedFromList;
    const viewBooking = window.aesViewCustomerBooking;
    if (![openBooking, saveBooking, viewBooking].every(fn => typeof fn === 'function')) return;
    let editor = null;
    let loadingRecipient = 0;
    let saving = false;
    const modal = () => $('brBookingModal');
    const orderRow = order => Array.from(document.querySelectorAll('#bookingRequestOrdersTable tr[data-order-number]'))
      .find(row => row.dataset.orderNumber === order);
    const detailsButton = order => orderRow(order)?.querySelector('button[onclick="aesViewCustomerBooking(this)"]');
    const field = (report, name) => Array.from(report.querySelectorAll('.br-share-field'))
      .find(node => node.querySelector('small')?.textContent.trim() === name)?.querySelector('strong')?.textContent.trim() || '';
    const htmlEscape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

    const outlookConfigKey = 'aes-booking-outlook-client-id';
    const outlookOwnerKey = 'aes-booking-outlook-app-user';

    const outlookScope = ['Mail.Send'];
    const gmailScope = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send';
    const outlookRedirect = new URL('email-auth.html', location.href).href;
    let outlookApp = null, outlookId = '', outlookLoading = null, outlookSdk = null;
    let googleSdk = null, googleToken = null, bookingSending = false;
    const googleConfigKey='aes-booking-google-client-id';
    const getClientId = () => localStorage.getItem(outlookConfigKey) || '';
    const getGoogleId = () => localStorage.getItem(googleConfigKey)||'';
    const validClientId = id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
    const validGoogleId = id => /^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(id);
    const appUser = async () => {
      if(!client())throw Error('Conexão indisponível.');
      const {data,error} = await client().auth.getUser();
      const user=data?.user;
      if(error||!user?.id||!user.email)throw Error('Entre no sistema antes de conectar ou enviar o e-mail.');
      const member=await client().from('app_members').select('role,active').eq('user_id',user.id).maybeSingle();
      if(member.error||member.data?.role!=='admin'||!member.data?.active)throw Error('Somente administradores ativos podem enviar e-mails.');
      const email=user.email.trim().toLowerCase();
      if(!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email))throw Error('E-mail do administrador inválido.');
      return {id:user.id,email};
    };
    const senderAccount = (app,owner) => sessionStorage.getItem(outlookOwnerKey) === owner.id
      ? app?.getAllAccounts().find(a => String(a.username).toLowerCase() === owner.email) : null;
    async function outlookClient() {
      const id = getClientId();
      if (!validClientId(id)) throw Error('Configure o ID do aplicativo Microsoft primeiro.');
      if (outlookApp && outlookId === id) return outlookApp;
      if (outlookLoading) await outlookLoading;
      if (outlookApp && outlookId === id) return outlookApp;
      outlookLoading = (async () => {
        if (!outlookSdk) outlookSdk = import('https://cdn.jsdelivr.net/npm/@azure/msal-browser@4.25.0/+esm').catch(error => { outlookSdk=null; throw error; });
        const {PublicClientApplication} = await outlookSdk;
        const app = new PublicClientApplication({auth:{clientId:id,authority:'https://login.microsoftonline.com/common',redirectUri:outlookRedirect},cache:{cacheLocation:'sessionStorage'}});
        await app.initialize();
        outlookId=id; outlookApp=app;
      })();
      try { await outlookLoading; return outlookApp; } finally { outlookLoading=null; }
    }
    function loadGoogle() {
      if(window.google?.accounts?.oauth2)return Promise.resolve(window.google.accounts.oauth2);
      if(!googleSdk)googleSdk=new Promise((resolve,reject)=>{
        const s=document.createElement('script');s.src='https://accounts.google.com/gsi/client';s.async=true;
        s.onload=()=>window.google?.accounts?.oauth2?resolve(window.google.accounts.oauth2):reject(Error('SDK Google indisponível.'));
        s.onerror=()=>reject(Error('Não foi possível carregar o Google.'));document.head.append(s);
      }).catch(error=>{googleSdk=null;throw error;});
      return googleSdk;
    }
    const googleReady=owner=>googleToken?.owner===owner.id&&googleToken?.email===owner.email&&googleToken?.clientId===getGoogleId()&&googleToken.expires>Date.now()+60000;
    async function connectGoogle(owner) {
      const oauth=await loadGoogle();
      const result=await new Promise((resolve,reject)=>{
        oauth.initTokenClient({client_id:getGoogleId(),scope:gmailScope,login_hint:owner.email,include_granted_scopes:false,
          callback:r=>r.error?reject(Error('Autorização Google não concluída.')):resolve(r),
          error_callback:()=>reject(Error('Janela de autorização não concluída.'))}).requestAccessToken({prompt:'select_account'});
      });
      if (!oauth.hasGrantedAllScopes(result,'https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/userinfo.email'))throw Error('Autorize o envio e a identificação do e-mail.');
      const check=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+result.access_token}});
      if(!check.ok)throw Error('Não foi possível validar a conta Google.');
      const info=await check.json();
      if(!info.email_verified||String(info.email).toLowerCase()!==owner.email)throw Error('Conecte exatamente o e-mail do administrador: '+owner.email);
      googleToken={owner:owner.id,email:owner.email,clientId:getGoogleId(),token:result.access_token,expires:Date.now()+Number(result.expires_in)*1000};
    }
    function mimeBase64(value){
      const bytes=new TextEncoder().encode(value);let raw='';
      for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
      return btoa(raw);
    }
    function gmailRaw(sender,recipient,subject,body,attachment){
      const wrap=s=>s.match(/.{1,76}/g)?.join('\r\n')||'';
      const boundary='booking_'+crypto.randomUUID();
      const headers=['From: '+sender,'To: '+recipient,'Subject: =?UTF-8?B?'+mimeBase64(subject)+'?=','MIME-Version: 1.0'];
      const text=['Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',wrap(mimeBase64(body))];
      let lines;
      if(attachment)lines=[...headers,'Content-Type: multipart/related; boundary="'+boundary+'"','','--'+boundary,...text,'--'+boundary,'Content-Type: image/png; name="exporter-logo.png"','Content-Transfer-Encoding: base64','Content-ID: <exporter-logo>','Content-Disposition: inline; filename="exporter-logo.png"','',wrap(attachment.contentBytes),'--'+boundary+'--',''];
      else lines=[...headers,...text,''];
      return mimeBase64(lines.join('\r\n')).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    }
    function richBody(report, logoSrc='') {
      const sections = Array.from(report.querySelectorAll('section'));
      const logo = logoSrc ? '<p style="margin:0 0 8px"><img alt="Exporter logo" src="'+htmlEscape(logoSrc)+'" height="58" style="display:block;height:58px;width:auto;max-width:155px;object-fit:contain;border:0"></p>' : '';
      const html = '<div lang="en" style="font:12px/1.4 Arial,sans-serif;color:#17344e;background:#ffffff;max-width:800px">'+logo+
        '<h2 style="font: bold 20px/1.4 Arial,sans-serif;color:#153d66;margin:0 0 4px">'+htmlEscape(report.querySelector('h2')?.textContent)+'</h2>'+
        sections.map(section => {
          const cells = Array.from(section.querySelectorAll('.br-share-field')).map(node =>
            '<td width="50%" valign="top" style="border:1px solid #c3d5e5;padding:5px 8px;width:50%;vertical-align:top;word-wrap:break-word"><span style="font:600 10px/1.4 Arial,sans-serif;color:#52677a">'+htmlEscape(node.querySelector('small')?.textContent)+'</span><br><strong style="font:bold 12px/1.4 Arial,sans-serif;color:#17344e">'+htmlEscape(node.querySelector('strong')?.textContent)+'</strong></td>');
          const rows=[]; for (let i=0;i<cells.length;i+=2) rows.push('<tr>'+cells[i]+(cells[i+1]||'<td width="50%" style="width:50%">&nbsp;</td>')+'</tr>');
          return '<table width="100%" cellspacing="0" cellpadding="0" role="presentation" style="border-collapse:collapse;width:100%;table-layout:fixed;margin:12px 0 0;mso-table-lspace:0pt;mso-table-rspace:0pt"><tr><td colspan="2" bgcolor="#e6eef7" style="font:bold 12px/1.4 Arial,sans-serif;padding:6px 8px;text-align:left;background-color:#e6eef7;border:1px solid #c3d5e5;color:#143f63">'+htmlEscape(section.querySelector('h3')?.textContent)+'</td></tr>'+rows.join('')+'</table>';
        }).join('')+Array.from(report.querySelectorAll('p')).map(p=>'<p style="font:11px/1.4 Arial,sans-serif;color:#52677a;margin:10px 0">'+htmlEscape(p.textContent)+'</p>').join('')+'</div>';
      const text = [report.querySelector('h2')?.textContent,'',...sections.flatMap(section => [section.querySelector('h3')?.textContent,...Array.from(section.querySelectorAll('.br-share-field')).map(node=>node.querySelector('small')?.textContent+': '+node.querySelector('strong')?.textContent),'']),...Array.from(report.querySelectorAll('p')).map(p=>p.textContent)].join('\n');
      return {html,text};
    }
    async function inlineLogo(report) {
      const img=report.querySelector('img');
      if (!img) return null;
      const src=img.getAttribute('src')||'';
      if (!/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(src)) throw Error('Logo inválido.');
      const image=new Image();
      image.src=src;
      await image.decode();
      const scale=Math.min(1,310/image.naturalWidth,116/image.naturalHeight);
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      const contentBytes=canvas.toDataURL('image/png').split(',')[1];
      return {'@odata.type':'#microsoft.graph.fileAttachment',name:'exporter-logo.png',contentType:'image/png',contentId:'exporter-logo',isInline:true,contentBytes};
    }
    async function registeredEmails(order) {
      if (!client()) throw Error('Conexão indisponível.');
      const {data:contract,error:contractError}=await client().from('contracts').select('importer_id,status').eq('order_number',order).maybeSingle();
      if (contractError) throw contractError;
      if (!contract?.importer_id || contract.status==='cancelled') throw Error('Ordem sem importador ativo.');
      const {data:company,error:companyError}=await client().from('companies').select('email,contacts,status').eq('id',contract.importer_id).maybeSingle();
      if (companyError) throw companyError;
      return String(company?.status||'').toLowerCase()==='inactive'?[]:addresses(company);
    }

    function addOutlookControls(dialog, send, status, contactList, order, report, token) {
      let panel=$('brCustomerOutlook');
      if (!panel) {
        panel=document.createElement('div'); panel.id='brCustomerOutlook';
        panel.style.cssText='border:1px solid #c3d5e5;border-radius:6px;padding:8px;margin-top:8px';
        panel.innerHTML='<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><strong style="font-size:12px" id="brMailSender">Remetente: administrador logado</strong><span id="brOutlookState" class="sub" role="status"></span><button type="button" class="btn" id="brOutlookConnect">Conectar e-mail</button><button type="button" class="btn" id="brOutlookDisconnect" hidden>Desconectar</button></div><details id="brOutlookSettings"><summary style="cursor:pointer;font-size:12px">Configurar integração de e-mail</summary><label for="brMailProvider">Provedor da conta</label><select id="brMailProvider"><option value="microsoft">Outlook / Microsoft 365</option><option value="google">Gmail / Google Workspace</option></select><label for="brOutlookClientId">ID do aplicativo (Client ID)</label><input id="brOutlookClientId" autocomplete="off"><div class="sub" id="brMailInstructions"></div><button type="button" class="btn" id="brOutlookSave">Salvar configuração</button></details>';
        dialog.querySelector('.br-share-email').insertBefore(panel,dialog.querySelector('.br-share-actions'));
      }
      const state=$('brOutlookState'), connect=$('brOutlookConnect'), disconnect=$('brOutlookDisconnect'), settings=$('brOutlookSettings'), idInput=$('brOutlookClientId'), save=$('brOutlookSave'), provider=$('brMailProvider');
      let owner=null,ready=false,sending=false,recipientReady=false;
      const active=()=>token===loadingRecipient && dialog.open;
      const isGoogle=()=>provider.value==='google';
      const providerName=()=>isGoogle()?'Gmail':'Outlook';
      const configured=()=>isGoogle()?validGoogleId(getGoogleId()):validClientId(getClientId());
      const update=()=>{ if(!active())return;send.disabled=bookingSending||sending||!ready||!recipientReady||!contactList.value;connect.hidden=ready;disconnect.hidden=!ready; };
      const setupFields=()=>{
        idInput.value=isGoogle()?getGoogleId():getClientId();
        idInput.placeholder=isGoogle()?'….apps.googleusercontent.com':'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';
        $('brMailInstructions').textContent=isGoogle()?'No Google Cloud, habilite a Gmail API e crie um OAuth Client ID de aplicativo Web com origem JavaScript autorizada '+location.origin+'. Permissões: gmail.send e identificação do e-mail.':'No Microsoft Entra, registre um aplicativo para contas pessoais e corporativas, plataforma SPA, permissão delegada Mail.Send. URI de redirecionamento: '+outlookRedirect+'. Não informe senha ou segredo.';
        settings.open=!configured();
      };
      const refresh=async()=>{
        ready=false;update();connect.disabled=true;
        if(!owner){state.textContent='Identificando administrador…';return;}
        if(!configured()){state.textContent='Não configurado';return;}
        state.textContent='Verificando conexão…';
        try{
          if(isGoogle()){await loadGoogle();ready=googleReady(owner);}
          else{const app=await outlookClient();ready=Boolean(senderAccount(app,owner));}
          if(active())state.textContent=ready?'Conectado':'Aguardando autorização';
        }catch{if(active())state.textContent='Não foi possível iniciar a integração. Verifique a configuração.';}
        finally{if(active()){connect.disabled=false;update();}}
      };
      provider.onchange=()=>{
        if(!owner||bookingSending)return;
        localStorage.setItem('aes-booking-provider-'+owner.id,provider.value);setupFields();void refresh();
      };
      save.onclick=async()=>{
        if(!owner||bookingSending)return;
        const id=idInput.value.trim();
        if(isGoogle()){
          if(!validGoogleId(id)){state.textContent='Informe um Client ID Google válido.';return;}
          if(id!==getGoogleId()){googleToken=null;localStorage.setItem(googleConfigKey,id);}
        }else{
          if(!validClientId(id)){state.textContent='Informe um Client ID Microsoft válido.';return;}
          if(id!==getClientId()){
            if(outlookApp)await outlookApp.clearCache();
            sessionStorage.removeItem(outlookOwnerKey);localStorage.setItem(outlookConfigKey,id);outlookApp=null;
          }
        }
        settings.open=false;await refresh();
      };
      connect.onclick=async()=>{
        if(!owner||bookingSending)return;
        connect.disabled=true;provider.disabled=true;
        try{
          if(isGoogle())await connectGoogle(owner);
          else{
            const app=await outlookClient();
            const response=await app.loginPopup({scopes:outlookScope,loginHint:owner.email,prompt:'select_account'});
            if(String(response.account?.username).toLowerCase()!==owner.email){
              await app.clearCache();sessionStorage.removeItem(outlookOwnerKey);throw Error('Conecte exatamente o e-mail do administrador: '+owner.email);
            }
            sessionStorage.setItem(outlookOwnerKey,owner.id);
          }
          const actual=await appUser();
          if(actual.id!==owner.id||actual.email!==owner.email)throw Error('Sessão alterada. Abra os detalhes novamente.');
          if(active())await refresh();
        }catch(error){if(active()){ready=false;state.textContent=error.message||'Autorização não concluída.';}}
        finally{if(active()){connect.disabled=false;provider.disabled=false;update();}}
      };
      disconnect.onclick=async()=>{
        if(bookingSending)return;
        if(isGoogle())googleToken=null;
        else{if(outlookApp)await outlookApp.clearCache();sessionStorage.removeItem(outlookOwnerKey);}
        await refresh();
      };
      send.onclick=async()=>{
        if(!active()||!owner||!ready||!recipientReady||bookingSending)return;
        const recipient=contactList.value,subject=report.dataset.subject||'',google=isGoogle(),service=providerName();
        if(!recipient||!subject)return;
        sending=bookingSending=true;update();send.textContent='Enviando…';
        const close=$('brCustomerClose');close.disabled=true;contactList.disabled=true;connect.disabled=true;disconnect.disabled=true;save.disabled=true;provider.disabled=true;
        const cancelDuringSend=e=>e.preventDefault();dialog.addEventListener('cancel',cancelDuringSend);
        const snapshot=report.cloneNode(true);
        let attempted=false;
        try{
          const actual=await appUser();
          if(actual.id!==owner.id||actual.email!==owner.email)throw Error('Sessão alterada. Abra os detalhes novamente.');
          if(!(await registeredEmails(order)).includes(recipient))throw Error('O destinatário foi alterado no cadastro. Feche e abra os detalhes novamente.');
          let access;
          if(google){
            if(!googleReady(owner)){ready=false;throw Error('Sessão expirada. Conecte o Gmail novamente.');}
            access=googleToken.token;
          }else{
            const app=await outlookClient(),account=senderAccount(app,owner);
            if(!account){ready=false;throw Error('Reconecte o Outlook.');}
            let result;try{result=await app.acquireTokenSilent({account,scopes:outlookScope});}catch{ready=false;throw Error('Sessão expirada. Conecte o Outlook novamente.');}
            if(String(result.account?.username).toLowerCase()!==owner.email)throw Error('Remetente incorreto. Reconecte o Outlook.');
            access=result.accessToken;
          }
          const attachment=await inlineLogo(snapshot),body=richBody(snapshot,attachment?'cid:exporter-logo':'').html;
          const latest=await appUser();
          if(latest.id!==owner.id||latest.email!==owner.email||!active())throw Error('A sessão do sistema foi alterada. Abra os detalhes novamente.');
          const url=google?'https://gmail.googleapis.com/gmail/v1/users/me/messages/send':'https://graph.microsoft.com/v1.0/me/sendMail';
          const payload=google?{raw:gmailRaw(owner.email,recipient,subject,body,attachment)}:{message:{subject,body:{contentType:'HTML',content:body},toRecipients:[{emailAddress:{address:recipient}}],...(attachment?{attachments:[attachment]}:{})},saveToSentItems:true};
          attempted=true;
          const response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify(payload)});
          if(!(google?response.ok:response.status===202)){
            if(response.status<500)attempted=false;
            if(response.status===401){ready=false;if(google)googleToken=null;state.textContent='Sessão expirada. Reconecte o e-mail.';}
            throw Error(service+' recusou o envio (HTTP '+response.status+').');
          }
          if(active()){status.textContent='Envio aceito pelo '+service+' para '+recipient+'. Consulte Itens Enviados.';recipientReady=false;contactList.disabled=true;$('brCustomerNotifyNotice').textContent='Notificação encaminhada ao importador.';}
        }catch(error){if(active()){status.textContent=attempted?'Não foi possível confirmar o envio. Confira Itens Enviados antes de tentar novamente.':error.message;if(attempted)recipientReady=false;if(!ready)state.textContent='Reconecte o e-mail.';}}
        finally{sending=bookingSending=false;dialog.removeEventListener('cancel',cancelDuringSend);close.disabled=false;connect.disabled=false;disconnect.disabled=false;save.disabled=false;provider.disabled=false;if(active()){contactList.disabled=!recipientReady;send.textContent='Enviar e-mail';update();}}
      };
      connect.disabled=true;provider.disabled=true;save.disabled=true;ready=false;update();$('brMailSender').textContent='Remetente: administrador logado';state.textContent='Identificando administrador…';
      void (async()=>{
        try{
          owner=await appUser();if(!active())return;
          $('brMailSender').textContent='Remetente: '+owner.email;
          const saved=localStorage.getItem('aes-booking-provider-'+owner.id);
          provider.value=['google','microsoft'].includes(saved)?saved:/@(?:gmail|googlemail)\.com$/i.test(owner.email)?'google':'microsoft';
          provider.disabled=false;save.disabled=false;setupFields();await refresh();
        }catch(error){if(active()){state.textContent=error.message;connect.disabled=true;send.disabled=true;}}
      })();
      return {setRecipientReady(value){recipientReady=value;update();}};
    }
    async function decorate(button, prompted) {
      const order = button.closest('tr')?.dataset.orderNumber;
      const dialog = $('brCustomerDetailsDialog'), report = $('brCustomerReport'), input = $('brCustomerEmail'), send = $('brCustomerSend');
      if (!order || !dialog?.open || !report || !input || !send) return;
      const token = ++loadingRecipient;
      let notice = $('brCustomerNotifyNotice');
      if (!notice) {
        notice = document.createElement('div');
        notice.id = 'brCustomerNotifyNotice';
        notice.setAttribute('role','status');
        notice.style.cssText='background:#e6eef7;border:1px solid #c3d5e5;padding:8px 10px;border-radius:6px;margin:0 0 10px;font-weight:600';
        report.before(notice);
      }
      notice.textContent = prompted ? 'Booking salvo. Você deve notificar o importador.' : 'Revise os dados antes de notificar o importador.';
      let status = $('brCustomerRecipientStatus');
      if (!status) {
        status = document.createElement('div'); status.id='brCustomerRecipientStatus';
        status.setAttribute('role','status');status.className='sub';input.after(status);
      }
      let contactList = $('brCustomerRegisteredContacts');
      if (!contactList) {
        contactList = document.createElement('select');contactList.id='brCustomerRegisteredContacts';
        contactList.setAttribute('aria-label','E-mail cadastrado do importador');contactList.style.cssText='width:100%;margin:5px 0';
        input.after(contactList);
      }
      contactList.replaceChildren(new Option('Buscando e-mail cadastrado…',''));
      contactList.disabled = true;
      dialog.querySelector('label[for="brCustomerEmail"]')?.setAttribute('for',contactList.id);
      input.hidden = true; input.style.display = 'none'; input.value = ''; input.readOnly = true;
      send.disabled = true;
      send.textContent = 'Enviar e-mail';
      const outlook=addOutlookControls(dialog,send,status,contactList,order,report,token);
      status.textContent = 'Consultando o cadastro do importador.';
      const description = dialog.querySelector('.br-share-email > .sub:not(#brCustomerRecipientStatus)');
      if (description) description.textContent = 'O e-mail será enviado diretamente pela conta do administrador logado, mantendo o layout acima.';
      let rich = $('brCustomerRichCopy');
      if (!rich) {
        rich = document.createElement('button');rich.type='button';rich.id='brCustomerRichCopy';rich.className='btn';
        $('brCustomerCopy').after(rich);
      }
      rich.textContent='Copiar e-mail formatado';
      rich.onclick=async()=>{
        try {
          const {html,text}=richBody(report,report.querySelector('img')?.getAttribute('src')||'');
          await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob([text],{type:'text/plain'})})]);
          status.textContent='Modelo formatado copiado. Cole no corpo do e-mail para manter as tabelas.';
        } catch {
          status.textContent='O navegador não permitiu copiar a formatação. Use Copiar mensagem para texto simples ou Gerar PDF.';
        }
      };
      $('brCustomerClose').textContent=prompted?'Agora não':'Fechar';
      try {
        const list=await registeredEmails(order);
        if (token!==loadingRecipient || !dialog.open) return;
        contactList.replaceChildren(...(list.length?list.map(email=>new Option(email,email)):[new Option('Sem e-mail cadastrado','')]));
        contactList.disabled=!list.length;
        input.value=contactList.value;
        contactList.onchange=()=>{input.value=contactList.value;outlook.setRecipientReady(list.includes(input.value));};
        outlook.setRecipientReady(list.length>0);
        status.textContent=list.length?'Destinatário confirmado no cadastro do importador.':'Cadastre um e-mail válido para o importador antes de enviar.';
      } catch(error) {
        if (token!==loadingRecipient || !dialog.open) return;
        contactList.replaceChildren(new Option('E-mail indisponível',''));
        status.textContent='Não foi possível confirmar o e-mail cadastrado. '+error.message;
      }
    }
    window.aesOpenConfirmedBookingFromList=function(button) {
      const result=openBooking.apply(this,arguments);
      if (modal() && !modal().hidden) editor={order:$('brBookingModalOrder')?.textContent.trim(),number:$('brBookingNo')?.value.trim(),status:button.closest('tr')?.dataset.status,road:$('brBookingModalKind')?.textContent.trim()==='CRT'};
      return result;
    };
    window.aesViewCustomerBooking=function(button) {
      const result=viewBooking.apply(this,arguments);
      if ($('brCustomerDetailsDialog')?.open) void decorate(button,false);
      return result;
    };
    window.aesBookingSaveConfirmedFromList=async function() {
      if (saving || $('brBookingModalSave')?.disabled) return;
      const context=editor;
      const number=$('brBookingNo')?.value.trim();
      const shouldPrompt=context && !context.road && number && (context.number!==number || context.status!=='Booking Confirmed');
      let completed=false;
      const onSaved=()=>{completed=true};
      saving=true;
      window.addEventListener('aes-booking-document-saved',onSaved);
      try {
        const result=await saveBooking.apply(this,arguments);
        if (completed && shouldPrompt && modal()?.hidden) {
          const target=detailsButton(context.order);
          if (target) {
            viewBooking(target);
            if ($('brCustomerDetailsDialog')?.open) void decorate(target,true);
          } else window.alert('Booking salvo. Você deve notificar o importador. Abra os Detalhes do booking para preparar o e-mail.');
        }
        return result;
      } finally {
        saving=false;
        window.removeEventListener('aes-booking-document-saved',onSaved);
        if (completed) editor=null;
      }
    };
  }
  document.addEventListener('DOMContentLoaded', installBookingNotification);

})();
