import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import nodemailer from "npm:nodemailer@7.0.11";
const hosts = new Set(["smtp.gmail.com","smtp.mail.yahoo.com","smtp.zoho.com","smtppro.zoho.com","smtp.zoho.eu","smtp.titan.email","smtp.hostinger.com","mail.privateemail.com","smtp.mail.me.com","smtp.fastmail.com","smtp.uol.com.br"]);
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:cors});
const emailPattern=/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 if(req.method!=="POST")return reply({ok:false,message:"Método inválido"},405);
 try{
  const token=req.headers.get("Authorization")?.replace(/^Bearer /i,"");
  if(!token)return reply({ok:false,message:"Entre no sistema."},401);
  const url=Deno.env.get("SUPABASE_URL")!, key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error:authError}=await db.auth.getUser(token);
  if(authError||!user?.email)return reply({ok:false,message:"Sessão inválida."},401);
  const email=user.email.toLowerCase().trim();
  if(!emailPattern.test(email))return reply({ok:false,message:"E-mail inválido."},403);
  const {data:member,error:memberError}=await db.from("app_members").select("role,active").eq("user_id",user.id).maybeSingle();
  if(memberError||member?.role!=="admin"||!member.active)return reply({ok:false,message:"Somente administradores ativos."},403);
  if(Number(req.headers.get("content-length")||0)>800000)return reply({ok:false,message:"Mensagem muito grande."});
  const b=await req.json();
  const rpc=async(action:string,extra:Record<string,unknown>={})=>{
   const {data,error}=await db.rpc("aes_smtp_config",{p_user:user.id,p_action:action,p_email:email,...extra});
   if(error)throw new Error(error.message.includes("Rate limit")?"Aguarde 12 segundos antes de tentar novamente.":"Não foi possível acessar a configuração SMTP.");
   return data;
  };
  if(b.action==="status")return reply({ok:true,...await rpc("status")});
  if(b.action==="remove")return reply({ok:true,...await rpc("remove")});
  if(b.action==="save"){
   const host=String(b.host||"").trim().toLowerCase(), username=String(b.username||"").trim().toLowerCase();
   if(!hosts.has(host)||Number(b.port)!==465||b.encryption!=="tls")return reply({ok:false,message:"Servidor não autorizado. Use um provedor compatível com SSL/TLS, porta 465. Microsoft 365: use OAuth."});
   if(username!==email)return reply({ok:false,message:"O usuário SMTP precisa ser o próprio e-mail de login."});
   if(typeof b.password!=="string"||!b.password||b.password.length>512)return reply({ok:false,message:"Informe a senha de aplicativo."});
   return reply({ok:true,...await rpc("save",{p_host:host,p_username:username,p_password:b.password})});
  }
  if(!["test","send"].includes(b.action))return reply({ok:false,message:"Ação inválida."});
  let recipient=email,subject="Teste de envio — AUREA EXPORT SYSTEM",html="<p>Seu e-mail SMTP foi integrado ao sistema.</p><p>Mensagem de teste solicitada pelo administrador.</p>";
  let attachments:any[]=[];
  if(b.action==="send"){
   recipient=String(b.recipient||"").trim().toLowerCase();
   if(!emailPattern.test(recipient)||typeof b.order!=="string"||b.order.length>100)return reply({ok:false,message:"Destinatário ou ordem inválidos."});
   const {data:contract,error:ce}=await db.from("contracts").select("importer_id,status").eq("order_number",b.order).maybeSingle();
   if(ce||!contract?.importer_id||contract.status==="cancelled")return reply({ok:false,message:"Ordem sem importador ativo."});
   const {data:company,error:co}=await db.from("companies").select("email,contacts,status").eq("id",contract.importer_id).maybeSingle();
   const registered=[company?.email,...(Array.isArray(company?.contacts)?company.contacts.map((c:any)=>c.email):[])].map(v=>String(v||"").trim().toLowerCase());
   if(co||String(company?.status||"").toLowerCase()==="inactive"||!registered.includes(recipient))return reply({ok:false,message:"Destinatário não cadastrado para esta ordem."});
   subject=String(b.subject||"");html=String(b.html||"");
   if(!subject||subject.length>250||/[\r\n]/.test(subject)||!html||html.length>400000)return reply({ok:false,message:"Mensagem inválida."});
   if(b.logo){if(typeof b.logo!=="string"||b.logo.length>200000||!/^[A-Za-z0-9+/=]+$/.test(b.logo))return reply({ok:false,message:"Logo inválido."});attachments=[{filename:"exporter-logo.png",content:b.logo,encoding:"base64",contentType:"image/png",cid:"exporter-logo"}];}
  }
  const cfg=await rpc("attempt");
  if(!cfg.saved||!cfg.password||!hosts.has(cfg.host)||cfg.username!==email)return reply({ok:false,message:"Salve sua configuração SMTP."});
  if(b.action==="send"&&!cfg.verified)return reply({ok:false,message:"Realize o teste de envio SMTP primeiro."});
  const transporter=nodemailer.createTransport({host:cfg.host,port:465,secure:true,auth:{user:cfg.username,pass:cfg.password},tls:{rejectUnauthorized:true,minVersion:"TLSv1.2"},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000,disableFileAccess:true,disableUrlAccess:true});
  try{
   const info=await transporter.sendMail({from:email,to:recipient,subject,html,attachments,disableFileAccess:true,disableUrlAccess:true});
   if(!info.accepted?.length)return reply({ok:false,message:"O servidor não aceitou o envio."});
  }catch(e:any){
   return reply({ok:false,message:e?.code==="EAUTH"?"Autenticação recusada. Confira a senha de aplicativo e a permissão SMTP.":"Não foi possível confirmar o envio SMTP. Verifique a configuração e a caixa de entrada antes de repetir."});
  }finally{transporter.close();}
  if(b.action==="test")await rpc("verified",{p_host:cfg.version});
  return reply({ok:true,message:"Envio aceito pelo servidor SMTP. Confira o recebimento."});
 }catch(e:any){return reply({ok:false,message:e?.message==="Aguarde 12 segundos antes de tentar novamente."?e.message:"Não foi possível concluir a operação SMTP."});}
});