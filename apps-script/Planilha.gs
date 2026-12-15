/**
 * Gelo BB · Ligação entre o app de vendas e a planilha de vendas (backup).
 *
 * Cole este código em: planilha > Extensões > Apps Script (substituindo o conteúdo de Código.gs).
 * Depois siga o passo a passo do SETUP.md ("App de vendas"). Não precisa editar nada aqui:
 * a senha fica em Configurações do projeto > Propriedades do script > GELOBB_SECRET.
 *
 * O que ele faz:
 *  - mantém a aba "Despesas", com UMA LINHA POR DESPESA do Financeiro (lançadas, contas pagas e notas de entrada),
 *    criada na primeira gravação; o ID (J) e o hash (K) ficam ocultos e servem para o servidor enviar só o que mudou;
 *  - mantém uma aba só, "Vendas", com UMA LINHA POR ITEM VENDIDO (uma venda de 1 gelo e 1 água ocupa duas
 *    linhas, com o mesmo código e os dados da venda repetidos nas duas);
 *  - cria a aba na primeira venda, com o cabeçalho;
 *  - guarda o código da venda na coluna J (oculta) para o servidor corrigir ou excluir as linhas certas.
 * Produto novo no painel não exige mudar nada aqui: é só um valor novo na coluna "Produto".
 */

