// Regra única das despesas do Financeiro: o painel (app.js) e o servidor (api/_lib/expenses.js, que manda as
// despesas para a planilha de backup) usam este mesmo arquivo, para as duas listas nunca divergirem.
// Dados puros: datas são texto AAAA-MM-DD (sem Date, para não variar com o fuso). Os testes
// (test/expenses-core.test.js) usam este arquivo direto.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ExpensesCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  // "Salários" (lançamentos antigos/manuais) e "Salários/pagamentos" (folha) são a mesma categoria.
  const PAYROLL_CATEGORY = 'Salários/pagamentos';
  const SOURCE_NAMES = { nfe: 'Nota de entrada', bill: 'Aviso de conta' };
  const DEFAULT_ORIGIN = 'Lançamento';

  function canonicalCategory(name) {
    if (typeof name !== 'string') return name;
    return name.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase() === 'salarios' ? PAYROLL_CATEGORY : name;
  }

  // AAAA-MM-DD que existe no calendário (2026-02-31 não vale).
  function isDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }

  // Dia (AAAA-MM-DD) de um instante, no horário de Brasília. O painel passa o próprio (o do navegador).
  function saoPauloDay(timestamp) {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  }

  // Despesas importadas antes do campo "Favorecido": a coluna Comprovante trazia quem recebeu.
  function payeeAndReceipt(entry) {
    const legacy = entry.payee === undefined;
    const receiptIsLink = /^https?:\/\//i.test(entry.receipt || '');
    return {
      payee: legacy ? (receiptIsLink ? '' : entry.receipt || '') : entry.payee || '',
      receipt: legacy && !receiptIsLink ? '' : entry.receipt || ''
    };
  }

  function billPaidAmount(bill) {
    if (bill.paid_amount !== null && bill.paid_amount !== undefined) return Number(bill.paid_amount);
    return bill.amount !== null && bill.amount !== undefined ? Number(bill.amount) : null;
  }

  function billPaidDate(bill, dayOf = saoPauloDay) {
    if (bill.paid_on) return bill.paid_on;
    return bill.paid_at ? dayOf(bill.paid_at) : '';
  }

  // Despesas que vêm de outro lugar: parcelas de notas de entrada e contas pagas.
  //   parcels        parcelas das notas de entrada lançadas (api/fiscal.js, view=expenseParcels)
  //   bills          avisos (bill_reminders): id, title, amount, paid_at, paid_on, paid_amount, kind
  //   overrides      ajustes por id (categoria, pagamento, favorecido, anexo, alocação, observações)
  //   linkedBillIds  avisos criados pela nota de entrada: completam a parcela, não viram outra despesa
  //   billLinks      conta paga → id da despesa lançada que representa o mesmo pagamento ('' = "não é duplicada")
  //   expenseIds     ids das despesas lançadas (a lançada vence a conta ligada a ela)
  function derivedExpenses({ parcels = [], bills = [], overrides = {}, linkedBillIds = [], billLinks = {}, expenseIds = [] }, { dayOf = saoPauloDay } = {}) {
    const linked = linkedBillIds instanceof Set ? linkedBillIds : new Set(linkedBillIds);
    const existing = expenseIds instanceof Set ? expenseIds : new Set(expenseIds);
    const billsById = new Map();
    bills.forEach(bill => { if (!billsById.has(bill.id)) billsById.set(bill.id, bill); });
    const out = [];

    parcels.forEach(parcel => {
      const override = overrides[parcel.id] || {};
      const bill = parcel.billId ? billsById.get(parcel.billId) || null : null;
      const paidOn = bill ? (bill.paid_at ? billPaidDate(bill, dayOf) : '') : (parcel.paidAt || '');
      const paidAmount = bill && bill.paid_at ? billPaidAmount(bill) : null;
      if (!isDay(parcel.dueDate)) return;
      out.push({
        id: parcel.id,
        source: 'nfe',
        date: parcel.dueDate,
        description: `NF-e ${parcel.number ?? '—'} · ${parcel.supplierName || 'Fornecedor'}${parcel.installments > 1 ? ` (${parcel.installment}/${parcel.installments})` : ''}`,
        category: canonicalCategory(override.category || parcel.category || 'Outros'),
        payment: override.payment || '',
        amount: paidOn && paidAmount !== null ? paidAmount : Number(parcel.value) || 0,
        dueAmount: Number(parcel.value) || 0,
        payee: override.payee || parcel.supplierName || '',
        receipt: '',
        receiptFile: override.receiptFile || null,
        allocation: override.allocation || '',
        notes: override.notes || parcel.note || '',
        paidOn,
        updatedBy: override.updatedBy || '',
        updatedAt: override.updatedAt || ''
      });
    });

    bills.forEach(bill => {
      if (!bill.paid_at || linked.has(bill.id)) return;
      // Ligada a uma despesa lançada que ainda existe: a lançada fica e a conta some.
      const linkedExpense = billLinks[bill.id];
      if (linkedExpense && existing.has(linkedExpense)) return;
      const id = `bill:${bill.id}`;
      const override = overrides[id] || {};
      const paidOn = billPaidDate(bill, dayOf);
      if (!isDay(paidOn)) return;
      out.push({
        id,
        source: 'bill',
        date: paidOn,
        description: bill.title,
        category: canonicalCategory(override.category) || (bill.kind === 'payroll' ? PAYROLL_CATEGORY : 'Contas'),
        payment: override.payment || '',
        amount: billPaidAmount(bill) ?? 0,
        payee: override.payee || '',
        receipt: '',
        receiptFile: override.receiptFile || null,
        allocation: override.allocation || '',
        notes: override.notes || '',
        paidOn,
        updatedBy: override.updatedBy || '',
        updatedAt: override.updatedAt || ''
      });
    });
    return out;
  }

  const round = value => Math.round((Number(value) || 0) * 100) / 100;
  const text = (value, max = 1000) => String(value === null || value === undefined ? '' : value).slice(0, max);

  // Linha da planilha de backup (aba Despesas): as colunas do Excel do contador, depois da data.
  // Descrição, Categoria, Forma de pagamento, Valor (R$), Favorecido, Observações, Anexo (só o nome) e Origem.
  function sheetRow(expense) {
    return [
      text(expense.description),
      text(expense.category, 120),
      text(expense.payment, 120),
      round(expense.amount),
      text(expense.payee, 300),
      text(expense.notes),
      text(expense.receiptFile && expense.receiptFile.name, 300),
      SOURCE_NAMES[expense.source] || DEFAULT_ORIGIN
    ];
  }

  return { PAYROLL_CATEGORY, SOURCE_NAMES, canonicalCategory, isDay, saoPauloDay, payeeAndReceipt, billPaidAmount, billPaidDate, derivedExpenses, sheetRow };
}));
