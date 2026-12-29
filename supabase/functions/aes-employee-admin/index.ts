import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const origin = "https://agricolalucas.github.io";
const cors = {"Access-Control-Allow-Origin": origin,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Cache-Control":"no-store","Vary":"Origin"};
function reply(status, data) {
  return new Response(JSON.stringify(data), {status, headers:{...cors,"Content-Type":"application/json"}});
}
const roles = new Set(["admin","operator","viewer"]);
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers:cors});
  if (req.method !== "POST") return reply(405,{error:"Método não permitido."});
  if (req.headers.get("origin") && req.headers.get("origin") !== origin) return reply(403,{error:"Origem não autorizada."});
  const token = req.headers.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!token) return reply(401,{error:"Entre novamente no sistema."});
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) return reply(503,{error:"Serviço indisponível."});
    const admin = createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}});
    const {data:{user},error:authError} = await admin.auth.getUser(token);
    if (authError || !user) return reply(401,{error:"Sessão inválida."});
    const {data:member,error:memberError} = await admin.from("app_members").select("role,active").eq("user_id",user.id).maybeSingle();
    if (memberError) return reply(503,{error:"Não foi possível verificar a autorização."});
    if (!member?.active || member.role !== "admin") return reply(403,{error:"Somente administradores ativos podem gerenciar funcionários."});
    let body;
    try { body = await req.json(); } catch { return reply(400,{error:"Dados inválidos."}); }
    if (!body || typeof body !== "object") return reply(400,{error:"Dados inválidos."});
    if (body.action === "list") {
      const {data:members,error} = await admin.from("app_members").select("user_id,display_name,role,active,created_at").order("created_at",{ascending:false}).limit(500);
      if (error) return reply(503,{error:"Não foi possível consultar os acessos."});
      const users = [];
      for (let i=0;i<members.length;i+=10) {
        const batch = await Promise.all(members.slice(i,i+10).map(async (m) => {
          const {data,error} = await admin.auth.admin.getUserById(m.user_id);
          if (error || !data?.user) throw new Error("member lookup failed");
          return {...m,email:data.user.email||""};
        }));
        users.push(...batch);
      }
      return reply(200,{users});
    }
    if (body.action !== "create") return reply(400,{error:"Ação inválida."});
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const role = body.role;
    if (!name || name.length>160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>254 || password.length<12 || new TextEncoder().encode(password).length>72 || !roles.has(role)) return reply(400,{error:"Informe nome, e-mail válido, perfil e senha de 12 a 72 bytes."});
    if (body.confirmedEmail !== true) return reply(400,{error:"Confirme que o e-mail corporativo pertence ao funcionário."});
    if (role === "admin" && body.confirmedAdmin !== true) return reply(400,{error:"Confirme a concessão de acesso administrativo."});
    const {data,error} = await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{display_name:name}});
    if (error || !data?.user) {
      const duplicate = error?.code === "email_exists" || error?.code === "user_already_exists" || /already.*(registered|exists)/i.test(error?.message||"");
      return reply(duplicate?409:400,{error:duplicate?"Este e-mail já possui uma conta. Nenhum acesso foi alterado.":"Não foi possível criar o login. Verifique o e-mail e os requisitos da senha."});
    }
    const {error:insertError} = await admin.from("app_members").insert({user_id:data.user.id,display_name:name,role,active:true});
    if (insertError) {
      // Auth and PostgREST do not share a transaction; remove only the account created by this request.
      const {error:rollbackError} = await admin.auth.admin.deleteUser(data.user.id);
      return reply(503,{error:rollbackError?"Login criado sem acesso ativo. Solicite suporte para concluir o cadastro.":"Não foi possível vincular o acesso. A criação foi desfeita; tente novamente."});
    }
    return reply(201,{user:{user_id:data.user.id,display_name:name,email,role,active:true}});
  } catch {
    return reply(503,{error:"Não foi possível concluir a operação. Tente novamente."});
  }
});
