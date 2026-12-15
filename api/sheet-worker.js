// Worker do backup na planilha. O pg_cron do Supabase chama esta rota (via pg_net) a cada minuto:
//   POST /api/sheet-worker                 esvazia a fila public.sheet_outbox
//   POST /api/sheet-worker?task=daily      limpa a fila antiga e reconcilia a planilha com o banco
// A rota fica aberta na internet, então só responde com o segredo SHEET_WORKER_SECRET (cabeçalho
// x-worker-secret). Veja "Backup na planilha" no SETUP.md.
const crypto = require('crypto');
const {
  SALE_COLUMNS,
  PublicError,
  sendError,
  baseHeaders,
  createAdminClient,
  sheetConfigured,
  callSheet,
  handleFailure
} = require('./_lib/sales');
const { runOutbox, chunk } = require('./_lib/sheet-outbox');
const { reconcile } = require('./_lib/sheet-reconcile');

function secretMatches(given) {
  const expected = String(process.env.SHEET_WORKER_SECRET || '').trim();
  if (expected.length < 24 || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given.trim()).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function supabaseStore(client) {
  const check = ({ error }) => {
    if (error) throw error;
  };
  const nowIso = () => new Date().toISOString();
  return {
    async claim(limit, leaseSeconds) {
      const { data, error } = await client.rpc('claim_sheet_outbox', { p_limit: limit, p_lease_seconds: leaseSeconds });
      if (error) throw error;
      return data || [];
    },
    async loadSales(ids) {
      const rows = [];
      for (const part of chunk([...new Set(ids)], 100)) {
        const { data, error } = await client.from('sales').select(SALE_COLUMNS).in('id', part);
        if (error) throw error;
        rows.push(...data);
      }
      return rows;
    },
    async markSent(items, tabBySale) {
      if (!items.length) return;
      check(await client.from('sheet_outbox')
        .update({ status: 'sent', sent_at: nowIso(), locked_until: null, last_error: null, updated_at: nowIso() })
        .in('id', items.map(item => item.id)));
      // Venda gravada: registra a aba. Vendas da mesma aba entram numa atualização só. Venda editada
      // enquanto este envio corria (item novo ainda na fila) não é marcada como sincronizada.
      const stale = new Set();
      for (const part of chunk(items.map(item => item.sale_id), 100)) {
        const { data, error } = await client.from('sheet_outbox').select('sale_id').in('sale_id', part).in('status', ['pending', 'processing']);
        if (error) throw error;
        data.forEach(row => stale.add(row.sale_id));
      }
      const byTab = new Map();
      items.forEach(item => {
        if (!tabBySale.has(item.sale_id) || stale.has(item.sale_id)) return;
        const tab = tabBySale.get(item.sale_id);
        if (!byTab.has(tab)) byTab.set(tab, []);
        byTab.get(tab).push(item.sale_id);
      });
      for (const [tab, ids] of byTab) {
        check(await client.from('sales').update({ sheet_status: 'synced', sheet_error: null, sheet_tab: tab }).in('id', ids).neq('sheet_status', 'skipped'));
      }
    },
    async markFailed(item, update) {
      check(await client.from('sheet_outbox').update({ ...update, updated_at: nowIso() }).eq('id', item.id));
      if (item.op === 'upsert') {
        check(await client.from('sales').update({ sheet_status: 'error', sheet_error: update.last_error }).eq('id', item.sale_id).neq('sheet_status', 'skipped'));
      }
    },
    async release(items) {
      if (!items.length) return;
      check(await client.from('sheet_outbox')
        .update({ status: 'pending', locked_until: null, updated_at: nowIso() })
        .in('id', items.map(item => item.id)));
    }
  };
}

module.exports = async function handler(request, response) {
  baseHeaders(response);
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    sendError(response, 405, 'Método não permitido.');
    return;
  }
  try {
    if (!secretMatches(request.headers['x-worker-secret'])) throw new PublicError(401, 'Não autorizado.');
    if (!sheetConfigured()) throw new PublicError(503, 'Planilha ainda não conectada.');
    const client = createAdminClient();
    const task = request.query && typeof request.query.task === 'string' ? request.query.task : 'outbox';
    // Orçamento: 25 s para começar grupos + até 25 s por chamada ao Apps Script = no máximo ~50 s (limite da função: 60 s).
    const sheet = { call: (action, payload) => callSheet(action, payload, { timeoutMs: 25000 }) };

    if (task === 'daily') {
      const { data: purged, error } = await client.rpc('purge_sheet_outbox', { p_days: 30 });
      if (error) throw error;
      const report = await reconcile({ client, sheet });
      response.status(200).json({ ok: true, task, purged, ...report });
      return;
    }
    if (task !== 'outbox') throw new PublicError(400, 'Tarefa inválida.');
    const result = await runOutbox({ store: supabaseStore(client), sheet, budgetMs: 25000 });
    response.status(200).json({ ok: true, task, ...result });
  } catch (error) {
    handleFailure(response, error, 'Sheet worker failed:');
  }
};

module.exports.supabaseStore = supabaseStore;
