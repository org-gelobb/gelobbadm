// Notas fiscais pela Brasil NFe (login Google com acesso a Notas Fiscais, ou administrador).
// GET  ?view=config                         ambiente e se o token está configurado
// GET  ?view=sefaz                          status da SEFAZ para NF-e e NFC-e
// GET  ?view=notes&month=AAAA-MM[&kind=in]  notas emitidas (ou recebidas) no mês
// GET  ?view=file&key=CHAVE&type=pdf|xml    DANFE em PDF ou XML (binário)
// GET  ?view=products&q=…                   produtos cadastrados na Brasil NFe
// GET  ?view=taxes&model=55|65              grupos de tributação cadastrados na Brasil NFe
// GET  ?view=customers&q=…                  clientes (cadastro da Brasil NFe e Receita, pelo CNPJ)
// GET  ?view=cep&cep=…                      endereço e código IBGE pelo CEP
// GET  ?view=registration&document=…&uf=…   inscrição estadual do CNPJ no cadastro da SEFAZ
// GET  ?view=control&year=AAAA              notas do ano inteiro e recebimentos (aba Controle)
// GET  ?view=incoming&month=AAAA-MM         notas de entrada do mês, manifestação e lançamento (aba Lançadas)
// GET  ?view=incomingDetail&key=CHAVE       itens, duplicatas e totais lidos do XML da nota de entrada
// GET  ?view=expenseParcels                 parcelas das notas de entrada lançadas (Financeiro > Despesas;
//                                           também para quem só tem acesso ao Financeiro)
// GET  ?view=corrections&key=CHAVE          cartas de correção (CC-e) já enviadas para a nota
// GET  ?view=correctionFile&key=…&protocol=…&type=pdf|xml   PDF ou XML de uma CC-e
// POST { action: 'emit', … }                emite NF-e ou NFC-e
// POST { action: 'createCustomer', … }      cadastra o cliente (com a IE da SEFAZ, se houver)
// POST { action: 'syncCustomerIe', document, uf }  grava no cadastro a IE que a SEFAZ informar
// POST { action: 'saveReceivable', receivable }    cria ou altera o recebimento de uma nota
// POST { action: 'removeReceivable', key }         apaga o recebimento de uma nota
// POST { action: 'manifest', key, type, reason }   manifestação do destinatário (1 confirma, 2 ciência, 3 desconhece, 4 não realizada)
// POST { action: 'launchIncoming', key, launch }   lança a nota de entrada (categoria, vencimentos, avisos de contas)
// POST { action: 'unlaunchIncoming', key }         desfaz o lançamento (apaga os avisos ainda não pagos)
// POST { action: 'importIncomingXml', xml }        registra uma nota de entrada pelo arquivo XML
// POST { action: 'correct', key, text }            envia a carta de correção (CC-e) da nota à SEFAZ
// POST { action: 'cancel', key, reason }    cancela uma nota autorizada
const {
  PublicError,
  sendError,
  baseHeaders,
  createAdminClient,
  createAuthClient,
  handleFailure
} = require('./_lib/sales');
const { recordAudit, diffFields } = require('./_lib/audit');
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
  lookupStateRegistration,
  parseCancel,
  publicNote,
  publicEmission,
  publicCancel,
  text,
  digits
} = require('./_lib/brasilnfe');

// ---------- Recebimentos (dashboard_states, área "invoice") ----------
// Guardados pelo servidor com a chave service-role; o acesso já foi conferido em requireInvoiceUser.
const DEFERRED_METHODS = new Set(['05', '14', '15']);

// Lista única de categorias de despesa (Financeiro > Despesas), usada também nas notas de entrada.
const DEFAULT_EXPENSE_CATEGORIES = ['Contas', 'Alimentação', 'Compras', 'Transporte', 'Assinaturas', 'Embalagens', 'Matéria-prima',
  'Manutenção', 'Combustível', 'Aluguel', 'Salários/pagamentos', 'Impostos', 'Outros'];

async function expenseCategories() {
  const { data, error } = await createAdminClient()
    .from('dashboard_states')
    .select('payload')
    .eq('area', 'finance')
    .maybeSingle();
  if (error) throw error;
  const list = data && data.payload && Array.isArray(data.payload.expenseCategories) ? data.payload.expenseCategories : null;
  return list && list.length ? list.filter(item => typeof item === 'string' && item.trim()).slice(0, 100) : DEFAULT_EXPENSE_CATEGORIES;
}

async function loadInvoiceState() {
  const { data, error } = await createAdminClient()
    .from('dashboard_states')
    .select('payload, version')
    .eq('area', 'invoice')
    .maybeSingle();
  if (error) throw error;
  const payload = data && data.payload && typeof data.payload === 'object' ? data.payload : {};
  const receivables = payload.receivables && typeof payload.receivables === 'object' ? payload.receivables : {};
  return { payload: { ...payload, receivables }, version: data ? data.version : 0 };
}

