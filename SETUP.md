# Configuração do painel

O painel só aceita login com Google. Não existe login por senha, cadastro público nem convite por e-mail: um administrador libera o e-mail da pessoa e ela entra com a conta Google desse e-mail.

## 1. Banco de dados (Supabase)

No SQL Editor, execute **nesta ordem**:

1. `supabase/migrations/20261125195800_secure_dashboard.sql`
2. `supabase/migrations/20261202120000_google_only_hardening.sql`
3. `supabase/migrations/20261202130000_promote_owner_admin.sql` (depois de criar seu usuário; veja a seção 4)
4. `supabase/migrations/20261203120000_bill_reminders.sql` (avisos de contas do sino; só quem tem acesso ao Financeiro vê e altera)
5. `supabase/migrations/20261203130000_service_role_grants.sql` (permite que o servidor do Vercel gerencie usuários)
6. `supabase/migrations/20261203140000_sales_app.sql` (funcionários e vendas do app de vendas; veja a seção 9)
7. `supabase/migrations/20261209120000_sales_login_lock.sql` (bloqueio do PIN que resiste a tentativas simultâneas; o app de vendas precisa dela para o login funcionar)
8. `supabase/migrations/20261210120000_bill_payment_details.sql` (data e valor pagos das contas; a tela Contas a pagar precisa dela)
9. `supabase/migrations/20261210130000_bill_series.sql` (contas recorrentes: regras de repetição e criação da próxima conta)
10. `supabase/migrations/20261211120000_sales_closings.sql` (fechamento do dia por entregador: conferência do dinheiro no painel; rode **antes** de publicar o app de vendas com o fechamento)
11. `supabase/migrations/20261211160000_sale_settlements.sql` (baixa das vendas á receber: o quadro **A receber** do Resumo de Vendas precisa dela)
12. `supabase/migrations/20261211170000_invoice_state_server_only.sql` (segurança: os dados de Notas Fiscais só podem ser gravados pelo servidor)
13. `supabase/migrations/20261212120000_people.sql` (cadastro único de **Pessoas**; **atenção:** zera os contratos/ponto/pagamentos de teste e os funcionários do app, e liga cada acesso ao app a uma pessoa; rode antes de publicar o painel e o app de vendas)
14. `supabase/migrations/20261212130000_sales_employees_drop_name.sql` (remove a coluna `name` antiga; rode **depois** de publicar o painel e o app de vendas desta mudança)
15. `supabase/migrations/20261214120000_payroll_close.sql` (fechamento da folha: gera as contas a pagar do mês e protege essas contas contra edição e exclusão; sem ela o botão **Fechar folha do mês** fica indisponível)
16. `supabase/migrations/20261216120000_sales_single_table_outbox.sql` (vendas numa tabela só e backup na planilha com fila: **rode antes de publicar o painel e o app de vendas** desta mudança, e depois siga a seção **9.5 Backup na planilha**)
17. `supabase/migrations/20261216130000_lock_down_trigger_functions.sql` (segurança: as funções de gatilho deixam de ser chamáveis pela API; rode depois de `20261215120000_audit_log.sql`)
18. `supabase/migrations/20261217120000_products_sale_items.sql` (produtos e itens de venda: cria `products` e `sale_items`, semeia **Gelo 5 kg** e **Galão de água**, copia as vendas que já existem para os itens e **remove** `ice_qty`, `ice_unit`, `water_qty`, `water_unit` e `sheet_tab` de `sales`. **Publique o painel e o app de vendas juntos com ela** e cole o novo Apps Script (seção **9.5**); o código antigo grava as colunas que deixam de existir)
19. `supabase/migrations/20261219120000_sheet_outbox_expenses.sql` (despesas na planilha de backup: a fila `sheet_outbox` ganha `entity` e `summary` e passa a ter o envio das **Despesas**, com gatilhos em `dashboard_states` e `bill_reminders`; **rode antes de publicar o painel** e depois siga a seção **9.6 Despesas na planilha**. Ainda não foi aplicada em produção)
20. `supabase/migrations/20261220120000_audit_suppliers.sql` (histórico de alterações dos contratos de fornecedores; rode depois de `20261218120000_audit_finance_access.sql` e **antes** de publicar o painel)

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

