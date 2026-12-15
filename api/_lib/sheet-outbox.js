// Esvazia a fila public.sheet_outbox: grava na planilha Google (backup) cada venda criada, alterada
// ou excluída. A lógica fica aqui, separada do banco e da planilha (store e sheet são passados),
// para poder ser testada sem rede. O servidor real está em api/sheet-worker.js.
const { sheetRow, sheetFields } = require('./sales');

const MAX_ATTEMPTS = 5;
// Espera depois de cada falha: 1 min, 5 min, 30 min, 2 h. Na 5ª falha o item vira 'dead'.
const BACKOFF_MINUTES = [1, 5, 30, 120];
const BATCH_SIZE = 100;
const CLAIM_LIMIT = 100;
const LEASE_SECONDS = 120;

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

function sheetSale(sale) {
  return { id: sale.id, date: sale.sale_date, hintTab: sale.sheet_tab || '', row: sheetRow(sale), fields: sheetFields(sale) };
}

// O Apps Script antigo (sem upsertMany/deleteMany) responde "Ação desconhecida": cai para um item por vez.
function unknownAction(error) {
  return /a[cç][aã]o desconhecida/i.test(String((error && error.message) || error || ''));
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
  if (gone.length) await store.markSent(gone, new Map());

  const outcome = async (item, result) => {
    if (result && result.ok) {
      await store.markSent([item], new Map([[item.sale_id, result.tab || null]]));
      stats.sent += 1;
      return;
    }
    const update = failureUpdate(item, result && result.error, now());
    await store.markFailed(item, update);
    if (update.status === 'dead') stats.dead += 1;
    else stats.failed += 1;
  };

  for (const group of chunk(present, BATCH_SIZE)) {
    if (now().getTime() > deadline) {
      await store.release(group);
      continue;
    }
    let results = null;
    try {
      const response = await sheet.call('upsertMany', { sales: group.map(item => sheetSale(byId.get(item.sale_id))) });
      results = new Map((response.results || []).map(entry => [entry.id, entry]));
    } catch (error) {
      if (!unknownAction(error)) {
        for (const item of group) await outcome(item, { ok: false, error: error.message });
        continue;
      }
    }
    if (results) {
      for (const item of group) await outcome(item, results.get(item.sale_id) || { ok: false, error: 'A planilha não respondeu sobre esta venda.' });
      continue;
    }
    // Apps Script antigo: um upsert por venda.
    for (const item of group) {
      if (now().getTime() > deadline) {
        await store.release([item]);
        continue;
      }
      try {
        const response = await sheet.call('upsert', { sale: sheetSale(byId.get(item.sale_id)) });
        await outcome(item, { ok: true, tab: response.tab });
      } catch (error) {
        await outcome(item, { ok: false, error: error.message });
      }
    }
  }
  return stats;
}

async function sendDeletes({ store, sheet, items, now, deadline }) {
  const stats = { sent: 0, failed: 0, dead: 0 };
  const outcome = async (item, result) => {
    if (result && result.ok) {
      await store.markSent([item], new Map());
      stats.sent += 1;
      return;
    }
    const update = failureUpdate(item, result && result.error, now());
    await store.markFailed(item, update);
    if (update.status === 'dead') stats.dead += 1;
    else stats.failed += 1;
  };
  const request = item => ({ id: item.payload && item.payload.id ? item.payload.id : item.sale_id, hintTab: (item.payload && item.payload.hintTab) || '' });

  for (const group of chunk(items, BATCH_SIZE)) {
    if (now().getTime() > deadline) {
      await store.release(group);
      continue;
    }
    let results = null;
    try {
      const response = await sheet.call('deleteMany', { items: group.map(request) });
      results = new Map((response.results || []).map(entry => [entry.id, entry]));
    } catch (error) {
      if (!unknownAction(error)) {
        for (const item of group) await outcome(item, { ok: false, error: error.message });
        continue;
      }
    }
    if (results) {
      for (const item of group) await outcome(item, results.get(request(item).id) || { ok: false, error: 'A planilha não respondeu sobre esta exclusão.' });
      continue;
    }
    for (const item of group) {
      if (now().getTime() > deadline) {
        await store.release([item]);
        continue;
      }
      try {
        const { id, hintTab } = request(item);
        await sheet.call('delete', { id, hintTab });
        await outcome(item, { ok: true });
      } catch (error) {
        await outcome(item, { ok: false, error: error.message });
      }
    }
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
    const deletes = items.filter(item => item.op === 'delete');
    const upserts = items.filter(item => item.op === 'upsert');
    for (const stats of [
      await sendDeletes({ store, sheet, items: deletes, now, deadline }),
      await sendUpserts({ store, sheet, items: upserts, now, deadline })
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

module.exports = { MAX_ATTEMPTS, BACKOFF_MINUTES, BATCH_SIZE, backoffMinutes, failureUpdate, unknownAction, runOutbox, sheetSale, chunk };
