// Testa as ações em lote do Apps Script (apps-script/Planilha.gs) contra uma planilha de mentira em memória.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

class FakeSheet {
  constructor(name, id) { this.name = name; this.id = id; this.cells = []; this.hidden = []; }
  getName() { return this.name; }
  getSheetId() { return this.id; }
  getLastRow() {
    for (let row = this.cells.length - 1; row >= 0; row -= 1) if ((this.cells[row] || []).some(value => value !== '' && value !== undefined)) return row + 1;
    return 0;
  }
  hideColumns(column) { this.hidden.push(column); }
  deleteRow(row) { this.cells.splice(row - 1, 1); }
  getRange(row, column, rows = 1, columns = 1) {
    const sheet = this;
    const read = () => Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => {
      const value = (sheet.cells[row - 1 + r] || [])[column - 1 + c];
      return value === undefined ? '' : value;
    }));
    const write = values => values.forEach((line, r) => line.forEach((value, c) => {
      sheet.cells[row - 1 + r] = sheet.cells[row - 1 + r] || [];
      sheet.cells[row - 1 + r][column - 1 + c] = value;
    }));
    return {
      getValues: read,
      getValue: () => read()[0][0],
      setValues: write,
      setValue: value => write([[value]])
    };
  }
}

function load(sheets) {
  const ss = {
    getSheetByName: name => sheets.find(sheet => sheet.name === name) || null,
    getSheets: () => sheets,
    getSpreadsheetTimeZone: () => 'America/Sao_Paulo',
    getName: () => 'Vendas 2026',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/x'
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Planilha.gs'), 'utf8');
  const globals = {
    SpreadsheetApp: {}, LockService: {}, PropertiesService: {}, ContentService: {}, Logger: { log() {} }, Session: {},
    Utilities: {
      parseDate: text => new Date(`${text.replace(' ', 'T')}-03:00`),
      formatDate: date => date.toISOString().slice(0, 10)
    }
  };
  const fns = new Function(...Object.keys(globals), `${source}\nreturn { upsertMany, deleteMany, listSaleIds, upsertSale, tableRowValues };`)(...Object.values(globals));
  return { ss, ...fns };
}

const HEADER = ['Data', 'Endereço', 'Gelo qtd', 'Gelo unit.', 'Gelo total', 'Água qtd', 'Água unit.', 'Água total', 'Resp. Entrega', 'Forma de pagamento', 'Observação'];
const ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ID_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const sale = (id, extra = {}, fields = {}) => ({
  id, date: '2026-03-10', hintTab: '', row: new Array(10).fill(''),
  fields: { time: '10:00:00', address: `Rua ${id.slice(0, 1)}`, iceQty: 2, iceUnit: 10, waterQty: 0, waterUnit: 0, totalOnly: 0, seller: 'Ana', payment: 'PIX', notes: '', ...fields },
  ...extra
});

function entradas() {
  const table = new FakeSheet('Entradas', 1);
  table.cells[0] = [...HEADER];
  return table;
}

test('upsertMany grava várias vendas de uma vez, no fim da aba, com o código na coluna L', () => {
  const table = entradas();
  const { ss, upsertMany } = load([table]);
  const result = upsertMany(ss, [sale(ID_A), sale(ID_B, {}, { waterQty: 3, waterUnit: 5 })]);
  assert.deepEqual(result.results.map(r => [r.id, r.ok, r.row]), [[ID_A, true, 2], [ID_B, true, 3]]);
  assert.equal(table.cells[1][11], ID_A);
  assert.equal(table.cells[2][11], ID_B);
  assert.equal(table.cells[1][4], 20, 'gelo total = 2 x 10');
  assert.equal(table.cells[2][7], 15, 'água total = 3 x 5');
  assert.equal(table.cells[0][11], 'ID app de vendas');
  assert.deepEqual(table.hidden, [12]);
});

test('upsertMany sobrescreve a linha da venda que já existe, sem duplicar', () => {
  const table = entradas();
  const { ss, upsertMany } = load([table]);
  upsertMany(ss, [sale(ID_A)]);
  const second = upsertMany(ss, [sale(ID_A, {}, { address: 'Rua Nova', iceQty: 5, iceUnit: 10 }), sale(ID_C)]);
  assert.deepEqual(second.results.map(r => r.row), [2, 3]);
  assert.equal(table.getLastRow(), 3);
  assert.equal(table.cells[1][1], 'Rua Nova');
  assert.equal(table.cells[1][4], 50);
});

test('venda importada só com valor total leva o total na coluna do gelo', () => {
  const table = entradas();
  const { ss, upsertMany } = load([table]);
  upsertMany(ss, [sale(ID_A, {}, { iceQty: 0, iceUnit: 0, totalOnly: 80 })]);
  assert.equal(table.cells[1][2], '');
  assert.equal(table.cells[1][4], 80);
});

test('uma venda inválida não derruba as outras', () => {
  const table = entradas();
  const { ss, upsertMany } = load([table]);
  const result = upsertMany(ss, [{ id: 'x' }, sale(ID_A)]);
  assert.equal(result.results[0].ok, false);
  assert.equal(result.results[1].ok, true);
  assert.equal(table.getLastRow(), 2);
});

test('texto que parece fórmula entra como texto', () => {
  const table = entradas();
  const { ss, upsertMany } = load([table]);
  upsertMany(ss, [sale(ID_A, {}, { address: '=HYPERLINK("x")' })]);
  assert.equal(table.cells[1][1], "'=HYPERLINK(\"x\")");
});

test('deleteMany apaga as linhas de baixo para cima e diz o que não achou', () => {
  const table = entradas();
  const { ss, upsertMany, deleteMany } = load([table]);
  upsertMany(ss, [sale(ID_A), sale(ID_B), sale(ID_C)]);
  const result = deleteMany(ss, [{ id: ID_A, hintTab: 'Entradas' }, { id: ID_C }, { id: 'bbbbbbbb-0000-4000-8000-000000000000' }]);
  assert.deepEqual(result.results.map(r => [r.ok, r.notFound]).sort(), [[true, false], [true, false], [true, true]].sort());
  assert.equal(table.getLastRow(), 2);
  assert.equal(table.cells[1][11], ID_B, 'só a venda B sobrou');
});

test('listSaleIds devolve as linhas com código e só conta as sem código (histórico)', () => {
  const table = entradas();
  table.cells[1] = [new Date(), 'Rua do histórico', 3, 10, 30, '', '', '', 'Zé', 'PIX', ''];
  const { ss, upsertMany, listSaleIds } = load([table]);
  upsertMany(ss, [sale(ID_A, {}, { waterQty: 1, waterUnit: 5 })]);
  const listing = listSaleIds(ss);
  assert.equal(listing.legacyRows, 1);
  assert.equal(listing.rows.length, 1);
  assert.deepEqual(listing.rows[0], { id: ID_A, tab: 'Entradas', address: 'Rua a', iceQty: 2, waterQty: 1, seller: 'Ana' });
});

test('upsertMany lê a coluna de códigos uma vez só (não faz uma busca por venda)', () => {
  const table = entradas();
  let reads = 0;
  const original = table.getRange.bind(table);
  table.getRange = (...args) => { reads += 1; return original(...args); };
  const { ss, upsertMany } = load([table]);
  const batch = Array.from({ length: 50 }, (_, index) => sale(`${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`));
  upsertMany(ss, batch);
  assert.ok(reads < 20, `${reads} leituras/escritas de intervalo para 50 vendas`);
  assert.equal(table.getLastRow(), 51);
});

test('upsertMany deixa uma linha só quando a mesma venda aparece duplicada na planilha', () => {
  const table = entradas();
  const { ss, upsertMany } = load([table]);
  upsertMany(ss, [sale(ID_A), sale(ID_B)]);
  table.cells.push([...table.cells[1]]);
  assert.equal(table.getLastRow(), 4);
  upsertMany(ss, [sale(ID_A, {}, { address: 'Rua Corrigida' })]);
  const ids = table.cells.slice(1).map(row => row[11]);
  assert.deepEqual(ids.sort(), [ID_A, ID_B].sort());
  assert.equal(table.cells.find(row => row[11] === ID_A)[1], 'Rua Corrigida');
});

test('código solto na coluna L de linhas sem dados (limpeza manual) é ignorado: a venda entra dentro da tabela', () => {
  const table = entradas();
  // Linhas 2 a 19 sem data nem endereço, mas com código antigo na coluna oculta L.
  for (let row = 2; row <= 19; row += 1) {
    table.cells[row - 1] = ['', '', '', '', '', '', '', '', '', '', '', `00000000-0000-4000-8000-${String(row).padStart(12, '0')}`];
  }
  const { ss, upsertMany, listSaleIds } = load([table]);
  const result = upsertMany(ss, [sale(ID_A), sale(ID_B)]);
  assert.deepEqual(result.results.map(r => r.row), [2, 3], 'ocupa as primeiras linhas livres, não o fim');
  assert.equal(table.cells[1][11], ID_A);
  assert.equal(table.cells[2][11], ID_B);
  assert.equal(table.cells[1][1], 'Rua a');
  // Os códigos soltos que sobraram (linhas 4 a 19) não viram vendas na reconciliação.
  assert.deepEqual(listSaleIds(ss).rows.map(row => row.id).sort(), [ID_A, ID_B].sort());
});

test('linhas livres no meio da tabela são preenchidas antes de abrir linha nova no fim', () => {
  const table = entradas();
  const { ss, upsertMany } = load([table]);
  upsertMany(ss, [sale(ID_A), sale(ID_B), sale(ID_C)]);
  table.cells[2] = ['', '', '', '', '', '', '', '', '', '', '', ID_B];
  const next = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const result = upsertMany(ss, [sale(next)]);
  assert.equal(result.results[0].row, 3, 'a linha esvaziada à mão (3) é reaproveitada');
  assert.equal(table.getLastRow(), 4);
});
