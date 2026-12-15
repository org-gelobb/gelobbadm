/**
 * Gelo BB · Ligação entre o app de vendas e a planilha de vendas (backup).
 *
 * Cole este código em: planilha > Extensões > Apps Script (substituindo o conteúdo de Código.gs).
 * Depois siga o passo a passo do SETUP.md ("App de vendas"). Não precisa editar nada aqui:
 * a senha fica em Configurações do projeto > Propriedades do script > GELOBB_SECRET.
 *
 * O que ele faz:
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
  if (body.action === 'listIds') {
    try {
      return reply(listSaleIds(SpreadsheetApp.getActiveSpreadsheet()));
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

/**
 * Rode uma vez pelo editor: protege a aba de vendas para só o dono da planilha e este script editarem.
 * A planilha é só um backup do banco; correções são feitas no painel.
 */
function protegerPlanilha() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var me = Session.getEffectiveUser();
  var sheet = getSalesSheet(ss);
  var protection = sheet.protect().setDescription('Backup das vendas: edite pelo painel');
  protection.addEditor(me);
  protection.removeEditors(protection.getEditors().filter(function (user) { return user.getEmail() !== me.getEmail(); }));
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  Logger.log('Protegida: ' + sheet.getName());
}

/** Rode esta função uma vez pelo editor para autorizar o script e testar a ligação. */
function testarLigacao() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var secret = PropertiesService.getScriptProperties().getProperty(SECRET_PROPERTY);
  Logger.log('Planilha: ' + ss.getName());
  Logger.log(secret ? 'GELOBB_SECRET configurada.' : 'Falta criar a propriedade GELOBB_SECRET.');
  var sheet = getSalesSheet(ss);
  Logger.log('Aba "' + sheet.getName() + '" pronta · próxima linha livre: ' + nextDataRow(sheet));
}
