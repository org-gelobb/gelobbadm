// Testa a leitura de planilhas de vendas do painel (bloco <sales-parser> do app.js) sem navegador:
// as funções são extraídas do próprio app.js, então o teste acompanha o código real.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `função ${name} não encontrada no app.js`);
  let depth = 0;
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`fim de ${name} não encontrado`);
}

const block = source.slice(source.indexOf('// <sales-parser>'), source.indexOf('// </sales-parser>'));
const SALE_PAYMENTS = "{ dinheiro: 'DINHEIRO', pix: 'PIX', cartao: 'CARTÃO', a_receber: 'Á RECEBER', boleto: 'BOLETO' }";
const SALE_PAYMENT_KEYS = "{ DINHEIRO: 'dinheiro', PIX: 'pix', CARTAO: 'cartao', ARECEBER: 'a_receber', BOLETO: 'boleto' }";

function load(sheets) {
  const code = `
    const SALE_PAYMENTS = ${SALE_PAYMENTS};
    const SALE_PAYMENT_KEYS = ${SALE_PAYMENT_KEYS};
    const SALE_PAYMENT_ALIASES = {};
    const normalize = value => String(value ?? '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim();
    ${['salePaymentText', 'salePaymentGroup', 'parseAmount', 'parseDate', 'findHeader', 'valueAt'].map(extractFunction).join('\n')}
    ${block}
    return { parseSalesRows, parseSalesWorkbook, mergeSalesSources };
  `;
  const XLSX = { utils: { sheet_to_json: sheet => sheet } };
  return new Function('XLSX', code)(XLSX);
}

const d = (y, m, day) => new Date(y, m - 1, day);

test('planilha com gelo e água lê quantidades, valores unitários, responsável e observação', () => {
  const { parseSalesRows } = load();
  const rows = [
    ['Data', 'Endereço', 'Quantidade Gelo', 'Valor total', 'Valor unitário', 'Observação', 'Quantidade Água', 'Valor total', 'Valor unitário', 'Resp. Entrega', 'Forma de Pagamento'],
    [d(2026, 3, 10), 'Rua A, 1', 10, 120, 12, 'portão azul', 2, 10, 5, 'João', 'Pix'],
    [d(2026, 3, 11), 'Rua B, 2', 4, 40, 10, '', '', '', '', 'Maria', 'Á RECEBER'],
    ['', '', '', 160, '', '', '', 10, '', '', '']
  ];
  const { entries, skipped } = parseSalesRows(rows);
  assert.equal(skipped, 0);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    (({ amount, iceQty, iceAmount, iceUnit, waterQty, waterAmount, waterUnit, seller, notes, rawPayment, payment }) =>
      ({ amount, iceQty, iceAmount, iceUnit, waterQty, waterAmount, waterUnit, seller, notes, rawPayment, payment }))(entries[0]),
    { amount: 130, iceQty: 10, iceAmount: 120, iceUnit: 12, waterQty: 2, waterAmount: 10, waterUnit: 5, seller: 'João', notes: 'portão azul', rawPayment: 'Pix', payment: 'PIX' }
  );
  assert.equal(entries[1].iceQty, 4);
  assert.equal(entries[1].waterQty, 0);
  assert.equal(entries[1].seller, 'Maria');
  assert.equal(entries[1].payment, 'Á RECEBER');
});

test('planilha antiga só com valor total continua sendo lida (sem detalhes de gelo e água)', () => {
  const { parseSalesRows } = load();
  const rows = [
    ['Data', 'Endereço', 'Valor total', 'Forma de pagamento', 'Bairro'],
    [d(2026, 1, 5), 'Rua C, 3', 55.5, 'DINHEIRO', 'Centro'],
    [d(2026, 1, 6), '', 0, '', '']
  ];
  const { entries } = parseSalesRows(rows);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].amount, 55.5);
  assert.equal(entries[0].iceQty, null);
  assert.equal(entries[0].regionFromFile, 'Centro');
  assert.equal(entries[0].waterQty, null);
});

test('linha com valor e sem data válida é contada como ignorada', () => {
  const { parseSalesRows } = load();
  const { entries, skipped } = parseSalesRows([
    ['Data', 'Endereço', 'Valor total'],
    ['sem data', 'Rua D', 20],
    [d(2026, 2, 2), 'Rua E', 30]
  ]);
  assert.equal(entries.length, 1);
  assert.equal(skipped, 1);
});

test('a mesma venda em duas planilhas conta uma vez; repetida dentro da mesma planilha conta todas', () => {
  const { mergeSalesSources } = load();
  const entry = { date: d(2026, 3, 10), address: 'Rua A', amount: 10, payment: 'PIX', region: '' };
  const { entries, repeated } = mergeSalesSources([
    { name: 'App de vendas', entries: [entry, entry] },
    { name: '2026', entries: [entry, entry, entry] }
  ]);
  assert.equal(entries.length, 3);
  assert.equal(repeated, 2);
});
