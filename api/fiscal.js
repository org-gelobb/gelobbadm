// Notas fiscais pela Brasil NFe (login Google com acesso a Notas Fiscais, ou administrador).
// GET  ?view=config                         ambiente e se o token está configurado
// GET  ?view=sefaz                          status da SEFAZ para NF-e e NFC-e
// GET  ?view=notes&month=AAAA-MM[&kind=in]  notas emitidas (ou recebidas) no mês
// GET  ?view=file&key=CHAVE&type=pdf|xml    DANFE em PDF ou XML (binário)
// GET  ?view=products&q=…                   produtos cadastrados na Brasil NFe
// GET  ?view=taxes&model=55|65              grupos de tributação cadastrados na Brasil NFe
// GET  ?view=customers&q=…                  clientes (cadastro da Brasil NFe e Receita, pelo CNPJ)
// GET  ?view=cep&cep=…                      endereço e código IBGE pelo CEP
// POST { action: 'emit', … }                emite NF-e ou NFC-e
// POST { action: 'cancel', key, reason }    cancela uma nota autorizada
const {
  PublicError,
  sendError,
  baseHeaders,
  createAdminClient,
  createAuthClient,
  handleFailure
} = require('./_lib/sales');
const {
  PAYMENT_METHODS,
  fiscalConfigured,
  environment,
  environmentLabel,
  callBrasilNfe,
  collectErrors,
  collectWarnings,
  buildInvoice,
  buildCustomer,
  parseCancel,
  publicNote,
  publicEmission,
  publicCancel,
  text,
  digits
} = require('./_lib/brasilnfe');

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