## 9. App de vendas dos funcionários

O app dos funcionários é **um site separado do painel**: fica no repositório [`org-gelobb/gelobb-vendas`](https://github.com/org-gelobb/gelobb-vendas) e é publicado como outro projeto no Vercel, com endereço próprio (ex.: `https://gelobb-vendas.vercel.app`). Ele não tem nenhuma página do painel e o painel não tem nenhuma página dele. O que liga os dois é o banco (Supabase) e a planilha: o administrador gerencia tudo pelo painel.

O funcionário toca no próprio nome, digita o PIN (4 a 6 números) e registra a venda em três passos: endereço, produto e pagamento. Ele fica conectado no celular por 30 dias, até o administrador redefinir o PIN ou desativá-lo.

Cada venda fica gravada no Supabase e, em instantes, um worker a copia para a planilha, na aba única **`Vendas`** (veja **9.5**). A venda é o cabeçalho (`sales`: data, funcionário, endereço, pagamento, observação) e os produtos vendidos são os itens (`sale_items`: produto, quantidade e o preço do dia). Uma venda de 1 gelo e 1 água é uma venda com dois itens e ocupa **duas linhas** na planilha, com o mesmo código e os dados da venda repetidos. Colunas: `Data | Endereço | Produto | Qtd | Unit. | Total | Pagamento | Resp. entrega | Observação | ID da venda` (a última, oculta pelo script, é o que permite corrigir ou excluir as linhas certas pelo painel). Venda importada só com o valor total vira uma linha `Sem detalhe`.

Os produtos são cadastrados em **Minha conta > Configurações > Vendas › Produtos** (só administradores): nome, unidade, preço sugerido, grupo, ordem e destaque. Produto em destaque aparece como cartão na tela de venda; os outros entram por **+ Adicionar produto**, com busca. O preço continua livre na venda (o preço sugerido só aparece como atalho) e fica gravado em cada item. Produto com venda só pode ser desativado, e a chave dele (`gelo-5kg`, `galao-20l`, `cerveja-lata`…) nunca muda. **Produto novo não exige mudar código, planilha nem Apps Script.**

### 9.1 Ligar a planilha (uma vez)

1. Abra a planilha de vendas > **Extensões > Apps Script**.
2. Apague o conteúdo de `Código.gs` e cole o arquivo `apps-script/Planilha.gs` deste projeto. Salve.
3. Em **Configurações do projeto** (engrenagem) > **Propriedades do script** > **Adicionar propriedade**:
   - Propriedade: `GELOBB_SECRET`
   - Valor: uma senha longa e aleatória (a mesma vai para o Vercel no passo 9.2).
4. Volte ao editor, escolha a função `testarLigacao` e clique em **Executar**. Autorize o acesso com a sua conta Google. O registro deve mostrar a aba `Vendas` (criada na primeira vez, com o cabeçalho) e a próxima linha livre.
5. **Implantar > Nova implantação** > tipo **App da Web**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**

   Copie o **URL do app da Web** (termina em `/exec`). Ninguém consegue gravar sem a senha `GELOBB_SECRET`, que só o servidor do Vercel conhece.

Se trocar o código do script depois, use **Implantar > Gerenciar implantações > editar > Nova versão**, para manter o mesmo URL.

### 9.2 Criar o site dos funcionários no Vercel (uma vez)

1. No Vercel: **Add New > Project** > importe o repositório `org-gelobb/gelobb-vendas`.
2. **Project Name:** `gelobb-vendas` (vira `gelobb-vendas.vercel.app`).
3. **Root Directory:** deixe vazio (raiz do repositório). Framework: **Other**.
4. **Environment Variables:**
   - `SUPABASE_URL`: o mesmo do painel.
   - `SUPABASE_SERVICE_ROLE_KEY`: a mesma chave secreta do painel.
   - `SHEETS_WEBHOOK_URL`: o URL do app da Web (`https://script.google.com/macros/s/.../exec`).
   - `SHEETS_WEBHOOK_SECRET`: a mesma senha de `GELOBB_SECRET`.
5. **Deploy.**

### 9.3 Variáveis no projeto do painel (gelobbadm)

Para o painel corrigir e excluir vendas na planilha, adicione também no projeto **gelobbadm** e faça um novo deploy:

- `SHEETS_WEBHOOK_URL` e `SHEETS_WEBHOOK_SECRET`: os mesmos valores do passo 9.2.
- `SALES_APP_URL` (opcional): o endereço do site dos funcionários, para o painel mostrar o link (ex.: `https://gelobb-vendas.vercel.app`).

Cada push na `main` de cada repositório publica o respectivo projeto. O painel ainda redireciona endereços antigos `/vendas-app/...` para a página inicial (`redirects` no `vercel.json`). O arquivo `api/_lib/sales.js` existe igual nos dois repositórios: ao alterar um, copie para o outro.

### 9.4 Uso no dia a dia

- **Painel > Financeiro > Vendas** reúne tudo, lido do banco. **Resumo** soma as vendas do app e as planilhas anexadas. **Planilhas** lista as fontes; **Anexar planilhas** lê arquivos de outros anos (.xlsx, .xls, .csv) no navegador e grava as vendas no banco (cada arquivo vira um lote; anexar de novo um arquivo com o mesmo nome o substitui, **Remover** apaga o lote). A mesma venda em duas planilhas conta uma vez. Planilhas anexadas não entram nas telas de baixa (á receber) nem de fechamento do dia, mas **também vão para a planilha de backup** (pela mesma fila das vendas do app). Se um dia anexar um arquivo que já é uma cópia da própria planilha de backup, crie o lote com `mirror: false` (ação `importSalesBegin`) para não duplicar as linhas dela.
- Só administradores: **Minha conta (menu do perfil) > Fila da planilha**, com as abas **Vendas**, **Despesas** (uma linha por despesa, com a situação **Na planilha**, **Na fila** ou **Erro no backup**, filtros, o resumo do último envio e **Reenviar** quando falha) e **Conferência diária**:
  - **Vendas:** uma linha por venda do app, de todas as datas, paginada de 50 em 50 ("Carregar mais"), com a situação do backup (**No backup**, **Na fila**, **Erro no backup** ou **Não enviada**). Venda na fila ou com erro mostra também tentativas, próxima tentativa e o último erro. Filtros: situação, período pela data da venda e busca por endereço ou funcionário. Na própria linha: **Corrigir** altera a venda no banco e na planilha (data, endereço, pagamento e a lista de produtos: quantidade, preço, incluir e remover itens; as linhas da venda na planilha são atualizadas no lugar, mesmo se a data mudar de mês), **Excluir** tira do banco na hora (a linha sai da planilha em instantes) e **Reenviar** põe a venda de novo na fila do backup. Venda importada de planilha só tem Reenviar. No topo, o bloco **Remoções que falharam** lista as vendas já excluídas cuja linha continua na planilha, com **Reenviar** (se a venda foi excluída depois da falha de um envio, o item é descartado). A tela atualiza a primeira página sozinha a cada 30 s. Esta tela substitui a antiga aba "Lançamentos" de Financeiro > Vendas. Só o administrador vê, porque o último erro pode trazer detalhes da senha da planilha: as tabelas `sheet_outbox` e `sheet_sync_log` continuam fechadas ao navegador e a leitura passa pelo servidor (`/api/sales-admin?view=sheetQueue`).
  - **Conferência diária:** as correções que a conferência diária fez na planilha (venda ausente, diferente, repetida ou sobrando e, para as despesas, quantas foram reenviadas ou removidas), guardadas por 6 meses.
- **Painel > Gestão de pessoas > Pessoas**: cadastro único. Cada pessoa tem uma ficha com **Dados**, **Contratos** (cadastrar, editar e encerrar; não existe mais a tela separada de contratos de colaboradores), **Folha de ponto** (consulta do mês; o ponto continua sendo marcado na aba Folha de ponto) e **Acesso ao app** (a aba de acesso só é editável por administradores: liberar com PIN, redefinir PIN, desativar/reativar). O contrato escolhe a pessoa em vez de repetir os dados dela. Pessoa com contrato ou vendas não é excluída, só **arquivada** (o acesso ao app é desativado).
- O nome no app e na coluna “Resp. Entrega” é o primeiro nome da pessoa; se duas pessoas com acesso ativo tiverem o mesmo primeiro nome, ambas aparecem com a inicial do sobrenome (“João M.”, “João S.”). Mudar o nome da pessoa muda o nome no app.
- **Painel > Gestão de pessoas > Acessos ao app** (só administradores): consulta de quem tem acesso, redefinir PIN e ativar/desativar. O acesso novo é liberado na ficha da pessoa.
- Ao encerrar o último contrato vigente de quem tem acesso ao app, o painel pergunta se o acesso também deve ser desativado. Contrato que vence pela data não desativa nada sozinho: a lista de Pessoas mostra o alerta “Acesso ativo sem contrato vigente”.
- O topo de Financeiro > Vendas mostra quantas vendas há no banco e a situação do backup (fila, vendas que não chegaram na planilha e o último envio); para o administrador, com falhas, há o link **Ver fila da planilha**.
- Funcionários podem registrar vendas de hoje e dos últimos 7 dias. O administrador corrige qualquer data.
- Depois de 5 PINs errados seguidos, o funcionário fica bloqueado por 10 minutos.
- No celular, abra o endereço do site dos funcionários e use **Adicionar à tela de início** para ter um ícone de app.

### 9.5 Backup na planilha (fila e worker)

A planilha é só uma **cópia** do banco e nunca deve ser editada à mão: correções são feitas no painel. Toda venda criada, corrigida ou excluída entra numa fila (`sheet_outbox`) na mesma transação do banco; o worker (`/api/sheet-worker`, no projeto do painel) lê a fila a cada minuto e grava na planilha, com nova tentativa (1 min, 5 min, 30 min, 2 h) e, depois da 5ª falha, o item fica como `dead` e o painel mostra o aviso. Uma vez por dia o worker também confere a planilha com o banco e corrige diferenças (venda ausente, com produtos ou quantidades diferentes, ou sobrando); linhas **sem código** na coluna `ID da venda` (histórico anterior ao app) nunca são tocadas. Renomear um produto no painel faz a conferência reenviar as vendas dele, e a planilha se corrige sozinha.

Para ligar (uma vez, depois da migração 16):

1. **Apps Script:** cole de novo `apps-script/Planilha.gs` (agora com a aba única `Vendas` e uma linha por item) e publique uma **nova versão** da implantação (**Implantar > Gerenciar implantações > editar > Nova versão**) para manter o mesmo URL. Rode também a função `protegerPlanilha` uma vez: ela deixa a aba `Vendas` editável só pelo dono e pelo script. **O script antigo não é compatível** com este formato: publique o novo antes de o painel enviar vendas. Abas antigas (`Entradas`, `SAÍDA - MÊS`) deixam de ser usadas e não são alteradas.
2. **Segredo do worker:** crie uma senha longa e aleatória (mínimo 24 caracteres) e coloque no projeto **gelobbadm** do Vercel como `SHEET_WORKER_SECRET`. Faça um novo deploy. A rota fica aberta na internet e só responde com esse segredo.
3. **Agendamento no Supabase:** em **Database > Extensions** ative `pg_cron` e `pg_net`. No **SQL Editor** rode `supabase/sheet_worker_cron.sql`, trocando antes os dois valores marcados (o endereço do painel e o mesmo segredo). Ele guarda os valores no Vault e cria duas tarefas: o envio a cada minuto e a conferência diária.
4. Confira: **Database > Cron** (ou `select * from cron.job_run_details order by start_time desc limit 5`) deve mostrar `succeeded`, e a coluna `status` de `sheet_outbox` deve ir de `pending` para `sent`.

**Histórico de alterações (retenção de 12 meses):** depois da migração `20261218120000_audit_finance_access.sql`, com `pg_cron` ativo, rode `supabase/audit_purge_cron.sql` no SQL Editor. Ele agenda, todo dia, a função `purge_audit_log`, que apaga registros com mais de 12 meses (menos a linha de início do registro) e deixa uma linha "Limpeza automática" com a quantidade. Só o administrador vê o histórico. Ele também registra a **Entrada no painel** (uma linha por login Google, além das sessões barradas), sem migração nova; contas Google não liberadas são recusadas pelo Supabase antes de chegar ao painel e não aparecem. Aplique a migração **antes** de publicar o `gelobb-vendas`, senão as entradas no app não são gravadas.

O app dos funcionários **não espera mais a planilha**: a venda é confirmada assim que grava no banco.

### 9.6 Despesas na planilha

A aba **Despesas** da mesma planilha é uma cópia de **Financeiro > Despesas**: as despesas lançadas ou importadas, as contas pagas (inclusive a folha) e as parcelas das notas de entrada, com a mesma regra de duplicidade do painel (uma conta ligada a uma despesa lançada não aparece duas vezes). Como as vendas, ela é só um espelho e **nunca deve ser editada à mão**: a conferência diária sobrescreve qualquer edição em linha com ID. Colunas: Data, Descrição, Categoria, Forma de pagamento, Valor (R$), Favorecido, Observações, Anexo (só o nome do arquivo), Origem (Lançamento, Aviso de conta ou Nota de entrada), e duas colunas ocultas, **ID da despesa** e **Hash**. Linhas sem ID (feitas à mão) nunca são tocadas.

Como funciona: qualquer mudança que altere uma despesa (lançar, editar, excluir, importar, pagar ou reabrir uma conta, lançar uma nota de entrada) coloca **um** item `expenses` na fila `sheet_outbox`, pronto cerca de 1 minuto depois da última mudança (uma rajada de edições vira um envio só). O worker monta a lista completa no servidor, lê da aba o ID e o hash de cada linha e envia **só a diferença**: linha nova, linha que mudou e linha que sobrou, em lotes de 300; o que não couber no tempo da função continua no minuto seguinte. Falha segue o mesmo caminho das vendas (1 min, 5 min, 30 min, 2 h e depois `dead`), com o botão **Reenviar** na tela **Fila da planilha**, e um aviso em Financeiro > Despesas (com o link para a fila só para o administrador). A conferência diária também compara a aba inteira e registra o que corrigiu. Se mais da metade das linhas com ID da aba for desconhecida (a partir de 20 linhas), a conferência não apaga nada e registra a interrupção, como nas vendas.

Para ligar (uma vez, nesta ordem):

1. **Migração:** rode `supabase/migrations/20261219120000_sheet_outbox_expenses.sql` no SQL Editor. Ela é idempotente e não mexe nos dados de vendas.
2. **Apps Script:** cole de novo `apps-script/Planilha.gs` e publique uma **nova versão** da implantação (o mesmo URL). Rode `protegerPlanilha` outra vez para proteger também a aba **Despesas**, que nasce na primeira gravação (com cabeçalho, linha congelada e as colunas de ID e hash ocultas). Sem o script novo, o envio das despesas falha com "Ação desconhecida" e o painel mostra o aviso, sem afetar as vendas.
3. **Painel:** publique o painel (Vercel). A migração já deixa um envio de **carga inicial** esperando na fila: assim que o worker novo entra no ar, ele manda todo o histórico (em vários minutos, se houver milhares de despesas; o que não couber num minuto continua no seguinte), e as linhas entram no fim da aba, sem reordenar por data. Se falhar, a tela da fila mostra **Falhou** com **Reenviar**.

Ordem de publicação: migração, novo Apps Script, painel. Com o painel publicado antes da migração, a tela da fila esconde o bloco de despesas e o worker segue só com as vendas.

## 10. Notas fiscais pela Brasil NFe

A aba **Notas Fiscais > Emitidas** do painel fala com a API da [Brasil NFe](https://www.brasilnfe.com.br/docs) pelo servidor do Vercel (`api/fiscal.js`). Ela mostra as notas emitidas no mês, o status da SEFAZ, baixa o DANFE (PDF) e o XML, cancela notas e emite **NF-e** e **NFC-e** avulsas. Quem tem acesso a **Notas Fiscais** (ou é administrador) usa tudo isso. O token da Brasil NFe fica só no Vercel: o navegador nunca o recebe.

### 10.1 Na Brasil NFe (uma vez)

1. **Certificado digital A1:** envie o certificado em **Configurações > Certificado** (ou pareie o Brasil NFe Agente). Sem ele a SEFAZ não autoriza nenhuma nota.
2. **Serviços:** ative NF-e/NFC-e em **Configurações > Serviços**. Para NFC-e, cadastre também o CSC (token da NFC-e) da SEFAZ.
3. **Tributação:** em **Cadastros > Tributação**, crie os grupos de tributação de NF-e e de NFC-e (CFOP, CST de ICMS, PIS, COFINS e IBS/CBS). O painel não calcula imposto: cada item da nota usa um desses grupos. Confirme os grupos com o contador.
4. **Produtos (opcional):** cadastre gelo, água etc. em **Cadastros > Produtos** com NCM e preço; o formulário do painel busca esses produtos.
5. **Numeração:** confira a série e o próximo número em **Configurações > Numeração**.
6. Recomendado: ative **Verificar identificador interno antes de emitir** (Configurações > Geral). O painel manda um identificador único por nota, e essa opção impede nota em dobro se alguém clicar duas vezes ou a internet cair no meio da emissão.
7. Copie o **token da empresa** no painel da Brasil NFe. Se a conta limitar os IPs que podem chamar a API (erro BR0009), libere o acesso do Vercel ou desative essa restrição.

### 10.2 Variáveis no projeto do painel (gelobbadm)

- `BRASILNFE_TOKEN`: o token da empresa. **Só no Vercel; nunca no GitHub ou no navegador.**
- `BRASILNFE_AMBIENTE`: `producao` (padrão, se a variável não existir) ou `homologacao`. Em produção as notas têm valor fiscal; em homologação são de teste, sem valor fiscal. Para testar, crie a variável com `homologacao` (no Vercel, só em Preview/Development) e faça um novo deploy.

O painel mostra no topo da aba em qual ambiente está. Em produção, ele pede confirmação antes de cada emissão.

### 10.3 Uso

- **Emitir nota:** escolha NF-e ou NFC-e, selecione o cliente na lista **Cliente da base** (os clientes de Cadastros > Clientes da Brasil NFe) ou clique em **Cadastrar novo cliente**, preencha os dados (com o CNPJ completo, a Receita preenche o resto) e **Salvar cliente na base**; depois escolha o produto, informe quantidade, valor e tributação, e a forma de pagamento. Na NF-e o CPF/CNPJ e o endereço completo do cliente são obrigatórios; o botão **Buscar CEP** preenche o endereço e o código IBGE do município. Quando a nota é autorizada, o DANFE é baixado na hora e, se houver e-mail do cliente, a Brasil NFe envia a nota para ele.
- **Tributação:** cada item recebe sozinho o grupo de tributação pelo destino: cliente na mesma UF da empresa → CFOP 5xxx; outra UF → 6xxx (6107/6108 para não contribuinte). Dá para trocar à mão; a escolha manual é mantida. A UF da empresa vem da Brasil NFe (reserva: variável `BRASILNFE_UF`). Por enquanto o formulário emite só NF-e; para reativar a NFC-e, tire `hidden disabled` da opção NFC-e em `index.html` e cadastre grupos do tipo NFC-e em Cadastros > Tributação.
- **Frete:** o valor do frete cobrado do cliente vai no campo **Valor do frete** (não é um produto). Ele soma ao total da nota e, na NF-e, exige escolher no campo **Frete** quem faz o transporte.
- **Rejeição:** a mensagem da SEFAZ aparece no formulário; corrija e emita de novo.
- **Cancelar:** a SEFAZ aceita até 24 horas depois da autorização na NF-e e 30 minutos na NFC-e. O motivo precisa ter pelo menos 15 caracteres.
- Teste visual sem a Brasil NFe: `docker compose --profile qa up --build` mostra a aba com notas fictícias em `http://localhost:3100`.
