// Funções do app de vendas, usadas pelo painel (repositório gelobbadm, api/sales-admin.js)
// e pelo site dos funcionários (repositório gelobb-vendas, api/sales.js). Os dois sites são
// repositórios e projetos separados no Vercel, então este arquivo existe nos dois: api/_lib/sales.js.
// Ao alterar um, copie para o outro. Arquivos em api/_lib não viram rotas no Vercel.
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

// Forma de pagamento escrita como na planilha de vendas: tudo em maiúsculas e "Á RECEBER" com acento agudo.
// Vale para todos os caminhos que gravam na planilha (abas "SAÍDA - MÊSANO" e tabela "Entradas").
const PAYMENTS = {
  dinheiro: 'DINHEIRO',
  pix: 'PIX',
  cartao: 'CARTÃO',
  a_receber: 'Á RECEBER',
  boleto: 'BOLETO'
};
// Escritas antigas ("Pix", "A receber", "À RECEBER", "a_receber", "Cartão"…) sem acento, caixa, espaços e sinais.
const PAYMENT_KEYS = { DINHEIRO: 'dinheiro', PIX: 'pix', CARTAO: 'cartao', ARECEBER: 'a_receber', BOLETO: 'boleto' };

// Código da forma de pagamento ("dinheiro", "a_receber"…) para qualquer escrita conhecida; '' se não reconhecer.
function paymentCode(value) {
  const key = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z]/g, '');
  return PAYMENT_KEYS[key] || '';
}

// Texto da planilha para o código ou a escrita recebida; o que não for reconhecido vai em maiúsculas.
function paymentText(value) {
  const code = paymentCode(value);
  return code ? PAYMENTS[code] : String(value || '').trim().toLocaleUpperCase('pt-BR');
}
const SESSION_DAYS = 30;
// Cabeçalho da venda mais os itens (sale_items) com o produto de cada um.
const SALE_COLUMNS = 'id, sale_date, employee_id, seller_name, address, payment, payment_text, notes, total_amount, source, import_batch_id, region, receipt, sheet_status, sheet_error, created_at, updated_at, items:sale_items(product_id, qty, unit_price, product:products(key, name, unit, unit_plural, sort_order))';
const PRODUCT_COLUMNS = 'id, key, name, unit, unit_plural, default_price, featured, product_group, sort_order, active, is_system';
const MAX_SALE_ITEMS = 30;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isoDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

class PublicError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.publicMessage = message;
  }
}

function sendError(response, status, message) {
  response.status(status).json({ error: message });
}

function baseHeaders(response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
}

function requireEnv(...names) {
  const missing = names.filter(name => !process.env[name]);
  if (missing.length) throw new PublicError(500, `Variáveis ausentes no Vercel: ${missing.join(', ')}.`);
  return {
    url: process.env.SUPABASE_URL,
    anonKey: process.env.SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY
  };
}