var SECRET_PROPERTY = 'GELOBB_SECRET';
// Opcional: a senha escrita direto no script (fica só no Apps Script, nunca no GitHub).
// Vazio = usa a propriedade GELOBB_SECRET.
var EMBEDDED_SECRET = '';
var SALES_TAB = 'Vendas';
// Data | Endereço | Produto | Qtd | Unit. | Total | Pagamento | Resp. entrega | Observação | ID da venda
var HEADER = ['Data', 'Endereço', 'Produto', 'Qtd', 'Unit.', 'Total', 'Pagamento', 'Resp. entrega', 'Observação', 'ID da venda'];
var ID_COLUMN = 10; // J
var COLUMNS = 10;
var MAX_BATCH = 300;
// Despesas: Data | Descrição | Categoria | Forma de pagamento | Valor (R$) | Favorecido | Observações | Anexo | Origem | ID da despesa | Hash
var EXPENSES_TAB = 'Despesas';
var EXPENSES_HEADER = ['Data', 'Descrição', 'Categoria', 'Forma de pagamento', 'Valor (R$)', 'Favorecido', 'Observações', 'Anexo', 'Origem', 'ID da despesa', 'Hash'];
var EXP_ID_COLUMN = 10; // J
var EXP_HASH_COLUMN = 11; // K
var EXP_COLUMNS = 11;
var EXP_VISIBLE_COLUMNS = 8; // Descrição … Origem, entre a data e o ID
// O id da despesa não é UUID: "bill:<uuid>" (conta paga), "nfe:<chave>:<n>" (parcela de nota), o id do lançamento…
var EXP_ID_PATTERN = /^[A-Za-z0-9:._-]{1,120}$/;
var HASH_PATTERN = /^[0-9a-f]{8,64}$/i;
var ID_PATTERN = /^[0-9a-f-]{36}$/i;

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (error) {
    return reply({ ok: false, error: 'Requisição inválida.' });
  }
  var secret = String(EMBEDDED_SECRET || PropertiesService.getScriptProperties().getProperty(SECRET_PROPERTY) || '').trim();
  if (!secret) {
    return reply({ ok: false, error: 'Este projeto do Apps Script não tem a propriedade GELOBB_SECRET. Rode a função configurarSenha neste mesmo projeto.' });
  }
  if (typeof body.secret !== 'string' || !sameText(body.secret.trim(), secret)) {
    return reply({ ok: false, error: 'Senha da planilha não confere: no Apps Script ela tem ' + secret.length +
      ' caracteres, código ' + fingerprint(secret) + '.' });
  }

  // Só leitura: não precisa esperar a vez de quem está gravando.
  if (body.action === 'listIds' || body.action === 'listExpenses') {
    try {
      var reading = SpreadsheetApp.getActiveSpreadsheet();
      return reply(body.action === 'listIds' ? listSaleIds(reading) : listExpenses(reading));
    } catch (error) {
      return reply({ ok: false, error: String((error && error.message) || error) });
    }
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return reply({ ok: false, error: 'Planilha ocupada. Tente novamente.' });
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (body.action === 'ping') return reply({ ok: true, name: ss.getName(), url: ss.getUrl() });
    if (body.action === 'upsertMany') return reply(upsertMany(ss, body.sales));
    if (body.action === 'deleteMany') return reply(deleteMany(ss, body.items));
    if (body.action === 'upsertExpenses') return reply(upsertExpenses(ss, body.entries));
    if (body.action === 'deleteExpenses') return reply(deleteExpenses(ss, body.ids));
    return reply({ ok: false, error: 'Ação desconhecida.' });
  } catch (error) {
    return reply({ ok: false, error: String((error && error.message) || error) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return reply({ ok: false, error: 'Use o app de vendas para registrar vendas.' });
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

// Começo do SHA-256 da senha: permite comparar com o painel sem mostrar a senha.
function fingerprint(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .slice(0, 4)
    .map(function (byte) { return ('0' + (byte & 0xff).toString(16)).slice(-2); })
    .join('');
}

/** Grava a senha. Troque o texto entre aspas pela mesma senha do Vercel e clique em Executar. */
function configurarSenha() {
  var senha = 'COLE_A_SENHA_AQUI';
  if (senha === 'COLE_A_SENHA_AQUI' || senha.trim().length < 16) throw new Error('Cole a senha entre as aspas antes de executar.');
  PropertiesService.getScriptProperties().setProperty(SECRET_PROPERTY, senha.trim());
  Logger.log('Senha gravada neste projeto: ' + senha.trim().length + ' caracteres, código ' + fingerprint(senha.trim()));
  Logger.log('Confira em Implantar > Gerenciar implantações se o URL termina igual ao do Vercel.');
}

// Texto vindo do app nunca vira fórmula: um apóstrofo no início faz o Sheets gravar como texto
// (o apóstrofo não aparece na célula). Números ficam como estão.
function asText(value) {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Aba "Vendas" ----------

// A aba, criada com o cabeçalho se ainda não existe.
function getSalesSheet(ss) {
  var sheet = ss.getSheetByName(SALES_TAB);
  if (sheet) return sheet;
  sheet = ss.insertSheet(SALES_TAB);
  sheet.getRange(1, 1, 1, COLUMNS).setValues([HEADER]);
  sheet.getRange(1, 1, 1, COLUMNS).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.hideColumns(ID_COLUMN);
  return sheet;
}

function validSale(sale) {
  if (!sale || !ID_PATTERN.test(sale.id || '') || !/^\d{4}-\d{2}-\d{2}$/.test(sale.date || '') ||
      !Array.isArray(sale.rows) || !sale.rows.length || sale.rows.length > 100) {
    return false;
  }
  return sale.rows.every(function (row) { return Array.isArray(row) && row.length === COLUMNS - 2; });
}

// Valores de uma linha de item: data, as 8 colunas do servidor (endereço … observação) e o código da venda.
function lineValues(date, id, row) {
  return [date].concat(row.map(asText)).concat([id]);
}

// Primeira linha livre: depois da última linha com data ou endereço.
function nextDataRow(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 2;
  var values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
  for (var i = values.length - 1; i >= 0; i--) {
    if (String(values[i][0]).trim() !== '' || String(values[i][1]).trim() !== '') return i + 3;
  }
  return 2;
}

// Linhas de cada venda: { id: [linha, linha…] }, em ordem crescente.
function indexSales(sheet) {
  var lastRow = sheet.getLastRow();
  var rows = {};
  if (lastRow < 2) return rows;
  var ids = sheet.getRange(2, ID_COLUMN, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    var id = String(ids[i][0]).trim();
    if (!id) continue;
    if (!rows[id]) rows[id] = [];
    rows[id].push(i + 2);
  }
  return rows;
}

// ---------- Em lote (fila de backup) ----------
// Cada venda devolve o seu próprio resultado: um erro numa venda não derruba as outras.
// Uma venda é regravada inteira: se a quantidade de linhas não mudou, cada linha é sobrescrita no lugar;
// se mudou (item incluído, removido ou cópias da venda), as linhas antigas saem e as novas vão para o fim.
function upsertMany(ss, sales) {
  if (!Array.isArray(sales) || !sales.length) return { ok: true, results: [] };
  if (sales.length > MAX_BATCH) throw new Error('Lote grande demais (máximo ' + MAX_BATCH + ' vendas).');
  var sheet = getSalesSheet(ss);
  var timeZone = ss.getSpreadsheetTimeZone() || 'America/Sao_Paulo';
  var index = indexSales(sheet);
  var results = [];
  var removeRows = [];
  var appendLines = [];

  sales.forEach(function (sale) {
    try {
      if (!validSale(sale)) throw new Error('Dados da venda incompletos.');
      var date = Utilities.parseDate(sale.date, timeZone, 'yyyy-MM-dd');
      var existing = index[sale.id] || [];
      if (existing.length === sale.rows.length) {
        sale.rows.forEach(function (row, position) {
          sheet.getRange(existing[position], 1, 1, COLUMNS).setValues([lineValues(date, sale.id, row)]);
        });
      } else {
        existing.forEach(function (row) { removeRows.push(row); });
        sale.rows.forEach(function (row) { appendLines.push(lineValues(date, sale.id, row)); });
      }
      results.push({ id: sale.id, ok: true });
    } catch (error) {
      results.push({ id: sale && sale.id, ok: false, error: String((error && error.message) || error) });
    }
  });

  // Apaga de baixo para cima para os números das linhas não mudarem no meio.
  removeRows.sort(function (a, b) { return b - a; }).forEach(function (row) { sheet.deleteRow(row); });
  if (appendLines.length) {
    var start = nextDataRow(sheet);
    sheet.getRange(start, 1, appendLines.length, COLUMNS).setValues(appendLines);
    sheet.getRange(start, 1, appendLines.length, 1).setNumberFormat('dd/MM/yyyy');
    sheet.getRange(start, 5, appendLines.length, 2).setNumberFormat('R$ #,##0.00');
  }
  return { ok: true, results: results };
}

// Exclui as linhas de várias vendas pelo código. Apagadas de baixo para cima.
function deleteMany(ss, items) {
  if (!Array.isArray(items) || !items.length) return { ok: true, results: [] };
  if (items.length > MAX_BATCH) throw new Error('Lote grande demais (máximo ' + MAX_BATCH + ' vendas).');
  var sheet = ss.getSheetByName(SALES_TAB);
  var index = sheet ? indexSales(sheet) : {};
  var results = [];
  var removeRows = [];
  items.forEach(function (item) {
    var id = item && item.id;
    if (!ID_PATTERN.test(id || '')) {
      results.push({ id: id, ok: false, error: 'Venda inválida.' });
      return;
    }
    var rows = index[id] || [];
    rows.forEach(function (row) { removeRows.push(row); });
    results.push({ id: id, ok: true, notFound: !rows.length });
  });
  removeRows.sort(function (a, b) { return b - a; }).forEach(function (row) { sheet.deleteRow(row); });
  return { ok: true, results: results };
}

// Uma entrada por venda que está na planilha, para a reconciliação diária: endereço, responsável e os itens
// (produto e quantidade de cada linha). duplicate = o mesmo produto aparece em mais de uma linha da venda.
// Linha com endereço e sem código é histórico anterior ao app: só é contada (legacyRows), nunca alterada.
function listSaleIds(ss) {
  var sheet = ss.getSheetByName(SALES_TAB);
  var sales = {};
  var order = [];
  var legacy = 0;
  var lastRow = sheet ? sheet.getLastRow() : 0;
  if (lastRow >= 2) {
    sheet.getRange(2, 1, lastRow - 1, COLUMNS).getValues().forEach(function (row) {
      var id = String(row[ID_COLUMN - 1]).trim();
      if (!id) {
        if (String(row[1]).trim() !== '' && String(row[0]).trim() !== '') legacy += 1;
        return;
      }
      if (!sales[id]) {
        sales[id] = { id: id, address: String(row[1]), seller: String(row[7]), items: [], duplicate: false };
        order.push(id);
      }
      var entry = sales[id];
      var product = String(row[2]);
      if (entry.items.some(function (item) { return item.product === product; })) entry.duplicate = true;
      entry.items.push({ product: product, qty: Number(row[3]) || 0 });
    });
  }
  return { ok: true, name: ss.getName(), url: ss.getUrl(), rows: order.map(function (id) { return sales[id]; }), legacyRows: legacy };
}

// ---------- Aba "Despesas" ----------

// A aba, criada com o cabeçalho se ainda não existe. Se já houver uma aba com esse nome, ela é usada como está:
// linhas sem ID (feitas à mão) nunca são alteradas.
function getExpensesSheet(ss) {
  var sheet = ss.getSheetByName(EXPENSES_TAB);
  if (sheet) return sheet;
  sheet = ss.insertSheet(EXPENSES_TAB);
  sheet.getRange(1, 1, 1, EXP_COLUMNS).setValues([EXPENSES_HEADER]);
  sheet.getRange(1, 1, 1, EXP_COLUMNS).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.hideColumns(EXP_ID_COLUMN, 2);
  return sheet;
}

function validExpense(entry) {
  return !!entry && EXP_ID_PATTERN.test(entry.id || '') && /^\d{4}-\d{2}-\d{2}$/.test(entry.date || '') &&
    HASH_PATTERN.test(entry.hash || '') && Array.isArray(entry.row) && entry.row.length === EXP_VISIBLE_COLUMNS;
}

// Data, as 8 colunas do servidor (descrição … origem), o ID e o hash.
function expenseValues(date, entry) {
  return [date].concat(entry.row.map(asText)).concat([entry.id, entry.hash]);
}

// Linhas de cada despesa: { id: [linha, linha…] }, em ordem crescente.
function indexExpenses(sheet) {
  var lastRow = sheet.getLastRow();
  var rows = {};
  if (lastRow < 2) return rows;
  var ids = sheet.getRange(2, EXP_ID_COLUMN, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    var id = String(ids[i][0]).trim();
    if (!id) continue;
    if (!rows[id]) rows[id] = [];
    rows[id].push(i + 2);
  }
  return rows;
}

// Grava várias despesas. Cada uma devolve o seu resultado: um erro numa não derruba as outras. A despesa que já
// está na planilha é sobrescrita no lugar; a nova vai para o fim; linha repetida do mesmo ID é removida.
function upsertExpenses(ss, entries) {
  if (!Array.isArray(entries) || !entries.length) return { ok: true, results: [] };
  if (entries.length > MAX_BATCH) throw new Error('Lote grande demais (máximo ' + MAX_BATCH + ' despesas).');
  var sheet = getExpensesSheet(ss);
  var timeZone = ss.getSpreadsheetTimeZone() || 'America/Sao_Paulo';
  var index = indexExpenses(sheet);
  var results = [];
  var removeRows = [];
  var appendLines = [];

  entries.forEach(function (entry) {
    try {
      if (!validExpense(entry)) throw new Error('Dados da despesa incompletos.');
      var date = Utilities.parseDate(entry.date, timeZone, 'yyyy-MM-dd');
      var existing = index[entry.id] || [];
      if (existing.length) {
        sheet.getRange(existing[0], 1, 1, EXP_COLUMNS).setValues([expenseValues(date, entry)]);
        existing.slice(1).forEach(function (row) { removeRows.push(row); });
      } else {
        appendLines.push(expenseValues(date, entry));
      }
      results.push({ id: entry.id, ok: true });
    } catch (error) {
      results.push({ id: entry && entry.id, ok: false, error: String((error && error.message) || error) });
    }
  });

  // Apaga de baixo para cima para os números das linhas não mudarem no meio.
  removeRows.sort(function (a, b) { return b - a; }).forEach(function (row) { sheet.deleteRow(row); });
  if (appendLines.length) {
    var start = nextDataRow(sheet);
    sheet.getRange(start, 1, appendLines.length, EXP_COLUMNS).setValues(appendLines);
    sheet.getRange(start, 1, appendLines.length, 1).setNumberFormat('dd/MM/yyyy');
    sheet.getRange(start, 5, appendLines.length, 1).setNumberFormat('R$ #,##0.00');
  }
  return { ok: true, results: results };
}

// Exclui as linhas de várias despesas pelo ID. Linhas sem ID (feitas à mão) nunca são tocadas.
function deleteExpenses(ss, ids) {
  if (!Array.isArray(ids) || !ids.length) return { ok: true, results: [] };
  if (ids.length > MAX_BATCH) throw new Error('Lote grande demais (máximo ' + MAX_BATCH + ' despesas).');
  var sheet = ss.getSheetByName(EXPENSES_TAB);
  var index = sheet ? indexExpenses(sheet) : {};
  var results = [];
  var removeRows = [];
  ids.forEach(function (id) {
    if (!EXP_ID_PATTERN.test(id || '')) {
      results.push({ id: id, ok: false, error: 'Despesa inválida.' });
      return;
    }
    var rows = index[id] || [];
    rows.forEach(function (row) { removeRows.push(row); });
    results.push({ id: id, ok: true, notFound: !rows.length });
  });
  removeRows.sort(function (a, b) { return b - a; }).forEach(function (row) { sheet.deleteRow(row); });
  return { ok: true, results: results };
}

// Uma entrada por despesa que está na planilha (id e hash), para o servidor enviar só o que mudou.
// duplicate = o mesmo ID aparece em mais de uma linha. Linha com dados e sem ID é histórico feito à mão: só é contada.
function listExpenses(ss) {
  var sheet = ss.getSheetByName(EXPENSES_TAB);
  var found = {};
  var order = [];
  var legacy = 0;
  var lastRow = sheet ? sheet.getLastRow() : 0;
  if (lastRow >= 2) {
    sheet.getRange(2, 1, lastRow - 1, EXP_COLUMNS).getValues().forEach(function (row) {
      var id = String(row[EXP_ID_COLUMN - 1]).trim();
      if (!id) {
        if (String(row[0]).trim() !== '' || String(row[1]).trim() !== '') legacy += 1;
        return;
      }
      if (found[id]) {
        found[id].duplicate = true;
        return;
      }
      found[id] = { id: id, hash: String(row[EXP_HASH_COLUMN - 1]).trim(), duplicate: false };
      order.push(id);
    });
  }
  return { ok: true, name: ss.getName(), url: ss.getUrl(), rows: order.map(function (id) { return found[id]; }), legacyRows: legacy };
}

/**
 * Rode uma vez pelo editor: protege as abas de vendas e de despesas para só o dono da planilha e este script editarem.
 * A planilha é só um backup do banco; correções são feitas no painel.
 */
function protegerPlanilha() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var me = Session.getEffectiveUser();
  [[getSalesSheet(ss), 'Backup das vendas: edite pelo painel'], [getExpensesSheet(ss), 'Backup das despesas: edite pelo painel']].forEach(function (pair) {
    var sheet = pair[0];
    // Rodar de novo não cria outra proteção na mesma aba.
    var already = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).filter(function (item) { return item.getDescription() === pair[1]; });
    if (already.length) {
      Logger.log('Já protegida: ' + sheet.getName());
      return;
    }
    var protection = sheet.protect().setDescription(pair[1]);
    protection.addEditor(me);
    protection.removeEditors(protection.getEditors().filter(function (user) { return user.getEmail() !== me.getEmail(); }));
    if (protection.canDomainEdit()) protection.setDomainEdit(false);
    Logger.log('Protegida: ' + sheet.getName());
  });
}

/** Rode esta função uma vez pelo editor para autorizar o script e testar a ligação. */
function testarLigacao() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var secret = PropertiesService.getScriptProperties().getProperty(SECRET_PROPERTY);
  Logger.log('Planilha: ' + ss.getName());
  Logger.log(secret ? 'GELOBB_SECRET configurada.' : 'Falta criar a propriedade GELOBB_SECRET.');
  var sheet = getSalesSheet(ss);
  Logger.log('Aba "' + sheet.getName() + '" pronta · próxima linha livre: ' + nextDataRow(sheet));
  var expenses = getExpensesSheet(ss);
  Logger.log('Aba "' + expenses.getName() + '" pronta · próxima linha livre: ' + nextDataRow(expenses));
}