// Histórico do Financeiro (area 'finance'): notas, recebimentos e lançamentos feitos por esta API.
function audit(user, entry) {
  return recordAudit(createAdminClient(), user, { area: 'finance', ...entry });
}

const noteLabel = (prefix, note) => `${prefix}${note && note.number ? ` ${note.number}` : ''}${note && (note.customerName || note.supplierName) ? ` · ${note.customerName || note.supplierName}` : ''}`.slice(0, 200);

// Aplica a alteração sobre o estado mais recente; se outra sessão salvou no meio, tenta de novo.
async function updateInvoiceState(userId, change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { payload, version } = await loadInvoiceState();
    change(payload);
    const admin = createAdminClient();
    if (!version) {
      const { error } = await admin.from('dashboard_states')
        .insert({ area: 'invoice', payload, version: 1, updated_by: userId, updated_at: new Date().toISOString() });
      if (!error) return payload;
      if (error.code !== '23505') throw error;
      continue;
    }
    const { data, error } = await admin.from('dashboard_states')
      .update({ payload, version: version + 1, updated_by: userId, updated_at: new Date().toISOString() })
      .eq('area', 'invoice')
      .eq('version', version)
      .select('version');
    if (error) throw error;
    if (data && data.length) return payload;
  }
  throw new PublicError(409, 'Os recebimentos foram alterados em outra sessão. Atualize e tente de novo.');
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? '' : value;
}

function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// ---------- Notas de entrada ----------
const MANIFESTATIONS = {
  1: 'Confirmação da operação',
  2: 'Ciência da operação',
  3: 'Desconhecimento da operação',
  4: 'Operação não realizada'
};
const MANIFESTATION_EVENTS = { 210200: 1, 210210: 2, 210220: 3, 210240: 4 };

function xmlValue(block, tag) {
  const match = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${tag}>`).exec(block || '');
  return match ? match[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim() : '';
}

function xmlBlock(xml, tag) {
  const match = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`).exec(xml || '');
  return match ? match[1] : '';
}

function xmlBlocks(xml, tag) {
  const pattern = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g');
  const out = [];
  let match;
  while ((match = pattern.exec(xml || '')) && out.length < 990) out.push(match[1]);
  return out;
}

function xmlNumber(block, tag) {
  const value = Number(xmlValue(block, tag));
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

// Lê a NF-e (nfeProc ou NFe) sem interpretar DTD nem entidades externas: só expressões regulares.
function parseNfeXml(xml) {
  if (typeof xml !== 'string' || !/<(?:\w+:)?infNFe[\s>]/.test(xml)) return null;
  const infMatch = /<(?:\w+:)?infNFe[^>]*\bId="NFe(\d{44})"/.exec(xml);
  const key = (infMatch && infMatch[1]) || digits(xmlValue(xml, 'chNFe'));
  if (!/^\d{44}$/.test(key)) return null;
  const ide = xmlBlock(xml, 'ide');
  const emit = xmlBlock(xml, 'emit');
  const dest = xmlBlock(xml, 'dest');
  const totals = xmlBlock(xml, 'ICMSTot');
  const items = xmlBlocks(xml, 'det').map(det => {
    const prod = xmlBlock(det, 'prod');
    return {
      code: xmlValue(prod, 'cProd'),
      description: xmlValue(prod, 'xProd'),
      ncm: xmlValue(prod, 'NCM'),
      cfop: xmlValue(prod, 'CFOP'),
      unit: xmlValue(prod, 'uCom'),
      quantity: xmlNumber(prod, 'qCom'),
      unitPrice: xmlNumber(prod, 'vUnCom'),
      total: xmlNumber(prod, 'vProd')
    };
  });
  const installments = xmlBlocks(xml, 'dup').map(dup => ({
    number: xmlValue(dup, 'nDup'),
    dueDate: xmlValue(dup, 'dVenc').slice(0, 10),
    value: xmlNumber(dup, 'vDup')
  })).filter(item => /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate));
  const payments = xmlBlocks(xml, 'detPag').map(pag => ({
    method: xmlValue(pag, 'tPag'),
    label: PAYMENT_METHODS[xmlValue(pag, 'tPag')] || 'Outros',
    value: xmlNumber(pag, 'vPag')
  }));
  const protocol = xmlBlock(xml, 'infProt');
  return {
    key,
    number: Number(xmlValue(ide, 'nNF')) || null,
    series: xmlValue(ide, 'serie'),
    issuedAt: (xmlValue(ide, 'dhEmi') || xmlValue(ide, 'dEmi')).slice(0, 19),
    operation: xmlValue(ide, 'natOp'),
    supplierName: xmlValue(emit, 'xNome'),
    supplierTradeName: xmlValue(emit, 'xFant'),
    supplierDocument: digits(xmlValue(emit, 'CNPJ') || xmlValue(emit, 'CPF')),
    supplierIe: xmlValue(emit, 'IE'),
    recipientName: xmlValue(dest, 'xNome'),
    recipientDocument: digits(xmlValue(dest, 'CNPJ') || xmlValue(dest, 'CPF')),
    value: xmlNumber(totals, 'vNF') || xmlNumber(xml, 'vNF'),
    productsValue: xmlNumber(totals, 'vProd'),
    freight: xmlNumber(totals, 'vFrete'),
    discount: xmlNumber(totals, 'vDesc'),
    icms: xmlNumber(totals, 'vICMS'),
    icmsSt: xmlNumber(totals, 'vST'),
    ipi: xmlNumber(totals, 'vIPI'),
    protocol: xmlValue(protocol, 'nProt'),
    items,
    installments,
    payments,
    additionalInfo: text(xmlValue(xml, 'infCpl'), 500)
  };
}

