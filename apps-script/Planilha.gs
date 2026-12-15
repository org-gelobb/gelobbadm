/**
 * Gelo BB · Ligação entre o app de vendas e a planilha de vendas.
 *
 * Cole este código em: planilha > Extensões > Apps Script (substituindo o conteúdo de Código.gs).
 * Depois siga o passo a passo do SETUP.md ("App de vendas"). Não precisa editar nada aqui:
 * a senha fica em Configurações do projeto > Propriedades do script > GELOBB_SECRET.
 *
 * O que ele faz:
 *  - grava cada venda na aba do mês ("SAÍDA - DEZ26"), na primeira linha livre acima dos totais;
 *  - cria a aba do mês quando ela ainda não existe, copiando a última aba de SAÍDA;
 *  - guarda o código da venda na coluna L (oculta) para o administrador poder corrigir ou excluir.
 */

var SECRET_PROPERTY = 'GELOBB_SECRET';
// Opcional: a senha escrita direto no script (fica só no Apps Script, nunca no GitHub).
// Vazio = usa a propriedade GELOBB_SECRET.
var EMBEDDED_SECRET = '';
var MONTHS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
var FIRST_DATA_ROW = 4;
var ID_COLUMN = 12; // L
var EXTRA_ROWS = 50;
// Aba única de vendas (tabela com cabeçalho na linha 1). Se existir, as vendas vão para ela;
// se não existir, vão para uma aba por mês ("SAÍDA - DEZ26").
var TABLE_TAB = 'Entradas';
var TABLE_ID_HEADER = 'ID app de vendas';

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
  if (body.action === 'list' || body.action === 'listIds') {
    try {
      var reading = SpreadsheetApp.getActiveSpreadsheet();
      return reply(body.action === 'list' ? listSales(reading) : listSaleIds(reading));
    } catch (error) {
      return reply({ ok: false, error: String((error && error.message) || error) });
    }
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return reply({ ok: false, error: 'Planilha ocupada. Tente novamente.' });
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (body.action === 'ping') return reply({ ok: true, name: ss.getName(), url: ss.getUrl() });
    if (body.action === 'upsert') return reply(upsertSale(ss, body.sale));
    if (body.action === 'upsertMany') return reply(upsertMany(ss, body.sales));
    if (body.action === 'delete') return reply(deleteSale(ss, body.id, body.hintTab));
    if (body.action === 'deleteMany') return reply(deleteMany(ss, body.items));
    if (body.action === 'dropEmptyMonthTab') return reply(dropEmptyMonthTab(ss, body.name));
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
// (o apóstrofo não aparece na célula). Números e o "-" de campo vazio ficam como estão.
function asText(value) {
  if (typeof value !== 'string' || value === '-') return value;
  return /^[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Vendas ----------

function upsertSale(ss, sale) {
  if (!sale || !/^[0-9a-f-]{36}$/i.test(sale.id || '') || !/^\d{4}-\d{2}-\d{2}$/.test(sale.date || '') ||
      !Array.isArray(sale.row) || sale.row.length !== 10) {
    throw new Error('Dados da venda incompletos.');
  }
  var table = ss.getSheetByName(TABLE_TAB);
  if (table) return upsertInTable(ss, table, sale);
  var target = getMonthSheet(ss, sale.date);
  var found = findSaleRow(ss, sale.id, sale.hintTab);
  if (found && found.sheet.getSheetId() === target.getSheetId()) {
    writeSale(target, found.row, sale);
    return { ok: true, tab: target.getName(), row: found.row };
  }
  // Mudou de mês (ou é nova): remove a linha antiga e grava na aba certa.
  if (found) found.sheet.deleteRow(found.row);
  var row = nextFreeRow(target);
  writeSale(target, row, sale);
  return { ok: true, tab: target.getName(), row: row };
}

// Remove uma aba de mês ("SAÍDA - DEZ26") só se ela não tiver nenhuma venda.
function dropEmptyMonthTab(ss, name) {
  var sheet = typeof name === 'string' ? ss.getSheetByName(name) : null;
  if (!sheet || !parseMonthTab(name)) return { ok: false, error: 'Aba de mês não encontrada.' };
  var totals = totalsInfo(sheet);
  var end = totals && totals.end < totals.row ? totals.end : sheet.getLastRow();
  if (end >= FIRST_DATA_ROW) {
    var values = sheet.getRange(FIRST_DATA_ROW, 1, end - FIRST_DATA_ROW + 1, ID_COLUMN).getValues();
    var hasData = values.some(function (row) { return row.some(function (v) { return String(v).trim() !== ''; }); });
    if (hasData) return { ok: false, error: 'A aba tem dados; nada foi removido.' };
  }
  ss.deleteSheet(sheet);
  return { ok: true, removed: name };
}

function deleteSale(ss, id, hintTab) {
  if (!/^[0-9a-f-]{36}$/i.test(id || '')) throw new Error('Venda inválida.');
  var found = findSaleRow(ss, id, hintTab);
  if (!found) return { ok: true, notFound: true };
  found.sheet.deleteRow(found.row);
  return { ok: true, tab: found.sheet.getName() };
}

// ---------- Aba única "Entradas" ----------
// Colunas: Data | Endereço | Gelo qtd | Gelo unit. | Gelo total | Água qtd | Água unit. | Água total |
//          Resp. Entrega | Forma de pagamento | Observação | (L, oculta) ID app de vendas
function upsertInTable(ss, table, sale) {
  var f = sale.fields;
  if (!f) throw new Error('Atualize o servidor do app de vendas (faltam os campos da venda).');
  var found = findSaleRow(ss, sale.id, TABLE_TAB);
  if (found && found.sheet.getSheetId() !== table.getSheetId()) {
    found.sheet.deleteRow(found.row);
    found = null;
  }
  var row = found ? found.row : nextTableRow(table);
  table.getRange(row, 1, 1, 11).setValues([tableRowValues(ss, sale)]);
  ensureTableIdHeader(table);
  table.getRange(row, ID_COLUMN).setValue(sale.id);
  return { ok: true, tab: table.getName(), row: row };
}

// Colunas A a K da aba "Entradas" para uma venda. Venda importada só com o valor total
// (totalOnly) leva o total na coluna do gelo, sem quantidade nem valor unitário.
function tableRowValues(ss, sale) {
  var f = sale.fields;
  var timeZone = ss.getSpreadsheetTimeZone() || 'America/Sao_Paulo';
  var date = Utilities.parseDate(sale.date + ' ' + (f.time || '12:00:00'), timeZone, 'yyyy-MM-dd HH:mm:ss');
  var ice = Number(f.iceQty) > 0;
  var water = Number(f.waterQty) > 0;
  var totalOnly = !ice && !water && Number(f.totalOnly) > 0;
  return [
    date,
    asText(f.address),
    ice ? Number(f.iceQty) : '',
    ice ? Number(f.iceUnit) : '',
    ice ? Math.round(Number(f.iceQty) * Number(f.iceUnit) * 100) / 100 : (totalOnly ? Number(f.totalOnly) : ''),
    water ? Number(f.waterQty) : '',
    water ? Number(f.waterUnit) : '',
    water ? Math.round(Number(f.waterQty) * Number(f.waterUnit) * 100) / 100 : '',
    asText(f.seller),
    asText(f.payment),
    asText(f.notes || '')
  ];
}

function ensureTableIdHeader(table) {
  var header = table.getRange(1, ID_COLUMN);
  if (header.getValue() !== TABLE_ID_HEADER) {
    header.setValue(TABLE_ID_HEADER);
    table.hideColumns(ID_COLUMN);
  }
}

// ---------- Em lote (fila de backup) ----------
// Mesmas regras de upsertSale/deleteSale, mas lendo a coluna de códigos uma vez só. Cada venda
// devolve o seu próprio resultado: um erro numa linha não derruba as outras.

function upsertMany(ss, sales) {
  if (!Array.isArray(sales) || !sales.length) return { ok: true, results: [] };
  if (sales.length > 300) throw new Error('Lote grande demais (máximo 300 vendas).');
  var table = ss.getSheetByName(TABLE_TAB);
  var results = [];
  if (!table) {
    // Sem a aba "Entradas": abas de cada mês, uma venda por vez.
    sales.forEach(function (sale) {
      try {
        results.push(Object.assign({ id: sale && sale.id }, upsertSale(ss, sale)));
      } catch (error) {
        results.push({ id: sale && sale.id, ok: false, error: String((error && error.message) || error) });
      }
    });
    return { ok: true, results: results };
  }

  ensureTableIdHeader(table);
  var lastRow = table.getLastRow();
  var ids = {};
  var duplicates = [];
  // Linha "usada" = tem data ou endereço. Código solto na coluna L de uma linha sem dados (alguém limpou
  // as colunas visíveis e a coluna oculta ficou) é lixo: a linha conta como livre e o código é ignorado.
  var freeRows = [];
  if (lastRow >= 2) {
    var block = table.getRange(2, 1, lastRow - 1, ID_COLUMN).getValues();
    for (var i = 0; i < block.length; i++) {
      var rowNumber = i + 2;
      var used = String(block[i][0]).trim() !== '' || String(block[i][1]).trim() !== '';
      if (!used) {
        freeRows.push(rowNumber);
        continue;
      }
      var id = String(block[i][ID_COLUMN - 1]).trim();
      if (!id) continue;
      if (!ids[id]) ids[id] = rowNumber;
      else duplicates.push({ id: id, row: rowNumber });
    }
  }
  // Vendas novas ocupam primeiro as linhas livres que já existem (dentro da tabela) e só depois vão para o fim.
  var appendStart = Math.max(lastRow + 1, 2);
  var appendValues = [];
  var appendIds = [];
  sales.forEach(function (sale) {
    try {
      if (!sale || !/^[0-9a-f-]{36}$/i.test(sale.id || '') || !/^\d{4}-\d{2}-\d{2}$/.test(sale.date || '') || !sale.fields) {
        throw new Error('Dados da venda incompletos.');
      }
      // Venda que ainda está numa aba de mês (antes da aba "Entradas" existir): migra como no upsert simples.
      if (!ids[sale.id] && sale.hintTab && sale.hintTab !== TABLE_TAB) {
        var legacy = findSaleRow(ss, sale.id, sale.hintTab);
        if (legacy && legacy.sheet.getSheetId() !== table.getSheetId()) legacy.sheet.deleteRow(legacy.row);
      }
      var values = tableRowValues(ss, sale);
      if (ids[sale.id]) {
        table.getRange(ids[sale.id], 1, 1, 11).setValues([values]);
      } else if (freeRows.length) {
        var gap = freeRows.shift();
        table.getRange(gap, 1, 1, 11).setValues([values]);
        table.getRange(gap, ID_COLUMN).setValue(sale.id);
        ids[sale.id] = gap;
      } else {
        appendValues.push(values);
        appendIds.push([sale.id]);
        ids[sale.id] = appendStart + appendValues.length - 1;
      }
      results.push({ id: sale.id, ok: true, tab: table.getName(), row: ids[sale.id] });
    } catch (error) {
      results.push({ id: sale && sale.id, ok: false, error: String((error && error.message) || error) });
    }
  });
  if (appendValues.length) {
    table.getRange(appendStart, 1, appendValues.length, 11).setValues(appendValues);
    table.getRange(appendStart, ID_COLUMN, appendIds.length, 1).setValues(appendIds);
  }
  // Cópias da mesma venda (mesmo código em mais de uma linha com dados): fica a linha gravada acima e as outras saem.
  var written = {};
  results.forEach(function (result) { if (result.ok) written[result.id] = true; });
  duplicates.filter(function (copy) { return written[copy.id]; })
    .sort(function (x, y) { return y.row - x.row; })
    .forEach(function (copy) { table.deleteRow(copy.row); });
  return { ok: true, results: results };
}

// Exclui várias vendas pelo código. Linhas apagadas de baixo para cima para os números não mudarem no meio.
function deleteMany(ss, items) {
  if (!Array.isArray(items) || !items.length) return { ok: true, results: [] };
  if (items.length > 300) throw new Error('Lote grande demais (máximo 300 vendas).');
  var wanted = {};
  var results = [];
  items.forEach(function (item) {
    var id = item && item.id;
    if (!/^[0-9a-f-]{36}$/i.test(id || '')) {
      results.push({ id: id, ok: false, error: 'Venda inválida.' });
    } else {
      wanted[id] = false;
    }
  });
  ss.getSheets().forEach(function (sheet) {
    var name = sheet.getName();
    if (!(parseMonthTab(name) || name === TABLE_TAB)) return;
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return;
    var values = sheet.getRange(2, ID_COLUMN, lastRow - 1, 1).getValues();
    var rows = [];
    for (var i = 0; i < values.length; i++) {
      var id = String(values[i][0]).trim();
      if (id && Object.prototype.hasOwnProperty.call(wanted, id)) {
        rows.push(i + 2);
        wanted[id] = true;
      }
    }
    rows.sort(function (a, b) { return b - a; }).forEach(function (row) { sheet.deleteRow(row); });
  });
  Object.keys(wanted).forEach(function (id) {
    results.push({ id: id, ok: true, notFound: !wanted[id] });
  });
  return { ok: true, results: results };
}

// Códigos das vendas que estão na planilha, para a reconciliação diária. Linha com endereço e sem
// código é histórico anterior ao app: só é contada (legacyRows), nunca alterada.
function listSaleIds(ss) {
  var rows = [];
  var legacy = 0;
  ss.getSheets().forEach(function (sheet) {
    var name = sheet.getName();
    var isTable = name === TABLE_TAB;
    if (!(isTable || parseMonthTab(name))) return;
    var first = isTable ? 2 : FIRST_DATA_ROW;
    var lastRow = sheet.getLastRow();
    if (lastRow < first) return;
    var values = sheet.getRange(first, 1, lastRow - first + 1, ID_COLUMN).getValues();
    values.forEach(function (row) {
      var id = String(row[ID_COLUMN - 1]).trim();
      // Código solto numa linha sem data nem endereço é resto de limpeza manual: não é venda.
      if (id && String(row[0]).trim() === '' && String(row[1]).trim() === '') return;
      if (!id) {
        if (String(row[1]).trim() !== '' && String(row[0]).trim() !== '') legacy += 1;
        return;
      }
      rows.push({
        id: id,
        tab: name,
        address: String(row[1]),
        iceQty: Number(row[2]) || 0,
        waterQty: Number(row[isTable ? 5 : 6]) || 0,
        seller: String(row[isTable ? 8 : 9])
      });
    });
  });
  return { ok: true, name: ss.getName(), url: ss.getUrl(), rows: rows, legacyRows: legacy };
}

// Vendas da aba "Entradas" para o painel: [data, endereço, total gelo, total água, pagamento, qtd gelo].
// A qtd de gelo (sacos de 5 kg) vai no fim para o painel antigo continuar lendo as cinco primeiras.
function listSales(ss) {
  var table = ss.getSheetByName(TABLE_TAB);
  if (!table) throw new Error('A planilha não tem a aba "' + TABLE_TAB + '".');
  var timeZone = ss.getSpreadsheetTimeZone() || 'America/Sao_Paulo';
  var lastRow = table.getLastRow();
  var values = lastRow < 2 ? [] : table.getRange(2, 1, lastRow - 1, 11).getValues();
  var rows = values.filter(function (row) {
    return String(row[0]).trim() !== '' || String(row[1]).trim() !== '';
  }).map(function (row) {
    var isDate = Object.prototype.toString.call(row[0]) === '[object Date]';
    return [isDate ? Utilities.formatDate(row[0], timeZone, 'yyyy-MM-dd') : String(row[0]), String(row[1]), row[4], row[7], String(row[9]), row[2]];
  });
  return { ok: true, name: ss.getName(), url: ss.getUrl(), rows: rows };
}

// Primeira linha depois da última venda (olha as colunas A e B).
function nextTableRow(table) {
  var lastRow = table.getLastRow();
  if (lastRow < 2) return 2;
  var values = table.getRange(2, 1, lastRow - 1, 2).getValues();
  for (var i = values.length - 1; i >= 0; i--) {
    if (String(values[i][0]).trim() !== '' || String(values[i][1]).trim() !== '') return i + 3;
  }
  return 2;
}

function writeSale(sheet, row, sale) {
  var timeZone = sheet.getParent().getSpreadsheetTimeZone() || 'America/Sao_Paulo';
  var date = Utilities.parseDate(sale.date, timeZone, 'yyyy-MM-dd');
  sheet.getRange(row, 1, 1, 11).setValues([[date].concat(sale.row.map(asText))]);
  // Linha sem formatação de data (ex.: linha nova): aplica dd/MM/yyyy.
  if (!/[dy]/i.test(String(sheet.getRange(row, 1).getNumberFormat()))) {
    sheet.getRange(row, 1).setNumberFormat('dd/MM/yyyy');
  }
  ensureIdColumn(sheet);
  sheet.getRange(row, ID_COLUMN).setValue(sale.id);
}

function ensureIdColumn(sheet) {
  var header = sheet.getRange(FIRST_DATA_ROW - 1, ID_COLUMN);
  if (header.getValue() === 'ID app de vendas') return;
  header.setValue('ID app de vendas');
  sheet.hideColumns(ID_COLUMN);
}

function findSaleRow(ss, id, hintTab) {
  var sheets = [];
  var hint = hintTab ? ss.getSheetByName(hintTab) : null;
  if (hint) sheets.push(hint);
  ss.getSheets().forEach(function (sheet) {
    var candidate = parseMonthTab(sheet.getName()) || sheet.getName() === TABLE_TAB;
    if (candidate && (!hint || sheet.getSheetId() !== hint.getSheetId())) sheets.push(sheet);
  });
  for (var i = 0; i < sheets.length; i++) {
    var lastRow = sheets[i].getLastRow();
    if (lastRow < 2) continue;
    var cell = sheets[i].getRange(2, ID_COLUMN, lastRow - 1, 1)
      .createTextFinder(id).matchEntireCell(true).findNext();
    if (cell) return { sheet: sheets[i], row: cell.getRow() };
  }
  return null;
}

// ---------- Linhas e totais ----------

// Linha dos totais: primeira célula da coluna C com =SUM(C..:C..) abaixo dos dados.
function totalsInfo(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < FIRST_DATA_ROW) return null;
  var formulas = sheet.getRange(FIRST_DATA_ROW, 3, lastRow - FIRST_DATA_ROW + 1, 1).getFormulas();
  for (var i = 0; i < formulas.length; i++) {
    var match = /^=SUM\(\$?C\$?(\d+):\$?C\$?(\d+)\)$/i.exec(formulas[i][0]);
    if (match) return { row: FIRST_DATA_ROW + i, start: Number(match[1]), end: Number(match[2]) };
  }
  return null;
}

// Fim da área de vendas: a última linha somada pelos totais (ex.: SUM(C8:C860) → 860).
function dataEndRow(sheet, totals) {
  if (!totals || totals.end >= totals.row) return Math.max(sheet.getMaxRows(), FIRST_DATA_ROW);
  return Math.max(totals.end, FIRST_DATA_ROW);
}

function nextFreeRow(sheet) {
  var totals = totalsInfo(sheet);
  var end = dataEndRow(sheet, totals);
  var count = end - FIRST_DATA_ROW + 1;
  var values = sheet.getRange(FIRST_DATA_ROW, 1, count, 2).getValues();
  var last = -1;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() !== '' || String(values[i][1]).trim() !== '') last = i;
  }
  var row = FIRST_DATA_ROW + last + 1;
  if (row <= end) return row;
  // Área cheia: abre mais linhas acima dos totais e estende as somas.
  sheet.insertRowsAfter(end, EXTRA_ROWS);
  if (totals) extendTotals(sheet, totals.row + EXTRA_ROWS, end, end + EXTRA_ROWS);
  return end + 1;
}

