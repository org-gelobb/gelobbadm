// Tela "Fila da planilha" (só administrador): lê a fila do backup (public.sheet_outbox) e as correções da
// conferência diária (public.sheet_sync_log) e reenvia itens que falharam. Só leitura: a planilha nunca é
// alterada por aqui, o reenvio apenas cria um novo item na fila e o worker faz o resto.
// As tabelas ficam fechadas ao navegador (o último erro pode trazer detalhes da senha da planilha),
// por isso a leitura passa pelo servidor, com a chave service-role, depois de conferir o administrador.
const { PublicError } = require('./sales');
const { recordAudit } = require('./audit');
const { chunk } = require('./sheet-outbox');

const PAGE_SIZE = 50;
const STATUSES = ['pending', 'processing', 'sent', 'dead', 'superseded'];
const ENTITIES = ['sale', 'expenses'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// America/Sao_Paulo não tem horário de verão desde 2019: o dia vai de 00:00 a 23:59 em UTC-3.
const dayStart = date => `${date}T00:00:00-03:00`;
const dayEnd = date => `${date}T23:59:59.999-03:00`;

function parseFilters(query = {}) {
  const text = key => (typeof query[key] === 'string' ? query[key].trim() : '');
  const status = text('status');
  const type = text('type');
  const from = text('from');
  const to = text('to');
  if (status && !STATUSES.includes(status)) throw new PublicError(400, 'Situação inválida.');
  if (type && !ENTITIES.includes(type)) throw new PublicError(400, 'Tipo inválido.');
  if ((from && !DATE_PATTERN.test(from)) || (to && !DATE_PATTERN.test(to))) throw new PublicError(400, 'Data inválida.');
  if (from && to && from > to) throw new PublicError(400, 'A data inicial é depois da data final.');
  const offset = Math.max(0, Math.min(Number.parseInt(query.offset, 10) || 0, 100000));
  return { status, type, from, to, offset };
}

// A coluna entity (vendas x despesas) chega com a issue #66. Até lá toda linha da fila é uma venda.
async function hasEntityColumn(client) {
  const { error } = await client.from('sheet_outbox').select('entity').limit(1);
  if (!error) return true;
  if (error.code === '42703' || /entity/i.test(error.message || '')) return false;
  throw error;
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

function itemLabel(row, entity, labels) {
  if (entity === 'expenses') return 'Despesas';
  if (labels.has(row.sale_id)) return labels.get(row.sale_id);
  return row.op === 'delete' ? 'Venda excluída' : 'Venda que não existe mais';
}

function publicItem(row, withEntity, labels) {
  const entity = withEntity && row.entity ? row.entity : 'sale';
  return {
    id: row.id,
    entity,
    op: row.op,
    status: row.status,
    attempts: row.attempts || 0,
    nextTryAt: row.next_try_at || null,
    lastError: row.last_error || '',
    createdAt: row.created_at,
    sentAt: row.sent_at || null,
    saleId: row.sale_id || null,
    label: itemLabel(row, entity, labels),
    summary: row.summary || null,
    canResend: row.status === 'dead'
  };
}

function applyDates(request, filters) {
  let next = request;
  if (filters.from) next = next.gte('created_at', dayStart(filters.from));
  if (filters.to) next = next.lte('created_at', dayEnd(filters.to));
  return next;
}

async function countStatus(client, status) {
  const { count, error } = await client.from('sheet_outbox').select('id', { count: 'exact', head: true }).eq('status', status);
  if (error) throw error;
  return count || 0;
}

async function listQueue(client, query) {
  const filters = parseFilters(query);
  const withEntity = await hasEntityColumn(client);
  const empty = { items: [], hasMore: false, hasEntity: withEntity, pending: 0, dead: 0, pageSize: PAGE_SIZE };
  // Sem a coluna entity ainda não há fila de despesas.
  if (filters.type === 'expenses' && !withEntity) return { ...empty, ...(await totals(client)) };

  let request = client.from('sheet_outbox').select('*').order('id', { ascending: false }).range(filters.offset, filters.offset + PAGE_SIZE);
  if (filters.status) request = request.eq('status', filters.status);
  if (filters.type && withEntity) request = request.eq('entity', filters.type);
  request = applyDates(request, filters);
  const { data, error } = await request;
  if (error) throw error;
  const rows = data || [];
  const page = rows.slice(0, PAGE_SIZE);
  const labels = await saleLabels(client, page.map(row => row.sale_id));
  return {
    items: page.map(row => publicItem(row, withEntity, labels)),
    hasMore: rows.length > PAGE_SIZE,
    hasEntity: withEntity,
    pageSize: PAGE_SIZE,
    ...(await totals(client))
  };
}

async function totals(client) {
  const [pending, processing, dead] = await Promise.all(['pending', 'processing', 'dead'].map(status => countStatus(client, status)));
  return { pending: pending + processing, dead };
}

async function listLog(client, query) {
  const filters = parseFilters(query);
  let request = client.from('sheet_sync_log').select('*').order('id', { ascending: false }).range(filters.offset, filters.offset + PAGE_SIZE);
  request = applyDates(request, filters);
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

module.exports = { PAGE_SIZE, parseFilters, hasEntityColumn, listQueue, listLog, resendItem };