function createAdminClient() {
  const { url, serviceRoleKey } = requireEnv('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY');
  return createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

function createAuthClient() {
  const { url, anonKey } = requireEnv('SUPABASE_URL', 'SUPABASE_ANON_KEY');
  return createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

// ---------- Sessão dos funcionários ----------
// Token assinado com uma chave derivada da chave secreta do Supabase (nunca sai do servidor).
function sessionKey() {
  return crypto.createHmac('sha256', requireEnv('SUPABASE_SERVICE_ROLE_KEY').serviceRoleKey).update('gelobb-sales-session-v1').digest();
}

function signSession(employee) {
  const payload = Buffer.from(JSON.stringify({
    sub: employee.id,
    v: employee.session_version,
    exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', sessionKey()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function readSession(request) {
  const match = (request.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
  if (!match) return null;
  const expected = crypto.createHmac('sha256', sessionKey()).update(match[1]).digest();
  const given = Buffer.from(match[2], 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'));
    if (!claims || typeof claims.sub !== 'string' || !uuidPattern.test(claims.sub)) return null;
    if (!Number.isInteger(claims.v) || !Number.isInteger(claims.exp) || claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

// ---------- PIN ----------
function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

function verifyPin(pin, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64url');
  const expected = Buffer.from(parts[2], 'base64url');
  const hash = crypto.scryptSync(String(pin), salt, expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(hash, expected);
}

function validPin(pin) {
  return typeof pin === 'string' && /^\d{4,6}$/.test(pin);
}

// O nome vai para a planilha: precisa começar com letra ou número (um "-" no início
// seria lido como fórmula pelo Google Sheets).
function cleanName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return /^[\p{L}\p{N}][\p{L}\p{N} .'-]{1,39}$/u.test(name) ? name : '';
}

// Texto que o Google Sheets trataria como fórmula (=, +, - ou @ no início).
const FORMULA_START = /^[=+\-@]/;

// ---------- Datas (fuso de São Paulo) ----------
function todayInSaoPaulo() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function isValidIsoDate(value) {
  const match = isoDatePattern.exec(value || '');
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]);
}

function addDays(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

// ---------- Venda ----------
function toMoney(value) {
  const number = typeof value === 'number' ? value : Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : NaN;
}

function toQty(value) {
  const number = typeof value === 'number' ? value : Number(String(value ?? ''));
  return Number.isInteger(number) ? number : NaN;
}

// Valida os campos de uma venda e a lista de itens (body.items: [{ productId, qty, unitPrice }]).
// products: Map(id → produto) com todos os produtos (inclusive desativados). Produto desativado só é aceito
// se estiver em keepIds (a venda já o tinha). Devolve { sale, items } ou { error }.
function parseSaleInput(body, products, { keepIds = [] } = {}) {
  const address = typeof body.address === 'string' ? body.address.trim().replace(/\s+/g, ' ') : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim().replace(/\s+/g, ' ') : '';

  if (!address || address.length > 200) return { error: 'Informe o endereço (até 200 caracteres).' };
  if (FORMULA_START.test(address)) return { error: 'O endereço não pode começar com =, +, - ou @.' };
  if (!Object.prototype.hasOwnProperty.call(PAYMENTS, body.payment)) return { error: 'Escolha a forma de pagamento.' };
  if (notes.length > 200) return { error: 'A observação pode ter até 200 caracteres.' };
  if (FORMULA_START.test(notes)) return { error: 'A observação não pode começar com =, +, - ou @.' };
  if (!isValidIsoDate(body.saleDate)) return { error: 'Informe uma data válida.' };

  const raw = Array.isArray(body.items) ? body.items : [];
  if (!raw.length) return { error: 'Informe ao menos um produto.' };
  if (raw.length > MAX_SALE_ITEMS) return { error: `Uma venda pode ter até ${MAX_SALE_ITEMS} produtos.` };
  const items = [];
  const seen = new Set();
  for (const entry of raw) {
    const productId = entry && typeof entry.productId === 'string' ? entry.productId : '';
    const product = uuidPattern.test(productId) && products ? products.get(productId) : null;
    if (!product) return { error: 'Produto não encontrado. Atualize a página.' };
    if (!product.active && !keepIds.includes(productId)) return { error: `${product.name} está desativado.` };
    if (seen.has(productId)) return { error: `${product.name} aparece duas vezes. Some as quantidades.` };
    seen.add(productId);
    const qty = toQty(entry.qty);
    const unitPrice = toMoney(entry.unitPrice);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100000) return { error: `Informe a quantidade de ${product.name}.` };
    if (!(unitPrice > 0 && unitPrice <= 100000)) return { error: `Informe o valor unitário de ${product.name}.` };
    items.push({ productId, qty, unitPrice });
  }

  return {
    sale: { sale_date: body.saleDate, address, payment: body.payment, notes },
    items
  };
}

function saleItems(sale) {
  return Array.isArray(sale.items) ? sale.items : [];
}

// Venda importada pode trazer o valor total do arquivo (total_amount), que vale mais que a soma dos itens.
function saleTotal(sale) {
  if (sale.total_amount !== null && sale.total_amount !== undefined) return Math.round(Number(sale.total_amount) * 100) / 100;
  return Math.round(saleItems(sale).reduce((sum, item) => sum + Number(item.qty) * Number(item.unit_price), 0) * 100) / 100;
}

// ---------- Produtos ----------
function publicProduct(product) {
  return {
    id: product.id,
    key: product.key,
    name: product.name,
    unit: product.unit,
    unitPlural: product.unit_plural,
    defaultPrice: product.default_price === null || product.default_price === undefined ? null : Number(product.default_price),
    featured: Boolean(product.featured),
    group: product.product_group || '',
    sortOrder: Number(product.sort_order) || 0,
    active: Boolean(product.active),
    isSystem: Boolean(product.is_system)
  };
}

// Todos os produtos (também os desativados, que continuam valendo no histórico): Map(id → produto).
async function loadProducts(client) {
  const { data, error } = await client.from('products').select(PRODUCT_COLUMNS).order('sort_order').order('name').limit(2000);
  if (error) throw error;
  return new Map(data.map(product => [product.id, product]));
}

// Grava vendas novas, cada uma com os seus itens, numa só transação (função insert_sales do banco).
// rows: [{ sale: {...}, items: [{ productId, qty, unitPrice }] }]. Devolve [{ id, duplicate }].
async function insertSales(client, rows) {
  const { data, error } = await client.rpc('insert_sales', { p_rows: rows });
  if (error) throw error;
  return data;
}

// ---------- Fechamento do dia (tabela sales_closings) ----------
const CLOSING_COLUMNS = 'id, employee_id, seller_name, closing_date, expected_cash, delivered_cash, notes, needs_review, confirmed_by_name, confirmed_at';

const toCents = value => Math.round(Number(value) * 100);

// Totais de um dia por forma de pagamento, somados em centavos.
// cash = dinheiro que o entregador precisa devolver (só as vendas em dinheiro).
function summarizeDay(sales) {
  const byPayment = {};
  Object.keys(PAYMENTS).forEach(code => { byPayment[code] = { count: 0, total: 0 }; });
  let total = 0;
  sales.forEach(sale => {
    const value = toCents(saleTotal(sale));
    total += value;
    const entry = byPayment[sale.payment];
    if (entry) {
      entry.count += 1;
      entry.total += value;
    }
  });
  Object.values(byPayment).forEach(entry => { entry.total /= 100; });
  return { count: sales.length, total: total / 100, cash: byPayment.dinheiro.total, byPayment };
}

// Situação do dia: sem conferência ou reaberto (venda corrigida depois) = pendente;
// conferido sem diferença = conferido; qualquer diferença, mesmo de centavos = diferenca.
// detailed inclui a observação e quem conferiu (só para o painel).
function publicClosing(closing, detailed = false) {
  if (!closing) return { status: 'pendente', reopened: false };
  const difference = (toCents(closing.delivered_cash) - toCents(closing.expected_cash)) / 100;
  const result = {
    status: closing.needs_review ? 'pendente' : difference === 0 ? 'conferido' : 'diferenca',
    reopened: Boolean(closing.needs_review),
    expectedCash: Number(closing.expected_cash),
    deliveredCash: Number(closing.delivered_cash),
    difference,
    confirmedAt: closing.confirmed_at
  };
  if (detailed) {
    result.notes = closing.notes;
    result.confirmedByName = closing.confirmed_by_name;
  }
  return result;
}

// A migração do fechamento ainda não rodou (tabela inexistente no banco ou no cache do PostgREST).
function missingTable(error) {
  return Boolean(error && (error.code === '42P01' || error.code === 'PGRST205'));
}

// Linhas da venda para a aba "Vendas" da planilha: uma por item, com os dados da venda repetidos em todas.
// Colunas (a data, coluna A, vai separada): endereço, produto, quantidade, valor unitário, total do item,
// pagamento, responsável pela entrega, observação. Venda sem itens (importada só com o valor total) vira
// uma linha "Sem detalhe" com o total.
const NO_DETAIL = 'Sem detalhe';

function sheetRows(sale) {
  const payment = sale.payment === 'outro' && sale.payment_text ? paymentText(sale.payment_text) : paymentText(sale.payment);
  const common = [payment, sale.seller_name, sale.notes || ''];
  const items = saleItems(sale).slice().sort((a, b) => {
    const order = Number(a.product && a.product.sort_order) - Number(b.product && b.product.sort_order);
    return order || String(a.product && a.product.name).localeCompare(String(b.product && b.product.name), 'pt-BR');
  });
  if (!items.length) return [[sale.address, NO_DETAIL, '', '', saleTotal(sale), ...common]];
  return items.map(item => [
    sale.address,
    item.product ? item.product.name : '',
    Number(item.qty),
    Number(item.unit_price),
    Math.round(Number(item.qty) * Number(item.unit_price) * 100) / 100,
    ...common
  ]);
}

// ---------- Planilha (Google Apps Script) ----------
function sheetConfigured() {
  return Boolean(process.env.SHEETS_WEBHOOK_URL && process.env.SHEETS_WEBHOOK_SECRET);
}

async function callSheet(action, payload = {}, { timeoutMs = 25000 } = {}) {
  if (!sheetConfigured()) throw new Error('Planilha ainda não conectada (variáveis SHEETS_WEBHOOK_URL e SHEETS_WEBHOOK_SECRET no Vercel).');
  const url = String(process.env.SHEETS_WEBHOOK_URL).trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
    throw new Error('SHEETS_WEBHOOK_URL inválida: use o endereço do app da Web do Apps Script (termina em /exec).');
  }
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret: String(process.env.SHEETS_WEBHOOK_SECRET).trim(), action, ...payload }),
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw new Error(error && error.name === 'TimeoutError' ? 'A planilha demorou para responder.' : 'Não foi possível falar com a planilha.');
  }
  const text = await response.text();
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(`A planilha respondeu de forma inesperada (HTTP ${response.status}). Confira se o app da Web foi implantado com acesso "Qualquer pessoa".`);
  }
  if (!result || result.ok !== true) throw new Error(String((result && result.error) || 'Erro desconhecido na planilha.').slice(0, 200));
  return result;
}

function publicSale(sale) {
  const items = saleItems(sale).slice().sort((a, b) => {
    const order = Number(a.product && a.product.sort_order) - Number(b.product && b.product.sort_order);
    return order || String(a.product && a.product.name).localeCompare(String(b.product && b.product.name), 'pt-BR');
  }).map(item => ({
    productId: item.product_id,
    key: item.product ? item.product.key : '',
    name: item.product ? item.product.name : '',
    unit: item.product ? item.product.unit : '',
    unitPlural: item.product ? item.product.unit_plural : '',
    qty: Number(item.qty),
    unitPrice: Number(item.unit_price),
    total: Math.round(Number(item.qty) * Number(item.unit_price) * 100) / 100
  }));
  return {
    id: sale.id,
    saleDate: sale.sale_date,
    employeeId: sale.employee_id,
    sellerName: sale.seller_name,
    address: sale.address,
    items,
    payment: sale.payment,
    notes: sale.notes,
    total: saleTotal(sale),
    source: sale.source || 'app',
    sheetStatus: sale.sheet_status,
    sheetError: sale.sheet_error,
    createdAt: sale.created_at
  };
}

function handleFailure(response, error, context) {
  console.error(context, error);
  if (response.headersSent) return;
  if (error instanceof PublicError) {
    sendError(response, error.status, error.publicMessage);
    return;
  }
  const detail = error && [error.code, error.message, error.hint].filter(Boolean).join(' · ');
  sendError(response, 500, detail ? `Erro no servidor: ${String(detail).slice(0, 300)}` : 'Não foi possível concluir a operação. Tente novamente.');
}

// ---------- Nome do funcionário no app (vem da Pessoa; nada é guardado) ----------
function nameKey(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
}

// Nome mostrado no app e nos relatórios. Entre as pessoas com acesso ativo ("shown"), mostra só o primeiro
// nome; se mais de uma tem o mesmo primeiro nome, todas mostram a inicial do sobrenome ("João M.", "João S.")
// e ganham mais letras ("João Si.", "João Sa.") enquanto ainda forem iguais. Quem não participa
// (sem acesso ativo ou arquivado) aparece com o nome completo. entries: [{ id, name, shown }] → Map(id → nome).
function displayNames(entries) {
  const result = new Map();
  const groups = new Map();
  for (const entry of entries) {
    const full = String(entry.name || '').trim().replace(/\s+/g, ' ');
    if (!entry.shown) {
      result.set(entry.id, full);
      continue;
    }
    const parts = full.split(' ');
    const key = nameKey(parts[0]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ id: entry.id, full, first: parts[0], surname: parts.length > 1 ? parts[parts.length - 1] : '' });
  }
  for (const group of groups.values()) {
    if (group.length === 1) {
      result.set(group[0].id, group[0].first);
      continue;
    }
    const label = (person, size) => person.surname
      ? `${person.first} ${person.surname.slice(0, size)}${size < person.surname.length ? '.' : ''}`
      : person.first;
    const longest = Math.max(...group.map(person => person.surname.length), 1);
    let size = 1;
    while (size < longest && new Set(group.map(person => nameKey(label(person, size)))).size < group.length) size += 1;
    const counts = new Map();
    group.forEach(person => counts.set(nameKey(label(person, size)), (counts.get(nameKey(label(person, size))) || 0) + 1));
    // Ainda iguais depois de usar o sobrenome inteiro: cai para o nome completo.
    group.forEach(person => result.set(person.id, counts.get(nameKey(label(person, size))) > 1 ? person.full : label(person, size)));
  }
  return result;
}

// Funcionários do app (acessos) com o nome da pessoa e o nome de exibição. Uma consulta só.
async function employeeDirectory(client) {
  const { data, error } = await client
    .from('sales_employees')
    .select('id, active, session_version, locked_until, created_at, person:person_id(id, name, archived)');
  if (error) throw error;
  const rows = data.map(row => ({
    id: row.id,
    personId: row.person ? row.person.id : null,
    fullName: row.person ? row.person.name : '',
    active: Boolean(row.active),
    shown: Boolean(row.active && row.person && !row.person.archived),
    sessionVersion: row.session_version,
    lockedUntil: row.locked_until,
    createdAt: row.created_at
  }));
  const names = displayNames(rows.map(row => ({ id: row.id, name: row.fullName, shown: row.shown })));
  // As vendas e conferências guardam o nome com até 40 caracteres.
  rows.forEach(row => { row.name = (names.get(row.id) || row.fullName).slice(0, 40); });
  return rows;
}

module.exports = {
  displayNames,
  employeeDirectory,
  PAYMENTS,
  paymentCode,
  paymentText,
  SALE_COLUMNS,
  PRODUCT_COLUMNS,
  MAX_SALE_ITEMS,
  NO_DETAIL,
  PublicError,
  uuidPattern,
  sendError,
  baseHeaders,
  createAdminClient,
  createAuthClient,
  signSession,
  readSession,
  hashPin,
  verifyPin,
  validPin,
  cleanName,
  todayInSaoPaulo,
  isValidIsoDate,
  addDays,
  parseSaleInput,
  FORMULA_START,
  saleTotal,
  saleItems,
  publicProduct,
  loadProducts,
  insertSales,
  CLOSING_COLUMNS,
  summarizeDay,
  publicClosing,
  missingTable,
  sheetRows,
  sheetConfigured,
  callSheet,
  publicSale,
  handleFailure
};
