/* Pré-preenchimento de cotações: leitura local de PDF/JPG e revisão antes de aplicar. */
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
 function identify(text,road){
  const found=new Map(),notes=[];
  // Formato tabular explícito: serviço | tarifa unitária | base | moeda | total(is).
  // Só usa a coluna de tarifa quando o cabeçalho identifica Rate / Unit / Currency.
  const tabularRow=new RegExp('^(.+?)\\s+('+moneyNumber+')\\s+((?:per|por|/)\\s+(?:container|contêiner|conteiner|cntr|ctr|teu|feu|b\\s*/?\\s*l|bill of lading|ton(?:ne|elada)?|mt|viagem|trip|truck|documentation fee))\\s+('+currencies+')(?:\\s+'+moneyNumber+'){0,2}\\s*$','i');
  let unitRateTable=false;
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
   if(/\.(jpe?g|png)$/i.test(file.name)||/^image\/(?:jpeg|png)$/.test(file.type))return await ocr(file);
   throw Error('Formato não suportado. Escolha PDF ou JPG.');
  }finally{if(worker)await worker.terminate()}
 }
 function rows(){return Array.from($('fqServicesBodyV101').querySelectorAll('tr'))}
 function rowFor(type){
  return rows().find(r=>{const v=norm(r.querySelector('.fq-s-type')?.value);return v===norm(type)||rules.find(x=>x[0]===type)?.[1].test(v)});
 }
 function mount(){
  const file=$('fqFileV99'),editor=$('freightQuoteEditorV99');if(!file||!editor||$('fqPrefillProposal'))return;
  const toolbar=document.createElement('div');toolbar.style.cssText='display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px';
  const button=document.createElement('button');button.type='button';button.className='btn';button.id='fqPrefillProposal';button.textContent='Pré-preencher valores';
  const hint=document.createElement('span');hint.className='sub';hint.textContent='Ler PDF/JPG ou colar texto da proposta.';toolbar.append(button,hint);file.after(toolbar);
  const dialog=document.createElement('dialog');dialog.id='fqPrefillReview';dialog.className='card';dialog.style.cssText='width:min(900px,94vw);max-height:85vh;overflow:auto;padding:18px;border:1px solid #cbd5e1;border-radius:12px;color:inherit';
  dialog.innerHTML='<div class="pagehead"><h2 style="margin:0">Pré-preencher valores da cotação</h2><button type="button" class="btn" data-close>Fechar</button></div><p class="sub" role="status" data-status></p><label>Texto da proposta (editável)</label><textarea rows="6" style="width:100%;resize:vertical" placeholder="Cole aqui as linhas com serviço, moeda e valor."></textarea><div style="margin:8px 0"><button type="button" class="btn" data-find>Identificar valores</button></div><div data-review></div><div class="toolbar" style="justify-content:flex-end;margin-top:12px"><button type="button" class="btn primary" data-apply disabled>Aplicar selecionados</button></div>';
  // O documento anexado é processado no navegador, sem envio a serviço de OCR.
  document.body.append(dialog);
  const area=dialog.querySelector('textarea'),out=dialog.querySelector('[data-review]'),status=dialog.querySelector('[data-status]'),apply=dialog.querySelector('[data-apply]'),find=dialog.querySelector('[data-find]');
  let serial=0,selected=[],busy=false;
  const setStatus=s=>{status.textContent=s};
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{serial++;busy=false;button.disabled=false;find.disabled=false;apply.disabled=true});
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
    let row=rowFor(rec.type);
    if(!row){window.addFreightServiceV101();row=rows().at(-1);row.querySelector('.fq-s-type').value=rec.type}
    const vals={'.fq-s-cur':rec.currency,'.fq-s-val':rec.value,'.fq-s-base':base};
    for(const [selector,val] of Object.entries(vals)){const field=row.querySelector(selector);field.value=val;field.dispatchEvent(new Event('change',{bubbles:true}))}
    applied++;
   }
   dialog.close();window.notify?.(applied+' serviço(s) preenchido(s). Revise e salve a cotação.');
  };
  button.onclick=async()=>{
   const token=++serial;selected=[];area.value='';out.replaceChildren();apply.disabled=true;dialog.showModal();
   const doc=file.files[0];
   if(!doc){setStatus('Selecione PDF/JPG no formulário ou cole o texto da proposta abaixo.');return}
   busy=true;button.disabled=true;find.disabled=true;setStatus('Lendo o arquivo no navegador…');
   try{const contents=await readFile(doc,s=>{if(token===serial)setStatus(s)});if(token!==serial)return;area.value=contents;review()}
   catch(e){if(token===serial)setStatus('Não foi possível concluir a leitura. '+(e?.message||'')+' Cole o texto ou preencha manualmente.')}
   finally{if(token===serial){busy=false;button.disabled=false;find.disabled=false}}
  };
 }
 if(typeof document!=='undefined'){
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
 }
 if(typeof module!=='undefined'&&module.exports)module.exports={identify,number,explicitBase,lineText};
})();
