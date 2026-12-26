function aesCargoAmount(value) {
  let text = String(value ?? '').trim();
  if (!text) return null;
  if (text.includes(',') && text.includes('.')) {
    text = text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replace(/\./g, '') : text.replace(/,/g, '');
  }
  const amount = Number(text.replace(',', '.'));
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function aesGrossFromSacks(sackKg, tareKg, packages) {
  const weight = aesCargoAmount(sackKg);
  const tare = aesCargoAmount(tareKg);
  const count = aesCargoAmount(packages);
  return weight > 0 && tare != null && count > 0 ? (weight + tare) * count : null;
}

function aesRemittanceCargo(load, allocatedKg) {
  const bagWeight = aesCargoAmount(load.bagWeight);
  const bagTare = aesCargoAmount(load.bagTare);
  const fullNet = aesCargoAmount(load.remessa?.xml?.weightKg ?? load.weight ?? load.totalKg);
  const net = allocatedKg ?? fullNet;
  const fullBags = aesCargoAmount(load.bagTotal ?? load.bags);
  const fullGross = aesCargoAmount(load.grossWeight);
  const ratio = fullNet > 0 && net >= 0 ? net / fullNet : null;
  const bags = ratio != null && fullBags > 0 ? fullBags * ratio : net > 0 && bagWeight > 0 ? net / bagWeight : null;
  const gross = ratio != null && fullGross >= fullNet && fullGross > 0 ? fullGross * ratio
    : net > 0 && bags != null && bagTare != null ? net + bags * bagTare : null;
  return {net, bags, gross, bagWeight, bagTare};
}

function aesSumCargo(rows, key) {
  const amounts = rows.map(row => aesCargoAmount(row[key]));
  return amounts.length && amounts.every(amount => amount != null)
    ? amounts.reduce((total, amount) => total + amount, 0) : null;
}

// Largest remainder preserves the NF-e totals, including whole sacks and kg to 3 decimals.
function aesProportionalCargo(total, shares, digits) {
  if (total == null || !shares.length || shares.some(value => !Number.isFinite(value) || value <= 0)) return shares.map(() => null);
  const factor = 10 ** digits, units = Math.round(total * factor), sum = shares.reduce((a,b) => a+b,0);
  const exact = shares.map(value => units * value / sum), result = exact.map(Math.floor);
  let remaining = units - result.reduce((a,b) => a+b,0);
  const rank = exact.map((value,index) => ({index,remainder:value-result[index]})).sort((a,b) => b.remainder-a.remainder || a.index-b.index);
  for (let i=0; i<remaining; i++) result[rank[i % rank.length].index]++;
  return result.map(value => value/factor);
}

async function aesReadExportFiscalVolumes(invoice) {
  if (!invoice.xml_path) return {};
  const {data,error} = await window.aesSharedClient.storage.from('aes-nfe-xml').download(invoice.xml_path);
  if (error || !data) throw Error('Não foi possível ler o XML da NF-e de exportação '+(invoice.invoice_number||'')+'.');
  const xml = new DOMParser().parseFromString(await data.text(),'application/xml');
  const inf = [...xml.getElementsByTagNameNS('*','infNFe')].find(node => node.getAttribute('Id')==='NFe'+invoice.invoice_key);
  if (!inf) throw Error('Chave do XML não corresponde à NF-e de exportação '+(invoice.invoice_number||'')+'.');
  const transport = [...inf.children].find(node => node.localName==='transp');
  const volumes = [...(transport?.children||[])].filter(node => node.localName==='vol');
  const sum = name => {
    const amounts = volumes.map(volume => aesCargoAmount([...volume.children].find(node => node.localName===name)?.textContent));
    return amounts.length && amounts.every(value => value != null && value > 0) ? amounts.reduce((a,b)=>a+b,0) : null;
  };
  return {net:sum('pesoL'),gross:sum('pesoB'),bags:sum('qVol')};
}

function aesInvoiceDocumentCargo(invoice, items, fiscal={}) {
  const rows = items.map(item => aesRemittanceCargo(item.truck?.payload||{},aesCargoAmount(item.quantity_kg)));
  const allocationNet = aesSumCargo(rows,'net');
  const rawNet = fiscal.net ?? allocationNet;
  const net = rawNet == null ? null : Math.round(rawNet*1000)/1000;
  const rawBags = fiscal.bags ?? aesSumCargo(rows,'bags');
  const rawGross = fiscal.gross ?? aesSumCargo(rows,'gross');
  const gross = rawGross != null && net != null && rawGross >= net ? Math.round(rawGross*1000)/1000 : null;
  const bags = rawBags == null ? null : Math.round(rawBags);
  const numbers = [...new Set(invoice.container_numbers||[])];
  const amounts = new Map(), sourceAmounts = new Map(), splitSource = new Map();
  for(const item of items) sourceAmounts.set(item.truck_id,(sourceAmounts.get(item.truck_id)||0)+Math.round(Number(item.quantity_kg)*1000));
  const distribution = Array.isArray(invoice.container_allocations) ? invoice.container_allocations : [];
  let valid = distribution.length>0;
  for(const item of distribution){
    const weight=Math.round(Number(item.quantity_kg)*1000);
    if(!numbers.includes(item.container_number)||!sourceAmounts.has(item.truck_id)||!Number.isSafeInteger(weight)||weight<=0){valid=false;break}
    amounts.set(item.container_number,(amounts.get(item.container_number)||0)+weight);
    splitSource.set(item.truck_id,(splitSource.get(item.truck_id)||0)+weight);
  }
  valid=valid && numbers.every(number=>amounts.get(number)>0) && sourceAmounts.size===splitSource.size && [...sourceAmounts].every(([id,weight])=>splitSource.get(id)===weight);
  let containers=[];
  if(numbers.length===1) containers=[{number:numbers[0],net,bags,gross}];
  else if(valid && net!=null){
    const shares=numbers.map(number=>amounts.get(number));
    const nets=aesProportionalCargo(net,shares,3), sacks=aesProportionalCargo(bags,shares,0);
    const packaging=aesProportionalCargo(gross==null?null:gross-net,shares,3);
    containers=numbers.map((number,index)=>({number,net:nets[index],bags:sacks[index],gross:packaging[index]==null?null:Math.round((nets[index]+packaging[index])*1000)/1000}));
  } else containers=numbers.map(number=>({number,net:null,bags:null,gross:null}));
  return {net,bags,gross,containers,missingSplit:numbers.length>1&&!valid};
}

async function aesReadDocumentAllocations(order) {
  const client = window.aesSharedClient;
  if (!client) throw Error('Conexão indisponível para consultar as NF-e de exportação.');
  async function all(query) {
    const rows=[], size=500;
    for(let offset=0;;offset+=size){
      const {data,error}=await query.range(offset,offset+size-1);
      if(error)throw Error('Não foi possível consultar as NF-e de exportação da ordem.');
      rows.push(...(data||[]));
      if(!data||data.length<size)return rows;
    }
  }
  const [invoices,allocations]=await Promise.all([
    all(client.from('aes_export_invoices').select('id,order_number,container_numbers,container_allocations,status,invoice_number,invoice_key,xml_path').eq('order_number',order).in('status',['draft','issued']).order('id')),
    all(client.from('aes_export_invoice_allocations').select('invoice_id,truck_id,quantity_kg,invoice:aes_export_invoices!inner(order_number),truck:aes_loading_trucks(payload)').eq('invoice.order_number',order).order('invoice_id').order('truck_id'))
  ]);
  const byInvoice=new Map(),trucks=new Map();
  for(const item of allocations){
    if(!byInvoice.has(item.invoice_id))byInvoice.set(item.invoice_id,[]);
    byInvoice.get(item.invoice_id).push(item);
    if(item.truck?.payload)trucks.set(item.truck_id,item.truck.payload);
  }
  const cargo=[];
  // Read in small batches instead of downloading every XML at once.
  for(let offset=0;offset<invoices.length;offset+=4){
    cargo.push(...await Promise.all(invoices.slice(offset,offset+4).map(async invoice=>{
      const fiscal=await aesReadExportFiscalVolumes(invoice);
      return aesInvoiceDocumentCargo(invoice,byInvoice.get(invoice.id)||[],fiscal);
    })));
  }
  return {cargo,trucks:[...trucks.values()]};
}

async function aesLoadBrokerDocumentCargo(order,{silent=false}={}) {
  const [registered,result] = await Promise.all([
    loadBrokerRegisteredContainers(order.order),
    aesReadDocumentAllocations(order.order)
  ]);
  const {cargo,trucks}=result, byContainer=new Map();
  for(const invoice of cargo)for(const entry of invoice.containers){
    if(!byContainer.has(entry.number))byContainer.set(entry.number,[]);
    byContainer.get(entry.number).push(entry);
  }
  const containers=(registered.length?registered:order.containers||[])
    .filter(container=>container.number||container.container)
    .map(container=>{
      const number=container.number||container.container,rows=byContainer.get(number)||[];
      const netWeightKg=aesSumCargo(rows,'net'),grossWeightKg=aesSumCargo(rows,'gross'),bagCount=aesSumCargo(rows,'bags');
      return {...container,number,netWeightKg,grossWeightKg,bagCount,netWeight:netWeightKg,net:netWeightKg,grossWeight:grossWeightKg,gross:grossWeightKg,items:bagCount,bags:bagCount};
    });
  // Documents show only containers covered by an export invoice, never contract weights.
  const billed=containers.filter(container=>byContainer.has(container.number));
  const warnings=[];
  if(!cargo.length)warnings.push('Nenhuma minuta/NF-e de exportação registrada para a ordem.');
  if(cargo.some(invoice=>invoice.missingSplit))warnings.push('Nota única antiga sem divisão por contêiner. Abra a minuta e registre os pesos para preencher os documentos.');
  if(cargo.some(invoice=>invoice.net==null||invoice.gross==null||invoice.bags==null))warnings.push('Há pesos ou sacas não informados na NF-e/minuta. Confira os dados antes de emitir os documentos.');
  if(!silent&&warnings.length)window.notify?.(warnings.join(' '));
  const rounded=field=>{const value=aesSumCargo(cargo,field);return value==null?null:Math.round(value*1000)/1000};
  return {trucks,containers:billed,allContainers:containers,net:rounded('net'),gross:rounded('gross'),bags:rounded('bags')};
}
