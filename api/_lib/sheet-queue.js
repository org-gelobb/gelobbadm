// Tela "Fila da planilha" (só administrador): lista as vendas com a situação do backup na planilha, mostra as
// correções da conferência diária (public.sheet_sync_log) e reenvia itens da fila que falharam. A lista é por venda
// (tabela sales, todas as datas, paginada), não pelos itens de public.sheet_outbox, porque a fila apaga o que já foi
// enviado depois de 30 dias e a venda antiga continua precisando ser corrigida ou excluída.
// Só leitura: a planilha nunca é alterada por aqui, o reenvio apenas cria um novo item na fila e o worker faz o resto.
// As tabelas ficam fechadas ao navegador (o último erro pode trazer detalhes da senha da planilha), por isso a leitura
// passa pelo servidor, com a chave service-role, depois de conferir o administrador.
const { PublicError, SALE_COLUMNS, publicSale, employeeDirectory, isValidIsoDate } = require('./sales');
const { recordAudit } = require('./audit');
const { loadExpenses, snapshotRows } = require('./expenses');
const { SOURCE_NAMES } = require('../../expenses-core');
const { chunk } = require('./sheet-outbox');

const PAGE_SIZE = 50;
// Situação do backup da venda (sales.sheet_status).
const SALE_STATUSES = ['synced', 'pending', 'error', 'skipped'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SEARCH_MAX = 60;

// America/Sao_Paulo não tem horário de verão desde 2019: o dia vai de 00:00 a 23:59 em UTC-3.
const dayStart = date => `${date}T00:00:00-03:00`;
const dayEnd = date => `${date}T23:59:59.999-03:00`;

function readDates(query) {
  const text = key => (typeof query[key] === 'string' ? query[key].trim() : '');
  const from = text('from');
  const to = text('to');
  // O formato certo não basta: 2026-02-31 passa pelo regex e o banco recusaria.
  if ((from && !(DATE_PATTERN.test(from) && isValidIsoDate(from))) || (to && !(DATE_PATTERN.test(to) && isValidIsoDate(to)))) throw new PublicError(400, 'Data inválida.');
  if (from && to && from > to) throw new PublicError(400, 'A data inicial é depois da data final.');
  const offset = Math.max(0, Math.min(Number.parseInt(query.offset, 10) || 0, 100000));
  return { from, to, offset };
}

// Filtros da lista de vendas: situação do backup, período pela data da venda, busca por endereço ou funcionário.
function parseSaleFilters(query = {}) {
  const status = typeof query.status === 'string' ? query.status.trim() : '';
  if (status && !SALE_STATUSES.includes(status)) throw new PublicError(400, 'Situação inválida.');
  // Vírgula, parênteses, aspas e curingas têm sentido no filtro "or" do PostgREST: saem da busca.
  const search = (typeof query.q === 'string' ? query.q : '').replace(/[,()"'\\%*_:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SEARCH_MAX);
  return { status, search, ...readDates(query) };
}

// Filtros da conferência diária: só período (pela data da correção) e página.
function parseLogFilters(query = {}) {
  return readDates(query);
}

function dayLabel(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

// Endereço e data das vendas citadas, para a tela não mostrar só um código.
async function saleLabels(client, saleIds) {
  const labels = new Map();
  for (const part of chunk([...new Set(saleIds.filter(Boolean))], 100)) {
    const { data, error } = await client.from('sales').select('id, address, sale_date, seller_name').in('id', part);
    if (error) throw error;
    (data || []).forEach(sale => {
      const where = String(sale.address || '').trim() || 'Sem endereço';
      labels.set(sale.id, `${where} · ${dayLabel(sale.sale_date)}`.trim());
    });
  }
  return labels;
}

async function countStatus(client, status) {
  const { count, error } = await client.from('sheet_outbox').select('id', { count: 'exact', head: true }).eq('status', status);
  if (error) throw error;
  return count || 0;
}

async function totals(client) {
  const [pending, processing, dead] = await Promise.all(['pending', 'processing', 'dead'].map(status => countStatus(client, status)));
  return { pending: pending + processing, dead };
}

// Dados da fila de cada venda que ainda não está no backup: tentativas, próxima tentativa, último erro.
async function queueInfo(client, saleIds) {
  const info = new Map();
  for (const part of chunk(saleIds, 100)) {
    const { data, error } = await client.from('sheet_outbox')
      .select('id, sale_id, status, attempts, next_try_at, last_error')
      .in('sale_id', part)
      .in('status', ['pending', 'processing', 'dead'])
      .order('id', { ascending: false });
    if (error) throw error;
    // O item mais recente de cada venda vale.
    (data || []).forEach(item => { if (!info.has(item.sale_id)) info.set(item.sale_id, item); });
  }
  return info;
}

// Remoções da planilha que falharam: a venda já foi excluída e a linha continua lá. Sem Corrigir/Excluir, só Reenviar.
// A tela mostra até REMOVALS_LIMIT; o total diz se há mais (elas aparecem conforme as primeiras são reenviadas).
const REMOVALS_LIMIT = 100;
async function failedRemovals(client) {
  const { data, error, count } = await client.from('sheet_outbox')
    .select('id, sale_id, status, attempts, last_error, created_at', { count: 'exact' })
    .eq('op', 'delete')
    .eq('status', 'dead')
    .order('id', { ascending: false })
    .limit(REMOVALS_LIMIT);
  if (error) throw error;
  const items = (data || []).map(row => ({
    id: row.id,
    saleId: row.sale_id,
    label: `Venda excluída${row.sale_id ? ` (${String(row.sale_id).slice(0, 8)})` : ''}`,
    attempts: row.attempts || 0,
    lastError: row.last_error || '',
    createdAt: row.created_at,
    canResend: true
  }));
  return { items, total: Number.isFinite(count) ? count : items.length };
}

async function removalsView(client) {
  const { items, total } = await failedRemovals(client);
  return { removals: items, removalsTotal: total };
}

// Situação do envio das despesas (um item da fila por vez, entity = 'expenses'; ver api/_lib/expenses.js).
// available = false enquanto a migração 20261219120000 não rodou (a coluna entity ainda não existe).
const EXPENSE_COLUMNS = 'id, status, attempts, next_try_at, last_error, sent_at, created_at, summary';
const missingEntity = error => error && (error.code === '42703' || /entity/i.test(error.message || ''));

function publicSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const value = key => (Number.isFinite(Number(summary[key])) ? Math.max(0, Math.trunc(Number(summary[key]))) : 0);
  return { added: value('added'), updated: value('updated'), removed: value('removed'), total: value('total'), skipped: value('skipped') };
}

async function expensesStatus(client, { includeError = true } = {}) {
  const latestOf = async statuses => {
    const { data, error } = await client.from('sheet_outbox').select(EXPENSE_COLUMNS)
      .eq('entity', 'expenses').in('status', statuses).order('id', { ascending: false }).limit(1);
    if (error) throw error;
    return (data || [])[0] || null;
  };
  let latest;
  let lastSent;
  try {
    latest = await latestOf(['pending', 'processing', 'dead', 'sent']);
    lastSent = latest && latest.status === 'sent' ? latest : await latestOf(['sent']);
  } catch (error) {
    if (missingEntity(error)) return { available: false, status: 'never', failed: false };
    throw error;
  }
  const status = latest ? latest.status : 'never';
  return {
    available: true,
    status,
    failed: status === 'dead',
    itemId: latest ? latest.id : null,
    attempts: latest ? latest.attempts || 0 : 0,
    nextTryAt: latest && (status === 'pending' || status === 'processing') ? latest.next_try_at || null : null,
    // O último erro pode trazer detalhes da planilha: só o administrador recebe.
    lastError: includeError && latest ? latest.last_error || '' : '',
    sentAt: lastSent ? lastSent.sent_at || null : null,
    summary: publicSummary(lastSent && lastSent.summary),
    canResend: status === 'dead'
  };
}

// Aba Despesas: uma linha por despesa (a mesma lista de Financeiro > Despesas), com a situação na planilha.
// A situação compara o conteúdo atual com o que o último envio concluído mandou (id → hash, guardado no item),
// sem consultar a planilha: igual = 'synced'; diferente ou nova = 'pending' (ou 'error' se o envio atual falhou).
const EXPENSE_STATUSES = ['synced', 'pending', 'error'];

function parseExpenseFilters(query = {}) {
  const status = typeof query.status === 'string' ? query.status.trim() : '';
  if (status && !EXPENSE_STATUSES.includes(status)) throw new PublicError(400, 'Situação inválida.');
  const search = (typeof query.q === 'string' ? query.q : '').trim().slice(0, SEARCH_MAX).toLocaleLowerCase('pt-BR');
  return { status, search, ...readDates(query) };
}

async function sentHashes(client) {
  const { data, error } = await client.from('sheet_outbox').select('summary')
    .eq('entity', 'expenses').eq('status', 'sent').order('id', { ascending: false }).limit(1);
  if (error) throw error;
  const hashes = data && data[0] && data[0].summary && data[0].summary.hashes;
  return hashes && typeof hashes === 'object' ? hashes : null;
}

async function listExpenseQueue(client, query) {
  const filters = parseExpenseFilters(query);
  const current = await expensesStatus(client);
  const empty = { items: [], hasMore: false, pageSize: PAGE_SIZE, expenses: current };
  if (!current.available) return { ...empty, ...(await totals(client)) };
  const [expenses, hashes] = await Promise.all([loadExpenses(client), sentHashes(client)]);
  const rows = new Map(snapshotRows(expenses).map(row => [row.id, row.hash]));
  const statusOf = id => {
    // Envio concluído antes de os hashes passarem a ser guardados: vale como enviado.
    if (hashes ? hashes[id] === rows.get(id) : current.status === 'sent') return 'synced';
    return current.status === 'dead' ? 'error' : 'pending';
  };
  const matches = expenses
    .filter(expense => rows.has(expense.id))
    .map(expense => ({
      id: expense.id,
      date: expense.date,
      description: String(expense.description || ''),
      category: expense.category || '',
      payment: expense.payment || '',
      amount: Number(expense.amount) || 0,
      payee: expense.payee || '',
      origin: SOURCE_NAMES[expense.source] || 'Lançamento',
      status: statusOf(expense.id)
    }))
    .filter(item => (!filters.status || item.status === filters.status)
      && (!filters.from || item.date >= filters.from)
      && (!filters.to || item.date <= filters.to)
      && (!filters.search || `${item.description} ${item.category} ${item.payee}`.toLocaleLowerCase('pt-BR').includes(filters.search)))
    // Mais novas primeiro, como as vendas.
    .reverse();
  return {
    ...empty,
    items: matches.slice(filters.offset, filters.offset + PAGE_SIZE),
    hasMore: matches.length > filters.offset + PAGE_SIZE,
    ...(await totals(client))
  };
}

// Lista paginada das vendas, de todas as datas, com a situação do backup e as ações da linha.
async function listQueue(client, query) {
  const filters = parseSaleFilters(query);
  let request = client.from('sales').select(SALE_COLUMNS)
    .order('sale_date', { ascending: false })
    .order('created_at', { ascending: false })
    // Vendas gravadas na mesma transação (importação) têm o mesmo created_at: o id desempata e a paginação não repete nem pula linha.
    .order('id', { ascending: false })
    .range(filters.offset, filters.offset + PAGE_SIZE);
  if (filters.status) request = request.eq('sheet_status', filters.status);
  if (filters.from) request = request.gte('sale_date', filters.from);
  if (filters.to) request = request.lte('sale_date', filters.to);
  if (filters.search) request = request.or(`address.ilike.%${filters.search}%,seller_name.ilike.%${filters.search}%`);
  const [{ data, error }, directory] = await Promise.all([request, employeeDirectory(client)]);
  if (error) throw error;
  const rows = data || [];
  const page = rows.slice(0, PAGE_SIZE);
  // O nome mostrado é o atual da pessoa (o gravado na venda fica só para quem não tem mais cadastro).
  const names = new Map(directory.map(employee => [employee.id, employee.name]));
  const info = await queueInfo(client, page.filter(sale => sale.sheet_status !== 'synced' && sale.sheet_status !== 'skipped').map(sale => sale.id));
  return {
    items: page.map(sale => {
      const item = info.get(sale.id);
      const view = publicSale(sale);
      return {
        ...view,
        sellerName: names.get(sale.employee_id) || sale.seller_name,
        queue: item ? { status: item.status, attempts: item.attempts || 0, nextTryAt: item.next_try_at || null, lastError: item.last_error || '' } : null,
        // Venda importada de planilha não é corrigida nem excluída pelo painel (o servidor recusa); reenviar vale para todas.
        canEdit: view.source !== 'import'
      };
    }),
    ...(filters.offset === 0 ? await removalsView(client) : { removals: [], removalsTotal: 0 }),
    hasMore: rows.length > PAGE_SIZE,
    pageSize: PAGE_SIZE,
    ...(await totals(client))
  };
}

async function listLog(client, query) {
  const filters = parseLogFilters(query);
  let request = client.from('sheet_sync_log').select('*').order('id', { ascending: false }).range(filters.offset, filters.offset + PAGE_SIZE);
  if (filters.from) request = request.gte('created_at', dayStart(filters.from));
  if (filters.to) request = request.lte('created_at', dayEnd(filters.to));
  const { data, error } = await request;
  if (error) throw error;
  const rows = data || [];
  const page = rows.slice(0, PAGE_SIZE);
  const labels = await saleLabels(client, page.map(row => row.sale_id));
  return {
    items: page.map(row => ({
      id: row.id,
      createdAt: row.created_at,
      kind: row.kind,
      saleId: row.sale_id || null,
      label: row.sale_id ? (labels.get(row.sale_id) || 'Venda que não existe mais') : '',
      detail: row.detail && typeof row.detail === 'object' ? row.detail : {}
    })),
    hasMore: rows.length > PAGE_SIZE,
    pageSize: PAGE_SIZE
  };
}

// Reenvia um item que falhou (status 'dead'): cria um item novo e deixa o antigo como 'superseded'.
// Nunca escreve na planilha; o worker envia na próxima rodada.
async function resendItem(client, body, user) {
  const id = Number(body && body.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new PublicError(400, 'Item inválido.');
  const { data: item, error } = await client.from('sheet_outbox').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!item) throw new PublicError(404, 'Item não encontrado. Atualize a lista.');
  if (item.status !== 'dead') throw new PublicError(400, 'Só dá para reenviar um item que falhou.');
  const entity = item.entity || 'sale';

  // Itens do mesmo alvo (a venda, ou as despesas) que estão na fila esperando ou sendo enviados.
  const openItems = async below => {
    let query = client.from('sheet_outbox').select('id').in('status', ['pending', 'processing']);
    query = entity === 'expenses' ? query.eq('entity', 'expenses') : query.eq('sale_id', item.sale_id);
    if (below) query = query.lt('id', below);
    const { data, error: openError } = await query.limit(1);
    if (openError) throw openError;
    return data || [];
  };
  // Não cria outro se o mesmo item já está na fila esperando ou sendo enviado.
  if ((await openItems()).length) throw new PublicError(409, 'Já existe um envio na fila para este item. Aguarde o resultado.');

  let label = 'Despesas';
  if (entity === 'sale') {
    const { data: sale, error: saleError } = await client.from('sales').select('id, address, sale_date').eq('id', item.sale_id).maybeSingle();
    if (saleError) throw saleError;
    // Venda excluída depois da falha: não há o que enviar. O item sai da lista de falhas (senão o aviso nunca some).
    if (item.op === 'upsert' && !sale) {
      const { error: discardError } = await client.from('sheet_outbox').update({ status: 'superseded', updated_at: new Date().toISOString() }).eq('id', item.id);
      if (discardError) throw discardError;
      await recordAudit(client, user, { area: 'finance', entityType: 'sheet_queue', entityId: String(item.id), label: 'Venda excluída', action: 'update', field: 'resend', before: 'falhou', after: 'descartado', meta: { entity, op: item.op } });
      return { status: 200, body: { resent: false, discarded: true } };
    }
    label = sale ? `${String(sale.address || '').trim() || 'Sem endereço'} · ${dayLabel(sale.sale_date)}` : 'Venda excluída';
  }

  const row = entity === 'expenses'
    ? { entity: 'expenses', op: 'upsert' }
    : { sale_id: item.sale_id, op: item.op, payload: item.op === 'delete' ? (item.payload || {}) : {} };
  const { data: created, error: insertError } = await client.from('sheet_outbox').insert(row).select('id').single();
  if (insertError) throw insertError;

  // Dois cliques ao mesmo tempo passam pela conferência acima: vale o item mais antigo, o mais novo desiste.
  const withdraw = async () => {
    const { error: withdrawError } = await client.from('sheet_outbox').update({ status: 'superseded', updated_at: new Date().toISOString() }).eq('id', created.id).eq('status', 'pending');
    if (withdrawError) console.error('Sheet queue withdraw failed:', withdrawError.code, withdrawError.message);
  };
  if ((await openItems(created.id)).length) {
    await withdraw();
    throw new PublicError(409, 'Já existe um envio na fila para este item. Aguarde o resultado.');
  }
  const { error: supersedeError } = await client.from('sheet_outbox').update({ status: 'superseded', updated_at: new Date().toISOString() }).eq('id', item.id);
  if (supersedeError) {
    await withdraw();
    throw supersedeError;
  }
  if (entity === 'sale' && item.op === 'upsert') {
    const { error: saleStatusError } = await client.from('sales').update({ sheet_status: 'pending', sheet_error: null }).eq('id', item.sale_id).neq('sheet_status', 'skipped');
    if (saleStatusError) throw saleStatusError;
  }

  await recordAudit(client, user, {
    area: 'finance',
    entityType: 'sheet_queue',
    entityId: String(item.id),
    label,
    action: 'update',
    field: 'resend',
    before: 'falhou',
    after: 'reenviado',
    meta: { entity, op: item.op, newItemId: created.id }
  });
  return { status: 200, body: { resent: true, newItemId: created.id } };
}

module.exports = { PAGE_SIZE, parseSaleFilters, parseLogFilters, parseExpenseFilters, listQueue, listExpenseQueue, listLog, resendItem, expensesStatus };
