/* Claim debit and credit notes, persisted with issuer/recipient snapshots. */
(()=>{
'use strict';const root=document.getElementById('claim');if(!root)return;const db=()=>window.aesSharedClient,esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Cuiaba'}),fmt=(n,c)=>String(c)+' '+Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const details=document.createElement('div');while(root.firstChild)details.append(root.firstChild);root.append(details);const tabs=document.createElement('div');tabs.className='toolbar';tabs.style.marginBottom='10px';tabs.innerHTML='<button class="btn primary" type="button" data-tab="claims">Claims</button><button class="btn" type="button" data-tab="notes">Debit Note / Credit Note</button>';root.prepend(tabs);const panel=document.createElement('div');panel.hidden=true;root.append(panel);let records=[],companies=[],linkedOrders=[],banks=[],editing=null,saving=false,dirty=false;
const msg=t=>{const el=panel.querySelector('[data-message]');if(el)el.textContent=t;};const option=(value,label,current)=>`<option value="${esc(value)}" ${String(value)===String(current)?'selected':''}>${esc(label)}</option>`;
async function all(table,cols='*'){const rows=[];for(let i=0;;i+=500){const r=await db().from(table).select(cols).order('id').range(i,i+499);if(r.error)throw r.error;rows.push(...r.data);if(r.data.length<500)return rows;}}

function initClaimLookups(){
 const order=document.getElementById('claimOrder');
 const booking=document.getElementById('claimBooking');
 const importer=document.getElementById('claimImporter');
 const addButton=document.getElementById('claimAddOrder');
 const selected=document.getElementById('claimSelectedOrders');
 const logo=document.getElementById('claimAureaLogo');
 const dialog=document.getElementById('claimOrdersDialog');
 if(!order||!booking||!importer||!addButton||!selected||!dialog)return;
 const dialogField=id=>dialog.querySelector('#'+id);
 const filters=['claimOrderSearch','claimExporterFilter','claimImporterFilter'].map(dialogField);
 const orderBody=dialogField('claimOrderOptions'),markVisible=dialogField('claimMarkVisibleOrders');
 const orderCount=dialogField('claimOrderCount');
 let draft=new Set(),visible=[];
 const importerList=document.createElement('datalist');
 importerList.id='claimImporterSuggestions';
 importer.setAttribute('list',importerList.id);
 importer.setAttribute('autocomplete','off');
 importer.after(importerList);
 const key=value=>String(value??'').trim().toLowerCase();
 function distinct(values){
  const unique=new Map();
  for(const value of values){
   const text=String(value??'').trim(),id=key(text);
   if(text&&!/^[-—–]+$/.test(text)&&!unique.has(id))unique.set(id,text);
  }
  return [...unique.values()];
 }
 const bookingValues=value=>String(value??'').split(/\s+\/\s+|[,;\n]/);
 let orders=new Map(),chosen=new Map(),request,lastLoaded=0,automaticImporter='';
 const automaticBookings=()=>distinct([...chosen.values()].flatMap(link=>link.bookings));
 function updateBookings(previous){
  const automatic=new Set(previous.map(key));
  const manual=bookingValues(booking.value).filter(value=>!automatic.has(key(value)));
  booking.value=distinct([...automaticBookings(),...manual]).join(' / ');
 }
 function updateImporter(){
  const names=distinct([...chosen.values()].flatMap(link=>orders.get(key(link.number))?.importers||[]));
  if(importer.value&&importer.value!==automaticImporter)return;
  automaticImporter=names.length===1?names[0]:'';
  importer.value=automaticImporter;
 }
 function renderSelection(){
  selected.replaceChildren(...[...chosen.entries()].map(([id,link])=>{
   const button=document.createElement('button');
   button.type='button';
   button.className='btn';
   button.style.cssText='min-height:24px;padding:2px 6px;margin:0';
   button.textContent='×';
   button.setAttribute('aria-label','Remover ordem '+link.number);
   button.addEventListener('click',()=>{
    const previous=automaticBookings();
    chosen.delete(id);
    updateBookings(previous);
    updateImporter();
    renderSelection();
   });
   const item=document.createElement('span');
   item.className='claim-order-pill';
   const number=document.createElement('strong');
   number.textContent=link.number;
   const bookings=document.createElement('small');
   bookings.textContent=link.bookings.length?'Booking: '+link.bookings.join(' / '):'Sem booking vinculado';
   item.append(number,bookings,button);
   return item;
  }));
 }
 const searchKey=value=>key(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'');
 function updateChecklistCount(){
  const checked=visible.filter(([id])=>draft.has(id)).length;
  markVisible.disabled=!visible.length;
  markVisible.checked=visible.length>0&&checked===visible.length;
  markVisible.indeterminate=checked>0&&checked<visible.length;
  orderCount.textContent=draft.size+(draft.size===1?' ordem selecionada':' ordens selecionadas');
 }
 function renderChecklist(){
  const [query,exporter,customer]=filters.map(field=>searchKey(field.value));
  const entries=new Map(orders);
  for(const [id,link] of chosen)if(!entries.has(id))entries.set(id,{value:link.number,bookings:link.bookings,exporters:[],importers:[]});
  visible=[...entries.entries()]
   .filter(([,entry])=>searchKey([entry.value,...entry.bookings].join(' ')).includes(query)
     &&searchKey(entry.exporters.join(' / ')).includes(exporter)
     &&searchKey(entry.importers.join(' / ')).includes(customer))
   .sort((a,b)=>a[1].value.localeCompare(b[1].value,'pt-BR',{numeric:true}));
  orderBody.replaceChildren();
  if(!visible.length){
   const cell=orderBody.insertRow().insertCell();
   cell.colSpan=5;
   cell.textContent=request?'Carregando ordens…':'Nenhuma ordem encontrada.';
  }
  for(const [id,entry] of visible){
   const row=orderBody.insertRow(),checkbox=document.createElement('input'),label=document.createElement('label');
   checkbox.type='checkbox';checkbox.id='claimOrderOption-'+row.rowIndex;checkbox.checked=draft.has(id);
   checkbox.setAttribute('aria-label','Selecionar ordem '+entry.value);
   checkbox.addEventListener('change',()=>{
    if(checkbox.checked)draft.add(id);else draft.delete(id);
    updateChecklistCount();
   });
   row.insertCell().append(checkbox);
   label.htmlFor=checkbox.id;label.textContent=entry.value;label.style.cursor='pointer';row.insertCell().append(label);
   for(const values of [entry.exporters,entry.importers,entry.bookings])row.insertCell().textContent=values.join(' / ')||'—';
  }
  updateChecklistCount();
 }
 function applyChecklist(){
  const previous=automaticBookings(),next=new Map();
  for(const id of draft){
   const current=chosen.get(id),entry=orders.get(id);
   if(entry||current)next.set(id,{number:entry?.value||current.number,bookings:distinct([...(entry?.bookings||[]),...(current?.bookings||[])])});
  }
  chosen=next;
  updateBookings(previous);
  updateImporter();
  renderSelection();
  dialog.close();
 }
  function showLogo(users){
  if(!logo)return;
  const branded=users.filter(user=>/\baurea\b/i.test(String(user.name||'').normalize('NFD').replace(/[\u0300-\u036f]/g,''))&&/^(data:image\/(?:png|jpe?g|webp|gif);base64,|https?:\/\/)/i.test(user.logo_data||''));
  const brand=branded.find(user=>/\binternacional\b/i.test(user.name||''))||branded.find(user=>/log[ií]stica/i.test(user.name||''))||branded[0];
  if(brand)logo.src=brand.logo_data;
  else logo.removeAttribute('src');
  logo.hidden=!brand;
 }
 logo?.addEventListener('error',()=>{logo.hidden=true;});
 function loadLookups(){
  if(!db()||Date.now()-lastLoaded<30000)return Promise.resolve();
  if(request)return request;
  request=Promise.allSettled([
   all('companies','id,name,logo_data'),
   all('contracts','id,order_number,exporter_id,importer_id,details'),
   all('aes_trader_deals','id,trade_number,trader_company_id,buyer_id,sale_flow,purchase_flow'),
   all('aes_booking_requests','id,contract_id,order_number,booking_number,payload')
  ]).then(results=>{
   const [users,contracts,deals,bookings]=results.map(result=>result.status==='fulfilled'?result.value:[]);
   const names=new Map(users.map(user=>[String(user.id),user.name]));
   if(results[0].status==='fulfilled'){
    importerList.replaceChildren(...distinct(users.map(user=>user.name)).sort((a,b)=>a.localeCompare(b,'pt-BR')).map(name=>new Option(name,name)));
    showLogo(users);
   }
   if(results[1].status==='fulfilled'||results[2].status==='fulfilled'){
    const next=new Map();
    function add(number,exporterId,importerId,bookingNumbers){
     const value=String(number??'').trim();
     if(!value)return;
     const id=key(value),entry=next.get(id)||{value,exporters:[],importers:[],bookings:[]};
     entry.exporters=distinct([...entry.exporters,names.get(String(exporterId))]);
     entry.importers=distinct([...entry.importers,names.get(String(importerId))]);
     entry.bookings=distinct([...entry.bookings,...bookingNumbers]);
     next.set(id,entry);
    }
    for(const contract of contracts){
     const saved=contract.details?.booking_request||{};
     const linked=bookings.filter(b=>String(b.contract_id)===String(contract.id)||(!b.contract_id&&key(b.order_number)===key(contract.order_number)));
     add(contract.order_number,contract.exporter_id,contract.importer_id,[...linked.map(b=>b.booking_number||b.payload?.brBookingNo),saved.brBookingNo,saved.booking_number,contract.details?.booking_number]);
    }
    for(const deal of deals){
     if(deal.sale_flow?.deleted_at)continue;
     add(deal.trade_number,deal.sale_flow?.parties?.exporter||deal.trader_company_id,deal.sale_flow?.parties?.importer||deal.buyer_id,[deal.sale_flow?.si?.booking,deal.purchase_flow?.si?.booking]);
    }
    orders=next;
    for(const [id,side] of [['claimExporterOptions','exporters'],['claimImporterOptions','importers']]){
     const choices=distinct([...orders.values()].flatMap(entry=>entry[side])).sort((a,b)=>a.localeCompare(b,'pt-BR'));
     dialogField(id).replaceChildren(...choices.map(name=>new Option(name,name)));
    }
    syncSelection();
   }
   lastLoaded=Date.now();
   if(results.some(result=>result.status==='rejected'))window.notify?.('Algumas sugestões de ordem, booking ou importador estão indisponíveis.');
  }).finally(()=>{request=null;if(dialog.open)renderChecklist();});
  return request;
 }
 function syncSelection(){
  if(!chosen.size)return;
  const previous=automaticBookings();
  for(const [id,link] of chosen){
   const found=orders.get(id);
   if(found)chosen.set(id,{number:found.value,bookings:distinct([...found.bookings,...link.bookings])});
  }
  updateBookings(previous);
  updateImporter();
  renderSelection();
 }
 window.aesClaimOrderPicker={
  restore(claim){
   const links=Array.isArray(claim.orderLinks)?claim.orderLinks:claim.order?[{number:claim.order,bookings:[]}]:[];
   chosen=new Map(links.filter(link=>key(link.number)).map(link=>[key(link.number),{number:link.number,bookings:distinct(link.bookings||[])}]));
   if(dialog.open)dialog.close();
   automaticImporter='';
   renderSelection();
   syncSelection();
   loadLookups();
  },
  read(){
   return [...chosen.values()];
  },
  async reportLogo(){
   await loadLookups();
   return logo?.getAttribute('src')||'';
  }
 };
 importer.addEventListener('focus',loadLookups);
 document.querySelectorAll('[data-view="claim"]').forEach(button=>button.addEventListener('click',loadLookups));
 addButton.addEventListener('click',()=>{
  draft=new Set(chosen.keys());
  for(const filter of filters)filter.value='';
  loadLookups();
  renderChecklist();
  dialog.showModal();
  filters[0].focus();
 });
 for(const filter of filters)filter.addEventListener('input',renderChecklist);
 markVisible.addEventListener('change',()=>{
  for(const [id] of visible){
   if(markVisible.checked)draft.add(id);else draft.delete(id);
  }
  renderChecklist();
 });
 dialogField('claimApplyOrders').addEventListener('click',applyChecklist);
 dialogField('claimCancelOrders').addEventListener('click',()=>dialog.close());
}
initClaimLookups();

const companyName=id=>companies.find(c=>String(c.id)===String(id))?.name||'';
function tradeOrder(d,side){const flow=d[side+'_flow']||{},c=flow.commercial||{},si={...(d.purchase_flow?.si||{}),...(flow.si||{})},qty=Number(c.quantity??d.quantity)||0,price=Number(c.unit_price??(side==='purchase'?d.purchase_unit_price:d.sale_unit_price))||0;
return {key:'trade:'+d.id+':'+side,source:'trade',id:d.id,side,label:d.trade_number+' · '+(side==='purchase'?'Compra':'Revenda'),number:d.trade_number,contract:side==='purchase'?d.purchase_contract_number:d.sale_proforma_number,exporter:companyName(flow.parties?.exporter||(side==='purchase'?d.supplier_id:d.trader_company_id)),importer:companyName(flow.parties?.importer||(side==='purchase'?d.trader_company_id:d.buyer_id)),booking:si.booking||'',bl:si.bl||'',vessel:si.vessel||'',voyage:si.voyage||'',pol:si.pol||flow.model?.pol||'',pod:si.pod||flow.model?.pod||'',etd:si.etd||'',eta:si.eta||'',product:c.product||d.product||'',quantity:qty,unit:c.unit||d.unit||'',unit_price:price,total:Math.round(qty*price*100)/100,currency:d.currency||'USD'};}
async function load(){if(!db())throw Error('Entre no sistema para acessar as notas.');let deals,contracts,bookings;[records,companies,deals,contracts,bookings,banks]=await Promise.all([all('aes_claim_notes'),all('companies','id,name,address,tax_id,country,email,logo_data'),all('aes_trader_deals'),all('contracts'),all('aes_booking_requests'),all('bank_accounts')]);
linkedOrders=deals.filter(d=>!d.sale_flow?.deleted_at).flatMap(d=>['purchase','sale'].map(side=>tradeOrder(d,side)));
for(const c of contracts){const bs=bookings.filter(b=>String(b.contract_id)===String(c.id)||b.order_number===c.order_number),values=k=>[...new Set(bs.map(b=>k==='booking'?(b.booking_number||b.payload?.brBookingNo):b.payload?.[k]).filter(Boolean))].join(' / ');linkedOrders.push({key:'contract:'+c.id,source:'contract',id:c.id,label:c.order_number+' · Contrato de exportação',number:c.order_number,contract:c.contract_number||'',exporter:companyName(c.exporter_id),importer:companyName(c.importer_id),product:c.product||'',quantity:Number(c.quantity_mt)||0,unit:'MT',unit_price:Number(c.unit_price)||0,total:Math.round(Number(c.quantity_mt||0)*Number(c.unit_price||0)*100)/100,currency:c.currency||'USD',booking:values('booking'),vessel:values('brVessel'),voyage:values('brVoyage'),pol:values('brPOL')||c.port_of_loading||'',pod:values('brPOD')||c.port_of_discharge||'',etd:values('brETD'),eta:values('brETA'),bl:aesOrderBLNumber(c.details||{},bs.slice().sort((a,b)=>String(b.updated_at||'').localeCompare(String(a.updated_at||'')))[0]?.payload||c.details?.booking_request||{})});}
records.sort((a,b)=>b.issue_date.localeCompare(a.issue_date)||b.created_at.localeCompare(a.created_at));}
function resolveOrder(r){return r.order_details?.key?r.order_details:{};}
async function updateClaimBLReference(note){
 const order=resolveOrder(note);
 if(order.source!=='contract'&&!String(order.key||'').startsWith('contract:'))return note;
 const bl=await aesReadOrderBLNumber(order.number,order.id).catch(()=>null);
 return bl==null?note:{...note,order_details:{...order,bl}};
}

function showOrder(f,o){f.dataset.orderDetails=JSON.stringify(o||{});const box=f.querySelector('[data-order-preview]');box.textContent=o?.key?[o.product,o.quantity?o.quantity+' '+o.unit:'',o.booking?'Booking: '+o.booking:'',o.vessel,o.eta?'ETA: '+o.eta:''].filter(Boolean).join(' · '):'Selecione a ordem vinculada para trazer os dados para o PDF.';}

const noteStates={pending:'Pendente',sent:'Enviada',paid:'Paga',cancelled:'Cancelada'};
function list(){editing=null;dirty=false;panel.innerHTML='<div class="pagehead"><h2>Claim · Debit Note / Credit Note <small style="font-size:10px;color:#607488">Modelo com logo, Order link e banco</small></h2><div class="toolbar"><button class="btn" data-action="refresh">Atualizar</button><button class="btn primary" data-action="new">+ Nova nota</button></div></div><div class="card grid3"><label>Pesquisar<input data-search placeholder="Número, Claim, ordem ou empresa"></label><label>Tipo<select data-filter data-aes-no-search><option value="">Todos</option><option value="debit">Debit Note</option><option value="credit">Credit Note</option></select></label><label>Status<select data-status-filter data-aes-no-search><option value="">Todos</option><option value="pending">Pendente</option><option value="sent">Enviada</option><option value="paid">Paga</option><option value="cancelled">Cancelada</option></select></label></div><p data-message role="status"></p><div class="card tablewrap"><table style="width:100%"><thead><tr><th>Nota / Data</th><th>Tipo</th><th>Claim / Ordem / Invoice</th><th>Emitente → Destinatário</th><th>Valor</th><th>Status</th><th>Ação</th></tr></thead><tbody data-rows></tbody></table><div data-note-totals style="margin-top:12px"></div></div>';filter();}
function noteTotals(rows){const groups={};for(const r of rows){const key=r.currency+'|'+r.note_type,g=groups[key]||={currency:r.currency,type:r.note_type,count:0,total:0,pending:0,paid:0,cancelled:0},n=Math.round(Number(r.amount||0)*100);g.count++;if(r.status==='cancelled'){g.cancelled+=n;continue;}g.total+=n;if(r.status==='paid')g.paid+=n;else g.pending+=n;}return Object.values(groups);}
function filter(){const q=(panel.querySelector('[data-search]')?.value||'').toLocaleLowerCase(),type=panel.querySelector('[data-filter]')?.value||'',status=panel.querySelector('[data-status-filter]')?.value||'',shown=records.filter(r=>(!type||r.note_type===type)&&(!status||(r.status||'pending')===status)&&[r.note_number,r.claim_id,r.order_number,r.invoice_number,r.issuer.name,r.recipient.name].join(' ').toLocaleLowerCase().includes(q));
panel.querySelector('[data-rows]').innerHTML=shown.map(r=>`<tr style="${r.status==='paid'?'background:#e5f5eb':r.status==='cancelled'?'color:#7d8792;background:#f3f4f6':''}"><td><b>${esc(r.note_number)}</b><br>${esc(r.issue_date.split('-').reverse().join('/'))}</td><td>${r.note_type==='debit'?'Debit Note':'Credit Note'}</td><td>${esc([r.claim_id,r.order_number,r.invoice_number].filter(Boolean).join(' / '))}</td><td>${esc(r.issuer.name)} → ${esc(r.recipient.name)}</td><td>${esc(fmt(r.amount,r.currency))}</td><td><select data-note-status="${r.id}" aria-label="Status ${esc(r.note_number)}" data-aes-no-search>${Object.entries(noteStates).map(([v,l])=>option(v,l,r.status||'pending')).join('')}</select></td><td><button class="btn" data-action="edit" data-id="${r.id}">Abrir</button> <button class="btn" data-action="pdf" data-id="${r.id}">PDF</button></td></tr>`).join('')||'<tr><td colspan="7">Nenhuma nota encontrada.</td></tr>';
const totals=noteTotals(shown);panel.querySelector('[data-note-totals]').innerHTML=`<p class="sub">${shown.length} nota(s) no filtro · Canceladas não compõem o total ativo.</p>`+(totals.length?'<table style="width:100%;background:#edf6f1"><thead><tr><th>Tipo / Moeda</th><th>Total ativo</th><th>Pendente / Enviada</th><th>Pago</th><th>Cancelado</th></tr></thead><tbody>'+totals.map(g=>`<tr><td><b>${g.type==='debit'?'Debit Note':'Credit Note'} · ${esc(g.currency)}</b></td><td><b>${esc(fmt(g.total/100,g.currency))}</b></td><td>${esc(fmt(g.pending/100,g.currency))}</td><td>${esc(fmt(g.paid/100,g.currency))}</td><td>${esc(fmt(g.cancelled/100,g.currency))}</td></tr>`).join('')+'</tbody></table>':'');}
async function changeStatus(select){const r=records.find(r=>r.id===select.dataset.noteStatus);if(!r)return;const value=select.value;select.disabled=true;try{const {data,error}=await db().from('aes_claim_notes').update({status:value}).eq('id',r.id).eq('updated_at',r.updated_at).select('*').single();if(error)throw error;if(!data)throw Error('Gravação não confirmada.');Object.assign(r,data);filter();msg('Status salvo.');}catch(e){select.value=r.status||'pending';select.disabled=false;msg(e.code==='PGRST116'?'Nota alterada em outra tela. Atualize os dados antes de mudar o status.':'Status não salvo: '+e.message);}}

function number(type){const prefix=(type==='credit'?'CN':'DN')+'-'+today().slice(0,4)+'-',n=records.filter(r=>r.note_number.startsWith(prefix)).map(r=>Number(r.note_number.slice(prefix.length))||0);return prefix+String(Math.max(0,...n)+1).padStart(4,'0');}
const field=(label,name,value='',type='text',extra='')=>`<label>${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const partyFields=['name','tax_id','country','email','address'];
const companyColumns='id,name,address,tax_id,country,email,logo_data';
function registeredParty(p={},registry=companies){
 const company=p.id?registry.find(c=>String(c.id)===String(p.id)):null;
 if(!company)return p;
 return {...p,...Object.fromEntries(partyFields.map(key=>[key,company[key]??''])),logo_data:company.logo_data??''};
}
function party(side,label,p={}){p=registeredParty(p);const readonly=p.id?'readonly':'';return `<section class="card"><h3>${label}</h3><label>Selecionar USER<select data-company="${side}"><option value="">Preencher manualmente</option>${companies.map(c=>option(c.id,c.name,p.id)).join('')}</select></label><div class="grid2">${field('Nome / Razão social *',side+'_name',p.name,'text','required '+readonly)}${field('Tax ID / CNPJ',side+'_tax_id',p.tax_id,'text',readonly)}${field('País',side+'_country',p.country,'text',readonly)}${field('E-mail',side+'_email',p.email,'text',readonly)}</div><label>Endereço cadastrado no USER<textarea name="${side}_address" rows="2" ${p.id?'readonly':''}>${esc(p.address)}</textarea></label></section>`;}
const bankKeys=['id','bank_name','beneficiary_name','beneficiary_address','account_number','swift','iban','aba_number','routing_number','bank_address'];
function bankSnapshot(b){return Object.fromEntries(bankKeys.filter(k=>b?.[k]!=null).map(k=>[k,b[k]]));}
function bankEditor(b={}){return `<section class="card"><h3>Dados bancários da nota</h3><label>Buscar banco pré-cadastrado<select data-note-bank><option value="">Não incluir dados bancários</option>${banks.filter(x=>x.status!=='Inactive'||String(x.id)===String(b.id)).map(x=>option(x.id,[x.bank_name,x.beneficiary_name,x.account_number||x.iban].filter(Boolean).join(' · '),b.id)).join('')}</select></label><div data-bank-preview style="margin-top:8px;font-size:11px;line-height:1.5"></div></section>`;}
function showBank(f,b){const data=bankSnapshot(b);f.dataset.bankDetails=JSON.stringify(data);const labels={bank_name:'Banco',beneficiary_name:'Beneficiário',beneficiary_address:'Endereço do beneficiário',account_number:'Conta',swift:'SWIFT',iban:'IBAN',aba_number:'ABA',routing_number:'Routing',bank_address:'Endereço do banco'};f.querySelector('[data-bank-preview]').innerHTML=Object.entries(labels).filter(([k])=>data[k]).map(([k,l])=>`<div><b>${l}:</b> ${esc(data[k])}</div>`).join('')||'Selecione um banco cadastrado para incluí-lo no PDF.';}
function open(r){editing=r||null;dirty=false;const x=r||{note_type:'debit',issue_date:today(),note_number:number('debit'),currency:'USD',issuer:{},recipient:{}};panel.innerHTML=`<div class="pagehead"><h2>${r?'Editar':'Nova'} Debit Note / Credit Note</h2><button class="btn" data-action="back">← Voltar</button></div><form data-editor><div class="card grid4"><label>Tipo *<select name="note_type" data-aes-no-search>${option('debit','Debit Note',x.note_type)}${option('credit','Credit Note',x.note_type)}</select></label>${field('Número da nota *','note_number',x.note_number,'text','required maxlength="100"')}${field('Data *','issue_date',x.issue_date,'date','required')}<label>Status<select name="status" data-aes-no-search>${Object.entries(noteStates).map(([v,l])=>option(v,l,x.status||'pending')).join('')}</select></label><label>Trazer dados do Claim<select data-claim><option value="">Selecione</option>${Object.values(window.claimData||{}).map(c=>option(c.id,[c.id,c.order,c.importer].filter(Boolean).join(' · '),x.claim_id)).join('')}</select></label>${field('Claim ID','claim_id',x.claim_id)}<label>Ordem vinculada / Order link<select data-order-link><option value="">Selecione a ordem</option>${linkedOrders.map(o=>option(o.key,o.label,resolveOrder(x).key)).join('')}</select></label>${field('Ordem / Contrato','order_number',x.order_number)}${field('Invoice de referência','invoice_number',x.invoice_number)}${field('Booking','booking',x.booking)}<p data-order-preview class="sub" style="grid-column:1/-1"></p></div><div class="grid2">${party('issuer','Emitente',x.issuer)}${party('recipient','Destinatário',x.recipient)}</div>${bankEditor(x.bank_details)}<div class="card"><label>Motivo / Descrição *<textarea name="reason" required rows="3">${esc(x.reason)}</textarea></label><div class="grid2"><label>Moeda *<select name="currency" data-aes-no-search>${['USD','EUR','BRL','TRY','INR','EGP','AED','GBP','CNY','VND'].map(c=>option(c,c,x.currency)).join('')}</select></label>${field('Valor total *','amount',x.amount,'number','required min="0.01" step="0.01"')}</div><label>Observações / Instruções<textarea name="notes" rows="2">${esc(x.notes)}</textarea></label><p data-message role="status"></p><div class="toolbar"><button class="btn primary" type="submit">Salvar nota</button>${r?'<button type="button" class="btn" data-action="editor-pdf">PDF da nota salva</button>':''}</div></div></form>`;showOrder(panel.querySelector('[data-editor]'),resolveOrder(x));showBank(panel.querySelector('[data-editor]'),x.bank_details||{});}
function read(f){const d=Object.fromEntries(new FormData(f)),r={};for(const k of ['note_number','note_type','issue_date','status','claim_id','order_number','invoice_number','booking','currency','reason','notes'])r[k]=String(d[k]||'').trim();r.amount=Math.round(Number(d.amount)*100)/100;for(const side of ['issuer','recipient']){r[side]={};for(const k of ['name','tax_id','country','email','address'])r[side][k]=String(d[side+'_'+k]||'').trim();const id=f.querySelector(`[data-company="${side}"]`).value;if(id)r[side].id=id;r[side]=registeredParty(r[side]);if(side==='issuer'){const company=companies.find(c=>String(c.id)===id);r[side].logo_data=company?.logo_data||(editing?.issuer?.id===id?editing.issuer.logo_data:'')||'';}}r.order_details=JSON.parse(f.dataset.orderDetails||'{}');r.bank_details=JSON.parse(f.dataset.bankDetails||'{}');return r;}
async function save(f){if(saving)return;saving=true;const b=f.querySelector('[type=submit]');b.disabled=true;try{const r=read(f);if(!r.issuer.name||!r.recipient.name||!r.reason||!r.note_number||!(r.amount>0)||!Number.isFinite(r.amount))throw Error('Preencha emitente, destinatário, motivo, número e valor positivo.');const query=editing?db().from('aes_claim_notes').update(r).eq('id',editing.id).eq('updated_at',editing.updated_at):db().from('aes_claim_notes').insert(r);const {data,error}=await query.select('*').single();if(error)throw error;await load();open(data);msg('Nota salva. Use PDF para imprimir ou salvar o documento.');}catch(e){msg(e.code==='23505'?'Número de nota já utilizado. Informe outro número.':e.code==='PGRST116'?'Nota alterada em outra tela. Reabra antes de salvar.':'Não foi possível salvar: '+e.message);}finally{saving=false;if(b.isConnected)b.disabled=false;}}
function pdfHtml(r,registry=companies){r={...r,issuer:registeredParty(r.issuer,registry),recipient:registeredParty(r.recipient,registry)};const bank=r.bank_details||{},o=resolveOrder(r),matches=(r.issuer.id?registry:companies).filter(c=>r.issuer.id?String(c.id)===String(r.issuer.id):String(c.name).trim().toLowerCase()===String(r.issuer.name).trim().toLowerCase()),raw=r.issuer.logo_data||(matches.length===1?matches[0].logo_data:'')||'',logo=/^(data:image\/(?:png|jpe?g|webp|svg\+xml);base64,|https?:\/\/)/i.test(raw)?raw:'',title=r.note_type==='debit'?'DEBIT NOTE':'CREDIT NOTE',displayDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')?v.split('-').reverse().join('/'):v||'—',party=p=>`<div class="company-name">${esc(p.name)}</div><p>${esc(p.address)}</p><p>${esc([p.country,p.tax_id?'Tax ID: '+p.tax_id:''].filter(Boolean).join(' · '))}</p><p>${esc(p.email)}</p>`,kv=(label,value)=>`<td><span class="label">${label}</span><div>${esc(value||'—')}</div></td>`;
return `<!doctype html><html><head><meta charset="utf-8"><title>${title} ${esc(r.note_number)}</title><style>@page{size:A4;margin:11mm}*{box-sizing:border-box}body{font:10.5px Arial,Helvetica,sans-serif;color:#20364b;margin:0;line-height:1.3}p{margin:3px 0;white-space:pre-wrap;overflow-wrap:anywhere}.header{width:100%;border-collapse:collapse;border-bottom:3px solid #18364e;margin:0 0 12px}.header td{vertical-align:top;padding:0 0 10px}.branding{width:60%}.logo{max-width:165px;max-height:45px;object-fit:contain;display:block;margin-bottom:9px}.issuer-title{font-weight:bold;font-size:12px;max-width:340px}.header-meta{text-align:right}h1{font-size:25px;letter-spacing:1.5px;color:#18364e;margin:5px 0 8px}.note-no{font-size:14px;font-weight:bold}.eyebrow,.label{font-size:9px;letter-spacing:.7px;color:#627588;text-transform:uppercase}.parties{width:100%;border-collapse:separate;border-spacing:0;margin:0 0 12px;table-layout:fixed}.parties td{padding:7px;background:#f2f5f7;vertical-align:top;width:50%;overflow-wrap:anywhere}.parties td+td{border-left:8px solid white}.company-name{font-weight:bold;font-size:12px;margin:5px 0 4px}h2{font-size:10px;letter-spacing:1px;text-transform:uppercase;margin:8px 0 5px;color:#18364e;border-bottom:1px solid #d7e1e8;padding-bottom:5px}.details{width:100%;border-collapse:collapse;table-layout:fixed}.details td{width:33.33%;vertical-align:top;padding:3px 7px;border:1px solid #dce4e9;overflow-wrap:anywhere}.details td div{margin-top:2px}.amount-table{width:100%;border-collapse:collapse;margin-top:9px}.amount-table th{background:#18364e;color:white;text-align:left;padding:9px}.amount-table td{border-bottom:1px solid #dce4e9;padding:12px 9px;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}.right{text-align:right!important;white-space:nowrap!important}.total-box{margin:11px 0 12px auto;width:290px;background:#edf4f1;border-left:4px solid #b49a60;padding:10px 14px}.total-label{font-size:9px;letter-spacing:1px}.total-value{font-size:21px;font-weight:bold;margin-top:3px}.note-text{font-size:10px;color:#566b7c}.notes{border-left:3px solid #d5dfe6;padding:6px 10px}.footer{margin-top:8px;border-top:1px solid #cdd9e1;padding-top:6px;color:#617688;font-size:9px}.print-button{margin-top:20px;padding:8px 14px}tr,.parties,.total-box{break-inside:avoid}thead{display:table-header-group}@media print{.print-button{display:none}}</style></head><body>
<table class="header"><tr><td class="branding">${logo?`<img class="logo" src="${esc(logo)}" alt="Logo ${esc(r.issuer.name)}">`:''}<div class="issuer-title">${esc(r.issuer.name)}</div></td><td class="header-meta"><div class="eyebrow">Commercial adjustment</div><h1>${title}</h1><div class="note-no">${esc(r.note_number)}</div><p>Date: ${esc(displayDate(r.issue_date))}</p></td></tr></table>
<table class="parties"><tr><td><span class="label">Issued by / Emitente</span>${party(r.issuer)}</td><td><span class="label">Issued to / Destinatário</span>${party(r.recipient)}</td></tr></table>
${(()=>{const refs=[['Claim',r.claim_id],['Order / Contract',o.number||r.order_number],['Reference invoice',r.invoice_number],['Booking',r.booking||o.booking],['Bill of lading / BL',o.key?o.bl:''],['Linked order',o.key?(o.label||o.contract||o.number):'']].filter(([,v])=>String(v||'').trim());if(!refs.length)return '';let rows='';for(let i=0;i<refs.length;i+=3){const cells=refs.slice(i,i+3);rows+='<tr>'+cells.map(([l,v])=>kv(l,v)).join('')+(cells.length<3?'<td colspan="'+(3-cells.length)+'"></td>':'')+'</tr>';}return '<h2>Document references / Referências</h2><table class="details">'+rows+'</table>';})()}

${o.key?`<h2>Linked order & shipment / Ordem e embarque</h2><table class="details"><tr>${kv('Exporter',o.exporter)}${kv('Importer',o.importer)}${kv('Vessel / Voyage',[o.vessel,o.voyage].filter(Boolean).join(' / '))}</tr><tr>${kv('Port of loading',o.pol)}${kv('Port of discharge',o.pod)}${kv('ETD / ETA',displayDate(o.etd)+' / '+displayDate(o.eta))}</tr><tr>${kv('Product',o.product)}${kv('Quantity',o.quantity?Number(o.quantity).toLocaleString('en-US',{maximumFractionDigits:3})+' '+o.unit:'')}${kv('Order value',o.total!=null?fmt(o.total,o.currency):'')}</tr><tr>${kv('Unit price',o.unit_price!=null?fmt(o.unit_price,o.currency):'')}${kv('Currency',o.currency)}${kv('Contract / Proforma',o.contract)}</tr></table>`:''}
<h2>${r.note_type==='debit'?'Debit adjustment / Débito':'Credit adjustment / Crédito'}</h2><table class="amount-table"><thead><tr><th>Description / Reason</th><th style="width:70px">Currency</th><th class="right" style="width:140px">Amount</th></tr></thead><tbody><tr><td>${esc(r.reason)}</td><td>${esc(r.currency)}</td><td class="right">${esc(fmt(r.amount,r.currency))}</td></tr></tbody></table><div class="total-box"><div class="total-label">${r.note_type==='debit'?'TOTAL DEBIT NOTE':'TOTAL CREDIT NOTE'}</div><div class="total-value">${esc(fmt(r.amount,r.currency))}</div></div>
${bank.bank_name?`<h2>Bank details / Dados bancários</h2><table class="details bank-details"><tr>${kv('Bank',bank.bank_name)}${kv('Beneficiary',bank.beneficiary_name)}${kv('Account number',bank.account_number)}</tr><tr>${kv('SWIFT / BIC',bank.swift)}${kv('IBAN',bank.iban)}${kv('ABA / Routing',[bank.aba_number,bank.routing_number].filter(Boolean).join(' / '))}</tr>${bank.bank_address||bank.beneficiary_address?`<tr>${kv('Bank address',bank.bank_address)}<td colspan="2"><span class="label">Beneficiary address</span><div>${esc(bank.beneficiary_address||'—')}</div></td></tr>`:''}</table>`:''}
${r.notes?'<h2>Notes / Instructions</h2><p class="notes">'+esc(r.notes)+'</p>':''}<p class="note-text">${r.note_type==='debit'?'Debit adjustment issued to the recipient.':'Credit adjustment issued in favor of the recipient.'}</p><div class="footer">${esc(r.issuer.name)}${r.issuer.email?' · '+esc(r.issuer.email):''}<br>${title} · ${esc(r.note_number)}${r.order_number?' · Order '+esc(r.order_number):''}</div><button class="print-button" onclick="window.print()">Imprimir / Salvar PDF</button></body></html>`;}
async function pdf(r){if(!r)return;const w=window.open('','_blank');if(!w)return msg('Permita pop-ups para gerar o PDF.');
 try{
  const ids=[...new Set([r.issuer.id,r.recipient.id].filter(Boolean))];
  let registry=companies;
  if(ids.length){
   const {data,error}=await db().from('companies').select(companyColumns).in('id',ids);
   if(error)throw error;
   registry=data;
  }
  w.document.write(pdfHtml(await updateClaimBLReference(r),registry));w.document.close();
 }catch(error){w.close();throw Error('Não foi possível atualizar os dados do cadastro para o PDF: '+error.message);}
const images=[...w.document.images];Promise.all(images.map(img=>img.complete?Promise.resolve():new Promise(resolve=>{img.onload=img.onerror=resolve;setTimeout(resolve,10000);}))).then(()=>{w.focus();w.print();});}

tabs.onclick=async e=>{const tab=e.target.closest('[data-tab]')?.dataset.tab;if(!tab)return;if(dirty&&!confirm('Sair sem salvar as alterações da nota?'))return;details.hidden=tab!=='claims';panel.hidden=tab!=='notes';tabs.querySelectorAll('button').forEach(b=>b.classList.toggle('primary',b.dataset.tab===tab));if(tab==='notes'){panel.innerHTML='<div class="card"><p data-message>Carregando notas…</p></div>';try{await load();list();}catch(e){msg(e.message);}}};
panel.addEventListener('submit',e=>{if(e.target.matches('[data-editor]')){e.preventDefault();save(e.target);}});panel.addEventListener('input',e=>{if(e.target.closest('[data-editor]'))dirty=true;else if(e.target.matches('[data-search]'))filter();});panel.addEventListener('change',e=>{if(e.target.matches('[data-note-status]')){changeStatus(e.target);return;}if(e.target.matches('[data-status-filter]')){filter();return;}const f=e.target.closest('[data-editor]');if(!f){if(e.target.matches('[data-filter]'))filter();return;}dirty=true;if(e.target.matches('[data-note-bank]')){showBank(f,banks.find(b=>String(b.id)===e.target.value)||{});return;}if(e.target.matches('[data-order-link]')){const o=linkedOrders.find(o=>o.key===e.target.value);showOrder(f,o||{});if(o){f.elements.order_number.value=o.number;f.elements.booking.value=o.booking||'';}return;}const set=(k,v)=>{if(f.elements[k])f.elements[k].value=v??'';};if(e.target.matches('[data-company]')){const side=e.target.dataset.company,c=companies.find(c=>String(c.id)===e.target.value);for(const k of partyFields){f.elements[side+'_'+k].readOnly=!!c;if(c)set(side+'_'+k,c[k]);}}if(e.target.matches('[data-claim]')){const c=window.claimData?.[e.target.value];if(c){for(const [k,v]of Object.entries({claim_id:c.id,order_number:c.order,booking:c.booking,recipient_name:c.importer,reason:c.description,currency:c.currency,amount:c.approvedAmount>0?c.approvedAmount:c.amount}))set(k,v);f.querySelector('[data-company="recipient"]').value='';for(const k of partyFields)f.elements['recipient_'+k].readOnly=false;const matches=linkedOrders.filter(o=>o.number===c.order);const o=matches.length===1?matches[0]:null;f.querySelector('[data-order-link]').value=o?.key||'';showOrder(f,o||{});if(o&&!c.booking)set('booking',o.booking);}}if(e.target.name==='note_type'&&!editing)set('note_number',number(e.target.value));});
panel.addEventListener('click',async e=>{const b=e.target.closest('[data-action]');if(!b||saving)return;try{const a=b.dataset.action;if(a==='new')open();else if(a==='back'){if(!dirty||confirm('Voltar sem salvar?'))list();}else if(a==='refresh'){await load();list();}else if(a==='edit')open(records.find(r=>r.id===b.dataset.id));else if(a==='pdf')await pdf(records.find(r=>r.id===b.dataset.id));else if(a==='editor-pdf'){if(dirty)return msg('Salve as alterações antes de gerar o PDF.');await pdf(editing);}}catch(e){msg(e.message);}});
const style=document.createElement('style');style.textContent='#claim [hidden]{display:none!important}#claim [data-editor] .card{padding:14px;margin-bottom:12px}#claim [data-editor] label{display:block;font-size:11px}#claim [data-editor] input,#claim [data-editor] select,#claim [data-editor] textarea{width:100%}#claim [data-rows] td{padding:6px;font-size:11px}';document.head.append(style);
window.aesClaimNotes={read,number,tradeOrder,resolveOrder,pdfHtml,bankSnapshot,registeredParty,noteTotals};
})();