async function requireInvoiceUser(request) {
  const match = (request.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
  if (!match) throw new PublicError(401, 'Faça login para continuar.');
  const { data: authData, error: authError } = await createAuthClient().auth.getUser(match[1]);
  if (authError && authError.status !== 401 && authError.status !== 403) throw authError;
  if (authError || !authData.user) throw new PublicError(401, 'Sua sessão expirou. Entre novamente.');
  if (!isGoogleSession(readTokenClaims(match[1]))) throw new PublicError(401, 'Entre com a sua conta Google.');
  const { data: profile, error } = await createAdminClient()
    .from('user_profiles')
    .select('user_id, email, is_admin, permissions')
    .eq('user_id', authData.user.id)
    .maybeSingle();
  if (error) throw error;
  const canInvoice = Boolean(profile && profile.permissions && profile.permissions.invoice === true);
  if (!profile || !(profile.is_admin || canInvoice)) throw new PublicError(403, 'Sua conta não tem acesso a Notas Fiscais.');
  return { id: profile.user_id, email: profile.email || '', isAdmin: profile.is_admin };
}

function publicCustomer(item) {
  const address = (item && item.Endereco) || {};
  return {
    id: item.IdCliente || item.Id || null,
    document: item.CpfCnpj ? digits(item.CpfCnpj) : '',
    name: item.Nome || item.NmCliente || '',
    tradeName: item.NomeFantasia || '',
    ie: item.Ie || '',
    ieIndicator: [1, 2, 9].includes(item.IndicadorIe) ? item.IndicadorIe : null,
    email: item.Email || '',
    phone: item.Telefone || '',
    status: item.Situacao || '',
    source: item.Fonte || 'local',
    address: {
      cep: address.Cep ? digits(address.Cep) : '',
      street: address.Logradouro || '',
      number: address.Numero || '',
      complement: address.Complemento || '',
      district: address.Bairro || '',
      cityCode: address.CodMunicipio ? String(address.CodMunicipio) : '',
      city: address.Municipio || '',
      uf: address.Uf || ''
    }
  };
}

const UF_NAMES = {
  ACRE: 'AC', ALAGOAS: 'AL', AMAPA: 'AP', AMAZONAS: 'AM', BAHIA: 'BA', CEARA: 'CE', 'DISTRITO FEDERAL': 'DF',
  'ESPIRITO SANTO': 'ES', GOIAS: 'GO', MARANHAO: 'MA', 'MATO GROSSO': 'MT', 'MATO GROSSO DO SUL': 'MS',
  'MINAS GERAIS': 'MG', PARA: 'PA', PARAIBA: 'PB', PARANA: 'PR', PERNAMBUCO: 'PE', PIAUI: 'PI',
  'RIO DE JANEIRO': 'RJ', 'RIO GRANDE DO NORTE': 'RN', 'RIO GRANDE DO SUL': 'RS', RONDONIA: 'RO', RORAIMA: 'RR',
  'SANTA CATARINA': 'SC', 'SAO PAULO': 'SP', SERGIPE: 'SE', TOCANTINS: 'TO'
};
let emitterUfCache = null;

function normalizeUf(value) {
  const raw = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
  if (/^[A-Z]{2}$/.test(raw) && Object.values(UF_NAMES).includes(raw)) return raw;
  return UF_NAMES[raw] || '';
}

// UF da empresa emitente: a Brasil NFe informa no status da SEFAZ; BRASILNFE_UF no Vercel é a reserva.
async function emitterUf() {
  if (emitterUfCache) return emitterUfCache;
  let uf = '';
  try {
    const result = await callBrasilNfe('ConsultarStatusSefaz', { ModeloDocumento: 55 });
    uf = normalizeUf(result && result.DsEstadoEmitente);
  } catch {
    uf = '';
  }
  uf = uf || normalizeUf(process.env.BRASILNFE_UF) || 'SP';
  emitterUfCache = uf;
  return uf;
}

function monthRange(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new PublicError(400, 'Mês inválido.');
  const [year, monthNumber] = month.split('-').map(Number);
  if (monthNumber < 1 || monthNumber > 12 || year < 2000 || year > 2100) throw new PublicError(400, 'Mês inválido.');
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { start: `${month}-01T00:00:00`, end: `${month}-${String(lastDay).padStart(2, '0')}T23:59:59` };
}

function searchTerm(value) {
  return text(typeof value === 'string' ? value : '', 80);
}

const views = {
  async config() {
    return {
      configured: fiscalConfigured(),
      environment: environment(),
      environmentLabel: environmentLabel(),
      paymentMethods: Object.entries(PAYMENT_METHODS).map(([code, label]) => ({ code, label }))
    };
  },

  async sefaz() {
    const ambiente = environment();
    const check = async model => {
      try {
        const result = await callBrasilNfe('ConsultarStatusSefaz', { ModeloDocumento: model });
        const errors = collectErrors(result);
        return {
          model,
          ok: !errors.length && Number(result && result.CodStatusRespostaSefaz) === 107,
          code: result ? result.CodStatusRespostaSefaz ?? null : null,
          message: (result && result.DsStatusRespostaSefaz) || errors[0] || 'Sem resposta',
          state: (result && result.DsEstadoEmitente) || ''
        };
      } catch (error) {
        return { model, ok: false, code: null, message: error.publicMessage || 'Não foi possível consultar.', state: '' };
      }
    };
    return { environmentLabel: environmentLabel(ambiente), services: await Promise.all([check(55), check(65)]) };
  },

  async notes(request) {
    const { start, end } = monthRange(request.query.month);
    const incoming = request.query.kind === 'in';
    const result = await callBrasilNfe('ObterNotasFiscais', {
      TipoAmbiente: environment(),
      TipoDocumentoFiscal: incoming ? 0 : 1,
      DtInicio: start,
      DtFim: end
    });
    const errors = collectErrors(result);
    if (errors.length) throw new PublicError(502, `Brasil NFe: ${errors[0]}`);
    const notes = (result && Array.isArray(result.Notas) ? result.Notas : []).map(publicNote);
    notes.sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)) || (b.number || 0) - (a.number || 0));
    const authorized = notes.filter(note => note.status === 1);
    return {
      environmentLabel: environmentLabel(),
      notes,
      total: Math.round(authorized.reduce((sum, note) => sum + note.value, 0) * 100) / 100,
      warnings: collectWarnings(result)
    };
  },

  async products(request) {
    const term = searchTerm(request.query.q);
    const result = await callBrasilNfe('Cadastro/ConsultarProduto', { Termo: term, TipoBusca: 'auto', Limite: 20, Offset: 0 });
    const matches = result && Array.isArray(result.Matches) ? result.Matches : [];
    return {
      products: matches.map(item => ({
        code: item.Codigo || '',
        description: item.Descricao || '',
        ncm: item.Ncm || '',
        unit: item.UnidadeMedidaVendaSigla || 'UN',
        price: typeof item.ValorUnitarioVenda === 'number' ? item.ValorUnitarioVenda : null
      })),
      warnings: collectWarnings(result)
    };
  },

  async taxes(request) {
    const model = Number(request.query.model) === 65 ? 65 : 55;
    const result = await callBrasilNfe('Cadastro/ConsultarTributacao', { Tipo: model === 65 ? 2 : 1, Limite: 50, Offset: 0 });
    const matches = result && Array.isArray(result.Matches) ? result.Matches : [];
    return {
      taxes: matches.filter(item => item && item.ApiCode).map(item => ({
        code: item.ApiCode,
        cfop: item.Cfop ?? null,
        description: item.Descricao || '',
        cstIcms: item.CstIcms || ''
      })),
      emitterUf: await emitterUf(),
      warnings: collectWarnings(result)
    };
  },

  // ?view=customers&all=1  todos os clientes do cadastro da Brasil NFe (para a lista de seleção)
  // ?view=customers&q=…    busca por nome/CPF/CNPJ (e Receita, pelo CNPJ completo)
  async customers(request) {
    if (request.query.all === '1') {
      const all = [];
      const seen = new Set();
      for (let offset = 0; offset < 2000; offset += 50) {
        const result = await callBrasilNfe('Cadastro/ConsultarCliente', {
          Termo: '', Fontes: ['local'], IncluirInativas: false, Limite: 50, Offset: offset
        });
        const page = result && Array.isArray(result.Matches) ? result.Matches : [];
        page.forEach(item => {
          const customer = publicCustomer(item);
          const key = customer.id || customer.document || customer.name;
          if (!seen.has(key)) { seen.add(key); all.push(customer); }
        });
        const totalGeral = result && Number(result.TotalGeral);
        if (page.length < 50 || (Number.isFinite(totalGeral) && offset + 50 >= totalGeral)) break;
      }
      all.sort((a, b) => (a.name || a.tradeName).localeCompare(b.name || b.tradeName, 'pt-BR'));
      return { customers: all };
    }
    const term = searchTerm(request.query.q);
    if (term.length < 3) throw new PublicError(400, 'Digite pelo menos 3 letras ou o CPF/CNPJ.');
    const result = await callBrasilNfe('Cadastro/ConsultarCliente', {
      Termo: term,
      TipoBusca: 'auto',
      Fontes: ['local', 'brasilapi'],
      IncluirInativas: false,
      Limite: 10,
      Offset: 0
    });
    const matches = result && Array.isArray(result.Matches) ? result.Matches : [];
    return { customers: matches.map(publicCustomer), warnings: collectWarnings(result) };
  },

  async cep(request) {
    const cep = digits(request.query.cep);
    if (!/^\d{8}$/.test(cep)) throw new PublicError(400, 'CEP inválido.');
    let data;
    try {
      const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(8000) });
      data = response.ok ? await response.json() : null;
    } catch {
      data = null;
    }
    if (!data) throw new PublicError(502, 'Não consegui consultar o CEP agora. Preencha o endereço à mão.');
    if (data.erro) throw new PublicError(404, 'CEP não encontrado.');
    return {
      address: {
        cep,
        street: data.logradouro || '',
        complement: data.complemento || '',
        district: data.bairro || '',
        cityCode: data.ibge || '',
        city: data.localidade || '',
        uf: data.uf || ''
      }
    };
  }
};

