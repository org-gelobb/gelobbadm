// Vendas do painel (login Google). Acesso master do app: só administradores.
// As vendas (view=entries: app + arquivos importados, tudo de public.sales), a importação de arquivos
// (importSales*) e o fechamento do dia (view=closing, confirmClosing,
// pendingClosings, reopenClosing) e a baixa das vendas á receber (view=receivables, settleSale,
// undoSettlement) e o fluxo de caixa (view=cashflow, saveCashflowBalance, saveCashflowSettings) valem também para quem tem acesso ao Financeiro.
// Pessoas (cadastro, arquivar, excluir) valem também para quem tem acesso à Gestão de pessoas;
// liberar e gerenciar o acesso de uma pessoa ao app (PIN, ativar/desativar) é só de administrador.
const {
  SALE_COLUMNS,
  PRODUCT_COLUMNS,
  PublicError,
  uuidPattern,
  sendError,
  baseHeaders,
  createAdminClient,
  createAuthClient,
  hashPin,
  validPin,
  cleanName,
  isValidIsoDate,
  parseSaleInput,
  saleTotal,
  saleItems,
  publicProduct,
  loadProducts,
  insertSales,
  FORMULA_START,
  todayInSaoPaulo,
  addDays,
  CLOSING_COLUMNS,
  summarizeDay,
  publicClosing,
  missingTable,
  sheetConfigured,
  paymentText,
  publicSale,
  employeeDirectory,
  handleFailure
} = require('./_lib/sales');
const { buildCashflow, DEFAULT_RECEIVABLE_DAYS } = require('./_lib/cashflow');
const { recordAudit, diffFields } = require('./_lib/audit');
const { listQueue, listExpenseQueue, listLog, resendItem, expensesStatus } = require('./_lib/sheet-queue');
const { MAX_CHUNK_ROWS, ICE_KEY, WATER_KEY, normalizeChunk, importBatchName } = require('./_lib/sales-import');