function latestManifestation(...list) {
  return list.filter(Boolean).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0] || null;
}

function incomingSummary(note) {
  return {
    key: note.key,
    number: note.number ?? null,
    series: note.series ?? '',
    supplierName: text(note.supplierName || note.issuerName || '', 120),
    supplierDocument: digits(note.supplierDocument || note.issuerDocument || '').slice(0, 14),
    value: typeof note.value === 'number' ? Math.round(note.value * 100) / 100 : 0,
    issuedAt: String(note.issuedAt || '').slice(0, 19)
  };
}

function parseReceivable(input) {
  const body = input && typeof input === 'object' ? input : {};
  const key = digits(body.key);
  if (!/^\d{44}$/.test(key)) return { error: 'Chave da nota inválida.' };
  const dueDate = validDate(body.dueDate);
  if (!dueDate) return { error: 'Informe a data de vencimento.' };
  const paidAt = body.paidAt ? validDate(body.paidAt) : '';
  if (body.paidAt && !paidAt) return { error: 'Data de pagamento inválida.' };
  const value = typeof body.value === 'number' && Number.isFinite(body.value) && body.value >= 0 && body.value < 1e10
    ? Math.round(body.value * 100) / 100 : null;
  if (value === null) return { error: 'Valor do recebimento inválido.' };
  return {
    receivable: {
      key,
      number: Number.isInteger(body.number) ? body.number : null,
      customerName: text(body.customerName, 120),
      customerDocument: digits(body.customerDocument).slice(0, 14),
      issuedAt: validDate(String(body.issuedAt || '').slice(0, 10)),
      value,
      method: Object.prototype.hasOwnProperty.call(PAYMENT_METHODS, body.method) ? body.method : '',
      dueDate,
      paidAt,
      note: text(body.note, 200)
    }
  };
}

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