async function sendFile(request, response) {
  const key = digits(request.query.key);
  if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave de acesso inválida.');
  const xml = request.query.type === 'xml';
  const incoming = request.query.kind === 'in';
  const base64 = await callBrasilNfe('ObterArquivoNotaFiscal', {
    ChaveNF: key,
    FileType: xml ? 1 : 2,
    TipoDocumentoFiscal: incoming ? 0 : 1
  });
  if (typeof base64 !== 'string' || !base64) {
    const detail = collectErrors(base64)[0];
    throw new PublicError(404, detail ? `Brasil NFe: ${detail}` : 'Arquivo não encontrado na Brasil NFe.');
  }
  const buffer = Buffer.from(base64, 'base64');
  response.setHeader('Content-Type', xml ? 'application/xml; charset=utf-8' : 'application/pdf');
  response.setHeader('Content-Disposition', `attachment; filename="${key}${xml ? '.xml' : '.pdf'}"`);
  response.status(200).send(buffer);
}

const actions = {
  async emit(body, user) {
    const ambiente = environment();
    const parsed = buildInvoice(body, ambiente);
    if (parsed.error) throw new PublicError(400, parsed.error);
    console.info('Brasil NFe: emissão', { user: user.email, model: parsed.invoice.ModeloDocumento, total: parsed.total, ambiente, id: parsed.invoice.IdentificadorInterno });
    const result = await callBrasilNfe('EnviarNotaFiscal', parsed.invoice);
    return { status: 200, body: { result: publicEmission(result, ambiente) } };
  },

  async createCustomer(body, user) {
    const parsed = buildCustomer(body.customer);
    if (parsed.error) throw new PublicError(400, parsed.error);
    console.info('Brasil NFe: novo cliente', { user: user.email });
    const result = await callBrasilNfe('Cadastro/CriarCliente', parsed.customer);
    if (!result || result.Ok !== true) {
      const detail = (result && (result.Erro || collectErrors(result)[0])) || 'a Brasil NFe não confirmou o cadastro.';
      throw new PublicError(400, `Cliente não cadastrado: ${detail}`);
    }
    const saved = result.Cliente && typeof result.Cliente === 'object' ? result.Cliente : { ...parsed.customer, IdCliente: result.Id };
    if (!saved.IdCliente && result.Id) saved.IdCliente = result.Id;
    return { status: 200, body: { customer: publicCustomer(saved) } };
  },

  async cancel(body, user) {
    const parsed = parseCancel(body);
    if (parsed.error) throw new PublicError(400, parsed.error);
    console.info('Brasil NFe: cancelamento', { user: user.email, key: parsed.key });
    const result = await callBrasilNfe('CancelarNotaFiscal', {
      ChaveNF: parsed.key,
      Justificativa: parsed.reason,
      TipoAmbiente: environment(),
      TipoDocumento: 0
    });
    return { status: 200, body: { result: publicCancel(result) } };
  }
};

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
    const user = await requireInvoiceUser(request);
    request.query = request.query || {};

    if (request.method === 'GET') {
      const view = typeof request.query.view === 'string' ? request.query.view : '';
      if (view === 'file') {
        await sendFile(request, response);
        return;
      }
      const handler = Object.prototype.hasOwnProperty.call(views, view) ? views[view] : null;
      if (!handler) throw new PublicError(400, 'Consulta inválida.');
      response.status(200).json(await handler(request));
      return;
    }

    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
    const action = Object.prototype.hasOwnProperty.call(actions, body.action) ? actions[body.action] : null;
    if (!action) throw new PublicError(400, 'Ação inválida.');
    const result = await action(body, user);
    response.status(result.status).json(result.body);
  } catch (error) {
    handleFailure(response, error, 'Fiscal request failed:');
  }
};
