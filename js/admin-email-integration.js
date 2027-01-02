(() => {
  'use strict';
  const $=id=>document.getElementById(id),client=()=>window.aesSharedClient;
  function addresses(company) {
    const contacts = Array.isArray(company?.contacts) ? company.contacts : [];
    return [...new Set([company?.email, ...contacts.map(contact => contact?.email)]
      .map(value => String(value || '').trim().toLowerCase())
      .filter(value => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value)))];
  }

  // Booking customer notification: reuse the existing customer report and the
  // confirmed-save event; do not send anything until the operator chooses.
  function installBookingNotification() {
    const openBooking = window.aesOpenConfirmedBookingFromList;
    const saveBooking = window.aesBookingSaveConfirmedFromList;
    const viewBooking = window.aesViewCustomerBooking;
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

    const outlookOwnerKey = 'aes-booking-outlook-app-user';

    const outlookScope = ['Mail.Send'];
    const gmailScope = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send';
    const outlookRedirect = new URL('email-auth.html', location.href).href;
    let outlookApp = null, outlookId = '', outlookLoading = null, outlookSdk = null;
    let googleSdk = null, googleToken = null, bookingSending = false;
    let sharedConfig={microsoft_client_id:'',google_client_id:''};
    const getClientId=()=>sharedConfig.microsoft_client_id||'';
    const getGoogleId=()=>sharedConfig.google_client_id||'';
    // Limit waiting on read-only operations; no permission checks are bypassed.
    function withDeadline(operation, description, ms=8000) {
      let timer;
      return Promise.race([Promise.resolve(operation),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error(description+' demorou demais. Clique em Atualizar integração para consultar novamente.')),ms);
      })]).finally(()=>clearTimeout(timer));
    }
    async function readMailConfig(){
      const {data,error}=await withDeadline(client().from('aes_mail_integration_config').select('microsoft_client_id,google_client_id').eq('id',true).single(),'A consulta da configuração central');
      if(error)throw Error('Não foi possível carregar a integração central. '+error.message);
      sharedConfig=data||{};return sharedConfig;
    }
    function selectedProvider(owner){
      const saved=localStorage.getItem('aes-booking-provider-'+owner.id);
      return ['microsoft','google','smtp'].includes(saved)?saved:'microsoft';
    }
    const providerName=provider=>provider==='smtp'?'SMTP':provider==='google'?'Gmail':'Outlook';
    const configured=provider=>provider==='smtp'||(provider==='google'?validGoogleId(getGoogleId()):validClientId(getClientId()));
    async function smtpCall(action,extra={}){
      const {data,error}=await withDeadline(client().functions.invoke('admin-smtp-mail',{body:{action,...extra}}),'A operação SMTP',45000);
      if(error||!data?.ok)throw Error(data?.message||'Não foi possível concluir a operação SMTP.');
      return data;
    }
    const validClientId = id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
    const validGoogleId = id => /^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(id);
    const appUser = async () => {
      if(!client())throw Error('Conexão indisponível.');
      const {data,error} = await withDeadline(client().auth.getUser(),'A identificação do administrador');
      const user=data?.user;
      if(error||!user?.id||!user.email)throw Error('Entre no sistema antes de conectar ou enviar o e-mail.');
      const member=await withDeadline(client().from('app_members').select('role,active').eq('user_id',user.id).maybeSingle(),'A consulta da permissão');
      if(member.error)throw Error('Não foi possível consultar a permissão: '+member.error.message);
      if(member.data?.role!=='admin'||!member.data?.active)throw Error('Somente administradores ativos podem enviar e-mails.');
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
        if (!outlookSdk) outlookSdk = withDeadline(import('https://cdn.jsdelivr.net/npm/@azure/msal-browser@4.25.0/+esm'),'O carregamento do Outlook').catch(error => { outlookSdk=null; throw error; });
        const {PublicClientApplication} = await outlookSdk;
        const app = new PublicClientApplication({auth:{clientId:id,authority:'https://login.microsoftonline.com/common',redirectUri:outlookRedirect},cache:{cacheLocation:'sessionStorage'}});
        await withDeadline(app.initialize(),'A inicialização do Outlook');
        outlookId=id; outlookApp=app;
      })();
      try { await outlookLoading; return outlookApp; } finally { outlookLoading=null; }
    }
    function loadGoogle() {
      if(window.google?.accounts?.oauth2)return Promise.resolve(window.google.accounts.oauth2);
      if(!googleSdk)googleSdk=withDeadline(new Promise((resolve,reject)=>{
        const s=document.createElement('script');s.src='https://accounts.google.com/gsi/client';s.async=true;
        s.onload=()=>window.google?.accounts?.oauth2?resolve(window.google.accounts.oauth2):reject(Error('SDK Google indisponível.'));
        s.onerror=()=>reject(Error('Não foi possível carregar o Google.'));document.head.append(s);
      }),'O carregamento do Google').catch(error=>{googleSdk=null;throw error;});
      return googleSdk;
    }
    const googleReady=owner=>googleToken?.owner===owner.id&&googleToken?.email===owner.email&&googleToken?.clientId===getGoogleId()&&googleToken.expires>Date.now()+60000;
    async function connectGoogle(owner) {
      const oauth=await loadGoogle();
      const result=await withDeadline(new Promise((resolve,reject)=>{
        oauth.initTokenClient({client_id:getGoogleId(),scope:gmailScope,login_hint:owner.email,include_granted_scopes:false,
          callback:r=>r.error?reject(Error('Autorização Google não concluída.')):resolve(r),
          error_callback:()=>reject(Error('Janela de autorização não concluída.'))}).requestAccessToken({prompt:'select_account'});
      }),'A autorização do Gmail',120000);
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


    async function connected(owner,provider){
      if(!configured(provider))return false;
      if(provider==='smtp')return Boolean((await smtpCall('status')).verified);
      if(provider==='google')return Boolean(googleReady(owner));
      if(sessionStorage.getItem(outlookOwnerKey)!==owner.id)return false;
      const app=await outlookClient();return Boolean(senderAccount(app,owner));
    }
    async function acquireMailToken(owner,provider){
      if(provider==='google'){
        if(!googleReady(owner))throw Error('Sessão expirada. Conecte o Gmail em Cadastro > Integrações.');
        return googleToken.token;
      }
      const app=await outlookClient(),account=senderAccount(app,owner);
      if(!account)throw Error('Conecte o Outlook em Cadastro > Integrações.');
      let result;try{result=await withDeadline(app.acquireTokenSilent({account,scopes:outlookScope}),'A renovação da autorização do Outlook');}
      catch{throw Error('Sessão expirada. Reconecte o Outlook em Cadastro > Integrações.');}
      if(String(result.account?.username).toLowerCase()!==owner.email)throw Error('Remetente diferente do administrador logado.');
      return result.accessToken;
    }
    function installIntegrationTab(){
      const tab=$('aesMailIntegrationTab'),pane=$('aesMailIntegrationPane');
      if(!tab||!pane)return;
      const sender=$('aesMailIntegrationSender'),state=$('aesMailIntegrationState'),provider=$('aesMailIntegrationProvider'),input=$('aesMailIntegrationClientId'),save=$('aesMailIntegrationSave'),connect=$('aesMailIntegrationConnect'),disconnect=$('aesMailIntegrationDisconnect'),test=$('aesMailIntegrationTest'),instructions=$('aesMailIntegrationInstructions');
      let owner=null,request=0,busy=false,smtpSaved=false;
      provider.append(new Option('SMTP manual (SSL/TLS)','smtp'));
      const smtpPanel=document.createElement('div');
      smtpPanel.hidden=true;smtpPanel.style.cssText='grid-column:1/-1;margin:10px 0;display:none';
      smtpPanel.innerHTML='<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px"><label>Servidor SMTP<select id="aesSmtpHost" style="width:100%"><option value="">Selecione o servidor</option><option>smtp.gmail.com</option><option>smtp.mail.yahoo.com</option><option>smtp.zoho.com</option><option>smtppro.zoho.com</option><option>smtp.zoho.eu</option><option>smtp.titan.email</option><option>smtp.hostinger.com</option><option>mail.privateemail.com</option><option>smtp.mail.me.com</option><option>smtp.fastmail.com</option><option>smtp.uol.com.br</option></select></label><label>Porta SMTP<input id="aesSmtpPort" value="465" readonly style="width:100%"></label><label>Criptografia<input value="SSL/TLS" readonly style="width:100%"></label><label>Usuário / e-mail SMTP<input id="aesSmtpUser" type="email" readonly style="width:100%"></label><label>Senha de aplicativo<input id="aesSmtpPassword" type="password" autocomplete="new-password" placeholder="Informe para salvar ou alterar" style="width:100%"></label></div><p class="sub">A senha é protegida no servidor e nunca é exibida novamente. Microsoft 365 / Outlook: utilize OAuth; a porta 587 não é disponível neste servidor. Teste enviado somente ao próprio e-mail.</p>';
      instructions.after(smtpPanel);
      const smtpHost=$('aesSmtpHost'),smtpUser=$('aesSmtpUser'),smtpPassword=$('aesSmtpPassword');
      test.textContent='Enviar e-mail de teste';
      connect.textContent='Conectar meu e-mail (OAuth)';
      const retry=document.createElement('button');retry.type='button';retry.className='btn';retry.textContent='Atualizar integração';state.after(retry);
      const hint=document.createElement('div');hint.className='sub';hint.textContent='O teste será enviado exclusivamente ao próprio e-mail do administrador. OAuth não solicita senha no sistema; SMTP usa senha de aplicativo protegida no servidor.';test.after(hint);
      const setButtons=(ready=false)=>{
        const allowed=!!owner&&!busy;
        retry.disabled=busy;
        const smtp=provider.value==='smtp';
        provider.disabled=!allowed;input.disabled=!allowed||smtp;save.disabled=!allowed;
        smtpHost.disabled=!allowed;smtpPassword.disabled=!allowed;
        connect.disabled=smtp||!allowed||!configured(provider.value)||ready;
        connect.hidden=smtp;
        disconnect.disabled=!allowed||(smtp?!smtpSaved:!ready);test.disabled=!allowed||(smtp?!smtpSaved:!ready);
      };
      const fields=()=>{
        const google=provider.value==='google',smtp=provider.value==='smtp';
        smtpPanel.hidden=!smtp;smtpPanel.style.display=smtp?'block':'none';
        const clientField=input.closest('label')||input.parentElement;
        if(clientField&&clientField!==pane&&!clientField.contains(provider))clientField.style.display=smtp?'none':'';
        else input.hidden=smtp;
        save.textContent=smtp?'Salvar minha configuração SMTP':'Salvar configuração geral';
        smtpUser.value=owner?.email||'';smtpPassword.value='';
        input.value=google?getGoogleId():getClientId();
        input.placeholder=google?'….apps.googleusercontent.com':'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';
        instructions.textContent=smtp?'Configuração manual individual — escolha o servidor do seu provedor e informe uma senha de aplicativo.':google?'Google Cloud: habilite Gmail API e configure o OAuth Client ID Web com origem '+location.origin+'.':'Microsoft Entra: registre um aplicativo que aceite contas pessoais e corporativas, plataforma SPA, permissão delegada Mail.Send. URI de redirecionamento: '+outlookRedirect+'.';
      };
      const refresh=async()=>{
        if(busy)return;
        const id=++request;
        owner=null;setButtons();state.textContent='Identificando administrador…';sender.textContent='—';
        try{
          const user=await appUser();if(id!==request)return;
          sender.textContent=user.email;state.textContent='Carregando configuração central…';
          await readMailConfig();if(id!==request)return;
          owner=user;provider.value=selectedProvider(user);fields();
          smtpSaved=false;
          if(provider.value==='smtp'){
            state.textContent='Consultando minha configuração SMTP…';
            const cfg=await smtpCall('status');if(id!==request)return;
            smtpSaved=Boolean(cfg.saved);smtpHost.value=cfg.host||'';
            state.textContent=cfg.verified?'SMTP testado e conectado':smtpSaved?'SMTP salvo. Envie um e-mail de teste.':'Configure seu SMTP individual.';
            setButtons(Boolean(cfg.verified));return;
          }
          if(!configured(provider.value)){state.textContent='Informe o Client ID e salve a configuração geral.';setButtons();return;}
          state.textContent='Verificando conexão…';
          let ready=false;
          try{
            ready=await withDeadline(connected(user,provider.value),'A verificação do provedor de e-mail');
          }catch(error){
            if(id!==request)return;
            state.textContent='Configuração disponível. '+(error.message||'Não foi possível verificar o provedor.');
            setButtons();return;
          }
          if(id!==request)return;
          state.textContent=ready?'Conectado nesta sessão':'Aguardando autorização neste navegador';
          setButtons(ready);
        }catch(error){if(id!==request)return;owner=null;state.textContent=error.message||'Não foi possível carregar. Clique em Atualizar integração.';setButtons();}
      };
      retry.onclick=()=>void refresh();
      tab.addEventListener('click',()=>{
        // Do not depend on the general tab handler, which may fail in another module.
        const tabs=tab.closest('.tabs'),card=tabs?.closest('.card');
        if(tabs&&card){tabs.querySelectorAll('.tab').forEach(t=>t.classList.toggle('active',t===tab));card.querySelectorAll('.tabpane').forEach(p=>p.classList.toggle('active',p===pane));}
        void refresh();
      });
      if(tab.classList.contains('active'))void refresh();
      provider.onchange=()=>{if(owner){localStorage.setItem('aes-booking-provider-'+owner.id,provider.value);void refresh();}};
      save.onclick=async()=>{
        if(!owner||busy)return;
        if(provider.value==='smtp'){
          const previous=owner,host=smtpHost.value,password=smtpPassword.value;
          if(!host||!password){state.textContent='Informe o servidor e a senha de aplicativo.';return;}
          busy=true;setButtons();state.textContent='Salvando configuração SMTP individual…';
          try{
            const actual=await appUser();if(actual.id!==previous.id||actual.email!==previous.email)throw Error('Sessão alterada.');
            await smtpCall('save',{host,username:previous.email,password,port:465,encryption:'tls'});
            smtpPassword.value='';busy=false;await refresh();
          }catch(error){smtpPassword.value='';busy=false;state.textContent=error.message;setButtons();}
          return;
        }
        const id=input.value.trim(),google=provider.value==='google';
        if(!(google?validGoogleId(id):validClientId(id))){state.textContent='Informe um Client ID válido.';return;}
        if(!window.confirm('Salvar este identificador público para todos os administradores deste sistema?'))return;
        busy=true;setButtons();state.textContent='Salvando configuração geral…';
        const previous=owner;
        try{
          const actual=await appUser();if(actual.id!==previous.id||actual.email!==previous.email||owner!==previous)throw Error('Sessão alterada.');
          const {data,error}=await withDeadline(client().from('aes_mail_integration_config').update(google?{google_client_id:id}:{microsoft_client_id:id}).eq('id',true).select('id').single(),'A gravação da configuração central');
          if(error||!data)throw Error(error?.message||'Não foi possível salvar.');
          if(google)googleToken=null;else{sessionStorage.removeItem(outlookOwnerKey);if(outlookApp)await withDeadline(outlookApp.clearCache(),'A limpeza da sessão do Outlook');outlookApp=null;}
          busy=false;await refresh();
          if(owner)state.textContent='Identificador salvo para todos os administradores. Conecte sua conta.';
        }catch(error){busy=false;state.textContent=error.message;setButtons();}
      };
      connect.onclick=async()=>{
        if(!owner||busy)return;
        const selected=provider.value,user=owner;busy=true;setButtons();state.textContent='Aguardando autorização…';
        try{
          if(selected==='google')await connectGoogle(user);
          else{
            const app=await outlookClient();
            const response=await withDeadline(app.loginPopup({scopes:outlookScope,loginHint:user.email,prompt:'select_account'}),'A autorização do Outlook',120000);
            if(String(response.account?.username).toLowerCase()!==user.email){
              sessionStorage.removeItem(outlookOwnerKey);await withDeadline(app.clearCache(),'A limpeza da sessão do Outlook');
              throw Error('Conecte exatamente o e-mail do administrador: '+user.email);
            }
            if(owner!==user)throw Error('Sessão alterada.');
            sessionStorage.setItem(outlookOwnerKey,user.id);
          }
          const actual=await appUser();if(actual.id!==user.id||actual.email!==user.email)throw Error('Sessão alterada.');
          busy=false;await refresh();
        }catch(error){busy=false;state.textContent=error.message||'Autorização não concluída.';setButtons();}
      };
      disconnect.onclick=async()=>{
        if(!owner||busy)return;busy=true;setButtons();
        try{if(provider.value==='smtp'){if(!window.confirm('Remover sua configuração SMTP?')){busy=false;setButtons();return;}await smtpCall('remove');smtpSaved=false;smtpPassword.value='';}else if(provider.value==='google')googleToken=null;else{sessionStorage.removeItem(outlookOwnerKey);if(outlookApp)await withDeadline(outlookApp.clearCache(),'A limpeza da sessão do Outlook');}busy=false;await refresh();}
        catch(error){busy=false;state.textContent=error.message;setButtons();}
      };
      test.onclick=async()=>{
        if(!owner||busy)return;
        const previous=owner,selected=provider.value,google=selected==='google',service=providerName(selected);
        if(!window.confirm('Enviar um e-mail de teste exclusivamente para '+previous.email+'?'))return;
        busy=true;setButtons();state.textContent='Validando autorização de envio…';
        let attempted=false,ready=false;
        try{
          const user=await appUser();
          if(user.id!==previous.id||user.email!==previous.email||owner!==previous)throw Error('Sessão alterada.');
          if(selected==='smtp'){
            state.textContent='Enviando e-mail de teste SMTP…';
            const result=await smtpCall('test');ready=true;
            state.textContent=result.message;return;
          }
          await readMailConfig();
          const access=await acquireMailToken(user,selected);ready=true;
          const latest=await appUser();
          if(latest.id!==user.id||latest.email!==user.email||owner!==previous)throw Error('Sessão alterada.');
          const subject='Teste de envio — AUREA EXPORT SYSTEM';
          const body='<p>Seu e-mail foi integrado ao AUREA EXPORT SYSTEM.</p><p>Esta é uma mensagem de teste solicitada pelo administrador.</p>';
          const url=google?'https://gmail.googleapis.com/gmail/v1/users/me/messages/send':'https://graph.microsoft.com/v1.0/me/sendMail';
          const payload=google?{raw:gmailRaw(user.email,user.email,subject,body,null)}:{message:{subject,body:{contentType:'HTML',content:body},toRecipients:[{emailAddress:{address:user.email}}]},saveToSentItems:true};
          state.textContent='Enviando e-mail de teste…';attempted=true;
          const response=await withDeadline(fetch(url,{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify(payload)}),'O envio de teste',15000);
          if(!(google?response.ok:response.status===202)){
            if(response.status<500)attempted=false;
            if(response.status===401||response.status===403)ready=false;
            throw Error(service+' recusou o envio (HTTP '+response.status+').');
          }
          if(owner===previous)state.textContent='E-mail de teste aceito pelo '+service+' para '+user.email+'. Confira sua Caixa de Entrada e Itens Enviados.';
        }catch(error){
          if(owner===previous)state.textContent=attempted?'Não foi possível confirmar o resultado do teste. Confira Itens Enviados antes de tentar novamente.':(error.message||'Falha no envio de teste.');
        }finally{busy=false;setButtons(owner===previous&&ready);}
      };
      client()?.auth.onAuthStateChange((event)=>{
        if(event==='SIGNED_OUT'){request++;owner=null;busy=false;googleToken=null;sessionStorage.removeItem(outlookOwnerKey);if(outlookApp)void outlookApp.clearCache().catch(()=>{});state.textContent='Sessão encerrada';sender.textContent='—';input.value='';smtpPassword.value='';smtpUser.value='';smtpHost.value='';smtpSaved=false;setButtons();}
      });
    }
    installIntegrationTab();
    // The settings tab must work independently of the booking module.
    if (![openBooking, saveBooking, viewBooking].every(fn => typeof fn === 'function')) return;
    function addOutlookControls(dialog, send, status, contactList, order, report, token) {
      let panel=$('brCustomerOutlook');
      if (!panel) {
        panel=document.createElement('div');panel.id='brCustomerOutlook';
        panel.style.cssText='border:1px solid #c3d5e5;border-radius:6px;padding:8px;margin-top:8px';
        panel.innerHTML='<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><strong style="font-size:12px" id="brMailSender">Remetente: administrador logado</strong><span id="brOutlookState" class="sub" role="status"></span><button type="button" class="btn" id="brOpenMailIntegration">Cadastro · Integrações</button></div>';
        dialog.querySelector('.br-share-email').insertBefore(panel,dialog.querySelector('.br-share-actions'));
      }
      const state=$('brOutlookState'),open=$('brOpenMailIntegration');
      let owner=null,provider='microsoft',ready=false,sending=false,recipientReady=false;
      const active=()=>token===loadingRecipient && dialog.open;
      const update=()=>{if(active())send.disabled=bookingSending||sending||!ready||!recipientReady||!contactList.value;};
      open.onclick=()=>{if(bookingSending)return;dialog.close();document.querySelector('.navbtn[data-view="user"]')?.click();$('aesMailIntegrationTab')?.click();};
      send.onclick=async()=>{
        if(!active()||!owner||!ready||!recipientReady||bookingSending)return;
        const recipient=contactList.value,subject=report.dataset.subject||'',google=provider==='google',service=providerName(provider);
        if(!recipient||!subject)return;
        sending=bookingSending=true;update();send.textContent='Enviando…';
        const close=$('brCustomerClose');close.disabled=true;contactList.disabled=true;open.disabled=true;
        const cancelDuringSend=e=>e.preventDefault();dialog.addEventListener('cancel',cancelDuringSend);
        const snapshot=report.cloneNode(true);
        let attempted=false;
        try{
          const actual=await appUser();
          if(actual.id!==owner.id||actual.email!==owner.email)throw Error('Sessão alterada. Abra os detalhes novamente.');
          if(!(await registeredEmails(order)).includes(recipient))throw Error('O destinatário foi alterado no cadastro. Feche e abra os detalhes novamente.');
          await readMailConfig();
          let access;
          if(provider!=='smtp')try{access=await acquireMailToken(owner,provider);}catch(error){ready=false;throw error;}
          const attachment=await inlineLogo(snapshot),body=richBody(snapshot,attachment?'cid:exporter-logo':'').html;
          const latest=await appUser();
          if(latest.id!==owner.id||latest.email!==owner.email||!active())throw Error('A sessão do sistema foi alterada. Abra os detalhes novamente.');
          if(provider==='smtp'){
            attempted=true;
            const result=await smtpCall('send',{order,recipient,subject,html:body,logo:attachment?.contentBytes});
            if(active()){status.textContent=result.message;recipientReady=false;contactList.disabled=true;$('brCustomerNotifyNotice').textContent='Notificação encaminhada ao importador.';}
            return;
          }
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
        finally{sending=bookingSending=false;dialog.removeEventListener('cancel',cancelDuringSend);close.disabled=false;open.disabled=false;if(active()){contactList.disabled=!recipientReady;send.textContent='Enviar e-mail';update();}}
      };
      ready=false;update();$('brMailSender').textContent='Remetente: administrador logado';state.textContent='Identificando administrador…';
      void (async()=>{
        try{
          owner=await appUser();await readMailConfig();if(!active())return;
          $('brMailSender').textContent='Remetente: '+owner.email;provider=selectedProvider(owner);
          ready=await connected(owner,provider);if(!active())return;
          state.textContent=ready?providerName(provider)+' conectado':'Conecte e teste seu e-mail em Cadastro > Integrações.';
          update();
        }catch(error){if(active()){state.textContent=error.message;send.disabled=true;}}
      })();
      return {setRecipientReady(value){recipientReady=value;update();}};
    }

    // Download the exact report currently displayed, independently of OAuth.
    let bookingPdfLibRequest,bookingPdfFontsRequest;
    function loadBookingPdfAsset(src,read,label){
      const existing=read();if(existing)return Promise.resolve(existing);
      return new Promise((resolve,reject)=>{
        const script=document.createElement('script');let timer;
        const finish=error=>{clearTimeout(timer);script.onload=null;script.onerror=null;if(error){script.remove();reject(Error(label+' indisponível. Tente novamente.'));}else resolve(read());};
        script.src=src;
        script.onload=()=>finish(!read());
        script.onerror=()=>finish(true);
        timer=setTimeout(()=>finish(true),15000);
        document.head.append(script);
      });
    }
    function bookingPdfLibrary(){
      if(!bookingPdfLibRequest)bookingPdfLibRequest=loadBookingPdfAsset('js/jspdf-4.2.1.umd.min.js',()=>window.jspdf?.jsPDF,'Gerador de PDF').finally(()=>{bookingPdfLibRequest=null;});
      return bookingPdfLibRequest;
    }
    function bookingPdfFonts(){
      if(!bookingPdfFontsRequest)bookingPdfFontsRequest=loadBookingPdfAsset('js/export-invoice-pdf-fonts.js',()=>window.aesExportInvoiceFonts,'Fonte do PDF').finally(()=>{bookingPdfFontsRequest=null;});
      return bookingPdfFontsRequest;
    }
    function createBookingPdf(Pdf,fonts,report,logo){
      const doc=new Pdf({format:'a4',unit:'mm',compress:true,putOnlyUsedFonts:true});
      const family='DejaVuSans';
      for(const [style,content] of Object.entries(fonts)){
        const file='Booking-'+style+'.ttf';doc.addFileToVFS(file,content);doc.addFont(file,family,style);
      }
      const left=12,width=186,cell=width/2,bottom=280,step=4.7;
      const color={ink:'#17344e',title:'#153d66',muted:'#52677a',border:'#c3d5e5',band:'#e6eef7'};
      const txt=node=>node?.textContent?.trim()||'';
      const title=txt(report.querySelector('h2'))||'Booking & shipment details';
      const subject=report.dataset.subject||'Booking details';
      let y=12;
      function font(size,bold,ink){doc.setFont(family,bold?'bold':'normal').setFontSize(size).setTextColor(ink);}
      function wrap(value,max,size,bold,ink){font(size,bold,ink);return doc.splitTextToSize(value||'Not informed',max);}
      function text(lines,x,baseline,size,bold,ink){font(size,bold,ink);doc.text(lines,x,baseline,{lineHeightFactor:step/(size*25.4/72)});}
      function startPage(first){
        if(!first)doc.addPage();
        y=12;
        if(first&&logo){
          const properties=doc.getImageProperties(logo);
          const scale=Math.min(44/properties.width,16/properties.height);
          doc.addImage(logo,'PNG',left,y,properties.width*scale,properties.height*scale);
          y+=properties.height*scale+3;
        }
        const heading=wrap(title,width,first?15:12,true,color.title);
        text(heading,left,y+4.5,first?15:12,true,color.title);
        y+=Math.max(7,heading.length*step+2);
      }
      function sectionBand(name){
        doc.setDrawColor(color.border).setFillColor(color.band).setLineWidth(.25).rect(left,y,width,7,'FD');
        text(name,left+2,y+4.8,10,true,color.title);y+=7;
      }
      startPage(true);
      for(const section of report.querySelectorAll('section')){
        const name=txt(section.querySelector('h3'));
        const fields=Array.from(section.querySelectorAll('.br-share-field')).map(node=>({label:txt(node.querySelector('small')),value:txt(node.querySelector('strong'))}));
        if(!fields.length)continue;
        if(y+7+15>bottom)startPage(false);
        y+=3;sectionBand(name);
        for(let i=0;i<fields.length;i+=2){
          const pair=fields.slice(i,i+2).map(f=>({...f,lines:wrap(f.value,cell-5,10,true,color.ink)}));
          const max=Math.max(...pair.map(f=>f.lines.length));
          let offset=0;
          while(offset<max){
            const capacity=Math.floor((bottom-y-8)/step);
            if(capacity<1||(offset===0&&max>capacity&&max<=Math.floor((bottom-34)/step))){
              startPage(false);sectionBand(name+' (continued)');
            }
            const count=Math.min(max-offset,Math.max(1,Math.floor((bottom-y-8)/step)));
            const height=8+count*step;
            doc.setDrawColor(color.border).setLineWidth(.25);
            for(let col=0;col<2;col++){
              const x=left+col*cell,f=pair[col];doc.rect(x,y,cell,height);
              if(!f||offset>=f.lines.length)continue;
              text(f.label,x+2,y+3.9,8,false,color.muted);
              text(f.lines.slice(offset,offset+count),x+2,y+8,10,true,color.ink);
            }
            y+=height;offset+=count;
          }
        }
      }
      for(const p of report.querySelectorAll('p')){
        const lines=wrap(txt(p),width,9,false,color.muted);
        if(y+5+step*lines.length>bottom)startPage(false);
        y+=5;text(lines,left,y,9,false,color.muted);y+=step*lines.length;
      }
      const pages=doc.getNumberOfPages();
      for(let page=1;page<=pages;page++){
        doc.setPage(page);font(8,false,color.muted);
        doc.text(page+' / '+pages,198,289,{align:'right'});
      }
      doc.setProperties({title:subject,subject:title});
      return doc;
    }
    function installBookingDownload(report,send){
      if(!report||!send)return;
      let download=$('brCustomerDownloadPdf');
      if(!download){
        download=document.createElement('button');download.type='button';download.id='brCustomerDownloadPdf';download.className='btn';download.textContent='Baixar PDF';
        send.before(download);
        const status=document.createElement('div');status.id='brCustomerPdfStatus';status.className='sub';status.setAttribute('role','status');download.closest('.br-share-actions').after(status);
      }
      const status=$('brCustomerPdfStatus');status.textContent='';
      download.onclick=async()=>{
        if(download.disabled)return;
        const snapshot=report.cloneNode(true),subject=snapshot.dataset.subject||'Booking details';
        download.disabled=true;download.textContent='Preparando PDF…';status.textContent='';
        try{
          const [Pdf,fonts,attachment]=await Promise.all([bookingPdfLibrary(),bookingPdfFonts(),inlineLogo(snapshot)]);
          const logo=attachment?'data:image/png;base64,'+attachment.contentBytes:'';
          const doc=createBookingPdf(Pdf,fonts,snapshot,logo);
          const filename=subject.replace(/[^\p{L}\p{N}._-]+/gu,'-').replace(/^-+|-+$/g,'').slice(0,150)||'Booking-details';
          doc.save(filename+'.pdf');status.textContent='PDF gerado para download.';
        }catch(error){status.textContent='Não foi possível baixar o PDF: '+(error.message||'erro inesperado');}
        finally{download.disabled=false;download.textContent='Baixar PDF';}
      };
    }

    async function decorate(button, prompted) {
      const order = button.closest('tr')?.dataset.orderNumber;
      const dialog = $('brCustomerDetailsDialog'), report = $('brCustomerReport'), input = $('brCustomerEmail'), send = $('brCustomerSend');
      if (!order || !dialog?.open || !report || !input || !send) return;
      installBookingDownload(report,send);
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
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded', installBookingNotification);
  else installBookingNotification();

})();
