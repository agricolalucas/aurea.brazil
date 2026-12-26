/* Pré-preenchimento automático de cotações: leitura local PDF/imagem, sem sobrescrever dados. */
(function(){
 'use strict';
 const PDF_URL='https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
 const OCR_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/';
 const $=(id)=>document.getElementById(id);
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const rules=[
 ['Ocean Freight',/\b(?:ocean\s+freight|sea\s+freight|frete\s+mar[ií]timo|frete\s+oceanico|ocean\s+rate)\b/i,'Por Container'],
 ['THC',/\b(?:thc|terminal\s+handling(?:\s+charge)?)\b/i,'Por Container'],
 ['Seal',/\b(?:seal(?:\s+fee|\s+charge)?|lacre)\b/i,'Por Container'],
 ['BL Fee',/\b(?:b\s*\/?\s*l\s+(?:fee|charge)|bill\s+of\s+lading(?:\s+fee)?|taxa\s+(?:de\s+)?bl|emissao\s+(?:de\s+)?bl)\b/i,'Por BL'],
 ['Documentation Fee',/\b(?:documentation(?:\s+fee|\s+charge)?|doc(?:ument)?\s+fee|taxa\s+documental|documentacao)\b/i,'Por BL'],
 ['Frete rodoviário',/\b(?:frete\s+rodoviario|truck(?:ing)?\s+freight|road\s+freight)\b/i,'Por Viagem'],
 ['ISPS',/\bisps\b/i,''],['BAF',/\bbaf\b/i,''],['CAF',/\bcaf\b/i,''],['PSS',/\bpss\b/i,''],
 ['Handling Fee',/\bhandling\s+fee\b/i,''],['VGM',/\bvgm\b/i,''],['Surcharge',/\bsurcharge\b/i,'']
 ];
 const currencies='(?:US\\s*\\$|R\\s*\\$|USD|BRL|EUR|CNY|INR|AED|€)';
 const moneyNumber='(?:\\d{1,3}(?:[.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)';
 const moneyPattern=new RegExp('('+currencies+')\\s*('+moneyNumber+')(?![\\d.,])|(?<![\\d.,])('+moneyNumber+')\\s*('+currencies+')','gi');
 function currency(s){return s.replace(/\s/g,'').toUpperCase().replace('US$','USD').replace('R$','BRL').replace('€','EUR')}
 function number(s){
  const dot=s.lastIndexOf('.'),comma=s.lastIndexOf(','),last=Math.max(dot,comma);
  if(last<0)return Number(s);
  if(s.length-last-1<=2)return Number(s.slice(0,last).replace(/[.,]/g,'')+'.'+s.slice(last+1));
  return Number(s.replace(/[.,]/g,''));
 }
 function explicitBase(s){
  const a=[];
  if(/(?:por|per|\/)\s*(?:container|conteiner|cntr|ctr|teu|feu)\b/.test(s))a.push('Por Container');
  if(/(?:por|per|\/)\s*(?:b\s*\/?\s*l|bill\s+of\s+lading)\b/.test(s))a.push('Por BL');
  if(/(?:por|per|\/)\s*(?:ton(?:ne|elada|eladas)?|mt)\b/.test(s))a.push('Por Ton');
  if(/(?:por|per|\/)\s*(?:viagem|trip|truck)\b/.test(s))a.push('Por Viagem');
  return a.length===1?a[0]:a.length>1?'ambiguous':'';
 }
 // SCAN: usar somente a coluna Valor Unitário e a coluna Tipo de Cobrança.
 const scanColumns=/\b(?:tipo\s+de\s+cobranca|valor\s+unitario|(?:valor\s+)?total(?:\s+(?:em\s+)?(?:brl|usd|reais|dolares|da\s+taxa))?|moeda|currency|quantidade|qtd\.?|qtde\.?|tipo\s+de\s+despesa\s*\/\s*servico|(?:descricao|nome)(?:\s+(?:da\s+(?:taxa|despesa)|do\s+servico))?|taxa\s+de\s+cambio|servico|despesa|taxa|equipamento|tipo\s+de\s+container|modalidade|observacao|cotacao)\b/gi;
 function scanColumnKind(label){
  if(/^tipo\s+de\s+cobranca$/.test(label))return 'base';
  if(/^valor\s+unitario$/.test(label))return 'rate';
  if(/^(?:moeda|currency)$/.test(label))return 'currency';
  if(/^(?:valor\s+)?total\b/.test(label))return 'total';
  if(/^(?:quantidade|qtd|qtde)/.test(label))return 'qty';
  if(/^(?:descricao|nome|servico|despesa|taxa)$/.test(label)||/^(?:descricao|nome)\s/.test(label)||/^tipo\s+de\s+despesa/.test(label))return 'service';
  return 'other';
 }
 function scanHeader(line){
  const n=norm(line);
  if(!/\bvalor\s+unitario\b/.test(n)||!/\btipo\s+de\s+cobranca\b/.test(n))return null;
  const columns=[...n.matchAll(scanColumns)].map(m=>scanColumnKind(m[0].trim()));
  if(columns.filter(x=>x==='rate').length!==1||columns.filter(x=>x==='base').length!==1)return null;
  if(!columns.includes('service'))columns.unshift('service');
  if(columns.filter(x=>x==='service').length!==1)return null;
  return columns;
 }
 const scanUnit='(?:por\\s+|per\\s+|/\\s*)?(?:cont[eê]iner(?:es)?|containers?|cntrs?|cnt|ctr|fcl|teu|feu|b\\s*[./-]?\\s*l|bill\\s+of\\s+lading|ton(?:eladas?|nes?)?|mt|viagem|trip|truck)';
 const scanAmount='(?:'+currencies+'\\s*)?'+moneyNumber+'(?:\\s*'+currencies+')?';
 function scanBase(text){
  const n=norm(text).trim().replace(/[.]+$/,'').replace(/\s+/g,' ');
  if(/^(?:por |per |\/\s*)?(?:conteiner(?:es)?|containers?|cntrs?|cnt|ctr|fcl|teu|feu)$/.test(n))return 'Por Container';
  if(/^(?:por |per |\/\s*)?(?:b\s*[./-]?\s*l|bill of lading)$/.test(n))return 'Por BL';
  if(/^(?:por |per |\/\s*)?(?:ton(?:eladas?|nes?)?|mt)$/.test(n))return 'Por Ton';
  if(/^(?:por |per |\/\s*)?(?:viagem|trip|truck)$/.test(n))return 'Por Viagem';
  return '';
 }
 function scanRow(line,columns,road){
  const fragments={service:'.+?',rate:scanAmount,base:scanUnit,currency:currencies,total:scanAmount,qty:moneyNumber,other:'.+?'};
  const cells=line.trim().split(/\s*[|;\t]\s*|\s{2,}/).filter(Boolean);
  let values=cells.length===columns.length?cells:null;
  function valid(values){
   return values&&values.every((v,i)=>new RegExp('^(?:'+fragments[columns[i]]+')$','i').test(v));
  }
  if(!valid(values)){
   const pattern=new RegExp('^'+columns.map(c=>'('+fragments[c]+')').join('\\s+')+'$','i');
   values=line.replace(/\s*[|;\t]\s*/g,' ').trim().match(pattern)?.slice(1);
  }
  if(!valid(values))return null;
  const field=k=>values[columns.indexOf(k)]||'';
  const label=field('service').trim(),amount=field('rate').trim(),base=scanBase(field('base'));
  if(!label||!/[a-z]/i.test(norm(label))||!base||/^(?:sub)?total\b/i.test(norm(label))||(!road&&base==='Por Viagem')||(road&&['Por Container','Por BL'].includes(base)))return null;
  const match=amount.match(new RegExp('^(?:('+currencies+')\\s*)?('+moneyNumber+')(?:\\s*('+currencies+'))?$','i'));
  if(!match)return null;
  const cur=[field('currency'),match[1],match[3]].filter(Boolean).map(currency);
  const val=number(match[2]);
  if(!cur.length||new Set(cur).size!==1||!Number.isFinite(val)||val<0)return null;
  const hits=rules.filter(x=>x[1].test(norm(label))&&(!road||x[0]==='Frete rodoviário'||!x[2])&&(road||x[0]!=='Frete rodoviário'));
  const type=hits.length===1?hits[0][0]:label;
  return {type,currency:cur[0],value:String(val),base,defaultBase:base,source:line,scan:true};
 }
 function identify(text,road){
  const found=new Map(),notes=[];
  // Formato tabular explícito: serviço | tarifa unitária | base | moeda | total(is).
  // Só usa a coluna de tarifa quando o cabeçalho identifica Rate / Unit / Currency.
  const tabularRow=new RegExp('^(.+?)\\s+('+moneyNumber+')\\s+((?:per|por|/)\\s+(?:container|contêiner|conteiner|cntr|ctr|teu|feu|b\\s*/?\\s*l|bill of lading|ton(?:ne|elada)?|mt|viagem|trip|truck|documentation fee))\\s+('+currencies+')(?:\\s+'+moneyNumber+'){0,2}\\s*$','i');
  let unitRateTable=false,scanTable=null;
  function add(record){
   const key=norm(record.type);
   if(!found.has(key))found.set(key,record);
   else{
    const previous=found.get(key);
    if(!previous||previous.currency!==record.currency||previous.value!==record.value||previous.base!==record.base){found.set(key,null);notes.push(record.source)}
   }
  }
  for(const raw of text.split(/\r?\n/)){
   const line=raw.trim(),n=norm(line);
   const scan=scanHeader(line);
   if(scan){scanTable=scan;unitRateTable=false;continue;}
   if(scanTable){
    if(/^(?:total(?: geral)?|subtotal|observacoes?|condicoes|validade|informacoes adicionais|notas?|termos)\b/i.test(n)){scanTable=null;continue;}
    if(!line)continue;
    const rec=scanRow(line,scanTable,road);
    if(rec)add(rec);else if(/\d/.test(line))notes.push(line);
    continue;
   }
   if(/\b(?:rate|tarifa|valor unitario)\b.*\b(?:unit|unidade|base)\b.*\b(?:currency|moeda)\b/.test(n)){unitRateTable=true;continue}
   if(unitRateTable&&/\b(?:charges name|invoice party|customer code|collection business unit|total geral|grand total)\b/.test(n)){unitRateTable=false;continue}
   if(!line||/[-−]\s*\d|\(\s*(?:USD|BRL|EUR|R\$|US\$)?\s*\d/i.test(line)||/\b(?:subtotal|grand\s+total|total(?:\s+geral|\s+amount)?|somatorio)\b/.test(n)||/%/.test(n))continue;
   if(unitRateTable){
    const table=line.match(tabularRow);
    if(table){
     const [,label,rate,unit,cur]=table;
     const labelNorm=norm(label),hits=rules.filter(x=>x[1].test(labelNorm)&&(!road||x[0]==='Frete rodoviário'||!x[2])&&(road||x[0]!=='Frete rodoviário'));
     const base=explicitBase(norm(unit)),val=number(rate);
     // "Per Documentation Fee" não é uma base inequívoca de BL; não converte automaticamente.
     if(!base||base==='ambiguous'||hits.length>1||!Number.isFinite(val)||val<0||/\d/.test(label)||(!road&&base==='Por Viagem')||(road&&['Por Container','Por BL'].includes(base))){notes.push(line);continue}
     const type=hits.length===1?hits[0][0]:label.trim(),defaultBase=hits[0]?.[2]||'';
     add({type,currency:currency(cur),value:String(val),base,defaultBase,source:line});
     continue;
    }
   }
   const hits=rules.filter(x=>x[1].test(n)&&(!road||x[0]==='Frete rodoviário'||!x[2])&&(road||x[0]!=='Frete rodoviário'));
   if(!hits.length)continue;
   const matched=[...line.matchAll(moneyPattern)];
   if(hits.length!==1||matched.length!==1){if(matched.length)notes.push(line);continue}
   const m=matched[0],cur=currency(m[1]||m[4]),val=number(m[2]||m[3]),base=explicitBase(n);
   const remainder=line.slice(0,m.index)+line.slice(m.index+m[0].length);
   if(!Number.isFinite(val)||val<0||base==='ambiguous'||/\d+[.,]\d+|\b\d{2,}\b(?!\s*['’]|(?:ft|hc|gp)\b)/i.test(remainder)){notes.push(line);continue}
   const [type,,fallback]=hits[0];
   add({type,currency:cur,value:String(val),base,defaultBase:fallback,source:line});
  }
  return {records:[...found.values()].filter(Boolean),notes};
 }
 function identifyFields(text,filename,road){
  const fields={}, lines=String(text||'').split(/\r?\n/);
  const specs=[
   ['fqProposalV99',/(?:proposal\s*(?:no\.?|number|#)|quotation\s*(?:no\.?|number|#)|quote\s*(?:no\.?|number|#)|(?:n[úu]mero|n[º°o.]?)\s*(?:da\s*)?(?:proposta|cota[cç][aã]o|oferta)|oferta|offer\s*(?:no\.?|number|#))\s*[:#-]?\s*([A-Z0-9][A-Z0-9./-]{2,})/i],
   ['fqCompanyV99',/^\s*(?:forwarder|agente de carga|agente|freight forwarder|transportadora)\s*[:\-]\s*(.+)$/i],
   ['fqLineV99',/^\s*(?:shipping line|carrier|armador|companhia mar[ií]tima)\s*[:\-]\s*(.+)$/i],
   ['fqPolV99',/^\s*(?:port of loading|porto de embarque|porto de origem|POL)\s*[:\-]\s*(.+)$/i],
   ['fqPodV99',/^\s*(?:port of discharge|porto de descarga|porto de destino|POD)\s*[:\-]\s*(.+)$/i],
   ['fqFreeV99',/^\s*(?:free time|prazo livre|free days)\s*[:\-]?\s*(\d+(?:\s*\/\s*\d+)?\s*(?:dias|days)?)/i],
   ['fqTransitV99',/^\s*(?:transit(?: time)?|tr[aâ]nsito|tempo de tr[aâ]nsito)\s*[:\-]?\s*(\d+(?:\s*[-–]\s*\d+)?\s*(?:dias|days)?)/i],
   ['fqValidityV99',/^\s*(?:validity|valid until|valid to|validade|v[aá]lid[oa] at[eé]|expiration date)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})/i]
  ];
  for(const [id,pattern] of specs){
   if(road&&['fqLineV99','fqPolV99','fqPodV99','fqFreeV99','fqTransitV99'].includes(id))continue;
   const vals=[...new Set(lines.map(l=>l.match(pattern)?.[1]?.trim()).filter(Boolean))];
   if(vals.length===1){
    let val=vals[0];
    if(id==='fqValidityV99'){
     if(val.includes('/'))val=val.split('/').reverse().join('-');
     const date=new Date(val+'T00:00:00Z');if(!Number.isFinite(+date)||date.toISOString().slice(0,10)!==val)continue;
    }
    if(val.length<=150)fields[id]=val;
   }
  }
  if(!fields.fqProposalV99){
   const n=String(filename||'').match(/\b(?:oferta|offer|proposal|proposta|quote|quotation)\s*[-_#:]?\s*(\d{3,}[A-Z0-9-]*)/i);
   if(n)fields.fqProposalV99=n[1];
  }
  return fields;
 }
 function isRoad(){return !$('fqRoadOrigin')?.closest('[data-fq-road]')?.hidden}
 function lineText(content){
  const rows=[];
  for(const item of content.items){
   if(!item.str||!item.transform)continue;
   const x=item.transform[4],y=item.transform[5];
   let row=rows.find(r=>Math.abs(r.y-y)<=3);
   if(!row){row={y,items:[]};rows.push(row)}
   row.items.push({x,str:item.str});
  }
  return rows.sort((a,b)=>b.y-a.y).map(r=>r.items.sort((a,b)=>a.x-b.x).map(i=>i.str).join(' ')).join('\n');
 }
 let ocrPromise, pdfPromise;
 function loadOcr(){
  if(window.Tesseract)return Promise.resolve(window.Tesseract);
  if(!ocrPromise)ocrPromise=new Promise((resolve,reject)=>{
   const script=document.createElement('script');script.src=OCR_URL+'tesseract.min.js';script.onload=()=>window.Tesseract?resolve(window.Tesseract):reject(Error('OCR indisponível'));script.onerror=()=>reject(Error('Não foi possível carregar OCR'));document.head.append(script);
  }).catch(e=>{ocrPromise=null;throw e});
  return ocrPromise;
 }
 async function readFile(file,status){
  if(file.size>3000000)throw Error('Arquivo máximo: 3 MB.');
  let worker;
  async function ocr(input){
   if(!worker){const t=await loadOcr();worker=await t.createWorker('eng+por',1,{workerPath:OCR_URL+'worker.min.js',corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',logger:m=>{if(m.status==='recognizing text')status('Reconhecendo texto… '+Math.round(m.progress*100)+'%')}})}
   const result=await worker.recognize(input);return result.data.text;
  }
  try {
   if(/\.pdf$/i.test(file.name)||file.type==='application/pdf'){
    if(!pdfPromise)pdfPromise=import(PDF_URL+'pdf.mjs').catch(e=>{pdfPromise=null;throw e});
    const pdfjs=await pdfPromise;pdfjs.GlobalWorkerOptions.workerSrc=PDF_URL+'pdf.worker.mjs';
    const doc=await pdfjs.getDocument({data:await file.arrayBuffer(),isEvalSupported:false}).promise;
    try{
     if(doc.numPages>12)throw Error('Propostas com mais de 12 páginas: cole o texto das páginas de tarifas.');
     const result=[];
     for(let p=1;p<=doc.numPages;p++){
      status('Lendo página '+p+' de '+doc.numPages+'…');
      const page=await doc.getPage(p);
      let txt=lineText(await page.getTextContent());
      if(txt.replace(/\s/g,'').length<60){
       let viewport=page.getViewport({scale:2});if(viewport.width*viewport.height>12000000)viewport=page.getViewport({scale:Math.sqrt(12000000/(viewport.width*viewport.height))*2});
       const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
       await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;txt=await ocr(canvas);
      }
      result.push(txt);page.cleanup();
     }
     return result.join('\n');
    }finally{await doc.destroy()}
   }
   if(/\.(jpe?g|png|webp|bmp|tiff?)$/i.test(file.name)||/^image\/(?:jpeg|png|webp|bmp|tiff)$/.test(file.type))return await ocr(file);
   throw Error('Formato não suportado. Escolha PDF ou imagem JPG, PNG ou WEBP.');
  }finally{if(worker)await worker.terminate()}
 }
 function rows(){return Array.from($('fqServicesBodyV101').querySelectorAll('tr'))}
 function rowFor(type){
  return rows().find(r=>{const v=norm(r.querySelector('.fq-s-type')?.value);return v===norm(type)||rules.find(x=>x[0]===type)?.[1].test(v)});
 }
 function mount(){
  const file=$('fqFileV99'),editor=$('freightQuoteEditorV99');if(!file||!editor||$('fqPrefillProposal'))return;
  file.accept='.pdf,.jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,application/pdf,image/*';
  const toolbar=document.createElement('div');toolbar.style.cssText='display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px';
  const button=document.createElement('button');button.type='button';button.className='btn';button.id='fqPrefillProposal';button.textContent='Pré-preencher valores';
  const hint=document.createElement('span');hint.className='sub';hint.textContent='Anexe PDF ou imagem para preencher automaticamente. Confira antes de salvar.';toolbar.append(button,hint);file.after(toolbar);
  const dialog=document.createElement('dialog');dialog.id='fqPrefillReview';dialog.className='card';dialog.style.cssText='width:min(900px,94vw);max-height:85vh;overflow:auto;padding:18px;border:1px solid #cbd5e1;border-radius:12px;color:inherit';
  dialog.innerHTML='<div class="pagehead"><h2 style="margin:0">Pré-preencher valores da cotação</h2><button type="button" class="btn" data-close>Fechar</button></div><p class="sub" role="status" data-status></p><label>Texto da proposta (editável)</label><textarea rows="6" style="width:100%;resize:vertical" placeholder="Cole aqui as linhas com serviço, moeda e valor."></textarea><div style="margin:8px 0"><button type="button" class="btn" data-find>Identificar valores</button></div><div data-review></div><div class="toolbar" style="justify-content:flex-end;margin-top:12px"><button type="button" class="btn primary" data-apply disabled>Aplicar selecionados</button></div>';
  // O documento anexado é processado no navegador, sem envio a serviço de OCR.
  document.body.append(dialog);
  const area=dialog.querySelector('textarea'),out=dialog.querySelector('[data-review]'),status=dialog.querySelector('[data-status]'),apply=dialog.querySelector('[data-apply]'),find=dialog.querySelector('[data-find]');
  let serial=0,selected=[],busy=false,savedFile=null,sourceName='',lastText='';
  const setStatus=s=>{status.textContent=s};
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{if(busy){serial++;busy=false;$('fqSaveV99').disabled=false;}button.disabled=false;find.disabled=false;apply.disabled=true});
  function setField(field,value){if(!field||field.value===value)return;field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));}
  function applyRecord(rec,base,overwrite=false){let row=rowFor(rec.type);if(row&&!overwrite&&row.querySelector('.fq-s-val')?.value!=='')return false;if(!row){window.addFreightServiceV101();row=rows().at(-1);setField(row.querySelector('.fq-s-type'),rec.type)}const cur=row.querySelector('.fq-s-cur'),unit=row.querySelector('.fq-s-base');if(!cur||!unit||![...cur.options].some(o=>o.value===rec.currency)||![...unit.options].some(o=>o.value===base))return false;setField(cur,rec.currency);setField(row.querySelector('.fq-s-val'),rec.value);setField(unit,base);return true;}
  function fillAutomatically(contents,name){const data=identify(contents,isRoad());let applied=0,fields=0;for(const [id,val] of Object.entries(identifyFields(contents,name,isRoad()))){const field=$(id);if(field&&!field.value){setField(field,val);fields++;}}for(const rec of data.records){const row=rowFor(rec.type),base=rec.base||row?.querySelector('.fq-s-base')?.value||rec.defaultBase;if(base&&applyRecord(rec,base))applied++;}return {applied,fields,notes:data.notes.length};}
  function review(){
   selected=[];out.replaceChildren();apply.disabled=true;
   const data=identify(area.value,isRoad());
   setStatus(data.records.length?data.records.length+' serviço(s) identificado(s). Confira a moeda, valor e base antes de aplicar.':'Nenhum valor inequívoco identificado. Revise o texto ou preencha manualmente.');
   if(data.notes.length){const p=document.createElement('p');p.className='sub';p.textContent='Linhas ambíguas ignoradas: '+data.notes.length+'. Confira os valores no arquivo original.';out.append(p)}
   if(!data.records.length)return;
   const table=document.createElement('table');table.style.width='100%';table.innerHTML='<thead><tr><th>Aplicar</th><th>Serviço</th><th>Moeda</th><th>Valor</th><th>Base</th><th>Conferência</th></tr></thead><tbody></tbody>';
   const body=table.querySelector('tbody');
   for(const rec of data.records){
    const existing=rowFor(rec.type),current=existing?.querySelector('.fq-s-val')?.value,base=rec.base||existing?.querySelector('.fq-s-base')?.value||rec.defaultBase;
    if(!base||(isRoad()?base==='Por Container'||base==='Por BL':base==='Por Viagem'))continue;
    const tr=document.createElement('tr'),check=document.createElement('input');check.type='checkbox';check.style.width='auto';check.checked=current===undefined||current==='';check.onchange=()=>{apply.disabled=!selected.some(x=>x.check.checked)};
    const td=document.createElement('td');td.append(check);tr.append(td);
    for(const value of [rec.type,rec.currency,Number(rec.value).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}),base+(rec.base?'':' (padrão)'),current?'Atual: '+current:rec.source]){const cell=document.createElement('td');cell.textContent=value;tr.append(cell)}
    body.append(tr);selected.push({rec,base,check});
   }
   if(selected.length)out.append(table);else setStatus('Os serviços não têm base compatível ou identificável. Preencha manualmente.');
   apply.disabled=!selected.some(x=>x.check.checked);
  }
  find.onclick=review;area.addEventListener('input',()=>{selected=[];out.replaceChildren();apply.disabled=true});
  apply.onclick=()=>{
   if(busy||!editor.classList.contains('open'))return;
   let applied=0;
   for(const {rec,base,check} of selected){
    if(!check.checked)continue;
    if(applyRecord(rec,base,true))applied++;
   }
   dialog.close();window.notify?.(applied+' serviço(s) preenchido(s). Revise e salve a cotação.');
  };
  function cancelRead(){serial++;busy=false;button.disabled=false;find.disabled=false;if($('fqSaveV99'))$('fqSaveV99').disabled=false;lastText='';sourceName='';if(dialog.open)dialog.close();}
  function restoreFile(q){
   if(!q?.proposalData||!/^data:(?:application\/pdf|image\/[a-z0-9.+-]+|application\/octet-stream);base64,/i.test(q.proposalData))return null;
   try{const [head,encoded]=q.proposalData.split(',',2),bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));return new File([bytes],q.proposalName||'proposta.pdf',{type:head.slice(5,head.indexOf(';'))});}catch{return null;}
  }
  async function readProposal(doc,automatic){
   const token=++serial;
   if(!doc)return;
   sourceName=doc.name;busy=true;button.disabled=true;find.disabled=true;$('fqSaveV99').disabled=true;
   const progress=s=>{if(token===serial){hint.textContent=s;if(dialog.open)setStatus(s)}};
   progress('Lendo a proposta…');
   try{
    const contents=await readFile(doc,progress);
    if(token!==serial||!editor.classList.contains('open'))return;
    lastText=contents;area.value=contents;
    if(automatic){
     const result=fillAutomatically(contents,doc.name);
     progress(result.applied+' serviço(s) e '+result.fields+' campo(s) preenchido(s). '+(result.notes?'Há linhas ambíguas: confira no arquivo. ':'')+'Revise antes de salvar.');
     if(!result.applied&&!result.fields)progress('Não foram encontrados valores inequívocos. Clique em Pré-preencher valores para revisar o texto.');
    }else review();
   }catch(e){progress('Não foi possível ler a proposta: '+(e?.message||'erro de leitura')+'. Confira o arquivo ou cole o texto em Pré-preencher valores.')}
   finally{if(token===serial){busy=false;button.disabled=false;find.disabled=false;$('fqSaveV99').disabled=false;}}
  }
  file.addEventListener('change',()=>{cancelRead();const doc=file.files[0];if(doc)readProposal(doc,true);});
  button.onclick=()=>{
   if(dialog.open||busy)return;
   selected=[];out.replaceChildren();apply.disabled=true;area.value=lastText;dialog.showModal();
   if(lastText){review();return}
   const doc=file.files[0]||savedFile;
   if(doc){readProposal(doc,false);return}
   setStatus('Anexe um PDF ou imagem, ou cole o texto abaixo.');
  };
  const edit=window.editCentralFreightQuoteV99,add=window.addCentralFreightQuote,close=window.closeFreightQuoteV99;
  if(typeof edit==='function')window.editCentralFreightQuoteV99=function(i,road=false){
   cancelRead();savedFile=null;
   const result=edit.apply(this,arguments);
   try{const q=JSON.parse(localStorage.getItem(bookingFreightCatalogKey(road))||'[]')[i];savedFile=restoreFile(q);}catch{}
   hint.textContent=savedFile?'Arquivo salvo disponível para leitura.':'Anexe PDF ou imagem para preencher automaticamente.';
   if(savedFile&&editor.classList.contains('open')&&(!rows().length||rows().some(r=>!r.querySelector('.fq-s-val')?.value)))readProposal(savedFile,true);
   return result;
  };
  if(typeof add==='function')window.addCentralFreightQuote=function(){cancelRead();savedFile=null;hint.textContent='Anexe PDF ou imagem para preencher automaticamente.';return add.apply(this,arguments);};
  if(typeof close==='function')window.closeFreightQuoteV99=function(){cancelRead();savedFile=null;return close.apply(this,arguments);};

 }
 if(typeof document!=='undefined'){
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
 }
 if(typeof module!=='undefined'&&module.exports)module.exports={identify,identifyFields,number,explicitBase,lineText,scanHeader,scanRow};
})();
