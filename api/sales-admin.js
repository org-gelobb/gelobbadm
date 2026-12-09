// Vendas do painel (login Google). Acesso master do app: só administradores.
// A leitura da planilha do app (view=rows) vale também para quem tem acesso ao Financeiro.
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
    .select('user_id, is_admin, permissions')
    .eq('user_id', authData.user.id)
    .maybeSingle();
  if (error) throw error;
  const canFinance = Boolean(profile && profile.permissions && profile.permissions.finance === true);
  if (!profile || !(profile.is_admin || (allowFinance && canFinance))) {
    throw new PublicError(403, allowFinance ? 'Sua conta não tem acesso ao Financeiro.' : 'Somente administradores gerenciam o app de vendas.');
  }
  return { isAdmin: profile.is_admin };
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
    return { status: 200, body: { deleted: true } };
  }
};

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
    const user = await requireUser(request, client, request.method === 'GET' && view === 'rows');

    if (request.method === 'GET') {
      if (view === 'employees') {
        const { data, error } = await client.from('sales_employees').select(EMPLOYEE_COLUMNS).order('name');
        if (error) throw error;
        response.status(200).json({ employees: data.map(publicEmployee) });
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

    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
    const action = Object.prototype.hasOwnProperty.call(actions, body.action) ? actions[body.action] : null;
    if (!action) throw new PublicError(400, 'Ação inválida.');
    const result = await action(client, body);
    response.status(result.status).json(result.body);
  } catch (error) {
    handleFailure(response, error, 'Sales admin request failed:');
  }
};
