// Integração com a API da Brasil NFe (https://www.brasilnfe.com.br/docs).
// Só roda no servidor do Vercel: o token da empresa (BRASILNFE_TOKEN) nunca vai para o navegador.
// Arquivos em api/_lib não viram rotas no Vercel.
const { PublicError } = require('./sales');

const BASE_URL = 'https://api.brasilnfe.com.br/services/';
const REQUEST_TIMEOUT_MS = 55000;

const PAYMENT_METHODS = {
  '01': 'Dinheiro',
  '03': 'Cartão de crédito',
  '04': 'Cartão de débito',
  '05': 'Crediário',
  '14': 'Duplicata mercantil',
  '15': 'Boleto',
  '16': 'Depósito bancário',
  '17': 'PIX dinâmico',
  '18': 'Transferência / carteira digital',
  '20': 'PIX estático',
  '90': 'Sem pagamento',
  '99': 'Outros'
};
// Formas que costumam ser pagas depois da emissão (indPag = 1, a prazo).
const DEFERRED_PAYMENTS = new Set(['05', '14', '15']);
const PRESENCE = new Set([0, 1, 2, 3, 4, 5, 9]);
const FREIGHT = new Set([0, 1, 2, 3, 4, 9]);
const IE_INDICATOR = new Set([1, 2, 9]);
const UFS = new Set(['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO']);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- Configuração ----------
function fiscalConfigured() {
  return Boolean(String(process.env.BRASILNFE_TOKEN || '').trim());
}

// Produção por padrão (notas com valor fiscal); homologação (notas de teste) só com BRASILNFE_AMBIENTE=homologacao.
function environment() {
  const value = String(process.env.BRASILNFE_AMBIENTE || '').trim().toLowerCase();
  return value === 'homologacao' || value === 'homologação' || value === '2' ? 2 : 1;
}

function environmentLabel(code = environment()) {
  return code === 1 ? 'Produção' : 'Homologação';
}

// ---------- Chamada à API ----------
function collectErrors(result) {
  if (!result || typeof result !== 'object') return [];
  const messages = [];
  if (typeof result.Error === 'string' && result.Error.trim()) messages.push(result.Error.trim());
  if (Array.isArray(result.erros)) {
    result.erros.forEach(item => {
      if (!item) return;
      const text = [item.codigo, item.descricao].filter(Boolean).join(' - ');
      messages.push(item.correcao ? `${text} (${item.correcao})` : text);
    });
  }
  return messages.filter(Boolean);
}

function collectWarnings(result) {
  if (!result || typeof result !== 'object') return [];
  const list = Array.isArray(result.Avisos) ? result.Avisos : Array.isArray(result.avisos) ? result.avisos : [];
  return list.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim());
}

// Métodos fiscais ficam em services/fiscal/ (a Brasil NFe desativou o caminho antigo services/<Método>,
// que passou a responder 404); os de cadastro continuam em services/Cadastro/.
function methodPath(method) {
  return method.includes('/') ? method : `fiscal/${method}`;
}