function extendTotals(sheet, totalsRow, oldEnd, newEnd) {
  var range = sheet.getRange(totalsRow, 1, 1, Math.min(sheet.getMaxColumns(), 11));
  var formulas = range.getFormulas()[0];
  var pattern = new RegExp(':(\\$?[A-Z]{1,2}\\$?)' + oldEnd + '\\b', 'g');
  formulas.forEach(function (formula, index) {
    var updated = formula ? formula.replace(pattern, ':$1' + newEnd) : formula;
    if (updated !== formula) sheet.getRange(totalsRow, index + 1).setFormula(updated);
  });
}

// ---------- Abas de cada mês ----------

function normalizeName(name) {
  return String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// "SAÍDA - DEZ26", "SAÍDA-JUL26" → { month: 12, year: 2026 }
function parseMonthTab(name) {
  var match = /^SAIDA([A-Z]{3})(\d{2})$/.exec(normalizeName(name));
  if (!match) return null;
  var month = MONTHS.indexOf(match[1]);
  return month < 0 ? null : { month: month + 1, year: 2000 + Number(match[2]) };
}

function getMonthSheet(ss, isoDate) {
  var parts = isoDate.split('-');
  var year = Number(parts[0]);
  var month = Number(parts[1]);
  var latest = null;
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var info = parseMonthTab(sheets[i].getName());
    if (!info) continue;
    if (info.year === year && info.month === month) return sheets[i];
    var order = info.year * 12 + info.month;
    if (!latest || order > latest.order) latest = { sheet: sheets[i], order: order };
  }
  if (latest) return createMonthSheet(ss, latest.sheet, month, year);
  // Planilha nova, ainda sem abas de mês: usa como molde a aba com o layout "Controle de Vendas".
  var template = findLayoutTemplate(ss);
  if (!template) {
    throw new Error('Nenhuma aba de vendas encontrada para usar de modelo (cabeçalho na linha 3: Data, Endereço, Quantidade Gelo…).');
  }
  return createMonthSheet(ss, template, month, year);
}

