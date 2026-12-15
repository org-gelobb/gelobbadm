// Esvazia a fila public.sheet_outbox: grava na planilha Google (backup) cada venda criada, alterada
// ou excluída, e mantém a aba Despesas igual às despesas do Financeiro. A lógica fica aqui, separada do banco e da planilha (store e sheet são passados),
// para poder ser testada sem rede. O servidor real está em api/sheet-worker.js.
const { sheetRows } = require('./sales');

const MAX_ATTEMPTS = 5;
// Espera depois de cada falha: 1 min, 5 min, 30 min, 2 h. Na 5ª falha o item vira 'dead'.
const BACKOFF_MINUTES = [1, 5, 30, 120];
const BATCH_SIZE = 100;
const CLAIM_LIMIT = 100;
const LEASE_SECONDS = 120;
// Despesas: linhas por chamada ao Apps Script e, como nas vendas, a trava contra apagar uma planilha errada.
const EXPENSES_BATCH = 300;
const MAX_ORPHAN_SHARE = 0.5;
const MIN_ROWS_FOR_SHARE_GUARD = 20;

function backoffMinutes(attempts) {
  return BACKOFF_MINUTES[Math.min(Math.max(attempts, 1), BACKOFF_MINUTES.length) - 1];
}

// Resultado de uma falha: continua pendente com nova hora, ou vira 'dead' depois da última tentativa.
function failureUpdate(item, message, now = new Date()) {
  const attempts = (item.attempts || 0) + 1;
  const error = String(message || 'Erro desconhecido na planilha.').slice(0, 300);
  if (attempts >= MAX_ATTEMPTS) return { status: 'dead', attempts, last_error: error, locked_until: null };
  return {
    status: 'pending',
    attempts,
    last_error: error,
    locked_until: null,
    next_try_at: new Date(now.getTime() + backoffMinutes(attempts) * 60000).toISOString()
  };
}

function chunk(list, size) {
  const result = [];
  for (let index = 0; index < list.length; index += size) result.push(list.slice(index, index + size));
  return result;
}

// Linhas da venda para a aba "Vendas": uma por item, com os dados da venda repetidos (ver sheetRows).
function sheetSale(sale) {
  return { id: sale.id, date: sale.sale_date, rows: sheetRows(sale) };
}

// Resultado por venda de uma chamada em lote: { ok } ou { ok: false, error }.
async function callMany(sheet, action, payload) {
  const response = await sheet.call(action, payload);
  return new Map((response.results || []).map(entry => [entry.id, entry]));
}

function makeOutcome({ store, stats, now, syncSale }) {
  return async (item, result) => {
    if (result && result.ok) {
      await store.markSent([item], syncSale);
      stats.sent += 1;
      return;
    }
    const update = failureUpdate(item, result && result.error, now());
    await store.markFailed(item, update);
    if (update.status === 'dead') stats.dead += 1;
    else stats.failed += 1;
  };
}

async function sendUpserts({ store, sheet, items, now, deadline }) {
  const stats = { sent: 0, failed: 0, dead: 0 };
  if (!items.length) return stats;
  const sales = await store.loadSales(items.map(item => item.sale_id));
  const byId = new Map(sales.map(sale => [sale.id, sale]));
  const present = [];
  const gone = [];
  items.forEach(item => (byId.has(item.sale_id) ? present : gone).push(item));
  // A venda foi excluída depois: o item de exclusão cuida da planilha.
  if (gone.length) await store.markSent(gone, false);

  const outcome = makeOutcome({ store, stats, now, syncSale: true });
  for (const group of chunk(present, BATCH_SIZE)) {
    if (now().getTime() > deadline) {
      await store.release(group);
      continue;
    }
    let results;
    try {
      results = await callMany(sheet, 'upsertMany', { sales: group.map(item => sheetSale(byId.get(item.sale_id))) });
    } catch (error) {
      for (const item of group) await outcome(item, { ok: false, error: error.message });
      continue;
    }
    for (const item of group) await outcome(item, results.get(item.sale_id) || { ok: false, error: 'A planilha não respondeu sobre esta venda.' });
  }
  return stats;
}

async function sendDeletes({ store, sheet, items, now, deadline }) {
  const stats = { sent: 0, failed: 0, dead: 0 };
  const outcome = makeOutcome({ store, stats, now, syncSale: false });
  const requestId = item => (item.payload && item.payload.id ? item.payload.id : item.sale_id);

  for (const group of chunk(items, BATCH_SIZE)) {
    if (now().getTime() > deadline) {
      await store.release(group);
      continue;
    }
    let results;
    try {
      results = await callMany(sheet, 'deleteMany', { items: group.map(item => ({ id: requestId(item) })) });
    } catch (error) {
      for (const item of group) await outcome(item, { ok: false, error: error.message });
      continue;
    }
    for (const item of group) await outcome(item, results.get(requestId(item)) || { ok: false, error: 'A planilha não respondeu sobre esta exclusão.' });
  }
  return stats;
}

