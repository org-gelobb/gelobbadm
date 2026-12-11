// Vendas do painel (login Google). Acesso master do app: só administradores.
// A leitura da planilha do app (view=rows) e o fechamento do dia (view=closing, confirmClosing,
// pendingClosings, reopenClosing) e a baixa das vendas á receber (view=receivables, settleSale,
// undoSettlement) valem também para quem tem acesso ao Financeiro.
const {
  SALE_COLUMNS,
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
  todayInSaoPaulo,
  addDays,
  CLOSING_COLUMNS,
  summarizeDay,
  publicClosing,
  missingTable,
  sheetConfigured,
  callSheet,
  syncSaleToSheet,
  publicSale,
  handleFailure
} = require('./_lib/sales');

const EMPLOYEE_COLUMNS = 'id, name, active, created_at, locked_until';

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

async function requireUser(request, client, allowFinance) {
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
  const canFinance = Boolean(profile && profile.permissions && profile.permissions.finance === true);
  if (!profile || !(profile.is_admin || (allowFinance && canFinance))) {
    throw new PublicError(403, allowFinance ? 'Sua conta não tem acesso ao Financeiro.' : 'Somente administradores gerenciam o app de vendas.');
  }
  return {
    id: profile.user_id,
    isAdmin: profile.is_admin,
    name: String(profile.full_name || profile.username || profile.email || '').trim().slice(0, 80)
  };
}

function publicEmployee(employee) {
  return {
    id: employee.id,
    name: employee.name,
    active: employee.active,
    createdAt: employee.created_at,
    locked: Boolean(employee.locked_until && new Date(employee.locked_until).getTime() > Date.now())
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
    client.from('sales').select(SALE_COLUMNS).eq('sale_date', date).order('created_at').limit(5000),
    client.from('sales_closings').select(CLOSING_COLUMNS).eq('closing_date', date),
    client.from('sales_employees').select('id, name')
  ]);
  for (const result of [salesResult, closingsResult, employeesResult]) if (result.error) throw result.error;
  const names = new Map(employeesResult.data.map(employee => [employee.id, employee.name]));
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

// Dias com venda e sem conferência (ou reabertos) nos últimos PENDING_DAYS dias, incluindo hoje.
// A janela é limitada porque as vendas de antes do fechamento existir nunca foram conferidas.
const PENDING_DAYS = 30;

