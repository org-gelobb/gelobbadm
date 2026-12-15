// Reconciliação diária: compara as vendas do banco com as linhas que têm código na planilha de backup
// e corrige o que estiver diferente. A planilha é só uma cópia do banco e nunca é editada à mão, então
// quem sobrescreve é sempre o banco: linha ausente ou diferente é reenviada, linha com código que o
// banco não conhece é removida. Código repetido na planilha também é só reenviado: o upsertMany do
// Apps Script mantém uma linha e apaga as cópias. Linha SEM código (histórico anterior ao app) nunca é tocada.
const { chunk } = require('./sheet-outbox');

// Linhas removidas de uma vez no máximo, como trava de segurança (planilha errada, banco vazio…).
const MAX_ORPHAN_SHARE = 0.5;
const MIN_ROWS_FOR_SHARE_GUARD = 20;
const LOG_LIMIT = 200;

const key = value => String(value ?? '').normalize('NFC').trim().toLocaleUpperCase('pt-BR');
const count = value => (Number.isFinite(Number(value)) ? Number(value) : 0);

// Os campos que a planilha devolve (address, iceQty, waterQty, seller) contra a venda do banco.
function sameSale(sale, row) {
  return key(sale.address) === key(row.address) &&
    count(sale.ice_qty) === count(row.iceQty) &&
    count(sale.water_qty) === count(row.waterQty) &&
    key(sale.seller_name) === key(row.seller);
}

// dbSales: vendas que deveriam estar na planilha. sheetRows: linhas da planilha com código.
function diffSheet(dbSales, sheetRows) {
  const inSheet = new Map();
  const duplicated = [];
  sheetRows.forEach(row => {
    if (inSheet.has(row.id)) duplicated.push(row);
    else inSheet.set(row.id, row);
  });
  const dbById = new Map(dbSales.map(sale => [sale.id, sale]));
  const missing = [];
  const divergent = [];
  dbSales.forEach(sale => {
    const row = inSheet.get(sale.id);
    if (!row) missing.push(sale.id);
    else if (!sameSale(sale, row)) divergent.push(sale.id);
  });
  const orphans = sheetRows.filter(row => !dbById.has(row.id));
  return { missing, divergent, orphans, duplicated };
}

async function loadDbSales(client) {
  const sales = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client
      .from('sales')
      .select('id, address, ice_qty, water_qty, seller_name')
      .neq('sheet_status', 'skipped')
      .order('id')
      .range(from, from + 999);
    if (error) throw error;
    sales.push(...data);
    if (data.length < 1000) break;
  }
  return sales;
}

async function pendingSaleIds(client) {
  const ids = new Set();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client
      .from('sheet_outbox')
      .select('sale_id')
      .in('status', ['pending', 'processing'])
      .order('id')
      .range(from, from + 999);
    if (error) throw error;
    data.forEach(row => ids.add(row.sale_id));
    if (data.length < 1000) break;
  }
  return ids;
}

async function reconcile({ client, sheet }) {
  let listing;
  try {
    listing = await sheet.call('listIds');
  } catch (error) {
    // Apps Script ainda sem a ação nova: nada a conferir (não é erro do banco).
    if (/a[cç][aã]o desconhecida/i.test(String(error.message))) return { reconcile: 'skipped', reason: 'Atualize o Apps Script (falta a ação listIds).' };
    throw error;
  }
  const [dbSales, pending] = await Promise.all([loadDbSales(client), pendingSaleIds(client)]);
  const sheetRows = Array.isArray(listing.rows) ? listing.rows : [];
  const { missing, divergent, orphans, duplicated } = diffSheet(dbSales, sheetRows);

  const logs = [];
  const log = (kind, saleId, detail = {}) => {
    if (logs.filter(entry => entry.kind === kind).length < LOG_LIMIT) logs.push({ kind, sale_id: saleId, detail });
  };

  const dbIds = new Set(dbSales.map(sale => sale.id));
  const repeated = [...new Set(duplicated.map(row => row.id))].filter(id => dbIds.has(id));
  const resend = [
    ...missing.map(id => ['ausente', id]),
    ...divergent.map(id => ['diferente', id]),
    ...repeated.filter(id => !missing.includes(id) && !divergent.includes(id)).map(id => ['duplicada', id])
  ].filter(([, id]) => !pending.has(id));
  resend.forEach(([kind, id]) => log(kind, id));

  // Trava: se quase tudo na planilha é "desconhecido", provavelmente é a planilha errada.
  const tooMany = sheetRows.length >= MIN_ROWS_FOR_SHARE_GUARD && orphans.length / sheetRows.length > MAX_ORPHAN_SHARE;
  const removable = tooMany ? [] : orphans.filter(row => !pending.has(row.id));
  removable.forEach(row => log('sobrando', row.id, { tab: row.tab || '' }));
  if (tooMany) log('abortado', null, { orphans: orphans.length, rows: sheetRows.length });

  for (const part of chunk(resend, 500)) {
    const { error } = await client.from('sheet_outbox').insert(part.map(([, id]) => ({ sale_id: id, op: 'upsert' })));
    if (error) throw error;
  }
  for (const part of chunk(removable, 500)) {
    const { error } = await client.from('sheet_outbox').insert(part.map(row => ({
      sale_id: row.id,
      op: 'delete',
      payload: { id: row.id, hintTab: row.tab || '', row: row.row || null }
    })));
    if (error) throw error;
  }
  if (logs.length) {
    const { error } = await client.from('sheet_sync_log').insert(logs);
    if (error) throw error;
  }
  return {
    reconcile: 'done',
    sheetRows: sheetRows.length,
    legacyRows: Number(listing.legacyRows) || 0,
    resent: resend.length,
    removed: removable.length,
    aborted: tooMany
  };
}

module.exports = { diffSheet, sameSale, reconcile, MAX_ORPHAN_SHARE };
