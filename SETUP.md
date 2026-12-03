# Configuração do painel

O painel só aceita login com Google. Não existe login por senha, cadastro público nem convite por e-mail: um administrador libera o e-mail da pessoa e ela entra com a conta Google desse e-mail.

## 1. Banco de dados (Supabase)

No SQL Editor, execute **nesta ordem**:

1. `supabase/migrations/20261125195800_secure_dashboard.sql`
2. `supabase/migrations/20261202120000_google_only_hardening.sql`
3. `supabase/migrations/20261202130000_promote_owner_admin.sql` (depois de criar seu usuário; veja a seção 4)
4. `supabase/migrations/20261203120000_bill_reminders.sql` (avisos de contas do sino; só quem tem acesso ao Financeiro vê e altera)
5. `supabase/migrations/20261203130000_service_role_grants.sql` (permite que o servidor do Vercel gerencie usuários)

A segunda migração faz o banco recusar qualquer sessão que não tenha sido criada pelo login com Google, mesmo que alguém consiga entrar por outro método. Ela também limita os arquivos enviados a 20 MB e a PDF, Word e imagens.

## 2. Google

1. No [Google Cloud Console](https://console.cloud.google.com/apis/credentials), configure a tela de consentimento OAuth. Use apenas os escopos `openid`, `email` e `profile`.
2. Crie uma credencial **OAuth client ID** do tipo **Web application**:
   - **Authorized JavaScript origins:** o domínio do painel (ex.: `https://seu-painel.vercel.app`).
   - **Authorized redirect URIs:** somente `https://SEU_PROJETO.supabase.co/auth/v1/callback`.

## 3. Autenticação no Supabase

Em **Authentication**:

1. **Sign In / Providers > Google:** habilite e cole o Client ID e o Client Secret. O Client Secret fica só no Supabase, nunca no código, no GitHub ou no Vercel.
2. **Sign In / Providers > (configurações gerais):**
   - Desative **Allow new users to sign up**. Assim, uma conta Google que não foi liberada é recusada.
   - Desative **Allow anonymous sign-ins**.
   - Deixe o provedor **Email** como está: ele é usado internamente para registrar o e-mail liberado. Mesmo que alguém peça um link mágico por e-mail, o banco recusa essa sessão.
3. **URL Configuration:** use a URL do painel em **Site URL** e em **Redirect URLs**. Não use curingas amplos como `https://*.vercel.app/**`.
4. Opcional (planos pagos): em **Sessions**, defina um tempo máximo de sessão. O painel já encerra a sessão após 30 minutos sem uso.

## 4. Primeiro administrador

1. Em **Authentication > Users > Add user**, crie o usuário com o e-mail da conta Google do administrador e marque **Auto Confirm User**. Se o Supabase exigir uma senha, use uma senha longa e aleatória e não a guarde: ela não abre o painel, porque o banco só aceita sessões do Google. Se o administrador já existe (criado antes, com senha), pule este passo: o primeiro login com Google é vinculado à conta existente.
2. No SQL Editor, execute `supabase/migrations/20261202130000_promote_owner_admin.sql`. Ele torna a conta `amandadiasdesouza106@gmail.com` administradora, com acesso a todas as áreas. Para outro administrador, troque o e-mail no início do script.

Se aparecer "Nenhum perfil com o e-mail", o usuário ainda não existe: faça o passo 1 e execute de novo. Depois, entre no painel com o botão **Entrar com Google**.

Administradores não podem ser alterados nem excluídos pelo painel; para isso, use o Supabase.

## 5. Variáveis do Vercel

Em **Project Settings > Environment Variables** (Production, Preview e Development):

- `SUPABASE_URL`: URL do projeto (`https://SEU_PROJETO.supabase.co`).
- `SUPABASE_ANON_KEY`: chave publishable/anon. É pública e protegida pelas políticas RLS.
- `SUPABASE_SERVICE_ROLE_KEY`: chave service-role. **Só no servidor do Vercel; nunca no HTML, no GitHub ou no navegador.**

Faça um novo deploy depois de alterar as variáveis.

## 6. Liberar acesso para outras pessoas

Em **Minha conta > Gerenciar usuários**, informe o e-mail da conta Google da pessoa, um nome de usuário e as áreas liberadas. Nenhum e-mail é enviado: a pessoa abre o painel e clica em **Entrar com Google**. Para remover o acesso, exclua o usuário.

## 7. O que protege o painel

- **Login:** somente Google, com fluxo PKCE, e sem cadastro público.
- **Banco:** as políticas RLS exigem uma sessão Google e a permissão da área. Isso vale também para chamadas feitas fora do painel.
- **API de usuários:** exige uma sessão Google de administrador e não altera nem exclui administradores.
- **Navegador:** os cabeçalhos do `vercel.json` incluem CSP rígida (só scripts do próprio site), HSTS, proteção contra a página ser aberta dentro de outro site e `noindex`.
- **Bibliotecas:** ficam em `vendor/` com versão fixa, sem carregar código de CDNs externas.
- **Sessão:** encerrada após 30 minutos sem atividade. Ao sair, a página é recarregada e os dados saem da memória.
- **Arquivos:** ficam em um bucket privado e são acessados por links temporários, com limite de tipo e de tamanho.

## 8. Publicação

O projeto é HTML estático com funções Vercel em `api/`. Mantenha `index.html`, `app.js`, `styles.css`, `vendor/`, `api/`, `package.json` e `vercel.json` na raiz. Os arquivos listados em `.vercelignore` (este guia e as migrações) não são publicados.

Se usar um domínio próprio no Supabase (em vez de `*.supabase.co`), ajuste o `connect-src` e o `img-src` do `vercel.json` e a validação de URL em `api/config.js`.