async function requireInvoiceUser(request, options = {}) {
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
  const canFinance = Boolean(options.allowFinance && profile && profile.permissions && profile.permissions.finance === true);
  if (!profile || !(profile.is_admin || canInvoice || canFinance)) throw new PublicError(403, 'Sua conta não tem acesso a Notas Fiscais.');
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

// IE do CNPJ na SEFAZ. Falha na consulta não bloqueia nada: devolve null e o painel segue sem a IE.
async function stateRegistration(document, uf) {
  const cnpj = String(document || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (cnpj.length !== 14) return null;
  const targetUf = normalizeUf(uf) || await emitterUf();
  try {
    return { ...(await lookupStateRegistration(cnpj, targetUf)), uf: targetUf };
  } catch (error) {
    console.warn('Brasil NFe: consulta de cadastro na SEFAZ falhou', { uf: targetUf, message: error.publicMessage || error.message });
    return null;
  }
}

async function findLocalCustomer(document) {
  const result = await callBrasilNfe('Cadastro/ConsultarCliente', {
    Termo: document, TipoBusca: 'cpfCnpj', Fontes: ['local'], IncluirInativas: false, Limite: 5, Offset: 0
  });
  const matches = result && Array.isArray(result.Matches) ? result.Matches : [];
  return matches.find(item => digits(item.CpfCnpj) === digits(document) && (item.IdCliente || item.Id)) || null;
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
    // "Não existe notas fiscais para o período" é mês vazio, não erro.
    const errors = collectErrors(result).filter(message => !/n[aã]o exist\w* notas?/i.test(message));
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

  async control(request) {
    const year = Number(request.query.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new PublicError(400, 'Ano inválido.');
    const today = new Date();
    const lastMonth = year < today.getFullYear() ? 12 : year === today.getFullYear() ? today.getMonth() + 1 : 0;
    const months = Array.from({ length: lastMonth }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
    const notes = [];
    const failedMonths = [];
    // Quatro meses por vez, para não estourar o tempo da função nem o limite da Brasil NFe.
    for (let i = 0; i < months.length; i += 4) {
      await Promise.all(months.slice(i, i + 4).map(async month => {
        try {
          const result = await views.notes({ query: { month } });
          result.notes.forEach(note => notes.push({ ...note, month }));
        } catch {
          failedMonths.push(month);
        }
      }));
    }
    notes.sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)));
    const { payload } = await loadInvoiceState();
    return { environmentLabel: environmentLabel(), year, notes, failedMonths: failedMonths.sort(), receivables: Object.values(payload.receivables) };
  },

  async incoming(request) {
    const { start, end } = monthRange(request.query.month);
    // Notas recebidas são documentos reais de fornecedores: a busca não filtra pelo ambiente do painel.
    const result = await callBrasilNfe('ObterNotasFiscais', { TipoDocumentoFiscal: 0, DtInicio: start, DtFim: end, TipoParticipacao: 0 });
    const errors = collectErrors(result).filter(message => !/n[aã]o exist\w* notas?/i.test(message));
    if (errors.length) throw new PublicError(502, `Brasil NFe: ${errors[0]}`);
    const list = (result && Array.isArray(result.Notas) ? result.Notas : []).map(publicNote);
    const warnings = collectWarnings(result);
    // Manifestações feitas pela Brasil NFe (inclusive fora do painel).
    const manifested = {};
    try {
      const events = await callBrasilNfe('BuscarEventos', { TipoAmbiente: 1, DtInicio: start, DtFim: new Date().toISOString().slice(0, 10) });
      (events && Array.isArray(events.Eventos) ? events.Eventos : []).forEach(event => {
        const type = MANIFESTATION_EVENTS[Number(event.TipoEvento)];
        if (!type || !event.Chave) return;
        const previous = manifested[event.Chave];
        if (!previous || String(event.DtEvento) > String(previous.at)) {
          manifested[event.Chave] = { type, label: MANIFESTATIONS[type], protocol: event.NuProtocolo || '', at: event.DtEvento || '' };
        }
      });
    } catch {
      // Sem a lista de eventos, vale o que o painel registrou.
    }
    const { payload } = await loadInvoiceState();
    const saved = payload.incoming && typeof payload.incoming === 'object' ? payload.incoming : {};
    const notes = list.map(note => {
      const summary = incomingSummary({ ...note, supplierName: note.issuerName, supplierDocument: note.issuerDocument });
      const record = saved[note.key] || {};
      return {
        ...summary,
        status: note.status,
        protocol: note.protocol,
        cfops: note.cfops,
        receivedAt: note.issuedAt,
        source: 'brasilnfe',
        manifestation: latestManifestation(manifested[note.key], record.manifestation),
        launch: record.launch || null
      };
    });
    // Notas importadas por XML que são deste mês e não vieram da Brasil NFe.
    const month = String(request.query.month);
    Object.values(saved).forEach(record => {
      if (record.source !== 'xml' || notes.some(note => note.key === record.key)) return;
      if (String(record.issuedAt).slice(0, 7) !== month) return;
      notes.push({ ...incomingSummary(record), status: 1, source: 'xml', manifestation: record.manifestation || null, launch: record.launch || null });
    });
    notes.sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)));
    let categories = DEFAULT_EXPENSE_CATEGORIES;
    try {
      categories = await expenseCategories();
    } catch (error) {
      console.warn('Categorias de despesa indisponíveis:', error.message);
    }
    return { notes, warnings, categories };
  },

  // Cada vencimento de nota de entrada lançada vira uma despesa em Despesas, na data de vencimento.
  async expenseParcels() {
    const { payload } = await loadInvoiceState();
    const incoming = payload.incoming && typeof payload.incoming === 'object' ? payload.incoming : {};
    const parcels = [];
    const linkedBillIds = [];
    Object.values(incoming).forEach(record => {
      const launch = record && record.launch;
      if (!launch || !Array.isArray(launch.dueDates)) return;
      // Avisos criados pela nota: em Despesas eles completam a parcela, não viram outra despesa.
      if (Array.isArray(launch.billIds)) linkedBillIds.push(...launch.billIds);
      const total = launch.dueDates.length;
      launch.dueDates.forEach((due, index) => {
        if (!due || !due.date) return;
        parcels.push({
          id: `nfe:${record.key}:${index + 1}`,
          key: record.key,
          number: record.number ?? null,
          supplierName: record.supplierName || '',
          supplierDocument: record.supplierDocument || '',
          category: launch.category || 'Outros',
          dueDate: due.date,
          value: due.value,
          installment: index + 1,
          installments: total,
          billId: Array.isArray(launch.billIds) && launch.billIds.length === total ? launch.billIds[index] : null,
          paidAt: launch.paidAt || '',
          note: launch.note || ''
        });
      });
    });
    return { parcels, linkedBillIds };
  },

  async incomingDetail(request) {
    const key = digits(request.query.key);
    if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave de acesso inválida.');
    const { payload } = await loadInvoiceState();
    const record = payload.incoming && payload.incoming[key];
    if (record && record.detail) return { detail: record.detail, launch: record.launch || null, manifestation: record.manifestation || null };
    let base64 = null;
    try {
      base64 = await callBrasilNfe('ObterArquivoNotaFiscal', { ChaveNF: key, FileType: 1, TipoDocumentoFiscal: 0 });
    } catch {
      base64 = null;
    }
    const xml = typeof base64 === 'string' && base64 ? Buffer.from(base64, 'base64').toString('utf8') : '';
    const detail = parseNfeXml(xml);
    if (!detail || !detail.items.length) {
      return { detail: null, message: 'A Brasil NFe ainda só tem o resumo desta nota. Dê “Ciência da operação” para a SEFAZ liberar o XML completo (pode levar alguns minutos).' };
    }
    return { detail, launch: record ? record.launch || null : null, manifestation: record ? record.manifestation || null : null };
  },

  async corrections(request) {
    const key = digits(request.query.key);
    if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave de acesso inválida.');
    const result = await callBrasilNfe('BuscarEventos', { Chave: key, TipoAmbiente: environment(), TipoEvento: 110110 });
    const events = result && Array.isArray(result.Eventos) ? result.Eventos : [];
    const corrections = events
      .filter(event => Number(event.TipoEvento) === 110110)
      .map(event => {
        let correction = '';
        if (typeof event.Base64Xml === 'string' && event.Base64Xml) {
          const xml = Buffer.from(event.Base64Xml, 'base64').toString('utf8');
          const match = /<(?:\w+:)?xCorrecao>([^<]*)</.exec(xml);
          if (match) correction = match[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
        }
        return {
          sequence: Number(event.NumeroSequencial) || null,
          protocol: String(event.NuProtocolo || ''),
          at: String(event.DtEvento || ''),
          status: event.DsMotivo || '',
          text: correction
        };
      })
      .sort((a, b) => (b.sequence || 0) - (a.sequence || 0));
    return { corrections };
  },

  async registration(request) {
    const document = String(request.query.document || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (document.length !== 14) throw new PublicError(400, 'Informe o CNPJ completo.');
    const found = await stateRegistration(document, request.query.uf);
    if (!found) throw new PublicError(502, 'Não consegui consultar a SEFAZ agora. Informe a IE à mão, se o cliente tiver.');
    return { registration: found };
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

// ---------- Carta de correção (CC-e) ----------
// A SEFAZ aceita 15 a 1000 caracteres, sem quebras de linha nem caracteres de controle.
function correctionText(value) {
  return String(value || '').normalize('NFC')
    .replace(/[\u2012-\u2015]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u2026/g, '...')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function sendCorrectionFile(request, response) {
  const key = digits(request.query.key);
  const protocol = digits(request.query.protocol);
  if (!/^\d{44}$/.test(key) || !/^\d{6,20}$/.test(protocol)) throw new PublicError(400, 'Carta de correção inválida.');
  const xml = request.query.type === 'xml';
  const base64 = await callBrasilNfe('ObterArquivoEvento', { ChaveNF: key, NuProtocolo: protocol, TipoArquivo: xml ? 1 : 2 });
  if (typeof base64 !== 'string' || !base64) {
    const detail = collectErrors(base64)[0];
    throw new PublicError(404, detail ? `Brasil NFe: ${detail}` : 'Arquivo da carta de correção não encontrado.');
  }
  response.setHeader('Content-Type', xml ? 'application/xml; charset=utf-8' : 'application/pdf');
  response.setHeader('Content-Disposition', `attachment; filename="CCe-${key}-${protocol}${xml ? '.xml' : '.pdf'}"`);
  response.status(200).send(Buffer.from(base64, 'base64'));
}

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
    const emission = publicEmission(result, ambiente);
    if (emission.ok && emission.key) {
      await audit(user, { entityType: 'invoice', entityId: emission.key, label: `NF-e ${emission.number ?? ''}`.trim(), action: 'create', after: { number: emission.number ?? null, total: emission.total ?? parsed.total, payment: body.paymentMethod || null, ambiente } });
    }
    // Venda a prazo autorizada: já entra em Controle > Recebimentos.
    if (emission.ok && emission.key && DEFERRED_METHODS.has(body.paymentMethod)) {
      const today = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
      const customer = body.customer && typeof body.customer === 'object' ? body.customer : {};
      try {
        await updateInvoiceState(user.id, payload => {
          payload.receivables[emission.key] = {
            key: emission.key,
            number: emission.number ?? null,
            customerName: text(customer.name, 120),
            customerDocument: digits(customer.document).slice(0, 14),
            issuedAt: today,
            value: emission.total ?? parsed.total,
            method: body.paymentMethod,
            dueDate: validDate(body.dueDate) || addDays(today, 30),
            paidAt: '',
            note: ''
          };
        });
      } catch (error) {
        console.error('Recebimento não registrado:', error);
        emission.warnings.push('A nota foi autorizada, mas o recebimento não entrou no Controle. Lance pela aba Controle.');
      }
    }
    return { status: 200, body: { result: emission } };
  },

  async createCustomer(body, user) {
    const parsed = buildCustomer(body.customer);
    if (parsed.error) throw new PublicError(400, parsed.error);
    // CNPJ sem IE informada: busca na SEFAZ e grava junto, para a nota já sair com a IE do destinatário.
    let registration = null;
    if (parsed.customer.CpfCnpj.length === 14 && parsed.customer.IndicadorIe !== 1) {
      registration = await stateRegistration(parsed.customer.CpfCnpj, parsed.customer.Endereco && parsed.customer.Endereco.Uf);
      if (registration && registration.active) {
        parsed.customer.IndicadorIe = 1;
        parsed.customer.Ie = registration.ie;
      }
    }
    console.info('Brasil NFe: novo cliente', { user: user.email, ieFromSefaz: Boolean(registration && registration.active) });
    const result = await callBrasilNfe('Cadastro/CriarCliente', parsed.customer);
    if (!result || result.Ok !== true) {
      const detail = (result && (result.Erro || collectErrors(result)[0])) || 'a Brasil NFe não confirmou o cadastro.';
      throw new PublicError(400, `Cliente não cadastrado: ${detail}`);
    }
    const saved = result.Cliente && typeof result.Cliente === 'object' ? result.Cliente : { ...parsed.customer, IdCliente: result.Id };
    if (!saved.IdCliente && result.Id) saved.IdCliente = result.Id;
    return { status: 200, body: { customer: publicCustomer(saved), registration } };
  },

  // Cliente da base sem IE: consulta a SEFAZ e, se houver IE habilitada, atualiza o cadastro na Brasil NFe.
  async syncCustomerIe(body, user) {
    const document = String(body.document || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (document.length !== 14) throw new PublicError(400, 'Só CNPJ tem inscrição estadual para consultar.');
    const registration = await stateRegistration(document, body.uf);
    if (!registration) throw new PublicError(502, 'Não consegui consultar a SEFAZ agora. Tente de novo em instantes.');
    if (!registration.active) return { status: 200, body: { updated: false, registration } };
    const current = await findLocalCustomer(document);
    if (!current) return { status: 200, body: { updated: false, registration } };
    if (Number(current.IndicadorIe) === 1 && digits(current.Ie) === digits(registration.ie)) {
      return { status: 200, body: { updated: false, registration, customer: publicCustomer(current) } };
    }
    // Editar substitui o cadastro inteiro: reenvia os dados atuais. Endereço omitido é mantido pela Brasil NFe.
    const result = await callBrasilNfe('Cadastro/EditarCliente', {
      Id: current.IdCliente || current.Id,
      CpfCnpj: current.CpfCnpj,
      Nome: current.Nome || current.NmCliente,
      IndicadorIe: 1,
      Ie: registration.ie,
      Telefone: current.Telefone || '',
      Email: current.Email || ''
    });
    if (!result || result.Ok !== true) {
      const detail = (result && (result.Erro || collectErrors(result)[0])) || 'a Brasil NFe não confirmou a alteração.';
      throw new PublicError(400, `IE não gravada no cadastro: ${detail}`);
    }
    console.info('Brasil NFe: IE do cliente atualizada pela SEFAZ', { user: user.email, id: current.IdCliente || current.Id });
    const saved = result.Cliente && typeof result.Cliente === 'object'
      ? result.Cliente
      : { ...current, IndicadorIe: 1, Ie: registration.ie };
    return { status: 200, body: { updated: true, registration, customer: publicCustomer(saved) } };
  },

  async saveReceivable(body, user) {
    const parsed = parseReceivable(body.receivable);
    if (parsed.error) throw new PublicError(400, parsed.error);
    let before = null;
    const payload = await updateInvoiceState(user.id, state => {
      const previous = state.receivables[parsed.receivable.key] || {};
      before = state.receivables[parsed.receivable.key] ? { ...previous } : null;
      state.receivables[parsed.receivable.key] = { ...previous, ...parsed.receivable };
    });
    const saved = payload.receivables[parsed.receivable.key];
    const label = noteLabel('Recebimento NF-e', saved);
    if (!before) {
      await audit(user, { entityType: 'receivable', entityId: saved.key, label, action: 'create', after: { value: saved.value, dueDate: saved.dueDate, method: saved.method, paidAt: saved.paidAt || null } });
    } else {
      const fields = ['customerName', 'value', 'method', 'dueDate', 'paidAt', 'note'];
      const norm = row => Object.fromEntries(fields.map(field => [field, row[field] === '' || row[field] === undefined ? null : row[field]]));
      await audit(user, diffFields(norm(before), norm(saved), fields).map(change => ({ entityType: 'receivable', entityId: saved.key, label, ...change })));
    }
    return { status: 200, body: { receivable: saved } };
  },

  async removeReceivable(body, user) {
    const key = digits(body.key);
    if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave da nota inválida.');
    let removed = null;
    await updateInvoiceState(user.id, state => { removed = state.receivables[key] || null; delete state.receivables[key]; });
    if (removed) await audit(user, { entityType: 'receivable', entityId: key, label: noteLabel('Recebimento NF-e', removed), action: 'delete', before: { value: removed.value, dueDate: removed.dueDate, method: removed.method, paidAt: removed.paidAt || null } });
    return { status: 200, body: { removed: true } };
  },

  async manifest(body, user) {
    const key = digits(body.key);
    if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave de acesso inválida.');
    const type = Number(body.type);
    if (!MANIFESTATIONS[type]) throw new PublicError(400, 'Tipo de manifestação inválido.');
    const reason = text(body.reason, 255);
    if (type === 4 && reason.length < 15) throw new PublicError(400, 'Explique em pelo menos 15 caracteres por que a operação não foi realizada.');
    console.info('Brasil NFe: manifestação do destinatário', { user: user.email, key, type });
    const result = await callBrasilNfe('ManifestarNotaFiscal', {
      TipoAmbiente: 1,
      Chave: key,
      TipoManifestacao: type,
      ...(reason.length >= 15 ? { Justificativa: reason } : {})
    });
    const errors = collectErrors(result);
    const ok = result && Number(result.Status) === 1 && !errors.length;
    if (!ok) {
      const detail = (result && result.DsMotivo) || errors[0] || 'a SEFAZ não registrou a manifestação.';
      throw new PublicError(400, `Manifestação não registrada: ${detail}`);
    }
    const manifestation = { type, label: MANIFESTATIONS[type], protocol: result.NuProtocolo || '', at: new Date().toISOString(), by: user.email };
    const summary = incomingSummary(body.note || { key });
    await updateInvoiceState(user.id, state => {
      state.incoming = state.incoming && typeof state.incoming === 'object' ? state.incoming : {};
      state.incoming[key] = { ...summary, ...(state.incoming[key] || {}), key, manifestation };
    });
    await audit(user, { entityType: 'incoming', entityId: key, label: noteLabel('NF-e recebida', summary), field: 'manifestation', before: null, after: manifestation.label, meta: { protocol: manifestation.protocol, reason: reason || null } });
    return { status: 200, body: { manifestation, message: result.DsMotivo || 'Evento registrado.' } };
  },

  async launchIncoming(body, user) {
    const key = digits(body.key);
    if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave de acesso inválida.');
    const input = body.launch && typeof body.launch === 'object' ? body.launch : {};
    const category = text(input.category, 60);
    if (!category) throw new PublicError(400, 'Escolha a categoria da despesa.');
    const dueDates = (Array.isArray(input.dueDates) ? input.dueDates : []).slice(0, 60).map(item => ({
      date: validDate(item && item.date),
      value: item && typeof item.value === 'number' && Number.isFinite(item.value) && item.value > 0 && item.value < 1e10 ? Math.round(item.value * 100) / 100 : null
    }));
    if (dueDates.some(item => !item.date || item.value === null)) throw new PublicError(400, 'Confira as datas e os valores dos vencimentos.');
    const paidAt = input.paidAt ? validDate(input.paidAt) : '';
    if (input.paidAt && !paidAt) throw new PublicError(400, 'Data de pagamento inválida.');
    const { payload } = await loadInvoiceState();
    const stored = (payload.incoming && payload.incoming[key]) || {};
    const sent = incomingSummary(body.note || { key });
    // Dados da nota: o que já está guardado, completado pelo que o navegador enviou.
    const note = { ...incomingSummary(stored), key };
    Object.entries(sent).forEach(([field, value]) => { if (value !== '' && value !== null && value !== 0 && !note[field]) note[field] = value; });
    const previous = stored.launch;
    // Avisos de contas (sino do painel) para cada vencimento em aberto.
    const admin = createAdminClient();
    if (previous && Array.isArray(previous.billIds) && previous.billIds.length) {
      await admin.from('bill_reminders').delete().in('id', previous.billIds).is('paid_at', null);
    }
    let billIds = [];
    if (input.createBills !== false && !paidAt && dueDates.length) {
      const label = `NF-e ${note.number ?? ''} · ${note.supplierName || 'Fornecedor'}`.slice(0, 100);
      const rows = dueDates.map((item, index) => ({
        title: dueDates.length > 1 ? `${label} (${index + 1}/${dueDates.length})`.slice(0, 120) : label,
        amount: item.value,
        due_date: item.date,
        created_by: user.id
      }));
      const { data, error } = await admin.from('bill_reminders').insert(rows).select('id');
      if (error) throw error;
      billIds = (data || []).map(row => row.id);
    }
    const launch = {
      at: new Date().toISOString(),
      by: user.email,
      category,
      dueDates,
      paidAt,
      billIds,
      note: text(input.note, 200)
    };
    await updateInvoiceState(user.id, state => {
      state.incoming = state.incoming && typeof state.incoming === 'object' ? state.incoming : {};
      state.incoming[key] = { ...(state.incoming[key] || {}), ...note, key, launch };
    });
    await audit(user, { entityType: 'incoming', entityId: key, label: noteLabel('NF-e recebida', note), field: 'launch', before: previous ? { category: previous.category, dueDates: previous.dueDates, paidAt: previous.paidAt || null } : null, after: { category, dueDates, paidAt: paidAt || null, bills: billIds.length } });
    return { status: 200, body: { launch } };
  },

  async unlaunchIncoming(body, user) {
    const key = digits(body.key);
    if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave de acesso inválida.');
    const { payload } = await loadInvoiceState();
    const record = payload.incoming && payload.incoming[key];
    const billIds = record && record.launch && Array.isArray(record.launch.billIds) ? record.launch.billIds : [];
    if (billIds.length) await createAdminClient().from('bill_reminders').delete().in('id', billIds).is('paid_at', null);
    if (record && record.launch) await audit(user, { entityType: 'incoming', entityId: key, label: noteLabel('NF-e recebida', record), field: 'launch', before: { category: record.launch.category, dueDates: record.launch.dueDates, paidAt: record.launch.paidAt || null }, after: null });
    await updateInvoiceState(user.id, state => {
      if (state.incoming && state.incoming[key]) {
        const { launch, ...rest } = state.incoming[key];
        if (rest.source === 'xml' || rest.manifestation) state.incoming[key] = rest;
        else delete state.incoming[key];
      }
    });
    return { status: 200, body: { removed: true } };
  },

  async importIncomingXml(body, user) {
    const xml = typeof body.xml === 'string' ? body.xml : '';
    if (!xml || xml.length > 3000000) throw new PublicError(400, 'Envie o arquivo XML da NF-e (até 3 MB).');
    const detail = parseNfeXml(xml);
    if (!detail) throw new PublicError(400, 'O arquivo não parece ser o XML de uma NF-e.');
    const summary = incomingSummary(detail);
    await updateInvoiceState(user.id, state => {
      state.incoming = state.incoming && typeof state.incoming === 'object' ? state.incoming : {};
      const previous = state.incoming[detail.key] || {};
      state.incoming[detail.key] = { ...previous, ...summary, key: detail.key, source: previous.source || 'xml', detail };
    });
    console.info('Nota de entrada importada por XML', { user: user.email, key: detail.key });
    await audit(user, { entityType: 'incoming', entityId: detail.key, label: noteLabel('NF-e recebida', summary), action: 'create', after: { source: 'xml', value: summary.value } });
    return { status: 200, body: { note: { ...summary, source: 'xml', status: 1 }, detail } };
  },

  async correct(body, user) {
    const key = digits(body.key);
    if (!/^\d{44}$/.test(key)) throw new PublicError(400, 'Chave de acesso inválida.');
    const correction = correctionText(body.text);
    if (correction.length < 15) throw new PublicError(400, 'Escreva a correção com pelo menos 15 caracteres.');
    if (correction.length > 1000) throw new PublicError(400, 'A correção pode ter até 1000 caracteres.');
    console.info('Brasil NFe: carta de correção', { user: user.email, key });
    const result = await callBrasilNfe('EnviarCartaCorrecao', { ChaveNF: key, Correcao: correction, TipoAmbiente: environment() });
    // A documentação mostra Error preenchido mesmo com sucesso: vale o Status (1 = evento registrado).
    if (!result || Number(result.Status) !== 1) {
      const detail = (result && (result.DsMotivo || result.Error)) || collectErrors(result)[0] || 'a SEFAZ não registrou a carta de correção.';
      throw new PublicError(400, `Carta de correção não registrada: ${detail}`);
    }
    await audit(user, { entityType: 'invoice', entityId: key, label: `NF-e ${key.slice(25, 34).replace(/^0+/, '')}`, field: 'correction', before: null, after: correction, meta: { protocol: String(result.NuProtocolo || '') } });
    return {
      status: 200,
      body: {
        correction: {
          sequence: Number(result.NumeroSequencial) || null,
          protocol: String(result.NuProtocolo || ''),
          at: new Date().toISOString(),
          status: result.DsMotivo || 'Evento registrado',
          text: correction
        },
        warnings: collectWarnings(result)
      }
    };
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
    const cancelResult = publicCancel(result);
    await audit(user, { entityType: 'invoice', entityId: parsed.key, label: `NF-e ${parsed.key.slice(25, 34).replace(/^0+/, '')}`, field: 'status', before: 'autorizada', after: cancelResult.ok ? 'cancelada' : cancelResult.pending ? 'cancelamento em processamento' : 'cancelamento recusado', meta: { reason: parsed.reason } });
    return { status: 200, body: { result: cancelResult } };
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
    request.query = request.query || {};
    const financeView = request.method === 'GET' && request.query.view === 'expenseParcels';
    const user = await requireInvoiceUser(request, { allowFinance: financeView });

    if (request.method === 'GET') {
      const view = typeof request.query.view === 'string' ? request.query.view : '';
      if (view === 'correctionFile') {
        await sendCorrectionFile(request, response);
        return;
      }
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