// Despesas: o item da fila não diz o que mudou. O servidor monta o retrato de todas as despesas (store.loadExpenses),
// lê da aba o que já está lá (id + hash) e envia só a diferença: linha nova, linha que mudou e linha que sobrou.
// Repetir é seguro: o envio é idempotente. Devolve { summary, aborted, partial }; partial = acabou o tempo no meio e
// o resto fica para a próxima rodada.
async function syncExpenses({ sheet, rows, now, deadline }) {
  const listing = await sheet.call('listExpenses', {});
  const inSheet = new Map((Array.isArray(listing.rows) ? listing.rows : []).map(row => [String(row.id), row]));
  const wanted = new Set(rows.map(row => row.id));

  const missing = rows.filter(row => !inSheet.has(row.id));
  const changed = rows.filter(row => inSheet.has(row.id) && (inSheet.get(row.id).hash !== row.hash || inSheet.get(row.id).duplicate));
  let orphans = [...inSheet.keys()].filter(id => !wanted.has(id));
  // Trava: se quase tudo na planilha é "desconhecido", provavelmente é a planilha errada. Nada é apagado.
  const aborted = inSheet.size >= MIN_ROWS_FOR_SHARE_GUARD && orphans.length / inSheet.size > MAX_ORPHAN_SHARE;
  const skipped = aborted ? orphans.length : 0;
  if (aborted) orphans = [];

  const summary = { added: missing.length, updated: changed.length, removed: orphans.length, total: rows.length };
  const check = (response, what) => {
    const failed = (response.results || []).find(entry => !entry.ok);
    if (failed) throw new Error(`${what}: ${failed.error || 'erro na planilha'}`);
  };
  const entry = row => ({ id: row.id, date: row.date, row: row.row, hash: row.hash });

  for (const group of chunk([...missing, ...changed], EXPENSES_BATCH)) {
    if (now().getTime() > deadline) return { summary, aborted, partial: true };
    check(await sheet.call('upsertExpenses', { entries: group.map(entry) }), 'Despesas');
  }
  for (const group of chunk(orphans, EXPENSES_BATCH)) {
    if (now().getTime() > deadline) return { summary, aborted, partial: true };
    check(await sheet.call('deleteExpenses', { ids: group }), 'Despesas');
  }
  return { summary, aborted, skipped, rows: inSheet.size, partial: false };
}

async function sendExpenses({ store, sheet, items, now, deadline }) {
  const stats = { sent: 0, failed: 0, dead: 0 };
  if (!items.length) return stats;
  // Cada item vale o retrato inteiro: só o mais novo é enviado; os mais velhos já estão cobertos.
  const ordered = [...items].sort((a, b) => b.id - a.id);
  const [latest, ...older] = ordered;
  if (older.length) await store.supersede(older);
  if (now().getTime() > deadline) {
    await store.release([latest]);
    return stats;
  }
  try {
    const rows = await store.loadExpenses();
    const result = await syncExpenses({ sheet, rows, now, deadline });
    if (result.partial) {
      await store.release([latest]);
      return stats;
    }
    // A trava de segurança (planilha com linhas demais desconhecidas) fica no resumo: o bloco da fila mostra.
    // O que foi mandado (id → hash) fica no item: é com isso que a tela da fila diz a situação de cada despesa.
    const hashes = Object.fromEntries(rows.map(row => [row.id, row.hash]));
    await store.markSent([latest], false, { ...result.summary, ...(result.aborted ? { skipped: result.skipped } : {}) }, hashes);
    stats.sent += 1;
    // A conferência diária registra o que precisou corrigir (a planilha deveria já estar igual).
    if (latest.payload && latest.payload.reason === 'daily') {
      const logs = [];
      if (result.summary.added) logs.push({ kind: 'despesas_ausente', detail: { count: result.summary.added } });
      if (result.summary.updated) logs.push({ kind: 'despesas_diferente', detail: { count: result.summary.updated } });
      if (result.summary.removed) logs.push({ kind: 'despesas_sobrando', detail: { count: result.summary.removed } });
      if (result.aborted) logs.push({ kind: 'despesas_abortado', detail: { orphans: result.skipped, rows: result.rows } });
      // O envio já deu certo: um erro ao gravar o registro da conferência nunca o transforma em falha.
      if (logs.length) {
        try {
          await store.logSync(logs);
        } catch (logError) {
          console.error('Sheet sync log failed:', logError && logError.message);
        }
      }
    }
  } catch (error) {
    const update = failureUpdate(latest, error.message, now());
    await store.markFailed(latest, update);
    if (update.status === 'dead') stats.dead += 1;
    else stats.failed += 1;
  }
  return stats;
}

// Uma execução do worker: pega lotes da fila até acabar ou até estourar o tempo.
async function runOutbox({ store, sheet, now = () => new Date(), budgetMs = 40000 }) {
  const deadline = now().getTime() + budgetMs;
  const total = { claimed: 0, sent: 0, failed: 0, dead: 0 };
  while (now().getTime() < deadline) {
    const items = await store.claim(CLAIM_LIMIT, LEASE_SECONDS);
    if (!items.length) break;
    total.claimed += items.length;
    // Exclusões primeiro: uma exclusão e um upsert da mesma venda nunca chegam juntos (só o mais novo vale).
    const sales = items.filter(item => (item.entity || 'sale') === 'sale');
    const deletes = sales.filter(item => item.op === 'delete');
    const upserts = sales.filter(item => item.op === 'upsert');
    for (const stats of [
      await sendDeletes({ store, sheet, items: deletes, now, deadline }),
      await sendUpserts({ store, sheet, items: upserts, now, deadline }),
      await sendExpenses({ store, sheet, items: items.filter(item => item.entity === 'expenses'), now, deadline })
    ]) {
      total.sent += stats.sent;
      total.failed += stats.failed;
      total.dead += stats.dead;
    }
    // Se tudo que foi pego falhou, não adianta insistir agora.
    if (total.failed + total.dead >= total.claimed) break;
  }
  return total;
}

module.exports = { MAX_ATTEMPTS, BACKOFF_MINUTES, BATCH_SIZE, EXPENSES_BATCH, backoffMinutes, failureUpdate, runOutbox, syncExpenses, sheetSale, chunk };
