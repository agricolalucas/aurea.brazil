# Envio de booking pelo Outlook
O botão Enviar e-mail envia o HTML do relatório ao contato registrado do importador usando Microsoft Graph (POST /me/sendMail). Usa OAuth 2.0/PKCE com MSAL Browser v4, sem senha ou segredo na aplicação. O endereço remetente previsto é aurea.internacional@hotmail.com. A autorização é delegada e deve ser concedida pelo titular.
## Configuração inicial
1. No Microsoft Entra, registre um aplicativo que aceite contas pessoais Microsoft.
2. Em Authentication, adicione a plataforma Single-page application (SPA) e a URI exata https://agricolalucas.github.io/aurea.brazil/email-auth.html (use o endereço indicado pelo sistema se houver outro domínio).
3. Em API permissions, adicione Microsoft Graph / Delegated permissions / Mail.Send. Não é necessário Mail.Read ou segredo de cliente.
4. Nos detalhes do booking, expanda Configurar integração Microsoft, cole o Application (client) ID e salve. O ID público é salvo no navegador; cada navegador que utilizar o envio precisa dessa configuração.
5. Clique Conectar Outlook e autorize a conta indicada. A conexão permanece durante a sessão do navegador e pode pedir reconexão quando expirar.
6. Revise o destinatário e clique Enviar e-mail. O HTTP 202 significa aceito pelo Outlook, não confirma entrega. O e-mail fica em Itens Enviados.
Não compartilhe senha, código MFA, access token ou refresh token. Não altere o remetente sem verificar a conta autorizada. O envio por API exige que a sessão do sistema esteja ativa. Teste primeiro com ordem de teste e destinatário cadastrado de teste. O envio automático agendado existente é uma integração distinta.
