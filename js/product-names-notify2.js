(() => {
  const $=id=>document.getElementById(id);
  const key=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
  const db=()=>{if(!window.aesSharedClient)throw Error('Conexão indisponível.');return window.aesSharedClient;};
  const status=message=>{$('aesProductNamesStatus').textContent=message;};
  let records=[],editing=null,request=0;
  const fields=['aesProductOriginal','aesProductEnglish','aesProductPortuguese'];
  const reset=()=>{editing=null;fields.forEach(id=>{$(id).value='';});$('aesProductOriginal').readOnly=false;};
  function render(){
    const body=$('aesProductNamesRows'),q=key($('aesProductNamesSearch').value);
    body.replaceChildren();
    for(const record of records.filter(r=>key([r.product,r.name_en,r.name_pt].join(' ')).includes(q))){
      const row=document.createElement('tr');
      for(const val of [record.product,record.name_en,record.name_pt]){
        const td=document.createElement('td');td.textContent=val;row.append(td);
      }
      const action=document.createElement('td'),button=document.createElement('button');
      button.type='button';button.className='btn';button.textContent='Editar';
      button.onclick=()=>{editing=record.product_key;fields.forEach((id,i)=>{$(id).value=[record.product,record.name_en,record.name_pt][i]});$('aesProductOriginal').readOnly=true;$('aesProductEnglish').focus();};
      action.append(button);row.append(action);body.append(row);
    }
    if(!body.children.length){const row=document.createElement('tr'),td=document.createElement('td');td.colSpan=4;td.textContent='Nenhum produto encontrado.';row.append(td);body.append(row);}
    const dl=$('aesProductOriginalOptions');
    dl.replaceChildren();
    const known=new Set([...records.map(r=>r.product),...(window.aesPdfContracts||[]).flatMap(c=>[c.product,...(Array.isArray(c.details?._products)?c.details._products.map(p=>p.product):[])])].filter(Boolean));
    for(const name of [...known].sort((a,b)=>String(a).localeCompare(String(b)))){const option=document.createElement('option');option.value=String(name);dl.append(option);}
  }
  async function load(){
    const id=++request;status('Carregando produtos…');
    try{const {data,error}=await db().from('aes_product_names').select('product_key,product,name_en,name_pt').order('product');
      if(id!==request)return; if(error)throw error;records=data||[];render();status(records.length+' produto(s) cadastrado(s).');
    }catch(e){if(id===request)status('Não foi possível carregar: '+e.message);}
  }
  async function save(event){
    event.preventDefault();
    const [product,name_en,name_pt]=fields.map(id=>$(id).value.trim());
    if(!product||!name_en||!name_pt)return status('Preencha o produto e os dois nomes.');
    const product_key=key(product);
    if(editing&&editing!==product_key)return status('O produto vinculado não pode ser alterado. Crie outro cadastro.');
    const button=$('aesProductNamesSave');button.disabled=true;
    try{
      const values={product_key,product,name_en,name_pt,updated_at:new Date().toISOString()};
      const table=db().from('aes_product_names');
      const response=editing?await table.update(values).eq('product_key',editing).select('product_key').single():await table.insert(values).select('product_key').single();
      if(response.error)throw response.error;
      reset();await load();status('Produto salvo. Os próximos certificados usarão os nomes cadastrados.');
    }catch(e){status('Não foi possível salvar: '+(e.code==='23505'?'Produto já cadastrado. Utilize Editar.':e.message));}
    finally{button.disabled=false;}
  }
  // Always consult the database for the current names instead of a browser-local copy.
  window.aesProductNames={resolve:async value=>{
    const product_key=key(value);if(!product_key)return '';
    const {data,error}=await db().from('aes_product_names').select('name_en,name_pt').eq('product_key',product_key).maybeSingle();
    if(error)throw Error('Não foi possível consultar o cadastro de produtos: '+error.message);
    return data?.name_en&&data?.name_pt?data.name_en.trim()+' / '+data.name_pt.trim():'';
  }};
  window.aesSetNotify2=(value)=>{
    const text=String(value??'');const general=$('cNotify2'),shipping=$('siNotify2'),box=$('siNotify2Details');
    if(!general||!shipping)return;
    general.value=shipping.value=text;
    if(box){
      box.replaceChildren();
      const d=text.trim()?lookupUserDetails(text):{};
      for(const [label,val] of [['Nome da Empresa / Local',text],['Endereço',d.address],['País',d.country],['Tax ID / Registro',d.tax],['Email',d.email],['Nome de Contato',d.contact]]){
        if(!val)continue;const line=document.createElement('div'),b=document.createElement('b');b.textContent=label+': ';line.append(b,document.createTextNode(val));box.append(line);
      }
      if(!text.trim())box.textContent='Nenhum USER selecionado.';
    }
  };
  document.addEventListener('DOMContentLoaded',()=>{
    $('aesProductNamesTab')?.addEventListener('click',load);
    $('aesProductNamesForm')?.addEventListener('submit',save);
    $('aesProductNamesNew')?.addEventListener('click',()=>{reset();$('aesProductOriginal').focus();});
    $('aesProductNamesRefresh')?.addEventListener('click',load);
    $('aesProductNamesSearch')?.addEventListener('input',render);
    for(const id of ['cNotify2','siNotify2']){
      const input=$(id);
      for(const type of ['input','change'])input?.addEventListener(type,()=>window.aesSetNotify2(input.value));
    }
  });
})();