function readTokenClaims(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function isGoogleSession(claims) {
  if (!claims || !Array.isArray(claims.amr)) return false;
  const usedOAuth = claims.amr.some(entry => entry && entry.method === 'oauth');
  const providers = claims.app_metadata && Array.isArray(claims.app_metadata.providers) ? claims.app_metadata.providers : [];
  return usedOAuth && providers.includes('google');
}

async function requireUser(request, client, area) {
  const match = (request.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
  if (!match) throw new PublicError(401, 'Faça login para continuar.');
  const { data: authData, error: authError } = await createAuthClient().auth.getUser(match[1]);
  if (authError && authError.status !== 401 && authError.status !== 403) throw authError;
  if (authError || !authData.user) throw new PublicError(401, 'Sua sessão expirou. Entre novamente.');
  if (!isGoogleSession(readTokenClaims(match[1]))) throw new PublicError(401, 'Entre com a sua conta Google.');
  const { data: profile, error } = await client
    .from('user_profiles')
    .select('user_id, is_admin, permissions, username, full_name, email')
    .eq('user_id', authData.user.id)
    .maybeSingle();
  if (error) throw error;
  const canUseArea = Boolean(area && profile && profile.permissions && profile.permissions[area] === true);
  if (!profile || !(profile.is_admin || canUseArea)) {
    const messages = { finance: 'Sua conta não tem acesso ao Financeiro.', people: 'Sua conta não tem acesso à Gestão de pessoas.' };
    throw new PublicError(403, messages[area] || 'Somente administradores gerenciam o app de vendas.');
  }
  return {
    id: profile.user_id,
    isAdmin: profile.is_admin,
    email: profile.email || authData.user.email || '',
    name: String(profile.full_name || profile.username || profile.email || '').trim().slice(0, 80)
  };
}

async function getSale(client, id) {
  if (typeof id !== 'string' || !uuidPattern.test(id)) throw new PublicError(400, 'Venda inválida.');
  const { data, error } = await client.from('sales').select(SALE_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) throw new PublicError(404, 'Venda não encontrada. Atualize a lista.');
  return data;
}

// Uma venda corrigida ou excluída num dia já conferido reabre a conferência desse dia
// (e do dia de destino, se a data mudou), para o admin conferir de novo.
async function reopenClosings(client, employeeId, dates) {
  if (!employeeId) return;
  const { error } = await client
    .from('sales_closings')
    .update({ needs_review: true })
    .eq('employee_id', employeeId)
    .in('closing_date', [...new Set(dates)]);
  if (error && !missingTable(error)) throw error;
}

function closingDate(value) {
  if (!isValidIsoDate(value)) throw new PublicError(400, 'Data inválida.');
  if (value > todayInSaoPaulo()) throw new PublicError(400, 'Não dá para conferir um dia que ainda não chegou.');
  return value;
}

async function closingTable(client) {
  const { error } = await client.from('sales_closings').select('id').limit(1);
  if (missingTable(error)) throw new PublicError(503, 'Falta rodar a migração do fechamento do dia no Supabase (20261211120000_sales_closings.sql).');
  if (error) throw error;
}

// Fechamento de um dia: uma linha por vendedor que vendeu (ou que já foi conferido) nesse dia.
async function listClosing(client, date) {
  closingDate(date);
  await closingTable(client);
  const [salesResult, closingsResult, employeesResult] = await Promise.all([
    client.from('sales').select(SALE_COLUMNS).eq('sale_date', date).neq('source', 'import').order('created_at').limit(5000),
    client.from('sales_closings').select(CLOSING_COLUMNS).eq('closing_date', date),
    employeeDirectory(client)
  ]);
  for (const result of [salesResult, closingsResult]) if (result.error) throw result.error;
  const names = new Map(employeesResult.map(employee => [employee.id, employee.name]));
  const groups = new Map();
  const group = (key, employeeId, name) => {
    if (!groups.has(key)) groups.set(key, { employeeId, name, sales: [], closing: null });
    return groups.get(key);
  };
  // Agrupa por funcionário (o nome da venda pode ter sido corrigido à mão no painel).
  // Vendas de funcionário excluído não têm employee_id: aparecem pelo nome, sem conferência.
  salesResult.data.forEach(sale => {
    const entry = sale.employee_id
      ? group(sale.employee_id, sale.employee_id, names.get(sale.employee_id) || sale.seller_name)
      : group(`nome:${sale.seller_name}`, null, sale.seller_name);
    entry.sales.push(sale);
  });
  closingsResult.data.forEach(row => {
    const entry = row.employee_id
      ? group(row.employee_id, row.employee_id, names.get(row.employee_id) || row.seller_name)
      : group(`conferido:${row.id}`, null, row.seller_name);
    entry.closing = row;
  });
  const sellers = [...groups.values()]
    .map(entry => ({
      employeeId: entry.employeeId,
      name: entry.name,
      ...summarizeDay(entry.sales),
      closing: publicClosing(entry.closing, true)
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return { date, sellers, ...summarizeDay(salesResult.data) };
}

// Dias com venda em dinheiro e sem conferência (ou reabertos) nos últimos PENDING_DAYS dias, incluindo hoje.
// A janela é limitada porque as vendas de antes do fechamento existir nunca foram conferidas.
const PENDING_DAYS = 30;

async function listPendingClosings(client) {
  await closingTable(client);
  const today = todayInSaoPaulo();
  const from = addDays(today, -(PENDING_DAYS - 1));
  const [salesResult, closingsResult, employeesResult] = await Promise.all([
    client.from('sales').select('employee_id, seller_name, sale_date, payment').not('employee_id', 'is', null)
      .gte('sale_date', from).lte('sale_date', today).limit(20000),
    client.from('sales_closings').select('employee_id, closing_date, needs_review').not('employee_id', 'is', null)
      .gte('closing_date', from).lte('closing_date', today),
    employeeDirectory(client)
  ]);
  for (const result of [salesResult, closingsResult]) if (result.error) throw result.error;
  const names = new Map(employeesResult.map(employee => [employee.id, employee.name]));
  const closings = new Map(closingsResult.data.map(row => [`${row.closing_date}|${row.employee_id}`, row]));
  const days = new Map();
  salesResult.data.forEach(sale => {
    const key = `${sale.sale_date}|${sale.employee_id}`;
    const closing = closings.get(key);
    if (closing && !closing.needs_review) return;
    // PIX, cartão, boleto e á receber não passam pela mão do entregador: só dia com dinheiro pede conferência
    // (ou dia reaberto, porque a venda mudou depois de conferido).
    if (!closing && sale.payment !== 'dinheiro') return;
    if (!days.has(sale.sale_date)) days.set(sale.sale_date, new Map());
    days.get(sale.sale_date).set(sale.employee_id, {
      employeeId: sale.employee_id,
      name: names.get(sale.employee_id) || sale.seller_name,
      reopened: Boolean(closing)
    });
  });
  const list = [...days.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([date, sellers]) => ({ date, sellers: [...sellers.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')) }));
  return { from, today, days: list, count: list.reduce((sum, day) => sum + day.sellers.length, 0) };
}

// ---------- Baixa das vendas á receber ----------
const SETTLEMENT_COLUMNS = 'id, sale_id, received_on, method, settled_by_name, settled_at';
const SETTLEMENT_METHODS = new Set(['dinheiro', 'pix', 'cartao', 'boleto']);
const RECENT_SETTLEMENT_DAYS = 60;

async function settlementTable(client) {
  const { error } = await client.from('sale_settlements').select('id').limit(1);
  if (missingTable(error)) throw new PublicError(503, 'Falta rodar a migração da baixa no Supabase (20261211160000_sale_settlements.sql).');
  if (error) throw error;
}

function daysBetween(fromIso, toIso) {
  const [a, b] = [fromIso, toIso].map(iso => {
    const [year, month, day] = iso.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
  });
  return Math.max(0, Math.round((b - a) / 86400000));
}

function receivableSale(sale, today) {
  return {
    id: sale.id,
    saleDate: sale.sale_date,
    sellerName: sale.seller_name,
    address: sale.address,
    total: saleTotal(sale),
    daysOpen: daysBetween(sale.sale_date, today)
  };
}

// Vendas á receber sem baixa (todas, da mais antiga para a mais nova) e as baixas recebidas
// nos últimos RECENT_SETTLEMENT_DAYS dias, para conferir ou desfazer.
async function listReceivables(client) {
  await settlementTable(client);
  const today = todayInSaoPaulo();
  const [salesResult, settlementsResult] = await Promise.all([
    client.from('sales').select(SALE_COLUMNS).eq('payment', 'a_receber').neq('source', 'import')
      .order('sale_date', { ascending: true }).order('created_at', { ascending: true }).limit(20000),
    client.from('sale_settlements').select(SETTLEMENT_COLUMNS).is('undone_at', null).limit(20000)
  ]);
  for (const result of [salesResult, settlementsResult]) if (result.error) throw result.error;
  const settlements = new Map(settlementsResult.data.map(row => [row.sale_id, row]));
  const open = [];
  const settled = [];
  const since = addDays(today, -(RECENT_SETTLEMENT_DAYS - 1));
  salesResult.data.forEach(sale => {
    const settlement = settlements.get(sale.id);
    if (!settlement) {
      open.push(receivableSale(sale, today));
      return;
    }
    if (settlement.received_on < since) return;
    settled.push({
      ...receivableSale(sale, today),
      daysOpen: daysBetween(sale.sale_date, settlement.received_on),
      settlement: {
        id: settlement.id,
        receivedOn: settlement.received_on,
        method: settlement.method,
        settledByName: settlement.settled_by_name,
        settledAt: settlement.settled_at
      }
    });
  });
  settled.sort((a, b) => (a.settlement.settledAt < b.settlement.settledAt ? 1 : -1));
  const cents = list => list.reduce((sum, sale) => sum + Math.round(sale.total * 100), 0) / 100;
  return { today, open, openTotal: cents(open), settled, settledDays: RECENT_SETTLEMENT_DAYS };
}

// ---------- Fluxo de caixa (Financeiro) ----------
const BALANCE_COLUMNS = 'amount, balance_date, set_by_name, created_at';

async function cashflowTables(client) {
  const { error } = await client.from('cashflow_settings').select('id').limit(1);
  if (missingTable(error)) throw new PublicError(503, 'Falta rodar a migração do fluxo de caixa no Supabase (20261214130000_cashflow.sql).');
  if (error) throw error;
}

async function cashflowSettings(client) {
  const { data, error } = await client.from('cashflow_settings').select('receivable_days').eq('id', true).maybeSingle();
  if (error) throw error;
  return { receivableDays: data ? data.receivable_days : DEFAULT_RECEIVABLE_DAYS };
}

async function listCashflow(client) {
  await cashflowTables(client);
  const today = todayInSaoPaulo();
  const [balanceResult, settings, billsResult, seriesBillsResult, seriesResult, salesResult, settlementsResult, stateResult] = await Promise.all([
    client.from('cashflow_balances').select(BALANCE_COLUMNS).order('balance_date', { ascending: false }).order('created_at', { ascending: false }).limit(1),
    cashflowSettings(client),
    client.from('bill_reminders').select('id, title, amount, due_date, paid_at').is('paid_at', null).limit(5000),
    client.from('bill_reminders').select('series_id, occurrence, amount').not('series_id', 'is', null).limit(10000),
    client.from('bill_series').select('id, title, amount, rule, starts_on, ends_on, max_count, occurrence_offset, last_occurrence, last_due_on, active').eq('active', true).limit(500),
    client.from('sales').select(SALE_COLUMNS).in('payment', ['a_receber', 'boleto']).neq('source', 'import').limit(20000),
    client.from('sale_settlements').select('sale_id').is('undone_at', null).limit(20000),
    client.from('dashboard_states').select('payload').eq('area', 'invoice').maybeSingle()
  ]);
  for (const result of [balanceResult, billsResult, seriesBillsResult, salesResult, settlementsResult, stateResult]) if (result.error) throw result.error;
  // Contas recorrentes são opcionais: sem a migração das séries, a projeção segue sem elas.
  const series = seriesResult.error ? [] : seriesResult.data;
  const seriesBills = seriesBillsResult.data;
  const settled = new Set(settlementsResult.data.map(row => row.sale_id));
  const payload = stateResult.data && stateResult.data.payload && typeof stateResult.data.payload === 'object' ? stateResult.data.payload : {};
  const latest = balanceResult.data[0];
  const result = buildCashflow({
    today,
    balance: latest ? { amount: Number(latest.amount), date: latest.balance_date, setByName: latest.set_by_name, setAt: latest.created_at } : null,
    receivableDays: settings.receivableDays,
    bills: billsResult.data,
    seriesBills,
    series,
    sales: salesResult.data.filter(sale => !settled.has(sale.id)).map(sale => ({ ...sale, total: saleTotal(sale) })),
    noteReceivables: Object.values(payload.receivables && typeof payload.receivables === 'object' ? payload.receivables : {}),
    incoming: payload.incoming && typeof payload.incoming === 'object' ? payload.incoming : {}
  });
  return result;
}

function duplicateKey(error) {
  return error && error.code === '23505';
}

const PERSON_COLUMNS = 'id, name, document, email, phone, birth_date, archived';

// Só números do CPF (11) ou do CNPJ (14).
function cleanDocument(value) {
  const digits = typeof value === 'string' ? value.replace(/\D/g, '') : '';
  return /^(\d{11}|\d{14})$/.test(digits) && !/^(\d)\1+$/.test(digits) ? digits : '';
}

// Dados da pessoa vindos do formulário, já conferidos. Em atualização parcial, só o que veio.
function parsePerson(body, partial) {
  const fields = {};
  const has = key => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
  if (!partial || has('name')) {
    const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
    if (name.length < 2 || name.length > 120) throw new PublicError(400, 'Informe o nome completo da pessoa.');
    fields.name = name;
  }
  if (!partial || has('document')) {
    const document = cleanDocument(body.document);
    if (!document) throw new PublicError(400, 'Informe um CPF (11 números) ou CNPJ (14 números) válido.');
    fields.document = document;
  }
  if (!partial || has('email')) {
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new PublicError(400, 'E-mail inválido.');
    if (email.length > 200) throw new PublicError(400, 'E-mail muito longo.');
    fields.email = email;
  }
  if (!partial || has('phone')) {
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    if (phone.length > 40) throw new PublicError(400, 'Telefone muito longo.');
    fields.phone = phone;
  }
  if (!partial || has('birthDate')) {
    const birthDate = body.birthDate || null;
    if (birthDate !== null && (!isValidIsoDate(birthDate) || birthDate > todayInSaoPaulo())) throw new PublicError(400, 'Data de nascimento inválida.');
    fields.birth_date = birthDate;
  }
  return fields;
}

// Campos do cadastro que vão para o histórico (sem nada que não seja da pessoa).
function personSnapshot(person) {
  return { name: person.name, document: person.document, email: person.email, phone: person.phone, birth_date: person.birth_date, archived: person.archived };
}

function publicPerson(person, access) {
  return {
    id: person.id,
    name: person.name,
    document: person.document,
    email: person.email,
    phone: person.phone,
    birthDate: person.birth_date,
    archived: person.archived,
    access: access
      ? {
          id: access.id,
          active: access.active,
          displayName: access.name,
          locked: Boolean(access.lockedUntil && new Date(access.lockedUntil).getTime() > Date.now())
        }
      : null
  };
}

async function listPeople(client) {
  const [peopleResult, directory] = await Promise.all([
    client.from('people').select(PERSON_COLUMNS).order('name'),
    employeeDirectory(client)
  ]);
  if (peopleResult.error) {
    if (missingTable(peopleResult.error)) throw new PublicError(503, 'Falta rodar a migração de pessoas no Supabase (20261212120000_people.sql).');
    throw peopleResult.error;
  }
  const accessByPerson = new Map(directory.map(entry => [entry.personId, entry]));
  return peopleResult.data
    .map(person => publicPerson(person, accessByPerson.get(person.id)))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

async function getPerson(client, id) {
  if (typeof id !== 'string' || !uuidPattern.test(id)) throw new PublicError(400, 'Pessoa inválida.');
  const { data, error } = await client.from('people').select(PERSON_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) throw new PublicError(404, 'Pessoa não encontrada. Atualize a lista.');
  return data;
}

async function personWithAccess(client, id) {
  const person = await getPerson(client, id);
  const directory = await employeeDirectory(client);
  return publicPerson(person, directory.find(entry => entry.personId === person.id));
}

// A pessoa tem contrato? Os contratos ficam na área "people" do painel (JSON), com o personId de cada um.
async function personHasContracts(client, personId) {
  const { data, error } = await client.from('dashboard_states').select('payload').eq('area', 'people').maybeSingle();
  if (error) throw error;
  const contracts = data && data.payload && Array.isArray(data.payload.contracts) ? data.payload.contracts : [];
  return contracts.some(contract => contract && contract.personId === personId);
}

// Desativa o acesso da pessoa ao app e derruba as sessões abertas.
async function deactivateAccessOf(client, personId) {
  const { data, error } = await client.from('sales_employees').select('id, session_version, active').eq('person_id', personId).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  const { error: updateError } = await client
    .from('sales_employees')
    .update({ active: false, session_version: data.session_version + 1 })
    .eq('id', data.id);
  if (updateError) throw updateError;
  // Só conta como alteração se o acesso estava ativo.
  return data.active !== false;
}

// ---------- Produtos: validação ----------
function productId(value) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw new PublicError(400, 'Produto inválido.');
  return value;
}

function shortText(value, max) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max + 1) : '';
}

// Confere os campos do produto. partial = alteração: só os campos enviados entram em values.
function parseProduct(body, partial) {
  const values = {};
  const has = name => body[name] !== undefined;
  if (!partial || has('name')) {
    const name = shortText(body.name, 80);
    if (!name || name.length > 80) throw new PublicError(400, 'Informe o nome do produto (até 80 caracteres).');
    if (FORMULA_START.test(name)) throw new PublicError(400, 'O nome não pode começar com =, +, - ou @.');
    values.name = name;
  }
  for (const [field, column, label] of [['unit', 'unit', 'a unidade'], ['unitPlural', 'unit_plural', 'a unidade no plural']]) {
    if (!partial || has(field)) {
      const unit = shortText(body[field], 20);
      if (!unit || unit.length > 20) throw new PublicError(400, `Informe ${label} (até 20 caracteres).`);
      values[column] = unit;
    }
  }
  if (!partial || has('defaultPrice')) {
    const price = body.defaultPrice === null || body.defaultPrice === '' || body.defaultPrice === undefined ? null : Math.round(Number(body.defaultPrice) * 100) / 100;
    if (price !== null && !(price >= 0 && price <= 100000)) throw new PublicError(400, 'O preço sugerido deve ficar entre 0 e 100.000.');
    values.default_price = price;
  }
  if (has('featured')) {
    if (typeof body.featured !== 'boolean') throw new PublicError(400, 'Destaque inválido.');
    values.featured = body.featured;
  }
  if (has('active')) {
    if (typeof body.active !== 'boolean') throw new PublicError(400, 'Situação inválida.');
    values.active = body.active;
  }
  if (has('group')) {
    const group = shortText(body.group, 40);
    if (group.length > 40) throw new PublicError(400, 'O grupo pode ter até 40 caracteres.');
    if (FORMULA_START.test(group)) throw new PublicError(400, 'O grupo não pode começar com =, +, - ou @.');
    values.product_group = group || null;
  }
  // Produto novo sem ordem vai para o fim da lista (os iniciais têm 10 e 20).
  if (!partial && !has('sortOrder')) values.sort_order = 100;
  if (has('sortOrder')) {
    const order = Number(body.sortOrder);
    if (!Number.isInteger(order) || order < 0 || order > 100000) throw new PublicError(400, 'A ordem deve ser um número inteiro de 0 a 100.000.');
    values.sort_order = order;
  }
  return { name: values.name, values };
}

function slugify(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'produto';
}

// Chave estável a partir do nome ("Cerveja lata" → cerveja-lata); com sufixo se já existir.
async function freeProductKey(client, name) {
  const base = slugify(name);
  const { data, error } = await client.from('products').select('key').like('key', `${base}%`).limit(200);
  if (error) throw error;
  const taken = new Set(data.map(row => row.key));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
  throw new PublicError(409, 'Já existe produto demais com esse nome.');
}

function productError(error) {
  if (error.code === '23505') return new PublicError(409, 'Já existe um produto com esse nome.');
  if (error.code === '23001') return new PublicError(409, error.message);
  return error;
}

// Registro do Financeiro (area 'finance'): o que mudou em vendas, produtos, conferências, baixas e planilhas.
const dayLabel = value => String(value || '').split('-').reverse().join('/');

function saleAuditView(sale) {
  return {
    sale_date: sale.sale_date,
    seller_name: sale.seller_name,
    address: sale.address,
    payment: sale.payment,
    payment_text: sale.payment_text || null,
    notes: sale.notes || null,
    region: sale.region || null,
    receipt: sale.receipt || null,
    total: saleTotal(sale),
    items: saleItems(sale).map(item => [item.product ? item.product.name : '', Number(item.qty), Number(item.unit_price)])
  };
}

function saleAuditEntry(sale, rest) {
  return { area: 'finance', entityType: 'sale', entityId: sale.id, label: `${sale.seller_name} · ${dayLabel(sale.sale_date)}`.slice(0, 200), meta: { sale_date: sale.sale_date }, ...rest };
}

const PRODUCT_AUDIT_FIELDS = ['name', 'unit', 'unit_plural', 'default_price', 'featured', 'product_group', 'active'];
function productAuditView(product) {
  return Object.fromEntries(PRODUCT_AUDIT_FIELDS.map(field => [field, product[field] === undefined ? null : product[field]]));
}

const actions = {
  async createPerson(client, body, user) {
    const fields = parsePerson(body, false);
    const { data, error } = await client.from('people').insert(fields).select(PERSON_COLUMNS).single();
    if (duplicateKey(error)) throw new PublicError(409, 'Já existe uma pessoa com este CPF/CNPJ.');
    if (error) throw error;
    await recordAudit(client, user, { entityType: 'person', entityId: data.id, personId: data.id, label: data.name, action: 'create', after: personSnapshot(data) });
    return { status: 201, body: { person: publicPerson(data, null) } };
  },

  async updatePerson(client, body, user) {
    const person = await getPerson(client, body.id);
    const fields = parsePerson(body, true);
    if (!Object.keys(fields).length) throw new PublicError(400, 'Nada para alterar.');
    const { error } = await client.from('people').update(fields).eq('id', person.id);
    if (duplicateKey(error)) throw new PublicError(409, 'Já existe uma pessoa com este CPF/CNPJ.');
    if (error) throw error;
    const changes = diffFields(person, { ...person, ...fields }, ['name', 'document', 'email', 'phone', 'birth_date']);
    await recordAudit(client, user, changes.map(change => ({
      entityType: 'person', entityId: person.id, personId: person.id, label: fields.name || person.name, field: change.field, before: change.before, after: change.after
    })));
    return { status: 200, body: { person: await personWithAccess(client, person.id) } };
  },

  // Arquivar tira a pessoa das listas, preserva contratos, ponto, pagamentos e vendas e desativa o acesso ao app.
  async archivePerson(client, body, user) {
    const person = await getPerson(client, body.id);
    const { error } = await client.from('people').update({ archived: true }).eq('id', person.id);
    if (error) throw error;
    const deactivated = await deactivateAccessOf(client, person.id);
    await recordAudit(client, user, [
      !person.archived && { entityType: 'person', entityId: person.id, personId: person.id, label: person.name, field: 'archived', before: person.archived, after: true },
      deactivated && { entityType: 'app_access', entityId: person.id, personId: person.id, label: person.name, field: 'active', before: true, after: false, meta: { reason: 'pessoa arquivada' } }
    ]);
    return { status: 200, body: { person: await personWithAccess(client, person.id) } };
  },

  // Desarquivar não reativa o acesso ao app: isso é decisão do administrador.
  async unarchivePerson(client, body, user) {
    const person = await getPerson(client, body.id);
    const { error } = await client.from('people').update({ archived: false }).eq('id', person.id);
    if (error) throw error;
    if (person.archived) await recordAudit(client, user, { entityType: 'person', entityId: person.id, personId: person.id, label: person.name, field: 'archived', before: person.archived, after: false });
    return { status: 200, body: { person: await personWithAccess(client, person.id) } };
  },

  // Exclusão definitiva só para cadastro feito por engano: sem contrato e sem vendas.
  async deletePerson(client, body, user) {
    const person = await getPerson(client, body.id);
    if (await personHasContracts(client, person.id)) {
      throw new PublicError(409, 'Esta pessoa tem contratos. Arquive em vez de excluir.');
    }
    const { data: access, error: accessError } = await client.from('sales_employees').select('id').eq('person_id', person.id).maybeSingle();
    if (accessError) throw accessError;
    if (access) {
      const { count, error: countError } = await client
        .from('sales').select('id', { count: 'exact', head: true }).eq('employee_id', access.id);
      if (countError) throw countError;
      if (count > 0) throw new PublicError(409, 'Esta pessoa tem vendas no app. Arquive em vez de excluir.');
      const { error: deleteAccessError } = await client.from('sales_employees').delete().eq('id', access.id);
      if (deleteAccessError) throw deleteAccessError;
    }
    const { error } = await client.from('people').delete().eq('id', person.id);
    if (error) throw error;
    await recordAudit(client, user, { entityType: 'person', entityId: person.id, personId: person.id, label: person.name, action: 'delete', before: personSnapshot(person) });
    return { status: 200, body: { deleted: true } };
  },

  // Libera o acesso da pessoa ao app de vendas (só administrador).
  async grantAccess(client, body, user) {
    if (!user.isAdmin) throw new PublicError(403, 'Somente administradores liberam o acesso ao app.');
    const person = await getPerson(client, body.personId);
    if (person.archived) throw new PublicError(409, 'Esta pessoa está arquivada. Desarquive antes de liberar o acesso.');
    if (!validPin(body.pin)) throw new PublicError(400, 'O PIN deve ter de 4 a 6 números.');
    const { error } = await client.from('sales_employees').insert({ person_id: person.id, pin_hash: hashPin(body.pin) });
    if (duplicateKey(error)) throw new PublicError(409, 'Esta pessoa já tem acesso ao app. Use "Redefinir PIN".');
    if (error) throw error;
    await recordAudit(client, user, { entityType: 'app_access', entityId: person.id, personId: person.id, label: person.name, action: 'create', after: { active: true } });
    return { status: 201, body: { person: await personWithAccess(client, person.id) } };
  },

  async updateAccess(client, body, user) {
    if (!user.isAdmin) throw new PublicError(403, 'Somente administradores gerenciam o acesso ao app.');
    if (typeof body.id !== 'string' || !uuidPattern.test(body.id)) throw new PublicError(400, 'Acesso inválido.');
    const { data: current, error: readError } = await client
      .from('sales_employees').select('id, person_id, session_version, active').eq('id', body.id).maybeSingle();
    if (readError) throw readError;
    if (!current) throw new PublicError(404, 'Acesso não encontrado.');

    const update = {};
    let endSessions = false;
    if (body.pin !== undefined) {
      if (!validPin(body.pin)) throw new PublicError(400, 'O PIN deve ter de 4 a 6 números.');
      update.pin_hash = hashPin(body.pin);
      update.failed_attempts = 0;
      update.locked_until = null;
      update.lock_strikes = 0;
      endSessions = true;
    }
    if (body.active !== undefined) {
      if (typeof body.active !== 'boolean') throw new PublicError(400, 'Situação inválida.');
      if (body.active && (await getPerson(client, current.person_id)).archived) {
        throw new PublicError(409, 'Esta pessoa está arquivada. Desarquive antes de reativar o acesso.');
      }
      update.active = body.active;
      if (!body.active) endSessions = true;
    }
    if (!Object.keys(update).length) throw new PublicError(400, 'Nada para alterar.');
    if (endSessions) update.session_version = current.session_version + 1;

    const { error } = await client.from('sales_employees').update(update).eq('id', body.id);
    if (error) throw error;
    const accessPerson = await getPerson(client, current.person_id);
    const accessBase = { entityType: 'app_access', entityId: current.person_id, personId: current.person_id, label: accessPerson.name };
    await recordAudit(client, user, [
      // O PIN nunca vai para o histórico, só o fato de ter sido redefinido.
      body.pin !== undefined && { ...accessBase, field: 'pin', before: null, after: 'redefinido' },
      body.active !== undefined && body.active !== current.active && { ...accessBase, field: 'active', before: current.active, after: body.active }
    ]);
    return { status: 200, body: { person: await personWithAccess(client, current.person_id) } };
  },

  // ---------- Cadastro de produtos (Configurações > Produtos) ----------
  async createProduct(client, body, user) {
    const fields = parseProduct(body, false);
    const key = await freeProductKey(client, fields.name);
    const { data, error } = await client.from('products').insert({ key, ...fields.values }).select(PRODUCT_COLUMNS).single();
    if (error) throw productError(error);
    await recordAudit(client, user, { area: 'finance', entityType: 'product', entityId: data.id, label: data.name, action: 'create', after: productAuditView(data) });
    return { status: 201, body: { product: publicProduct(data) } };
  },

  async updateProduct(client, body, user) {
    const id = productId(body.id);
    const fields = parseProduct(body, true);
    if (!Object.keys(fields.values).length) throw new PublicError(400, 'Nada para alterar.');
    const { data: previous } = await client.from('products').select(PRODUCT_COLUMNS).eq('id', id).maybeSingle();
    const { data, error } = await client.from('products').update(fields.values).eq('id', id).select(PRODUCT_COLUMNS).maybeSingle();
    if (error) throw productError(error);
    if (!data) throw new PublicError(404, 'Produto não encontrado. Atualize a lista.');
    if (previous) {
      await recordAudit(client, user, diffFields(productAuditView(previous), productAuditView(data), PRODUCT_AUDIT_FIELDS).map(change => ({
        area: 'finance', entityType: 'product', entityId: data.id, label: data.name, ...change
      })));
    }
    return { status: 200, body: { product: publicProduct(data) } };
  },

  // Produto sem nenhuma venda e que não é inicial pode ser apagado; os outros só se desativam.
  async deleteProduct(client, body, user) {
    const id = productId(body.id);
    const { data: previous } = await client.from('products').select(PRODUCT_COLUMNS).eq('id', id).maybeSingle();
    const { data, error } = await client.from('products').delete().eq('id', id).select('id');
    if (error && error.code === '23503') throw new PublicError(409, 'Este produto já tem vendas. Desative em vez de apagar.');
    if (error) throw productError(error);
    if (!data.length) throw new PublicError(404, 'Produto não encontrado. Atualize a lista.');
    if (previous) await recordAudit(client, user, { area: 'finance', entityType: 'product', entityId: id, label: previous.name, action: 'delete', before: productAuditView(previous) });
    return { status: 200, body: { deleted: true } };
  },

  async updateSale(client, body, user) {
    const current = await getSale(client, body.id);
    if (current.source === 'import') throw new PublicError(400, 'Venda importada não é editada aqui. Corrija o arquivo e anexe de novo.');
    // Produto desativado só continua valendo nos itens que a venda já tinha.
    const keepIds = saleItems(current).map(item => item.product_id);
    const parsed = parseSaleInput(body, await loadProducts(client), { keepIds });
    if (parsed.error) throw new PublicError(400, parsed.error);
    // Venda de um funcionário do app: o nome vem da pessoa e não é editado aqui.
    const sellerName = current.employee_id ? current.seller_name : cleanName(body.sellerName);
    if (!sellerName) throw new PublicError(400, 'Informe o nome do funcionário da venda.');
    // Cabeçalho e itens trocam juntos, numa transação só (função update_sale do banco).
    const { error } = await client.rpc('update_sale', {
      p_sale: current.id,
      p_fields: { ...parsed.sale, seller_name: sellerName },
      p_items: parsed.items
    });
    if (error) throw error;
    const data = await getSale(client, current.id);
    await reopenClosings(client, current.employee_id, [current.sale_date, data.sale_date]);
    const beforeView = saleAuditView(current);
    const afterView = saleAuditView(data);
    await recordAudit(client, user, diffFields(beforeView, afterView, Object.keys(afterView)).map(change => saleAuditEntry(data, change)));
    // A fila de backup (trigger do banco) leva a correção para a planilha.
    return { status: 200, body: { sale: publicSale(data) } };
  },

  // Manda a venda de novo para a fila do backup (ex.: venda que ficou com erro depois de várias tentativas).
  async resyncSale(client, body) {
    const sale = await getSale(client, body.id);
    if (sale.sheet_status === 'skipped') throw new PublicError(400, 'Esta venda não é enviada para a planilha.');
    const { error: queueError } = await client.from('sheet_outbox').insert({ sale_id: sale.id, op: 'upsert' });
    if (queueError) throw queueError;
    // O envio que tinha falhado sai da lista de falhas: o novo item o substitui (senão o aviso de falha nunca zera).
    const { error: supersedeError } = await client.from('sheet_outbox')
      .update({ status: 'superseded', updated_at: new Date().toISOString() })
      .eq('sale_id', sale.id).eq('op', 'upsert').eq('status', 'dead');
    if (supersedeError) throw supersedeError;
    const { data, error } = await client.from('sales').update({ sheet_status: 'pending', sheet_error: null }).eq('id', sale.id).select(SALE_COLUMNS).single();
    if (error) throw error;
    return { status: 200, body: { sale: publicSale(data) } };
  },

  // Tela "Fila da planilha" (só administrador): reenvia um item da fila que falhou.
  async resendQueueItem(client, body, user) {
    return resendItem(client, body, user);
  },

  // A venda sai do banco na hora; o trigger põe a exclusão na fila e o worker tira a linha da planilha.
  async deleteSale(client, body, user) {
    const sale = await getSale(client, body.id);
    if (sale.source === 'import') throw new PublicError(400, 'Venda importada: remova a planilha inteira em Vendas > Planilhas.');
    const { error } = await client.from('sales').delete().eq('id', sale.id);
    if (error) throw error;
    // Envio que tinha falhado de uma venda que já não existe não tem mais o que enviar: sai da lista de falhas.
    const { error: supersedeError } = await client.from('sheet_outbox')
      .update({ status: 'superseded', updated_at: new Date().toISOString() })
      .eq('sale_id', sale.id).eq('op', 'upsert').eq('status', 'dead');
    if (supersedeError) throw supersedeError;
    await reopenClosings(client, sale.employee_id, [sale.sale_date]);
    await recordAudit(client, user, saleAuditEntry(sale, { action: 'delete', before: saleAuditView(sale) }));
    return { status: 200, body: { deleted: true } };
  },

  // ---------- Importação de arquivos (Vendas > Anexar planilhas) ----------
  // O navegador lê o arquivo e manda as linhas em pedaços: importSalesBegin cria o lote,
  // importSalesChunk grava cada pedaço (invisível para o painel até o fim) e importSalesFinish
  // libera o lote, trocando o anterior de mesmo nome e descartando linhas que já existem em outro lote.
  async importSalesBegin(client, body, user) {
    const name = importBatchName(body.name);
    if (!name) throw new PublicError(400, 'Informe o nome do arquivo.');
    // Lotes abandonados com o mesmo nome (importação interrompida) saem antes de começar outro.
    const { error: cleanError } = await client.from('sales_imports').delete().eq('status', 'incomplete').eq('name', name);
    if (cleanError) throw cleanError;
    const { data, error } = await client
      .from('sales_imports')
      .insert({ name, mirror_to_sheet: body.mirror !== false, created_by: user.id, created_by_name: user.name })
      .select('id')
      .single();
    if (error) throw error;
    await recordAudit(client, user, { area: 'finance', entityType: 'sales_import', entityId: data.id, label: name, action: 'create', after: { name, mirror: body.mirror !== false }, meta: { stage: 'begin' } });
    return { status: 201, body: { batchId: data.id } };
  },

  async importSalesChunk(client, body) {
    if (typeof body.batchId !== 'string' || !uuidPattern.test(body.batchId)) throw new PublicError(400, 'Importação inválida.');
    if (!Array.isArray(body.rows) || !body.rows.length) throw new PublicError(400, 'Nenhuma linha para importar.');
    if (body.rows.length > MAX_CHUNK_ROWS) throw new PublicError(400, `Envie no máximo ${MAX_CHUNK_ROWS} linhas por vez.`);
    const { data: batch, error: batchError } = await client.from('sales_imports').select('id, status').eq('id', body.batchId).maybeSingle();
    if (batchError) throw batchError;
    if (!batch || batch.status !== 'incomplete') throw new PublicError(409, 'Esta importação já foi concluída ou cancelada. Anexe o arquivo de novo.');
    const { data: initial, error: productError } = await client.from('products').select('id, key').in('key', [ICE_KEY, WATER_KEY]);
    if (productError) throw productError;
    const productIds = Object.fromEntries(initial.map(product => [product.key, product.id]));
    if (!productIds[ICE_KEY] || !productIds[WATER_KEY]) throw new PublicError(500, 'Produtos iniciais ausentes. Rode a migração de produtos no Supabase.');
    const { valid, skipped } = normalizeChunk(body.rows, batch.id, productIds);
    if (valid.length) {
      let error = null;
      try {
        await insertSales(client, valid);
      } catch (insertError) {
        error = insertError;
      }
      if (error && error.code === '23505') {
        // Duas linhas com a mesma chave (o arquivo é mais sujo do que o previsto): grava uma a uma e
        // numera de novo as repetidas, em vez de perder o pedaço inteiro.
        for (const row of valid) await insertImportRow(client, row);
      } else if (error) {
        throw error;
      }
    }
    return { status: 200, body: { inserted: valid.length, skipped } };
  },

  async importSalesFinish(client, body, user) {
    if (typeof body.batchId !== 'string' || !uuidPattern.test(body.batchId)) throw new PublicError(400, 'Importação inválida.');
    const { data, error } = await client.rpc('finish_sales_import', { p_batch: body.batchId });
    if (error) throw error;
    if (data && data.notFound) throw new PublicError(409, 'Esta importação já foi concluída ou cancelada. Anexe o arquivo de novo.');
    const { data: batch } = await client.from('sales_imports').select('name, row_count').eq('id', body.batchId).maybeSingle();
    await recordAudit(client, user, { area: 'finance', entityType: 'sales_import', entityId: body.batchId, label: batch ? batch.name : '', field: 'status', before: 'enviando', after: 'concluída', meta: { rows: batch ? batch.row_count : null } });
    return { status: 200, body: data };
  },

  // Remove o lote inteiro (concluído ou não); as vendas dele saem do banco e, se o lote ia para a planilha, de lá também.
  async importSalesRemove(client, body, user) {
    if (typeof body.batchId !== 'string' || !uuidPattern.test(body.batchId)) throw new PublicError(400, 'Importação inválida.');
    const { data: batch } = await client.from('sales_imports').select('name, row_count, status').eq('id', body.batchId).maybeSingle();
    const { data, error } = await client.from('sales_imports').delete().eq('id', body.batchId).select('id');
    if (error) throw error;
    if (!data.length) throw new PublicError(404, 'Planilha não encontrada. Atualize a lista.');
    await recordAudit(client, user, { area: 'finance', entityType: 'sales_import', entityId: body.batchId, label: batch ? batch.name : '', action: 'delete', before: batch ? { name: batch.name, rows: batch.row_count, status: batch.status } : null });
    return { status: 200, body: { removed: true } };
  },

  // Registra (ou corrige) quanto dinheiro o entregador entregou no dia.
  async confirmClosing(client, body, user) {
    if (typeof body.employeeId !== 'string' || !uuidPattern.test(body.employeeId)) throw new PublicError(400, 'Funcionário inválido.');
    const date = closingDate(body.date);
    const delivered = typeof body.delivered === 'number' ? Math.round(body.delivered * 100) / 100 : NaN;
    if (!Number.isFinite(delivered) || delivered < 0 || delivered > 10000000) throw new PublicError(400, 'Informe quanto foi entregue em dinheiro.');
    const notes = typeof body.notes === 'string' ? body.notes.trim().replace(/\s+/g, ' ') : '';
    if (notes.length > 300) throw new PublicError(400, 'A observação pode ter até 300 caracteres.');
    await closingTable(client);

    const [directory, { data: sales, error: salesError }] = await Promise.all([
      employeeDirectory(client),
      client.from('sales').select(SALE_COLUMNS).eq('employee_id', body.employeeId).eq('sale_date', date).limit(5000)
    ]);
    if (salesError) throw salesError;
    const employee = directory.find(entry => entry.id === body.employeeId);
    if (!employee) throw new PublicError(404, 'Funcionário não encontrado. Atualize a lista.');
    if (!sales.length) throw new PublicError(400, `${employee.name} não tem vendas nesse dia.`);
    // O esperado é calculado agora, no servidor: se entrou ou mudou alguma venda desde que a tela abriu, vale o novo.
    const expected = summarizeDay(sales).cash;
    if (Math.round(delivered * 100) !== Math.round(expected * 100) && !notes) {
      throw new PublicError(400, `Há diferença entre o entregue e o esperado (R$ ${expected.toFixed(2).replace('.', ',')}). Explique na observação.`);
    }
    const { data: previousClosing } = await client.from('sales_closings').select('delivered_cash, expected_cash, notes').eq('employee_id', employee.id).eq('closing_date', date).maybeSingle();
    const { data, error } = await client
      .from('sales_closings')
      .upsert({
        employee_id: employee.id,
        seller_name: employee.name,
        closing_date: date,
        expected_cash: expected,
        delivered_cash: delivered,
        notes,
        needs_review: false,
        confirmed_by: user.id,
        confirmed_by_name: user.name,
        confirmed_at: new Date().toISOString()
      }, { onConflict: 'employee_id,closing_date' })
      .select(CLOSING_COLUMNS)
      .single();
    if (error) throw error;
    await recordAudit(client, user, {
      area: 'finance', entityType: 'closing', entityId: `${employee.id}|${date}`, label: `${employee.name} · ${dayLabel(date)}`,
      action: previousClosing ? 'update' : 'create',
      before: previousClosing ? { expected: Number(previousClosing.expected_cash), delivered: Number(previousClosing.delivered_cash), notes: previousClosing.notes || null } : null,
      after: { expected, delivered, notes: notes || null }, meta: { date, employee_id: employee.id }
    });
    return { status: 200, body: { closing: publicClosing(data, true) } };
  },

  // Baixa de uma venda á receber: data e forma do recebimento e quem deu a baixa.
  // A forma de pagamento da venda continua a_receber.
  async settleSale(client, body, user) {
    const sale = await getSale(client, body.saleId);
    if (sale.payment !== 'a_receber') throw new PublicError(400, 'Essa venda não é á receber. Atualize a lista.');
    const receivedOn = body.receivedOn;
    if (!isValidIsoDate(receivedOn)) throw new PublicError(400, 'Informe a data do recebimento.');
    if (receivedOn > todayInSaoPaulo()) throw new PublicError(400, 'A data do recebimento não pode ser depois de hoje.');
    if (receivedOn < sale.sale_date) throw new PublicError(400, 'A data do recebimento não pode ser antes da venda.');
    if (!SETTLEMENT_METHODS.has(body.method)) throw new PublicError(400, 'Escolha a forma do recebimento.');
    await settlementTable(client);
    const { data, error } = await client
      .from('sale_settlements')
      .insert({
        sale_id: sale.id,
        received_on: receivedOn,
        method: body.method,
        settled_by: user.id,
        settled_by_name: user.name
      })
      .select(SETTLEMENT_COLUMNS)
      .single();
    if (error && error.code === '23505') throw new PublicError(409, 'Essa venda já teve baixa. Atualize a lista.');
    if (error) throw error;
    await recordAudit(client, user, saleAuditEntry(sale, { entityType: 'settlement', entityId: data.id, action: 'create', after: { received_on: receivedOn, method: body.method, total: saleTotal(sale) }, meta: { sale_id: sale.id, sale_date: sale.sale_date } }));
    return { status: 201, body: { settlement: { id: data.id, saleId: data.sale_id, receivedOn: data.received_on, method: data.method, settledByName: data.settled_by_name, settledAt: data.settled_at } } };
  },

  // Saldo de hoje (caixa + banco), com a data a que ele se refere. Cada lançamento fica no histórico.
  async saveCashflowBalance(client, body, user) {
    const amount = typeof body.amount === 'number' ? Math.round(body.amount * 100) / 100 : NaN;
    if (!Number.isFinite(amount) || Math.abs(amount) >= 1e11) throw new PublicError(400, 'Informe o valor do saldo.');
    const date = body.date === undefined ? todayInSaoPaulo() : body.date;
    if (!isValidIsoDate(date)) throw new PublicError(400, 'Data do saldo inválida.');
    if (date > todayInSaoPaulo()) throw new PublicError(400, 'A data do saldo não pode ser depois de hoje.');
    await cashflowTables(client);
    const { error } = await client.from('cashflow_balances')
      .insert({ amount, balance_date: date, set_by: user.id, set_by_name: user.name });
    if (error) throw error;
    await recordAudit(client, user, { area: 'finance', entityType: 'cashflow', entityId: `balance|${date}`, label: `Saldo de ${dayLabel(date)}`, action: 'create', after: { amount, date } });
    return { status: 201, body: await listCashflow(client) };
  },

  async saveCashflowSettings(client, body, user) {
    const days = body.receivableDays;
    if (!Number.isInteger(days) || days < 0 || days > 365) throw new PublicError(400, 'O prazo deve ser de 0 a 365 dias.');
    await cashflowTables(client);
    const { data: previousSettings } = await client.from('cashflow_settings').select('receivable_days').eq('id', true).maybeSingle();
    const { error } = await client.from('cashflow_settings')
      .upsert({ id: true, receivable_days: days, updated_by_name: user.name, updated_at: new Date().toISOString() });
    if (error) throw error;
    if (!previousSettings || previousSettings.receivable_days !== days) {
      await recordAudit(client, user, { area: 'finance', entityType: 'cashflow', entityId: 'settings', label: 'Prazo de recebimento', field: 'receivable_days', before: previousSettings ? previousSettings.receivable_days : null, after: days });
    }
    return { status: 200, body: await listCashflow(client) };
  },

  // Desfaz uma baixa dada por engano. A linha fica guardada, com quem desfez e quando.
  async undoSettlement(client, body, user) {
    if (typeof body.id !== 'string' || !uuidPattern.test(body.id)) throw new PublicError(400, 'Baixa inválida.');
    await settlementTable(client);
    const { data, error } = await client
      .from('sale_settlements')
      .update({ undone_at: new Date().toISOString(), undone_by: user.id, undone_by_name: user.name })
      .eq('id', body.id)
      .is('undone_at', null)
      .select('id, sale_id, received_on, method');
    if (error) throw error;
    if (!data.length) throw new PublicError(404, 'Essa baixa já foi desfeita. Atualize a lista.');
    const { data: settledSale } = await client.from('sales').select('id, sale_date, seller_name').eq('id', data[0].sale_id).maybeSingle();
    await recordAudit(client, user, { area: 'finance', entityType: 'settlement', entityId: body.id, label: settledSale ? `${settledSale.seller_name} · ${dayLabel(settledSale.sale_date)}` : '', field: 'status', before: 'recebida', after: 'desfeita', meta: { sale_id: data[0].sale_id, received_on: data[0].received_on, method: data[0].method } });
    return { status: 200, body: { undone: true } };
  },

  // Desfaz a conferência (ex.: conferiu o vendedor errado). O vendedor volta a poder lançar vendas nesse dia.
  async reopenClosing(client, body, user) {
    if (typeof body.employeeId !== 'string' || !uuidPattern.test(body.employeeId)) throw new PublicError(400, 'Funcionário inválido.');
    if (!isValidIsoDate(body.date)) throw new PublicError(400, 'Data inválida.');
    await closingTable(client);
    const { data: removed, error } = await client.from('sales_closings').delete().eq('employee_id', body.employeeId).eq('closing_date', body.date).select('seller_name, expected_cash, delivered_cash, notes');
    if (error) throw error;
    if (removed && removed.length) {
      const row = removed[0];
      await recordAudit(client, user, { area: 'finance', entityType: 'closing', entityId: `${body.employeeId}|${body.date}`, label: `${row.seller_name} · ${dayLabel(body.date)}`, action: 'delete', before: { expected: Number(row.expected_cash), delivered: Number(row.delivered_cash), notes: row.notes || null }, meta: { date: body.date, employee_id: body.employeeId } });
    }
    return { status: 200, body: { reopened: true } };
  }
};

const FINANCE_ACTIONS = new Set(['importSalesBegin', 'importSalesChunk', 'importSalesFinish', 'importSalesRemove', 'confirmClosing', 'reopenClosing', 'settleSale', 'undoSettlement', 'saveCashflowBalance', 'saveCashflowSettings']);
const PEOPLE_ACTIONS = new Set(['createPerson', 'updatePerson', 'archivePerson', 'unarchivePerson', 'deletePerson']);

// Grava uma linha importada; se a chave já existir, troca o número da ocorrência (sufixo depois do ":").
async function insertImportRow(client, row) {
  const [hash, occurrence] = row.sale.dedupe_key.split(':');
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = { ...row, sale: { ...row.sale, dedupe_key: `${hash}:${Number(occurrence) + attempt}` } };
    try {
      await insertSales(client, [candidate]);
      return;
    } catch (error) {
      if (error.code !== '23505') throw error;
    }
  }
  throw new PublicError(409, 'Há linhas repetidas demais no arquivo.');
}

// ---------- Vendas para o Resumo do painel ----------
// Todas as vendas visíveis (app + lotes importados concluídos) de public.sales, em linhas curtas:
// [data, endereço, total, forma de pagamento, região, comprovante, origem, lote, itens]. Cada item é
// [chave do produto, quantidade, total, nome, unidade, unidade no plural, grupo].
async function listEntries(client) {
  const rows = [];
  const columns = 'sale_date, address, payment, payment_text, total_amount, region, receipt, source, import_batch_id, batch:import_batch_id(name, status), items:sale_items(qty, unit_price, product:products(key, name, unit, unit_plural, product_group))';
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client
      .from('sales')
      .select(columns)
      .order('sale_date', { ascending: false })
      .order('id')
      .range(from, from + 999);
    if (error) throw error;
    data.forEach(sale => {
      if (sale.source === 'import' && (!sale.batch || sale.batch.status !== 'complete')) return;
      const total = saleTotal(sale);
      const items = saleItems(sale);
      // Linha: [data, endereço, total, pagamento, região, comprovante, origem, lote, itens]. Cada item (o Lucro mensal
      // e as vendas leem daqui): [chave do produto, quantidade, total, nome, unidade, unidade no plural, grupo].
      rows.push([
        sale.sale_date,
        sale.address,
        total,
        sale.payment === 'outro' && sale.payment_text ? sale.payment_text : paymentText(sale.payment),
        sale.region || '',
        sale.receipt || '',
        sale.source === 'import' ? sale.batch.name : '',
        sale.import_batch_id || '',
        items.map(item => [item.product ? item.product.key : '', Number(item.qty), Math.round(Number(item.qty) * Number(item.unit_price) * 100) / 100, item.product ? item.product.name : '', item.product ? item.product.unit : '', item.product ? item.product.unit_plural : '', item.product ? item.product.product_group || '' : ''])
      ]);
    });
    if (data.length < 1000) break;
  }
  return rows;
}

// Situação do backup na planilha: fila, erros e o endereço do app dos funcionários.
async function backupStatus(client) {
  // Só as vendas: o envio das despesas tem a sua própria situação (aviso em Financeiro > Despesas e tela da fila).
  // Antes da migração das despesas a coluna entity não existe e a fila só tem vendas.
  let salesOnly = true;
  const saleQuery = query => (salesOnly ? query.eq('entity', 'sale') : query);
  const counts = {};
  for (const status of ['pending', 'processing', 'dead']) {
    let { count, error } = await saleQuery(client.from('sheet_outbox').select('id', { count: 'exact', head: true }).eq('status', status));
    if (error && salesOnly && (error.code === '42703' || /entity/i.test(error.message || ''))) {
      salesOnly = false;
      ({ count, error } = await client.from('sheet_outbox').select('id', { count: 'exact', head: true }).eq('status', status));
    }
    if (error) throw error;
    counts[status] = count || 0;
  }
  const { data, error } = await saleQuery(client.from('sheet_outbox').select('sent_at').eq('status', 'sent')).order('sent_at', { ascending: false }).limit(1);
  if (error) throw error;
  return { pending: counts.pending + counts.processing, dead: counts.dead, lastSentAt: data.length ? data[0].sent_at : null, configured: sheetConfigured() };
}

async function listImports(client) {
  const { data, error } = await client
    .from('sales_imports')
    .select('id, name, status, mirror_to_sheet, row_count, created_by_name, created_at, completed_at')
    .eq('status', 'complete')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  return data.map(batch => ({
    id: batch.id,
    name: batch.name,
    rows: batch.row_count,
    mirrorToSheet: batch.mirror_to_sheet,
    createdByName: batch.created_by_name,
    createdAt: batch.created_at
  }));
}

async function listSales(client, month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new PublicError(400, 'Mês inválido.');
  const start = `${month}-01`;
  if (!isValidIsoDate(start)) throw new PublicError(400, 'Mês inválido.');
  const [year, monthNumber] = month.split('-').map(Number);
  const next = monthNumber === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`;
  const [{ data, error }, directory] = await Promise.all([
    client
      .from('sales')
      .select(SALE_COLUMNS)
      .gte('sale_date', start)
      .lt('sale_date', next)
      .neq('source', 'import')
      .order('sale_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(5000),
    employeeDirectory(client)
  ]);
  if (error) throw error;
  // O nome mostrado é o atual da pessoa (o gravado na venda fica só para quem não tem mais cadastro).
  const names = new Map(directory.map(employee => [employee.id, employee.name]));
  return {
    sales: data.map(sale => ({ ...publicSale(sale), sellerName: names.get(sale.employee_id) || sale.seller_name })),
    total: Math.round(data.reduce((sum, sale) => sum + saleTotal(sale), 0) * 100) / 100
  };
}

module.exports = async function handler(request, response) {
  baseHeaders(response);
  if (!['GET', 'POST'].includes(request.method)) {
    response.setHeader('Allow', 'GET, POST');
    sendError(response, 405, 'Método não permitido.');
    return;
  }
  if (request.method === 'POST' && !/^application\/json\b/i.test(request.headers['content-type'] || '')) {
    sendError(response, 415, 'Formato de requisição inválido.');
    return;
  }

  try {
    const client = createAdminClient();
    const view = request.query && typeof request.query.view === 'string' ? request.query.view : '';
    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
    const area = request.method === 'GET'
      ? (view === 'entries' || view === 'products' || view === 'closing' || view === 'pendingClosings' || view === 'receivables' || view === 'cashflow' || view === 'expensesBackup' ? 'finance' : view === 'people' ? 'people' : null)
      : (FINANCE_ACTIONS.has(body.action) ? 'finance' : PEOPLE_ACTIONS.has(body.action) ? 'people' : null);
    const user = await requireUser(request, client, area);

    if (request.method === 'GET') {
      if (view === 'people') {
        response.status(200).json({ people: await listPeople(client), isAdmin: user.isAdmin });
        return;
      }
      if (view === 'cashflow') {
        response.status(200).json(await listCashflow(client));
        return;
      }
      if (view === 'receivables') {
        response.status(200).json(await listReceivables(client));
        return;
      }
      if (view === 'pendingClosings') {
        response.status(200).json(await listPendingClosings(client));
        return;
      }
      if (view === 'closing') {
        response.status(200).json(await listClosing(client, request.query.date));
        return;
      }
      // Fila da planilha: sem área, então só administrador passa por requireUser.
      if (view === 'sheetQueue') {
        response.status(200).json(await listQueue(client, request.query));
        return;
      }
      // Aviso em Financeiro > Despesas: o último envio das despesas falhou? Quem tem Financeiro vê o aviso;
      // o texto do erro e o link para a fila ficam com o administrador.
      if (view === 'expensesBackup') {
        const status = await expensesStatus(client, { includeError: user.isAdmin });
        response.status(200).json({ ok: true, failed: status.failed, status: status.status, available: status.available, sentAt: status.sentAt, isAdmin: user.isAdmin, lastError: status.lastError });
        return;
      }
      if (view === 'sheetExpenses') {
        response.status(200).json(await listExpenseQueue(client, request.query));
        return;
      }
      if (view === 'sheetLog') {
        response.status(200).json(await listLog(client, request.query));
        return;
      }
      if (view === 'products') {
        const products = await loadProducts(client);
        response.status(200).json({ products: [...products.values()].map(publicProduct) });
        return;
      }
      if (view === 'sales') {
        response.status(200).json(await listSales(client, request.query.month));
        return;
      }
      if (view === 'entries') {
        // Endereço do site dos funcionários (projeto separado no Vercel), só para mostrar o link.
        const appUrl = String(process.env.SALES_APP_URL || '').trim().replace(/\/+$/, '');
        const salesAppUrl = /^https:\/\/[a-z0-9.-]+$/i.test(appUrl) ? appUrl : null;
        const [rows, imports, backup] = await Promise.all([listEntries(client), listImports(client), backupStatus(client)]);
        response.status(200).json({ ok: true, rows, imports, backup, salesAppUrl });
        return;
      }
      throw new PublicError(400, 'Consulta inválida.');
    }

    const action = Object.prototype.hasOwnProperty.call(actions, body.action) ? actions[body.action] : null;
    if (!action) throw new PublicError(400, 'Ação inválida.');
    const result = await action(client, body, user);
    response.status(result.status).json(result.body);
  } catch (error) {
    handleFailure(response, error, 'Sales admin request failed:');
  }
};

module.exports.parseProduct = parseProduct;
module.exports.slugify = slugify;
