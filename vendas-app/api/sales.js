// App de vendas dos funcionários: lista de nomes, entrada com PIN e registro de vendas.
const {
  SALE_COLUMNS,
  PublicError,
  uuidPattern,
  sendError,
  baseHeaders,
  createAdminClient,
  signSession,
  readSession,
  verifyPin,
  validPin,
  todayInSaoPaulo,
  addDays,
  parseSaleInput,
  saleTotal,
  syncSaleToSheet,
  publicSale,
  handleFailure
} = require('./_lib/sales');

const EMPLOYEE_BACKDATE_DAYS = 7;

async function getEmployeeFromSession(request, client) {
  const claims = readSession(request);
  if (!claims) return null;
  const { data, error } = await client
    .from('sales_employees')
    .select('id, name, active, session_version')
    .eq('id', claims.sub)
    .maybeSingle();
  if (error) throw error;
  if (!data || !data.active || data.session_version !== claims.v) return null;
  return data;
}

async function todaySummary(client, employee) {
  const today = todayInSaoPaulo();
  const { data, error } = await client
    .from('sales')
    .select(SALE_COLUMNS)
    .eq('employee_id', employee.id)
    .eq('sale_date', today)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return {
    date: today,
    count: data.length,
    total: Math.round(data.reduce((sum, sale) => sum + saleTotal(sale), 0) * 100) / 100,
    recent: data.slice(0, 5).map(publicSale)
  };
}

async function login(response, client, body) {
  const employeeId = typeof body.employeeId === 'string' ? body.employeeId : '';
  const pin = typeof body.pin === 'string' ? body.pin : '';
  if (!uuidPattern.test(employeeId) || !validPin(pin)) {
    sendError(response, 400, 'Escolha seu nome e digite o PIN de 4 a 6 números.');
    return;
  }
  // Reserva a tentativa no banco (com a linha travada) ANTES de conferir o PIN, para que
  // tentativas simultâneas não passem do limite. Veja 20261209120000_sales_login_lock.sql.
  const { data: rows, error } = await client.rpc('sales_begin_login', { p_employee_id: employeeId });
  if (error) throw error;
  const attempt = Array.isArray(rows) ? rows[0] : rows;
  if (!attempt || attempt.result === 'missing') {
    sendError(response, 401, 'Funcionário não encontrado ou desativado.');
    return;
  }
  if (attempt.result === 'locked') {
    sendError(response, 429, `Muitas tentativas erradas. Aguarde ${attempt.lock_minutes} minuto(s) ou peça ao administrador para redefinir seu PIN.`);
    return;
  }

  const employee = {
    id: employeeId,
    name: attempt.employee_name,
    session_version: attempt.employee_session_version
  };

  if (!verifyPin(pin, attempt.employee_pin_hash)) {
    sendError(response, 401, attempt.lock_minutes
      ? `PIN incorreto. Acesso bloqueado por ${attempt.lock_minutes} minutos.`
      : `PIN incorreto. Restam ${attempt.attempts_left} tentativa(s).`);
    return;
  }

  // PIN certo: zera o contador, tira o bloqueio da última rodada e o histórico de bloqueios.
  const { error: resetError } = await client
    .from('sales_employees')
    .update({ failed_attempts: 0, locked_until: null, lock_strikes: 0 })
    .eq('id', employee.id);
  if (resetError) throw resetError;
  response.status(200).json({
    token: signSession(employee),
    employee: { id: employee.id, name: employee.name },
    today: await todaySummary(client, employee)
  });
}

async function registerSale(response, client, employee, body) {
  const clientRef = typeof body.clientRef === 'string' && uuidPattern.test(body.clientRef) ? body.clientRef : null;
  if (!clientRef) {
    sendError(response, 400, 'Atualize a página e tente novamente.');
    return;
  }

  // Reenvio da mesma venda (internet instável): devolve a que já foi gravada.
  const { data: existing, error: existingError } = await client
    .from('sales')
    .select(SALE_COLUMNS)
    .eq('client_ref', clientRef)
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing) {
    if (existing.employee_id !== employee.id) {
      sendError(response, 409, 'Atualize a página e tente novamente.');
      return;
    }
    const synced = existing.sheet_status === 'synced' ? existing : await syncSaleToSheet(client, existing);
    response.status(200).json({ sale: publicSale(synced), today: await todaySummary(client, employee) });
    return;
  }

  const parsed = parseSaleInput(body);
  if (parsed.error) {
    sendError(response, 400, parsed.error);
    return;
  }
  const today = todayInSaoPaulo();
  if (parsed.sale.sale_date > today || parsed.sale.sale_date < addDays(today, -EMPLOYEE_BACKDATE_DAYS)) {
    sendError(response, 400, `A data da venda deve ser de hoje ou dos últimos ${EMPLOYEE_BACKDATE_DAYS} dias.`);
    return;
  }

  const { data: inserted, error } = await client
    .from('sales')
    .insert({ ...parsed.sale, client_ref: clientRef, employee_id: employee.id, seller_name: employee.name })
    .select(SALE_COLUMNS)
    .single();
  if (error) throw error;

  const synced = await syncSaleToSheet(client, inserted);
  response.status(201).json({ sale: publicSale(synced), today: await todaySummary(client, employee) });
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

    if (request.method === 'GET' && view === 'employees') {
      const { data, error } = await client
        .from('sales_employees')
        .select('id, name')
        .eq('active', true)
        .order('name');
      if (error) throw error;
      response.status(200).json({ employees: data });
      return;
    }

    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
    if (request.method === 'POST' && body.action === 'login') {
      await login(response, client, body);
      return;
    }

    const employee = await getEmployeeFromSession(request, client);
    if (!employee) {
      sendError(response, 401, 'Sua sessão terminou. Entre novamente com seu PIN.');
      return;
    }

    if (request.method === 'GET' && view === 'me') {
      response.status(200).json({ employee: { id: employee.id, name: employee.name }, today: await todaySummary(client, employee) });
      return;
    }
    if (request.method === 'POST' && body.action === 'sale') {
      await registerSale(response, client, employee, body);
      return;
    }
    throw new PublicError(400, 'Ação inválida.');
  } catch (error) {
    handleFailure(response, error, 'Sales request failed:');
  }
};
