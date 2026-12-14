// Fechamento do mês para o contador: monta as abas (dados puros, sem DOM nem Excel).
// O painel converte cada aba em planilha com o SheetJS; os testes (test/accountant-export.test.js) usam este arquivo direto.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AccountantExport = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const MONTH_NAMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  const round = value => Math.round((Number(value) || 0) * 100) / 100;

  function monthLabel(month) {
    const [year, number] = month.split('-').map(Number);
    return `${MONTH_NAMES[number - 1]} de ${year}`;
  }

  function isoMonth(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  function dayText(value) {
    const text = String(value || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text.slice(8)}/${text.slice(5, 7)}/${text.slice(0, 4)}` : '';
  }

  function documentText(value) {
    const digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 14) return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
    if (digits.length === 11) return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    return digits;
  }

  const NOTE_STATUS = { 1: 'Autorizada', 2: 'Cancelada', 3: 'Denegada' };
  const PAYROLL_PARTS = { advance: 'Adiantamento', balance: 'Saldo', full: 'Pagamento' };
  const SOURCE_NAMES = { nfe: 'Nota de entrada', bill: 'Aviso de conta' };

  // Despesas do mês (lançadas, contas pagas e parcelas de notas de entrada): mesmo conteúdo do Excel de Despesas.
  function expenseRows(expenses, month) {
    return expenses
      .filter(entry => entry.date instanceof Date && !Number.isNaN(entry.date.getTime()) && isoMonth(entry.date) === month)
      .sort((a, b) => a.date - b.date || String(a.description).localeCompare(String(b.description), 'pt-BR'))
      .map(entry => ({
        entry,
        row: {
          Data: entry.date,
          'Descrição': entry.description || '',
          Categoria: entry.category || '',
          'Forma de pagamento': entry.payment || '',
          'Valor (R$)': round(entry.amount),
          'Comprovante (link/nome)': entry.payee || (/^https?:\/\//i.test(entry.receipt || '') ? entry.receipt : ''),
          'Observações': entry.notes || '',
          Anexo: entry.receiptFile ? entry.receiptFile.name : '',
          Origem: SOURCE_NAMES[entry.source] || 'Lançamento'
        }
      }));
  }

  function issuedRows(notes) {
    return [...notes]
      .sort((a, b) => String(a.issuedAt).localeCompare(String(b.issuedAt)) || (a.number || 0) - (b.number || 0))
      .map(note => ({
        'Emissão': dayText(note.issuedAt),
        'Número': note.number ?? '',
        'Série': note.series ?? '',
        Modelo: note.model === 65 ? 'NFC-e' : note.model === 55 ? 'NF-e' : '',
        Cliente: note.customerName || '',
        'CPF/CNPJ': documentText(note.customerDocument),
        'Valor (R$)': round(note.value),
        'Situação': NOTE_STATUS[note.status] || 'Em processamento',
        Chave: note.key || ''
      }));
  }

  function incomingRows(notes) {
    return [...notes]
      .sort((a, b) => String(a.issuedAt).localeCompare(String(b.issuedAt)) || (a.number || 0) - (b.number || 0))
      .map(note => ({
        'Emissão': dayText(note.issuedAt),
        'Número': note.number ?? '',
        'Série': note.series ?? '',
        Fornecedor: note.supplierName || '',
        CNPJ: documentText(note.supplierDocument),
        'Valor (R$)': round(note.value),
        'Lançada em Despesas': note.launch ? 'Sim' : 'Não',
        Chave: note.key || ''
      }));
  }

  // Folha do mês: contas geradas ao fechar a folha (adiantamento e saldo de cada pessoa).
  function payrollRows(payrollBills) {
    return [...payrollBills]
      .sort((a, b) => String(a.title).localeCompare(String(b.title), 'pt-BR') || String(a.due_date).localeCompare(String(b.due_date)))
      .map(bill => {
        const paid = Boolean(bill.paid_at);
        const paidOn = bill.paid_on || (bill.paid_at ? String(bill.paid_at).slice(0, 10) : '');
        const paidAmount = paid ? (bill.paid_amount !== null && bill.paid_amount !== undefined ? Number(bill.paid_amount) : bill.amount) : null;
        return {
          'Descrição': bill.title || '',
          Parte: PAYROLL_PARTS[bill.payroll_part] || '',
          Vencimento: dayText(bill.due_date),
          'Valor (R$)': round(bill.amount),
          'Situação': paid ? 'Paga' : 'A pagar',
          'Paga em': paid ? dayText(paidOn) : '',
          'Valor pago (R$)': paid && paidAmount !== null && paidAmount !== undefined ? round(paidAmount) : ''
        };
      });
  }

  const sum = (list, field) => round(list.reduce((total, item) => total + (Number(item[field]) || 0), 0));

  // Entrada: { month: 'AAAA-MM', expenses: [], issued: [], incoming: [], payroll: [], warnings: [], generatedAt: Date }.
  // `issued`/`incoming` = null quando a consulta falhou (a aba sai com um aviso em vez de ficar vazia sem explicar).
  function buildMonthPackage(input) {
    const month = input.month;
    const warnings = [...(input.warnings || [])];
    const expenses = expenseRows(input.expenses || [], month);
    const issued = input.issued ? issuedRows(input.issued) : null;
    const incoming = input.incoming ? incomingRows(input.incoming) : null;
    const payroll = payrollRows(input.payroll || []);
    const authorized = issued ? issued.filter(row => row['Situação'] === 'Autorizada') : [];
    const cancelled = issued ? issued.filter(row => row['Situação'] === 'Cancelada') : [];

    const byCategory = new Map();
    expenses.forEach(({ row }) => byCategory.set(row.Categoria || 'Sem categoria', (byCategory.get(row.Categoria || 'Sem categoria') || 0) + row['Valor (R$)']));
    const categories = [...byCategory].sort((a, b) => b[1] - a[1]);
    const expenseTotal = round(expenses.reduce((total, { row }) => total + row['Valor (R$)'], 0));
    const noReceipt = expenses.filter(({ entry }) => !(entry.receiptFile && entry.receiptFile.path) && !/^https?:\/\//i.test(entry.receipt || '')).length;

    const summary = [
      ['FECHAMENTO DO MÊS PARA O CONTADOR'],
      [monthLabel(month)],
      [`Gerado em ${dayText((input.generatedAt || new Date()).toISOString())}`],
      [],
      ['DESPESAS'],
      ['Total no mês (R$)', expenseTotal],
      ['Quantidade de lançamentos', expenses.length],
      ['Lançamentos sem comprovante', noReceipt],
      [],
      ['Categoria', 'Gastos (R$)'],
      ...categories.map(([name, value]) => [name, round(value)]),
      [],
      ['NOTAS FISCAIS EMITIDAS'],
      issued
        ? ['Autorizadas', authorized.length, 'Valor autorizado (R$)', round(authorized.reduce((total, row) => total + row['Valor (R$)'], 0))]
        : ['Não foi possível consultar as notas emitidas.'],
      ...(issued ? [['Canceladas', cancelled.length, 'Valor cancelado (R$)', round(cancelled.reduce((total, row) => total + row['Valor (R$)'], 0))]] : []),
      [],
      ['NOTAS DE ENTRADA'],
      incoming
        ? ['Quantidade', incoming.length, 'Valor total (R$)', round(incoming.reduce((total, row) => total + row['Valor (R$)'], 0))]
        : ['Não foi possível consultar as notas de entrada.'],
      [],
      ['FOLHA DE PAGAMENTO'],
      payroll.length
        ? ['Total previsto (R$)', sum(payroll, 'Valor (R$)'), 'Já pago (R$)', round(payroll.filter(row => row['Situação'] === 'Paga').reduce((total, row) => total + (Number(row['Valor pago (R$)']) || 0), 0))]
        : ['Folha do mês não fechada ou sem contas geradas.']
    ];
    if (warnings.length) summary.push([], ['AVISOS'], ...warnings.map(text => [text]));

    const empty = text => [{ Aviso: text }];
    return {
      month,
      fileName: `Fechamento contador ${month}.xlsx`,
      counts: { expenses: expenses.length, issued: issued ? issued.length : null, incoming: incoming ? incoming.length : null, payroll: payroll.length },
      warnings,
      sheets: [
        { name: 'Resumo', aoa: summary, widths: [34, 16, 24, 16] },
        { name: 'Despesas', rows: expenses.length ? expenses.map(item => item.row) : empty('Sem despesas no mês.'), dateColumn: expenses.length ? 'A' : '', widths: [12, 36, 18, 18, 12, 30, 30, 24, 16] },
        { name: 'Notas emitidas', rows: issued ? (issued.length ? issued : empty('Sem notas emitidas no mês.')) : empty('Não foi possível consultar as notas emitidas.'), widths: [12, 10, 7, 9, 30, 20, 12, 13, 48] },
        { name: 'Notas de entrada', rows: incoming ? (incoming.length ? incoming : empty('Sem notas de entrada no mês.')) : empty('Não foi possível consultar as notas de entrada.'), widths: [12, 10, 7, 32, 20, 12, 18, 48] },
        { name: 'Folha', rows: payroll.length ? payroll : empty('Folha do mês não fechada ou sem contas geradas.'), widths: [34, 14, 12, 12, 10, 12, 14] }
      ]
    };
  }

  return { buildMonthPackage, monthLabel, isoMonth };
}));