function findLayoutTemplate(ss) {
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getLastRow() < FIRST_DATA_ROW - 1) continue;
    var header = sheets[i].getRange(FIRST_DATA_ROW - 1, 1, 1, 11).getValues()[0].map(normalizeName);
    if (header[0] === 'DATA' && header[1].indexOf('ENDERECO') === 0 && header[2] === 'QUANTIDADEGELO' &&
        header[6] === 'QUANTIDADEAGUA' && header[9] === 'RESPENTREGA') {
      return sheets[i];
    }
  }
  return null;
}

// Copia a última aba de SAÍDA, limpa as vendas e acerta as somas para começarem na linha 4.
function createMonthSheet(ss, template, month, year) {
  var name = 'SAÍDA - ' + MONTHS[month - 1] + String(year).slice(-2);
  var sheet = template.copyTo(ss).setName(name);
  ss.setActiveSheet(sheet);
  ss.moveActiveSheet(ss.getSheets().length);
  var totals = totalsInfo(sheet);
  var end = dataEndRow(sheet, totals);
  if (end >= FIRST_DATA_ROW) {
    sheet.getRange(FIRST_DATA_ROW, 1, end - FIRST_DATA_ROW + 1, ID_COLUMN).clearContent();
  }
  if (totals) {
    var formulas = sheet.getRange(totals.row, 1, 1, 11).getFormulas()[0];
    formulas.forEach(function (formula, index) {
      var match = /^=SUM\(\$?([A-Z]{1,2})\$?\d+:\$?[A-Z]{1,2}\$?\d+\)$/i.exec(formula);
      if (match) sheet.getRange(totals.row, index + 1).setFormula('=SUM(' + match[1] + FIRST_DATA_ROW + ':' + match[1] + end + ')');
    });
  }
  return sheet;
}

