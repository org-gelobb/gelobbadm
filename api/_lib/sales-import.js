// Importação de vendas de arquivo (.xlsx/.csv lido no navegador) para a tabela public.sales.
// O navegador manda as linhas já lidas, em pedaços; aqui cada linha é conferida e vira uma linha de sales.
const crypto = require('crypto');
const { paymentCode, cleanName, isValidIsoDate } = require('./sales');

const MAX_CHUNK_ROWS = 500;
const MAX_MONEY = 99999999;
const IMPORTED_SELLER = 'Importado';

function money(value) {
  if (value === null || value === undefined || value === '') return 0;
  const number = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(number) && number >= 0 && number <= MAX_MONEY ? Math.round(number * 100) / 100 : NaN;
}

function quantity(value) {
  if (value === null || value === undefined || value === '') return 0;
  const number = typeof value === 'number' ? value : Number(String(value));
  return Number.isInteger(number) && number >= 0 && number <= 100000 ? number : NaN;
}

// Texto de uma célula: sem caracteres de controle (o byte NUL derruba o banco), espaços repetidos viram um.
function text(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().replace(/\s+/g, ' ').slice(0, max) : '';
}

function textKey(value) {
  return String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Valor unitário: o do arquivo ou, se vier só o total da linha, total / quantidade.
function unitPrice(qty, unit, total) {
  if (!(qty > 0)) return 0;
  if (unit > 0) return unit;
  if (total > 0) return Math.round((total / qty) * 100) / 100;
  return 0;
}

// Chave que identifica "a mesma venda": data, endereço, valores, quantidades e pagamento.
// occurrence numera as linhas idênticas dentro do mesmo arquivo (duas vendas iguais continuam duas).
// extra: o endereço inteiro e a forma de pagamento como vieram no arquivo (antes de cortar e de virar código),
// para duas vendas diferentes de verdade ("Cartão crédito" e "Cartão débito") não terem a mesma chave.
function dedupeKey(row, occurrence, extra = {}) {
  const total = Math.round(Number(row.total_amount !== null ? row.total_amount : row.ice_qty * row.ice_unit + row.water_qty * row.water_unit) * 100);
  const base = [row.sale_date, textKey(extra.address || row.address), total, row.ice_qty, row.water_qty, row.payment, textKey(extra.payment || '')].join('|');
  return `${crypto.createHash('sha1').update(base).digest('hex')}:${occurrence}`;
}

// Chaves dos dois produtos que a importação conhece: as colunas "Quantidade Gelo" e "Quantidade Água" dos
// arquivos antigos. Produtos novos não entram por arquivo.
const ICE_KEY = 'gelo-5kg';
const WATER_KEY = 'galao-20l';

// Confere uma linha vinda do navegador. productIds: { 'gelo-5kg': uuid, 'galao-20l': uuid }.
// Devolve { row: { sale, items } } ou { error } (o motivo, em poucas palavras).
function normalizeImportRow(raw, batchId, productIds = {}) {
  if (!raw || typeof raw !== 'object') return { error: 'linha inválida' };
  if (!isValidIsoDate(raw.date)) return { error: 'data inválida' };
  const year = Number(raw.date.slice(0, 4));
  if (year < 2000 || year > new Date().getFullYear() + 1) return { error: 'data fora do período' };

  const fullAddress = text(raw.address, 2000);
  const address = fullAddress.slice(0, 200).trim() || 'Endereço não informado';
  const iceQty = quantity(raw.iceQty);
  const waterQty = quantity(raw.waterQty);
  const iceTotal = money(raw.iceTotal);
  const waterTotal = money(raw.waterTotal);
  const iceUnitRaw = money(raw.iceUnit);
  const waterUnitRaw = money(raw.waterUnit);
  const amount = money(raw.amount);
  if ([iceQty, waterQty, iceTotal, waterTotal, iceUnitRaw, waterUnitRaw, amount].some(Number.isNaN)) return { error: 'valor inválido' };

  const iceUnit = unitPrice(iceQty, iceUnitRaw, iceTotal);
  const waterUnit = unitPrice(waterQty, waterUnitRaw, waterTotal);
  const computed = Math.round((iceQty * iceUnit + waterQty * waterUnit) * 100) / 100;
  // O valor total do arquivo vale mais que a conta de quantidade x unitário; só vira total_amount
  // quando o arquivo não detalha a venda ou quando as duas contas não batem.
  const fileTotal = amount > 0 ? amount : Math.round((iceTotal + waterTotal) * 100) / 100;
  if (!(fileTotal > 0) && !(computed > 0)) return { error: 'sem valor' };
  const totalAmount = fileTotal > 0 && Math.abs(fileTotal - computed) > 0.01 ? fileTotal : null;
  if (iceQty === 0 && waterQty === 0 && totalAmount === null) return { error: 'sem valor' };

  const code = paymentCode(raw.payment);
  const paymentLabel = text(raw.payment, 60);
  const payment = code || 'outro';
  const seller = cleanName(text(raw.seller, 40)) || IMPORTED_SELLER;

  const sale = {
    sale_date: raw.date,
    seller_name: seller,
    address,
    payment,
    payment_text: code ? null : (paymentLabel || null),
    notes: text(raw.notes, 200),
    total_amount: totalAmount,
    region: text(raw.region, 120) || null,
    receipt: text(raw.receipt, 200) || null,
    source: 'import',
    import_batch_id: batchId
  };
  const items = [];
  if (iceQty > 0) items.push({ productId: productIds[ICE_KEY], qty: iceQty, unitPrice: iceUnit });
  if (waterQty > 0) items.push({ productId: productIds[WATER_KEY], qty: waterQty, unitPrice: waterUnit });
  const occurrence = Number.isInteger(raw.occurrence) && raw.occurrence > 0 && raw.occurrence < 1000000 ? raw.occurrence : 1;
  sale.dedupe_key = dedupeKey(
    { ...sale, ice_qty: iceQty, ice_unit: iceUnit, water_qty: waterQty, water_unit: waterUnit },
    occurrence,
    { address: fullAddress, payment: text(raw.payment, 200) }
  );
  return { row: { sale, items } };
}

// Confere um pedaço inteiro. Devolve as linhas válidas e a contagem dos motivos de descarte.
function normalizeChunk(rows, batchId, productIds) {
  const valid = [];
  const skipped = {};
  for (const raw of rows) {
    const result = normalizeImportRow(raw, batchId, productIds);
    if (result.row) valid.push(result.row);
    else skipped[result.error] = (skipped[result.error] || 0) + 1;
  }
  return { valid, skipped };
}

function importBatchName(value) {
  const name = text(value, 200);
  return name || '';
}

module.exports = { MAX_CHUNK_ROWS, IMPORTED_SELLER, ICE_KEY, WATER_KEY, normalizeImportRow, normalizeChunk, dedupeKey, importBatchName };
