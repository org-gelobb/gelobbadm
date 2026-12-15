// Despesas do Financeiro vistas pelo servidor: monta a mesma lista que o painel mostra em Financeiro > Despesas
// (lançadas, contas pagas e parcelas de notas de entrada) para mandá-la à planilha de backup.
// A regra fica em expenses-core.js, compartilhada com o navegador.
const crypto = require('crypto');
const core = require('../../expenses-core');

// Parcelas das notas de entrada já lançadas (payload da área "invoice"). É o que o painel pede em
// api/fiscal.js (view=expenseParcels) e o que vira despesa derivada.
function buildExpenseParcels(payload) {
  const incoming = payload && payload.incoming && typeof payload.incoming === 'object' ? payload.incoming : {};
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
}

const sha1 = value => crypto.createHash('sha1').update(value).digest('hex');

// Despesas lançadas à mão ou importadas (payload da área "finance"), na forma que o painel usa.
function manualExpenses(payload) {
  const list = payload && payload.datasets && Array.isArray(payload.datasets.expenses) ? payload.datasets.expenses : [];
  const out = [];
  list.forEach(entry => {
    if (!entry || typeof entry !== 'object') return;
    const date = typeof entry.date === 'string' ? entry.date.slice(0, 10) : '';
    if (!core.isDay(date)) return;
    const { payee, receipt } = core.payeeAndReceipt(entry);
    // Sem id (dado muito antigo): um id estável pelo conteúdo, para a linha não mudar de lugar na planilha.
    const id = entry.id ? String(entry.id) : `lan:${sha1([date, entry.description, entry.amount, payee].join('|')).slice(0, 16)}`;
    out.push({
      id,
      source: entry.source || 'import',
      date,
      description: entry.description || '',
      category: core.canonicalCategory(entry.category) || '',
      payment: entry.payment || '',
      amount: Number(entry.amount) || 0,
      payee,
      receipt,
      receiptFile: entry.receiptFile && entry.receiptFile.path ? entry.receiptFile : null,
      notes: entry.notes || ''
    });
  });
  return out;
}

async function loadState(client, area) {
  const { data, error } = await client.from('dashboard_states').select('payload').eq('area', area).maybeSingle();
  if (error) throw error;
  return data && data.payload && typeof data.payload === 'object' ? data.payload : {};
}

const BILL_COLUMNS = 'id, title, amount, due_date, paid_at, paid_on, paid_amount, kind';
const BILL_COLUMNS_BASE = 'id, title, amount, due_date, paid_at, paid_on, paid_amount';
const PAGE = 1000;

// Todos os avisos (o painel lê até 2000). "kind" só existe depois da migração da folha.
async function loadBills(client) {
  const rows = [];
  let columns = BILL_COLUMNS;
  for (let from = 0; ; from += PAGE) {
    let { data, error } = await client.from('bill_reminders').select(columns).order('due_date', { ascending: true }).order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (error && columns === BILL_COLUMNS && (error.code === '42703' || /kind/i.test(error.message || ''))) {
      columns = BILL_COLUMNS_BASE;
      from -= PAGE;
      continue;
    }
    if (error) throw error;
    data = data || [];
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return rows;
}

// Todas as despesas, em ordem de data: { id, source, date, description, category, payment, amount, payee, notes, receiptFile }.
function combineExpenses({ finance = {}, invoice = {}, bills = [] }) {
  const manual = manualExpenses(finance);
  const { parcels, linkedBillIds } = buildExpenseParcels(invoice);
  const derived = core.derivedExpenses({
    parcels,
    bills,
    overrides: finance.expenseOverrides && typeof finance.expenseOverrides === 'object' ? finance.expenseOverrides : {},
    linkedBillIds,
    billLinks: finance.billLinks && typeof finance.billLinks === 'object' ? finance.billLinks : {},
    expenseIds: manual.map(entry => entry.id)
  });
  const seen = new Set();
  return [...manual, ...derived]
    .filter(entry => (seen.has(entry.id) ? false : seen.add(entry.id)))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.description).localeCompare(String(b.description), 'pt-BR') || (a.id < b.id ? -1 : 1)));
}

// Uma linha da planilha por despesa: { id, date, row, hash }. O hash resume o conteúdo (data e colunas) e é o que a planilha
// guarda; o envio só manda o que mudou.
// O Apps Script só aceita ids de até 120 caracteres com letras, números e : . _ - ; um id fora disso (teórico: o painel só gera UUID
// e exp-<tempo>-<hex>) ficaria de fora em vez de fazer o envio inteiro falhar a cada ciclo.
const SHEET_ID = /^[A-Za-z0-9:._-]{1,120}$/;

function snapshotRows(expenses) {
  return expenses.filter(expense => SHEET_ID.test(String(expense.id))).map(expense => {
    const row = core.sheetRow(expense);
    return { id: expense.id, date: expense.date, row, hash: sha1(JSON.stringify([expense.date, ...row])).slice(0, 16) };
  });
}

async function loadExpenses(client) {
  const [finance, invoice, bills] = await Promise.all([loadState(client, 'finance'), loadState(client, 'invoice'), loadBills(client)]);
  return combineExpenses({ finance, invoice, bills });
}

async function buildSnapshot(client) {
  return snapshotRows(await loadExpenses(client));
}

module.exports = { buildExpenseParcels, manualExpenses, combineExpenses, snapshotRows, loadExpenses, buildSnapshot, loadBills };