async function callBrasilNfe(method, payload) {
  const token = String(process.env.BRASILNFE_TOKEN || '').trim();
  if (!token) throw new PublicError(503, 'A integração com a Brasil NFe não está configurada: falta BRASILNFE_TOKEN no Vercel.');
  let response;
  try {
    response = await fetch(BASE_URL + methodPath(method), {
      method: 'POST',
      headers: { Token: token, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload === undefined ? {} : payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new PublicError(504, timedOut
      ? 'A Brasil NFe demorou para responder. Confira a lista de notas antes de tentar de novo.'
      : 'Não consegui falar com a Brasil NFe. Tente novamente em instantes.');
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = collectErrors(data)[0] || (data && (data.Message || data.message)) || text.slice(0, 200) || `HTTP ${response.status}`;
    const failure = new PublicError(502, `Brasil NFe recusou a requisição: ${detail}`);
    failure.httpStatus = response.status;
    throw failure;
  }
  return data;
}

// ---------- Cadastro de contribuintes (SEFAZ) ----------
// Consulta a inscrição estadual de um CNPJ na SEFAZ da UF informada (Brasil NFe: ConsultarCadastroSefaz).
// Devolve { ie, active, situation, source, message }; ie vazio quando não há IE habilitada.
const SEFAZ_SITUATIONS = { 1: 'Habilitado', 2: 'Suspenso', 3: 'Baixado', 4: 'Nulo', 5: 'Outros' };

async function lookupStateRegistration(cnpj, uf) {
  const payload = { uf, cpfCnpjIe: cnpj };
  const result = await callBrasilNfe('ConsultarCadastroSefaz', payload);
  const data = result && typeof result === 'object' ? result : {};
  const situation = Number(data.situacao);
  const ie = String(data.ieAtual || data.ie || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 14);
  const usable = Number(data.status) === 1 && situation === 1 && Boolean(ie) && ie !== 'ISENTO';
  return {
    ie: usable ? ie : '',
    active: usable,
    situation: SEFAZ_SITUATIONS[situation] || '',
    source: data.fonte || '',
    message: data.mensagem || collectErrors(data)[0] || ''
  };
}

// ---------- Validação ----------
function text(value, max) {
  if (typeof value !== 'string') return '';
  // Sem caracteres de controle; espaços repetidos viram um só.
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function digits(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\D/g, '') : '';
}

function validCpf(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const check = length => {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += Number(cpf[i]) * (length + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === Number(cpf[9]) && check(10) === Number(cpf[10]);
}

// Aceita o CNPJ numérico e o alfanumérico (a partir de julho de 2026): cada caractere vale código ASCII - 48.
function validCnpj(cnpj) {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const values = cnpj.split('').map(char => char.charCodeAt(0) - 48);
  const check = length => {
    const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((total, weight, i) => total + values[i] * weight, 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return check(12) === values[12] && check(13) === values[13];
}

function cleanDocument(value) {
  const raw = typeof value === 'string' ? value.toUpperCase().replace(/[^0-9A-Z]/g, '') : '';
  if (!raw) return { value: '' };
  if (raw.length === 11 && validCpf(raw)) return { value: raw };
  if (raw.length === 14 && validCnpj(raw)) return { value: raw };
  return { error: 'CPF ou CNPJ do cliente inválido.' };
}

function money(value) {
  return Math.round(value * 100) / 100;
}

function positiveNumber(value, maxDecimals, max) {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(',', '.')) : NaN;
  if (!Number.isFinite(number) || number <= 0 || number > max) return null;
  const factor = 10 ** maxDecimals;
  return Math.round(number * factor) / factor;
}

function parseAddress(raw) {
  const address = raw && typeof raw === 'object' ? raw : {};
  return {
    cep: digits(address.cep),
    street: text(address.street, 60),
    number: text(address.number, 60) || 'S/N',
    complement: text(address.complement, 60),
    district: text(address.district, 60),
    cityCode: digits(address.cityCode),
    city: text(address.city, 60),
    uf: text(address.uf, 2).toUpperCase()
  };
}

function addressError(address) {
  if (!address.street) return 'Informe a rua do cliente.';
  if (!address.district) return 'Informe o bairro do cliente.';
  if (!/^\d{7}$/.test(address.cityCode)) return 'Informe o código IBGE do município (7 números). Use a busca pelo CEP.';
  if (!address.city) return 'Informe o município do cliente.';
  if (!UFS.has(address.uf)) return 'UF do cliente inválida.';
  if (address.cep && !/^\d{8}$/.test(address.cep)) return 'CEP do cliente inválido.';
  return '';
}

function hasAnyAddress(address) {
  return Boolean(address.street || address.district || address.cityCode || address.city || address.cep);
}

// Recebe o formulário do painel e monta o NotaFiscalEnvio da Brasil NFe.
// Os impostos (CFOP, CST, alíquotas) vêm do grupo de tributação cadastrado no painel da Brasil NFe (CodTributacao).
function buildInvoice(input, ambiente = environment()) {
  const body = input && typeof input === 'object' ? input : {};
  const model = Number(body.model);
  if (model !== 55 && model !== 65) return { error: 'Escolha NF-e ou NFC-e.' };
  const isNfce = model === 65;

  if (typeof body.internalId !== 'string' || !uuidPattern.test(body.internalId)) return { error: 'Identificador da nota inválido. Recarregue a página.' };

  const presence = body.presence === undefined ? 1 : Number(body.presence);
  if (!PRESENCE.has(presence)) return { error: 'Tipo de atendimento inválido.' };
  if (presence === 4 && !isNfce) return { error: 'Entrega em domicílio (indicador 4) só vale para NFC-e. Na NF-e use “não presencial, outros”.' };
  if (presence === 0) return { error: 'Escolha como foi o atendimento.' };

  const freight = body.freight === undefined ? 9 : Number(body.freight);
  if (!FREIGHT.has(freight)) return { error: 'Modalidade de frete inválida.' };

  const operation = text(body.operation, 60) || 'VENDA DE MERCADORIA';

  // Cliente
  const customerInput = body.customer && typeof body.customer === 'object' ? body.customer : {};
  const document = cleanDocument(customerInput.document);
  if (document.error) return { error: document.error };
  const name = text(customerInput.name, 60);
  const ieIndicator = customerInput.ieIndicator === undefined || customerInput.ieIndicator === '' ? 9 : Number(customerInput.ieIndicator);
  if (!IE_INDICATOR.has(ieIndicator)) return { error: 'Indicador de IE inválido.' };
  const ie = (typeof customerInput.ie === 'string' ? customerInput.ie : '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 14);
  const email = text(customerInput.email, 60);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'E-mail do cliente inválido.' };
  const phone = digits(customerInput.phone).slice(0, 14);
  const address = parseAddress(customerInput.address);

  let customer = null;
  if (!isNfce) {
    if (!document.value) return { error: 'Na NF-e o CPF ou CNPJ do cliente é obrigatório.' };
    if (!name) return { error: 'Informe o nome ou a razão social do cliente.' };
    const problem = addressError(address);
    if (problem) return { error: problem };
  } else if (hasAnyAddress(address)) {
    const problem = addressError(address);
    if (problem) return { error: problem };
  }
  if (ieIndicator === 1 && !ie) return { error: 'Cliente contribuinte do ICMS: informe a inscrição estadual.' };
  if (ieIndicator === 1 && document.value.length !== 14) return { error: 'Só CNPJ pode ser contribuinte do ICMS com IE.' };

  if (document.value || name || hasAnyAddress(address)) {
    customer = { CpfCnpj: document.value || undefined, NmCliente: name || undefined };
    if (!isNfce || document.value.length === 14) {
      customer.IndicadorIe = ieIndicator;
      if (ieIndicator === 1) customer.Ie = ie;
    }
    if (email || phone) customer.Contato = { Email: email || undefined, Telefone: phone || undefined };
    if (hasAnyAddress(address)) {
      customer.Endereco = {
        Logradouro: address.street,
        Numero: address.number,
        Complemento: address.complement || undefined,
        Bairro: address.district,
        CodMunicipio: address.cityCode,
        Municipio: address.city,
        Uf: address.uf,
        Cep: address.cep || undefined,
        CodPais: 1058,
        Pais: 'BRASIL'
      };
    }
  }

  // Itens
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return { error: 'Inclua pelo menos um produto.' };
  if (items.length > 50) return { error: 'No máximo 50 produtos por nota.' };
  const products = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index] && typeof items[index] === 'object' ? items[index] : {};
    const label = `Produto ${index + 1}`;
    const description = text(item.description, 120);
    const code = text(item.code, 60) || String(index + 1);
    const ncm = digits(item.ncm);
    const unit = text(item.unit, 6).toUpperCase() || 'UN';
    const quantity = positiveNumber(item.quantity, 4, 9999999);
    const unitPrice = positiveNumber(item.unitPrice, 4, 99999999);
    const taxCode = text(item.taxCode, 64);
    if (!description) return { error: `${label}: informe a descrição.` };
    if (!/^\d{8}$/.test(ncm)) return { error: `${label}: o NCM deve ter 8 números.` };
    if (quantity === null) return { error: `${label}: quantidade inválida.` };
    if (unitPrice === null) return { error: `${label}: valor unitário inválido.` };
    if (!/^[\w.-]{1,64}$/.test(taxCode)) return { error: `${label}: escolha a tributação.` };
    const total = money(quantity * unitPrice);
    if (total <= 0) return { error: `${label}: o total do item ficou zerado.` };
    products.push({
      CodProdutoServico: code,
      NmProduto: description,
      NCM: ncm,
      UnidadeComercial: unit,
      Quantidade: quantity,
      ValorUnitario: unitPrice,
      ValorTotal: total,
      OrigemProduto: 0,
      CodTributacao: taxCode
    });
  }
  const productsTotal = money(products.reduce((sum, product) => sum + product.ValorTotal, 0));

  // Frete cobrado do cliente: vai no total da nota (a Brasil NFe divide entre os itens).
  let freightValue = 0;
  if (body.freightValue !== undefined && body.freightValue !== null && body.freightValue !== '' && body.freightValue !== 0) {
    freightValue = positiveNumber(body.freightValue, 2, 99999999);
    if (freightValue === null) return { error: 'Valor do frete inválido.' };
  }
  if (freightValue > 0 && !isNfce && freight === 9) return { error: 'Há valor de frete: escolha no campo Frete quem faz o transporte.' };
  const total = money(productsTotal + freightValue);

  // Pagamento
  const paymentMethod = typeof body.paymentMethod === 'string' ? body.paymentMethod : '';
  if (!Object.prototype.hasOwnProperty.call(PAYMENT_METHODS, paymentMethod)) return { error: 'Escolha a forma de pagamento.' };
  const payment = paymentMethod === '90'
    ? { FormaPagamento: '90', VlPago: 0 }
    : { IndicadorPagamento: DEFERRED_PAYMENTS.has(paymentMethod) ? 1 : 0, FormaPagamento: paymentMethod, VlPago: total };
  if (paymentMethod === '99') payment.Descricao = 'Outros';

  const notes = text(body.notes, 2000);

  const invoice = {
    TipoAmbiente: ambiente,
    ModeloDocumento: model,
    Finalidade: 1,
    NaturezaOperacao: operation,
    IndicadorPresenca: presence,
    ConsumidorFinal: isNfce ? true : body.finalConsumer !== false,
    IdentificadorInterno: body.internalId.toLowerCase(),
    EnviarEmail: Boolean(email),
    Produtos: products,
    Pagamentos: [payment],
    Transporte: { ModalidadeFrete: freight }
  };
  if (freightValue > 0) invoice.ValorFrete = freightValue;
  if (customer) invoice.Cliente = customer;
  if (notes) invoice.Observacao = notes;
  return { invoice, total };
}

function parseCancel(body) {
  const key = digits(body && body.key);
  if (!/^\d{44}$/.test(key)) return { error: 'Chave de acesso inválida.' };
  const reason = text(body && body.reason, 255);
  if (reason.length < 15) return { error: 'Escreva o motivo do cancelamento com pelo menos 15 caracteres.' };
  return { key, reason };
}

// Cadastro de cliente (Cadastro/CriarCliente) a partir do formulário do painel.
function buildCustomer(input) {
  const body = input && typeof input === 'object' ? input : {};
  const document = cleanDocument(body.document);
  if (document.error) return { error: document.error };
  if (!document.value) return { error: 'Informe o CPF ou CNPJ do cliente.' };
  const name = text(body.name, 60);
  if (name.length < 2) return { error: 'Informe o nome ou a razão social do cliente.' };
  const ieIndicator = body.ieIndicator === undefined || body.ieIndicator === '' ? 9 : Number(body.ieIndicator);
  if (!IE_INDICATOR.has(ieIndicator)) return { error: 'Indicador de IE inválido.' };
  const ie = (typeof body.ie === 'string' ? body.ie : '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 14);
  if (ieIndicator === 1 && !ie) return { error: 'Cliente contribuinte do ICMS: informe a inscrição estadual.' };
  if (ieIndicator === 1 && document.value.length !== 14) return { error: 'Só CNPJ pode ser contribuinte do ICMS com IE.' };
  const email = text(body.email, 60);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'E-mail do cliente inválido.' };
  const phone = digits(body.phone).slice(0, 14);
  const address = parseAddress(body.address);
  const customer = {
    CpfCnpj: document.value,
    Nome: name,
    IndicadorIe: ieIndicator,
    Ie: ieIndicator === 1 ? ie : '',
    Email: email,
    Telefone: phone
  };
  if (hasAnyAddress(address)) {
    const problem = addressError(address);
    if (problem) return { error: problem };
    customer.Endereco = {
      Logradouro: address.street,
      Numero: address.number,
      Complemento: address.complement || '',
      Bairro: address.district,
      CodMunicipio: Number(address.cityCode),
      Municipio: address.city,
      Uf: address.uf,
      Cep: address.cep || '',
      CodPais: 1058,
      Pais: 'BRASIL'
    };
  }
  return { customer };
}

// ---------- Respostas para o painel ----------
function publicNote(note) {
  return {
    key: note.Chave || '',
    number: note.Numero ?? null,
    series: note.Serie ?? '',
    model: note.ModeloDocumento ?? null,
    value: typeof note.Valor === 'number' ? money(note.Valor) : 0,
    icms: typeof note.ValorIcms === 'number' ? money(note.ValorIcms) : 0,
    customerName: note.NomeDestinatario || '',
    customerDocument: note.CnpjDestinatario || '',
    issuerName: note.NomeEmissor || '',
    issuerDocument: note.CnpjEmissor || '',
    protocol: note.NumeroProtocolo || '',
    cfops: note.Cfops || '',
    status: note.Status ?? null,
    issuedAt: note.DtEmissao || note.DtRecebimento || '',
    internalId: note.IdentificadorInterno || ''
  };
}

function publicEmission(result, ambiente) {
  const info = (result && result.ReturnNF) || {};
  const errors = collectErrors(result);
  return {
    ok: info.Ok === true,
    key: info.ChaveNF || '',
    number: info.Numero ?? null,
    series: info.Serie ?? null,
    protocol: info.NumeroProtocolo || '',
    sefazCode: info.CodStatusRespostaSefaz ?? null,
    message: info.DsStatusRespostaSefaz || errors[0] || (info.Ok ? 'Autorizada' : 'A nota não foi autorizada.'),
    environment: info.DsTipoAmbiente || environmentLabel(ambiente),
    total: info.Detalhes && typeof info.Detalhes.valorNf === 'number' ? money(info.Detalhes.valorNf) : null,
    errors,
    warnings: collectWarnings(result)
  };
}

function publicCancel(result) {
  const errors = collectErrors(result);
  const processed = result && result.Status === 1 && !errors.length;
  return {
    ok: Boolean(processed),
    pending: Boolean(result && result.Status === 2),
    protocol: (result && result.NuProtocolo) || '',
    sefazCode: result ? result.CodStatusRespostaSefaz ?? null : null,
    message: (result && result.DsMotivo) || errors[0] || (processed ? 'Cancelamento registrado.' : 'O cancelamento não foi aceito.'),
    errors,
    warnings: collectWarnings(result)
  };
}

module.exports = {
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
  validCpf,
  validCnpj,
  text,
  digits
};
