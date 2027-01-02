# Cadastro > Integrações de e-mail
O identificador público do aplicativo é compartilhado por todos os administradores ativos do mesmo banco. As contas não são compartilhadas: cada administrador conecta exatamente seu e-mail de login. Os tokens Microsoft ficam na sessão do navegador e os Google em memória, nunca no banco. A subaba permite salvar o Client ID, conectar a própria conta, enviar uma mensagem de teste exclusivamente ao próprio e-mail do administrador, mediante confirmação e desconectar.
## Microsoft Entra
Registre um aplicativo que aceite contas pessoais e corporativas, plataforma SPA com URIs:
- https://agricolalucas.github.io/agricola-lucas/email-auth.html
- https://agricolalucas.github.io/aurea.brazil/email-auth.html
Permissão delegada Microsoft Graph Mail.Send. Não crie segredos no navegador. Salve o Application (client) ID na subaba em cada sistema. Cada administrador deve conectar sua própria conta.
## Envio de booking
O sistema avisa após salvar booking novo; abra os detalhes, revise o importador cadastrado e clique Enviar e-mail. O HTML mantém logo e tabelas do relatório. Se desconectado, o botão Cadastro · Integrações leva à configuração. A aceitação da API não comprova entrega.
## Gmail (alternativa)
Ative Gmail API e OAuth client Web com origem autorizada https://agricolalucas.github.io e escopos gmail.send e identificação do e-mail. Configure consentimento e usuários de teste conforme Google.
## Acessos
Os usuários precisam existir no Supabase Auth e em app_members com role admin e active true. O cadastro comercial de uma empresa ou pessoa não cria a conta de autenticação nem concede acesso. Crie identidades reais mediante convite e autorização, sem compartilhar credenciais.

## Teste de envio
Na subaba Integrações, conecte o e-mail individual com OAuth e clique em Enviar e-mail de teste. Confirme o destinatário (sempre o próprio administrador). A aceitação pelo provedor não garante entrega; confira Caixa de Entrada e Itens Enviados. Não são enviados testes a importadores. Se uma consulta demorar ou falhar, use Atualizar integração.

## SMTP manual individual
Em Cadastro > Integrações, selecione SMTP manual (SSL/TLS). Cada administrador usa seu e-mail de login e senha de aplicativo, com servidor de uma lista de provedores permitidos, porta 465. Salve, envie um teste ao próprio e-mail e, após aceitação, envie a notificação de booking. A senha fica no Supabase Vault e não retorna ao navegador. A função server-side valida o administrador e o destinatário do booking. O SMTP não garante cópia em Itens Enviados; confira recebimento. Outlook/Microsoft 365 continua pelo OAuth, pois a saída TCP 587/25 é bloqueada pelas Edge Functions. Não desative MFA. Outros hosts exigem validação antes de inclusão na lista. Não foi alterado o SMTP do Supabase Auth.
