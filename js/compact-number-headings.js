(()=>{
 const labels=new Map();
 const normalize=text=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 for(const [names,lines] of [[["Cntrs Amount","Qty Container","Containers","Quantidade de Contêineres","Quantidade de Conteineres"],["Quant.","cont."]],[["Cntrs Type","Tipo de Contêineres","Tipo de Contêiner"],["Tipo","cont."]],[["Quantity ton","Qty MT","Quantidade em toneladas","Quantidade ton"],["Quant.","ton."]],[["Quantity","Quantidade"],["Quant."]],[["Unit Price","Preço unitário"],["Preço","unit."]],[["Unit Commission","Comissão unitária"],["Comissão","unit."]],[["Total Price","Preço total"],["Preço","total"]],[["Current Balance","Saldo atual"],["Saldo","atual"]],[["Advance Payment","Pagamento antecipado"],["Adiant."]],[["Total net weight","Peso líquido total"],["Peso líq.","total"]],[["Containers Added","Contêineres adicionados"],["Cont.","incl."]],[["Pending Containers","Contêineres pendentes"],["Cont.","pend."]],[["Quantity ORIGINAL","Quantidade original"],["Quant.","orig."]]]) for(const name of names) labels.set(normalize(name),lines);
 function compactHeaders(){
   document.querySelectorAll('table th:not([data-compact-number])').forEach(th=>{
     if(th.closest('#dashboard'))return;
     const full=th.textContent.trim(),lines=labels.get(normalize(full));
     if(!lines)return;
     th.dataset.compactNumber='true';
     th.setAttribute('data-no-translate','');
     th.title=full;
     th.setAttribute('aria-label',full);
     th.replaceChildren();
     lines.forEach((line,index)=>{if(index)th.append(document.createElement('br'));th.append(document.createTextNode(line));});
   });
 }
 let queued=false;
 function schedule(){if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;compactHeaders();});}
 function start(){compactHeaders();new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,characterData:true});}
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();