async function listPendingClosings(client) {
  await closingTable(client);
  const today = todayInSaoPaulo();
  const from = addDays(today, -(PENDING_DAYS - 1));
  const [salesResult, closingsResult, employeesResult] = await Promise.all([
    client.from('sales').select('employee_id, seller_name, sale_date').not('employee_id', 'is', null)
      .gte('sale_date', from).lte('sale_date', today).limit(20000),
    client.from('sales_closings').select('employee_id, closing_date, needs_review').not('employee_id', 'is', null)
      .gte('closing_date', from).lte('closing_date', today),
    client.from('sales_employees').select('id, name')
  ]);
  for (const result of [salesResult, closingsResult, employeesResult]) if (result.error) throw result.error;
  const names = new Map(employeesResult.data.map(employee => [employee.id, employee.name]));
  const closings = new Map(closingsResult.data.map(row => [`${row.closing_date}|${row.employee_id}`, row]));
  const days = new Map();
  salesResult.data.forEach(sale => {
    const key = `${sale.sale_date}|${sale.employee_id}`;
    const closing = closings.get(key);
    if (closing && !closing.needs_review) return;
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
    client.from('sales').select(SALE_COLUMNS).eq('payment', 'a_receber')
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

function duplicateName(error) {
  return error && error.code === '23505';
}

const actions = {
  async createEmployee(client, body) {
    const name = cleanName(body.name);
    if (!name) throw new PublicError(400, 'Informe o nome do funcionário (2 a 40 letras).');
    if (!validPin(body.pin)) throw new PublicError(400, 'O PIN deve ter de 4 a 6 números.');
    const { data, error } = await client
      .from('sales_employees')
      .insert({ name, pin_hash: hashPin(body.pin) })
      .select(EMPLOYEE_COLUMNS)
      .single();
    if (duplicateName(error)) throw new PublicError(409, 'Já existe um funcionário com esse nome.');
    if (error) throw error;
    return { status: 201, body: { employee: publicEmployee(data) } };
  },

  async updateEmployee(client, body) {
    if (typeof body.id !== 'string' || !uuidPattern.test(body.id)) throw new PublicError(400, 'Funcionário inválido.');
    const { data: current, error: readError } = await client
      .from('sales_employees').select('id, session_version').eq('id', body.id).maybeSingle();
    if (readError) throw readError;
    if (!current) throw new PublicError(404, 'Funcionário não encontrado.');

    const update = {};
    let endSessions = false;
    if (body.name !== undefined) {
      const name = cleanName(body.name);
      if (!name) throw new PublicError(400, 'Informe o nome do funcionário (2 a 40 letras).');
      update.name = name;
    }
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
      update.active = body.active;
      if (!body.active) endSessions = true;
    }
    if (!Object.keys(update).length) throw new PublicError(400, 'Nada para alterar.');
    if (endSessions) update.session_version = current.session_version + 1;

    const { data, error } = await client
      .from('sales_employees').update(update).eq('id', body.id).select(EMPLOYEE_COLUMNS).single();
    if (duplicateName(error)) throw new PublicError(409, 'Já existe um funcionário com esse nome.');
    if (error) throw error;
    return { status: 200, body: { employee: publicEmployee(data) } };
  },

  async deleteEmployee(client, body) {
    if (typeof body.id !== 'string' || !uuidPattern.test(body.id)) throw new PublicError(400, 'Funcionário inválido.');
    // As vendas continuam com o nome do funcionário gravado.
    const { error } = await client.from('sales_employees').delete().eq('id', body.id);
    if (error) throw error;
    return { status: 200, body: { deleted: true } };
  },

  async updateSale(client, body) {
    const current = await getSale(client, body.id);
    const parsed = parseSaleInput(body);
    if (parsed.error) throw new PublicError(400, parsed.error);
    const sellerName = cleanName(body.sellerName);
    if (!sellerName) throw new PublicError(400, 'Informe o nome do funcionário da venda.');
    const { data, error } = await client
      .from('sales')
      .update({ ...parsed.sale, seller_name: sellerName, sheet_status: 'pending', sheet_error: null })
      .eq('id', current.id)
      .select(SALE_COLUMNS)
      .single();
    if (error) throw error;
    await reopenClosings(client, current.employee_id, [current.sale_date, data.sale_date]);
    const synced = await syncSaleToSheet(client, data);
    return { status: 200, body: { sale: publicSale(synced) } };
  },

  async resyncSale(client, body) {
    const sale = await getSale(client, body.id);
    const synced = await syncSaleToSheet(client, sale);
    return { status: 200, body: { sale: publicSale(synced) } };
  },

  async deleteSale(client, body) {
    const sale = await getSale(client, body.id);
    // Tira da planilha antes de apagar do banco, para não sobrar linha sem dono.
    if (sale.sheet_status === 'synced' || sale.sheet_tab) {
      try {
        await callSheet('delete', { id: sale.id, hintTab: sale.sheet_tab || '' });
      } catch (error) {
        if (!body.force) {
          throw new PublicError(502, `Não consegui remover a linha da planilha (${error.message}). Nada foi excluído.`);
        }
      }
    }
    const { error } = await client.from('sales').delete().eq('id', sale.id);
    if (error) throw error;
    await reopenClosings(client, sale.employee_id, [sale.sale_date]);
    return { status: 200, body: { deleted: true } };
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

    const [{ data: employee, error: employeeError }, { data: sales, error: salesError }] = await Promise.all([
      client.from('sales_employees').select('id, name').eq('id', body.employeeId).maybeSingle(),
      client.from('sales').select(SALE_COLUMNS).eq('employee_id', body.employeeId).eq('sale_date', date).limit(5000)
    ]);
    if (employeeError) throw employeeError;
    if (salesError) throw salesError;
    if (!employee) throw new PublicError(404, 'Funcionário não encontrado. Atualize a lista.');
    if (!sales.length) throw new PublicError(400, `${employee.name} não tem vendas nesse dia.`);
    // O esperado é calculado agora, no servidor: se entrou ou mudou alguma venda desde que a tela abriu, vale o novo.
    const expected = summarizeDay(sales).cash;
    if (Math.round(delivered * 100) !== Math.round(expected * 100) && !notes) {
      throw new PublicError(400, `Há diferença entre o entregue e o esperado (R$ ${expected.toFixed(2).replace('.', ',')}). Explique na observação.`);
    }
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
    return { status: 201, body: { settlement: { id: data.id, saleId: data.sale_id, receivedOn: data.received_on, method: data.method, settledByName: data.settled_by_name, settledAt: data.settled_at } } };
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
      .select('id');
    if (error) throw error;
    if (!data.length) throw new PublicError(404, 'Essa baixa já foi desfeita. Atualize a lista.');
    return { status: 200, body: { undone: true } };
  },

  // Desfaz a conferência (ex.: conferiu o vendedor errado). O vendedor volta a poder lançar vendas nesse dia.
  async reopenClosing(client, body) {
    if (typeof body.employeeId !== 'string' || !uuidPattern.test(body.employeeId)) throw new PublicError(400, 'Funcionário inválido.');
    if (!isValidIsoDate(body.date)) throw new PublicError(400, 'Data inválida.');
    await closingTable(client);
    const { error } = await client.from('sales_closings').delete().eq('employee_id', body.employeeId).eq('closing_date', body.date);
    if (error) throw error;
    return { status: 200, body: { reopened: true } };
  }
};

const FINANCE_ACTIONS = new Set(['confirmClosing', 'reopenClosing', 'settleSale', 'undoSettlement']);

async function listSales(client, month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new PublicError(400, 'Mês inválido.');
  const start = `${month}-01`;
  if (!isValidIsoDate(start)) throw new PublicError(400, 'Mês inválido.');
  const [year, monthNumber] = month.split('-').map(Number);
  const next = monthNumber === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`;
  const { data, error } = await client
    .from('sales')
    .select(SALE_COLUMNS)
    .gte('sale_date', start)
    .lt('sale_date', next)
    .order('sale_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(5000);
  if (error) throw error;
  return {
    sales: data.map(publicSale),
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
    const allowFinance = request.method === 'GET'
      ? view === 'rows' || view === 'closing' || view === 'pendingClosings' || view === 'receivables'
      : FINANCE_ACTIONS.has(body.action);
    const user = await requireUser(request, client, allowFinance);

    if (request.method === 'GET') {
      if (view === 'employees') {
        const { data, error } = await client.from('sales_employees').select(EMPLOYEE_COLUMNS).order('name');
        if (error) throw error;
        response.status(200).json({ employees: data.map(publicEmployee) });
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
      if (view === 'sales') {
        response.status(200).json(await listSales(client, request.query.month));
        return;
      }
      if (view === 'rows') {
        // Endereço do site dos funcionários (projeto separado no Vercel), só para mostrar o link.
        const appUrl = String(process.env.SALES_APP_URL || '').trim().replace(/\/+$/, '');
        const salesAppUrl = /^https:\/\/[a-z0-9.-]+$/i.test(appUrl) ? appUrl : null;
        if (!sheetConfigured()) {
          response.status(200).json({ configured: false, salesAppUrl });
          return;
        }
        try {
          const result = await callSheet('list');
          response.status(200).json({ configured: true, ok: true, name: result.name, url: result.url, rows: result.rows, salesAppUrl });
        } catch (error) {
          // Diagnóstico sem revelar a senha: tamanho e começo do hash do que o Vercel envia.
          const sent = String(process.env.SHEETS_WEBHOOK_SECRET).trim();
          const diagnostic = `senha no Vercel: ${sent.length} caracteres, código ${require('crypto').createHash('sha256').update(sent).digest('hex').slice(0, 8)}; endereço termina em …${String(process.env.SHEETS_WEBHOOK_URL).trim().slice(-14)}`;
          response.status(200).json({ configured: true, ok: false, error: error.message, diagnostic: user.isAdmin ? diagnostic : undefined, salesAppUrl });
        }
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
