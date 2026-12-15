// Testa as ações em lote do Apps Script (apps-script/Planilha.gs) contra uma planilha de mentira em memória.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

class FakeSheet {
  constructor(name, id) { this.name = name; this.id = id; this.cells = []; this.hidden = []; this.frozen = 0; this.formats = []; }
  getName() { return this.name; }
  getSheetId() { return this.id; }
  getLastRow() {
    for (let row = this.cells.length - 1; row >= 0; row -= 1) if ((this.cells[row] || []).some(value => value !== '' && value !== undefined)) return row + 1;
    return 0;
  }
  hideColumns(column) { this.hidden.push(column); }
  setFrozenRows(rows) { this.frozen = rows; }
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
      setValue: value => write([[value]]),
      setNumberFormat: format => { sheet.formats.push([row, column, rows, columns, format]); },
      setFontWeight() {}
    };
  }
}

function load(sheets = []) {
  const ss = {
    getSheetByName: name => sheets.find(sheet => sheet.name === name) || null,
    getSheets: () => sheets,
    insertSheet: name => { const sheet = new FakeSheet(name, sheets.length + 1); sheets.push(sheet); return sheet; },
    getSpreadsheetTimeZone: () => 'America/Sao_Paulo',
    getName: () => 'Vendas 2026',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/x'
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Planilha.gs'), 'utf8');
  const globals = {
    SpreadsheetApp: {}, LockService: {}, PropertiesService: {}, ContentService: {}, Logger: { log() {} }, Session: {},
    Utilities: {
      parseDate: text => new Date(`${text}T12:00:00-03:00`),
      formatDate: date => date.toISOString().slice(0, 10)
    }
  };
  const fns = new Function(...Object.keys(globals), `${source}\nreturn { upsertMany, deleteMany, listSaleIds, upsertExpenses, deleteExpenses, listExpenses };`)(...Object.values(globals));
  return { ss, sheets, ...fns };
}

const ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ID_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

// Linha do servidor: endereço, produto, qtd, unit., total, pagamento, responsável, observação.
const line = (address, product, qty, unit, extra = []) => [address, product, qty, unit, qty * unit, 'PIX', 'Ana', '', ...extra].slice(0, 8);
const sale = (id, rows, extra = {}) => ({ id, date: '2026-03-10', rows: rows || [line(`Rua ${id.slice(0, 1)}`, 'Gelo 5 kg', 2, 10)], ...extra });
const column = (sheet, index) => sheet.cells.slice(1).map(row => row[index]);

test('a aba "Vendas" é criada na primeira venda, com cabeçalho e código oculto', () => {
  const { ss, sheets, upsertMany } = load();
  assert.equal(sheets.length, 0);
  const result = upsertMany(ss, [sale(ID_A)]);
  assert.deepEqual(result.results, [{ id: ID_A, ok: true }]);
  const table = ss.getSheetByName('Vendas');
  assert.deepEqual(table.cells[0], ['Data', 'Endereço', 'Produto', 'Qtd', 'Unit.', 'Total', 'Pagamento', 'Resp. entrega', 'Observação', 'ID da venda']);
  assert.deepEqual(table.hidden, [10]);
  assert.equal(table.frozen, 1);
  assert.equal(table.cells[1][9], ID_A);
  assert.equal(table.cells[1][5], 20, 'total do item = 2 x 10');
});

test('venda com 2 itens vira 2 linhas com o mesmo código e os dados da venda repetidos', () => {
  const { ss, upsertMany } = load();
  upsertMany(ss, [sale(ID_A, [line('Rua A', 'Gelo 5 kg', 1, 8), line('Rua A', 'Galão de água', 1, 15)])]);
  const table = ss.getSheetByName('Vendas');
  assert.equal(table.getLastRow(), 3);
  assert.deepEqual(column(table, 9), [ID_A, ID_A]);
  assert.deepEqual(column(table, 2), ['Gelo 5 kg', 'Galão de água']);
  assert.deepEqual(column(table, 1), ['Rua A', 'Rua A']);
  assert.deepEqual(column(table, 7), ['Ana', 'Ana']);
});

test('reenviar a venda com a mesma quantidade de itens sobrescreve as linhas no lugar', () => {
  const { ss, upsertMany } = load();
  upsertMany(ss, [sale(ID_A, [line('Rua A', 'Gelo 5 kg', 1, 8), line('Rua A', 'Galão de água', 1, 15)]), sale(ID_B)]);
  upsertMany(ss, [sale(ID_A, [line('Rua Nova', 'Gelo 5 kg', 5, 8), line('Rua Nova', 'Galão de água', 1, 15)])]);
  const table = ss.getSheetByName('Vendas');
  assert.equal(table.getLastRow(), 4, 'não duplica');
  assert.deepEqual(column(table, 1), ['Rua Nova', 'Rua Nova', 'Rua b']);
  assert.equal(table.cells[1][5], 40);
});

test('mudar a quantidade de itens troca as linhas da venda: item incluído, depois removido', () => {
  const { ss, upsertMany } = load();
  upsertMany(ss, [sale(ID_A), sale(ID_B)]);
  const table = ss.getSheetByName('Vendas');
  upsertMany(ss, [sale(ID_A, [line('Rua a', 'Gelo 5 kg', 2, 10), line('Rua a', 'Cerveja lata', 6, 5)])]);
  assert.equal(table.getLastRow(), 4);
  assert.deepEqual(column(table, 9).sort(), [ID_A, ID_A, ID_B].sort());
  assert.deepEqual(column(table, 2).filter(Boolean).sort(), ['Cerveja lata', 'Gelo 5 kg', 'Gelo 5 kg']);
  upsertMany(ss, [sale(ID_A, [line('Rua a', 'Cerveja lata', 6, 5)])]);
  assert.equal(table.getLastRow(), 3);
  assert.deepEqual(column(table, 9).sort(), [ID_A, ID_B].sort());
});

test('mudar a data para outro mês não duplica nem cria aba: as mesmas linhas são regravadas', () => {
  const { ss, sheets, upsertMany } = load();
  upsertMany(ss, [sale(ID_A, null, { date: '2026-03-10' })]);
  upsertMany(ss, [sale(ID_A, null, { date: '2026-04-02' })]);
  const table = ss.getSheetByName('Vendas');
  assert.equal(sheets.length, 1, 'uma aba só');
  assert.equal(table.getLastRow(), 2);
  assert.equal(table.cells[1][0].toISOString().slice(0, 10), '2026-04-02');
});

test('venda sem itens ("Sem detalhe") é uma linha com o total', () => {
  const { ss, upsertMany } = load();
  upsertMany(ss, [sale(ID_A, [['Rua A', 'Sem detalhe', '', '', 80, 'PIX', 'Ana', '']])]);
  const table = ss.getSheetByName('Vendas');
  assert.equal(table.cells[1][2], 'Sem detalhe');
  assert.equal(table.cells[1][5], 80);
});

test('uma venda inválida não derruba as outras', () => {
  const { ss, upsertMany } = load();
  const result = upsertMany(ss, [{ id: 'x' }, sale(ID_A)]);
  assert.equal(result.results[0].ok, false);
  assert.equal(result.results[1].ok, true);
  assert.equal(ss.getSheetByName('Vendas').getLastRow(), 2);
});

test('texto que parece fórmula entra como texto', () => {
  const { ss, upsertMany } = load();
  upsertMany(ss, [sale(ID_A, [line('=HYPERLINK("x")', 'Gelo 5 kg', 1, 8)])]);
  assert.equal(ss.getSheetByName('Vendas').cells[1][1], "'=HYPERLINK(\"x\")");
});

test('deleteMany apaga todas as linhas da venda e diz o que não achou', () => {
  const { ss, upsertMany, deleteMany } = load();
  upsertMany(ss, [sale(ID_A, [line('Rua A', 'Gelo 5 kg', 1, 8), line('Rua A', 'Galão de água', 1, 15)]), sale(ID_B), sale(ID_C)]);
  const result = deleteMany(ss, [{ id: ID_A }, { id: ID_C }, { id: 'bbbbbbbb-0000-4000-8000-000000000000' }]);
  assert.deepEqual(result.results.map(r => [r.ok, r.notFound]).sort(), [[true, false], [true, false], [true, true]].sort());
  const table = ss.getSheetByName('Vendas');
  assert.equal(table.getLastRow(), 2);
  assert.equal(table.cells[1][9], ID_B, 'só a venda B sobrou');
});

test('deleteMany sem a aba "Vendas" não falha', () => {
  const { ss, deleteMany } = load();
  assert.deepEqual(deleteMany(ss, [{ id: ID_A }]).results, [{ id: ID_A, ok: true, notFound: true }]);
});

test('listSaleIds agrupa as linhas por venda e só conta as sem código (histórico)', () => {
  const { ss, upsertMany, listSaleIds } = load();
  upsertMany(ss, [sale(ID_A, [line('Rua A', 'Gelo 5 kg', 2, 10), line('Rua A', 'Galão de água', 1, 5)])]);
  const table = ss.getSheetByName('Vendas');
  table.cells.push([new Date(), 'Rua do histórico', 'Gelo 5 kg', 3, 10, 30, 'PIX', 'Zé', '', '']);
  const listing = listSaleIds(ss);
  assert.equal(listing.legacyRows, 1);
  assert.deepEqual(listing.rows, [{
    id: ID_A, address: 'Rua A', seller: 'Ana', duplicate: false,
    items: [{ product: 'Gelo 5 kg', qty: 2 }, { product: 'Galão de água', qty: 1 }]
  }]);
});

test('listSaleIds sem a aba devolve lista vazia', () => {
  const { ss, listSaleIds } = load();
  assert.deepEqual(listSaleIds(ss).rows, []);
});

test('listSaleIds avisa quando o mesmo produto aparece duas vezes na venda', () => {
  const { ss, upsertMany, listSaleIds } = load();
  upsertMany(ss, [sale(ID_A)]);
  const table = ss.getSheetByName('Vendas');
  table.cells.push([...table.cells[1]]);
  assert.equal(listSaleIds(ss).rows[0].duplicate, true);
});

test('upsertMany grava vendas novas num bloco só (poucas chamadas de planilha)', () => {
  const { ss, sheets, upsertMany } = load([]);
  upsertMany(ss, [sale(ID_A)]);
  const table = sheets[0];
  let calls = 0;
  const original = table.getRange.bind(table);
  table.getRange = (...args) => { calls += 1; return original(...args); };
  const batch = Array.from({ length: 50 }, (_, index) => sale(`${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`));
  upsertMany(ss, batch);
  assert.ok(calls < 12, `${calls} chamadas de intervalo para 50 vendas`);
  assert.equal(table.getLastRow(), 52);
});

test('a mesma venda duplicada na planilha fica com as linhas certas depois de reenviada', () => {
  const { ss, upsertMany } = load();
  upsertMany(ss, [sale(ID_A), sale(ID_B)]);
  const table = ss.getSheetByName('Vendas');
  table.cells.push([...table.cells[1]]);
  assert.equal(table.getLastRow(), 4);
  upsertMany(ss, [sale(ID_A, [line('Rua Corrigida', 'Gelo 5 kg', 2, 10)])]);
  assert.deepEqual(column(table, 9).sort(), [ID_A, ID_B].sort());
  assert.equal(table.cells.slice(1).find(row => row[9] === ID_A)[1], 'Rua Corrigida');
});

// ---------- Aba "Despesas" ----------
const EXP_BILL = 'bill:11111111-1111-4111-8111-111111111111';
const EXP_NFE = 'nfe:35260312345678000190550010000001231000001234:2';
// Linha do servidor: descrição, categoria, forma de pagamento, valor, favorecido, observações, anexo, origem.
const expenseRow = (description, amount = 100) => [description, 'Contas', 'PIX', amount, 'Cemig', '', '', 'Aviso de conta'];
const expense = (id, description, extra = {}) => ({ id, date: '2026-03-10', row: expenseRow(description), hash: 'abcdef0123456789', ...extra });

test('a aba "Despesas" é criada na primeira gravação, com cabeçalho e ID e hash ocultos', () => {
  const { ss, sheets, upsertExpenses } = load();
  assert.equal(sheets.length, 0);
  const result = upsertExpenses(ss, [expense(EXP_BILL, 'Luz')]);
  assert.deepEqual(result.results, [{ id: EXP_BILL, ok: true }]);
  const table = ss.getSheetByName('Despesas');
  assert.deepEqual(table.cells[0], ['Data', 'Descrição', 'Categoria', 'Forma de pagamento', 'Valor (R$)', 'Favorecido', 'Observações', 'Anexo', 'Origem', 'ID da despesa', 'Hash']);
  assert.deepEqual(table.hidden, [10]);
  assert.equal(table.frozen, 1);
  assert.equal(table.cells[1][1], 'Luz');
  assert.equal(table.cells[1][4], 100);
  assert.equal(table.cells[1][9], EXP_BILL);
  assert.equal(table.cells[1][10], 'abcdef0123456789');
  assert.equal(ss.getSheetByName('Vendas'), null, 'não cria a aba de vendas');
});

test('ids que não são UUID (conta paga, parcela de nota, lançamento) são aceitos', () => {
  const { ss, upsertExpenses } = load();
  const result = upsertExpenses(ss, [expense(EXP_BILL, 'Luz'), expense(EXP_NFE, 'NF-e 123'), expense('4f2a7c1e-9d3b-4c52-8e11-0a1b2c3d4e5f', 'Gasolina')]);
  assert.deepEqual(result.results.map(entry => entry.ok), [true, true, true]);
  assert.equal(ss.getSheetByName('Despesas').getLastRow(), 4);
});

test('reenviar a despesa sobrescreve a linha no lugar, sem duplicar', () => {
  const { ss, upsertExpenses } = load();
  upsertExpenses(ss, [expense(EXP_BILL, 'Luz'), expense(EXP_NFE, 'NF-e 123')]);
  upsertExpenses(ss, [expense(EXP_BILL, 'Luz de março', { hash: '0123456789abcdef' })]);
  const table = ss.getSheetByName('Despesas');
  assert.equal(table.getLastRow(), 3);
  assert.deepEqual(column(table, 1), ['Luz de março', 'NF-e 123']);
  assert.equal(table.cells[1][10], '0123456789abcdef');
});

test('linha repetida do mesmo ID é removida ao reenviar', () => {
  const { ss, upsertExpenses, listExpenses } = load();
  upsertExpenses(ss, [expense(EXP_BILL, 'Luz')]);
  const table = ss.getSheetByName('Despesas');
  table.cells.push(table.cells[1].slice());
  assert.equal(listExpenses(ss).rows[0].duplicate, true);
  upsertExpenses(ss, [expense(EXP_BILL, 'Luz')]);
  assert.equal(table.getLastRow(), 2);
  assert.equal(listExpenses(ss).rows[0].duplicate, false);
});

test('despesa inválida não derruba as outras', () => {
  const { ss, upsertExpenses } = load();
  const result = upsertExpenses(ss, [{ id: 'x y' }, expense(EXP_BILL, 'Luz'), expense('ok-1', 'Gás', { hash: 'zzzz' }), expense('ok-2', 'Água', { row: ['curto'] })]);
  assert.deepEqual(result.results.map(entry => entry.ok), [false, true, false, false]);
  assert.equal(ss.getSheetByName('Despesas').getLastRow(), 2);
});

test('texto que parece fórmula entra como texto', () => {
  const { ss, upsertExpenses } = load();
  upsertExpenses(ss, [expense(EXP_BILL, '=HYPERLINK("http://x")', { row: ['=1+1', '+cmd', '-x', 5, '@a', '=b', '', 'Lançamento'] })]);
  const cells = ss.getSheetByName('Despesas').cells[1];
  assert.deepEqual(cells.slice(1, 9), ["'=1+1", "'+cmd", "'-x", 5, "'@a", "'=b", '', 'Lançamento']);
});

test('excluir despesas pelo ID; ID desconhecido não é erro; linha sem ID nunca é tocada', () => {
  const { ss, upsertExpenses, deleteExpenses } = load();
  upsertExpenses(ss, [expense(EXP_BILL, 'Luz'), expense(EXP_NFE, 'NF-e 123')]);
  const table = ss.getSheetByName('Despesas');
  table.cells.push(['2026-01-05', 'Feita à mão', '', '', 50]);
  const result = deleteExpenses(ss, [EXP_BILL, 'nao-existe', 'id inválido']);
  assert.deepEqual(result.results, [{ id: EXP_BILL, ok: true, notFound: false }, { id: 'nao-existe', ok: true, notFound: true }, { id: 'id inválido', ok: false, error: 'Despesa inválida.' }]);
  assert.deepEqual(column(table, 1), ['NF-e 123', 'Feita à mão']);
});

test('listExpenses devolve id e hash, e só conta linhas feitas à mão', () => {
  const { ss, upsertExpenses, listExpenses } = load();
  assert.deepEqual(listExpenses(ss).rows, [], 'sem a aba: lista vazia, sem erro');
  upsertExpenses(ss, [expense(EXP_BILL, 'Luz', { hash: 'aaaaaaaa11111111' }), expense(EXP_NFE, 'NF-e 123', { hash: 'bbbbbbbb22222222' })]);
  ss.getSheetByName('Despesas').cells.push(['2026-01-05', 'Feita à mão']);
  const listing = listExpenses(ss);
  assert.deepEqual(listing.rows, [{ id: EXP_BILL, hash: 'aaaaaaaa11111111', duplicate: false }, { id: EXP_NFE, hash: 'bbbbbbbb22222222', duplicate: false }]);
  assert.equal(listing.legacyRows, 1);
});

test('despesa nova entra depois da última linha com dados, sem passar por cima de linhas feitas à mão', () => {
  const { ss, upsertExpenses } = load();
  upsertExpenses(ss, [expense(EXP_BILL, 'Luz')]);
  const table = ss.getSheetByName('Despesas');
  table.cells.push(['2026-01-05', 'Feita à mão']);
  upsertExpenses(ss, [expense(EXP_NFE, 'NF-e 123')]);
  assert.deepEqual(column(table, 1), ['Luz', 'Feita à mão', 'NF-e 123']);
});