/**
 * Rode uma vez pelo editor: protege as abas de vendas para só o dono da planilha e este script editarem.
 * A planilha é só um backup do banco; correções são feitas no painel.
 */
function protegerPlanilha() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var me = Session.getEffectiveUser();
  ss.getSheets().forEach(function (sheet) {
    var name = sheet.getName();
    if (!(parseMonthTab(name) || name === TABLE_TAB)) return;
    var protection = sheet.protect().setDescription('Backup das vendas: edite pelo painel');
    protection.addEditor(me);
    protection.removeEditors(protection.getEditors().filter(function (user) { return user.getEmail() !== me.getEmail(); }));
    if (protection.canDomainEdit()) protection.setDomainEdit(false);
    Logger.log('Protegida: ' + name);
  });
}

/** Rode esta função uma vez pelo editor para autorizar o script e testar a ligação. */
function testarLigacao() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var secret = PropertiesService.getScriptProperties().getProperty(SECRET_PROPERTY);
  Logger.log('Planilha: ' + ss.getName());
  Logger.log(secret ? 'GELOBB_SECRET configurada.' : 'Falta criar a propriedade GELOBB_SECRET.');
  var sheet = getMonthSheet(ss, Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'));
  Logger.log('Aba do mês: ' + sheet.getName() + ' · próxima linha livre: ' + nextFreeRow(sheet));
}
