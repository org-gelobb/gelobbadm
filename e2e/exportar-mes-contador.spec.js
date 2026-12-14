const { test, expect } = require('@playwright/test');
const path = require('path');

// Exportar o mês para o contador (issue #43): um .xlsx com Resumo, Despesas, Notas emitidas, Notas de entrada e Folha.
const XLSX = require(path.join(__dirname, '..', 'vendor', 'xlsx-0.20.3.full.min.js'));
const SHEETS = ['Resumo', 'Despesas', 'Notas emitidas', 'Notas de entrada', 'Folha'];
const MONTH = '2026-11';

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const CURRENT = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const PREVIOUS = `${previous.getFullYear()}-${pad(previous.getMonth() + 1)}`;

test.describe('Exportar mês para o contador', () => {
  test.beforeEach(async ({ page }) => {
    page.on('dialog', dialog => dialog.accept());
    await page.goto('/');
    await expect(page.locator('#sidebarCompras')).toBeAttached();
  });

  async function openExpenses(page, { month = MONTH } = {}) {
    await page.evaluate(() => document.getElementById('sidebarCompras').click());
    await expect(page.getByRole('heading', { level: 1, name: 'Despesas' })).toBeVisible();
    await expect(page.locator('#monthFilter')).toBeEnabled();
    if (month) {
      await page.locator('#yearFilter').selectOption(month.slice(0, 4));
      await page.locator('#monthFilter').selectOption(String(Number(month.slice(5)) - 1));
    }
  }

  async function addExpense(page, { date, amount, description, category }) {
    await page.locator('#expenseNewButton').click();
    await page.locator('#expenseDate').fill(date);
    await page.locator('#expenseAmount').fill(amount);
    await page.locator('#expenseDescription').fill(description);
    if (category) await page.locator('#expenseCategory').selectOption(category);
    else await page.locator('#expenseCategory').selectOption({ index: 1 });
    await page.locator('#expenseSave').click();
    await expect(page.locator('#expenseForm')).toBeHidden();
  }

  async function payBill(page, title, { date, amount } = {}) {
    await page.evaluate(() => document.getElementById('sidebarAvisos').click());
    await expect(page.locator('#billsPage')).toBeVisible();
    await page.locator('#billsPage tbody tr', { hasText: title }).getByRole('button', { name: 'Marcar paga' }).click();
    if (date) await page.locator('#billPayDate').fill(date);
    if (amount !== undefined) await page.locator('#billPayAmount').fill(amount);
    await page.locator('#billPaySubmit').click();
    await expect(page.locator('#billPayForm')).toBeHidden();
  }

  async function closePayroll(page, month) {
    await page.evaluate(() => document.getElementById('sidebarPayroll').click());
    await page.locator('#payrollMonth').fill(month);
    await page.getByRole('button', { name: 'Fechar folha do mês' }).click();
    const dialog = page.locator('#payrollCloseDialog');
    await dialog.locator('[data-payroll-percent]:not([value])').last().fill('30');
    await dialog.getByRole('button', { name: /Fechar folha/ }).click();
    await expect(page.locator('#payrollScheduleMessage')).toContainText('fechada');
  }

  // Abre o diálogo pela tela de Despesas (botão fica lá) e gera o arquivo.
  async function exportMonth(page, month, testInfo, { goToExpenses = true } = {}) {
    if (goToExpenses) await openExpenses(page, { month: null });
    await page.locator('#accountantExportButton').click();
    await expect(page.locator('#accountantDialog')).toBeVisible();
    await page.locator('#accountantMonth').fill(month);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#accountantSubmit').click()]);
    const file = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(file);
    await expect(page.locator('#accountantDialog')).toBeHidden();
    const book = XLSX.read(require('fs').readFileSync(file), { type: 'buffer', cellDates: true });
    const sheet = name => XLSX.utils.sheet_to_json(book.Sheets[name], { defval: '' });
    return { name: download.suggestedFilename(), book, sheet, aoa: name => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, defval: '' }) };
  }

  const cellOf = (aoa, label) => (aoa.find(row => row[0] === label) || [])[1];
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; // data local da célula (SheetJS devolve Date em hora local do node)
  const noJunk = book => JSON.stringify(book.SheetNames.map(n => XLSX.utils.sheet_to_csv(book.Sheets[n]))) ;

  test('arquivo com as 5 abas na ordem e o nome certo; despesas só do mês, derivada ligada não entra e o total do Resumo bate', async ({ page }, testInfo) => {
    // Lançadas: bordas do mês (dia 1 e último dia), vizinhas fora do mês e uma com caractere especial.
    await openExpenses(page);
    await addExpense(page, { date: '2026-11-01', amount: '100,00', description: 'Dia um & <b>"aspas"</b> =SOMA(1)' });
    await addExpense(page, { date: '2026-11-30', amount: '250,50', description: 'Último dia do mês' });
    await addExpense(page, { date: '2026-10-31', amount: '11,11', description: 'Fora outubro' });
    await addExpense(page, { date: '2026-12-01', amount: '22,22', description: 'Fora dezembro' });
    await addExpense(page, { date: '2026-11-10', amount: '189,90', description: 'Internet fibra lançada' });
    // Conta Internet paga com a lançada igual (liga: derivada NÃO aparece). Seguro pago sozinho (derivada aparece, 1x). Energia paga em outubro (fora).
    await payBill(page, 'Internet', { date: '2026-11-12' });
    await payBill(page, 'Seguro do caminhão', { date: '2026-11-15' });
    await payBill(page, 'Conta de energia', { date: '2026-10-20', amount: '1840,50' });

    const file = await exportMonth(page, MONTH, testInfo);
    expect(file.name).toBe('Fechamento contador 2026-11.xlsx');
    expect(file.book.SheetNames).toEqual(SHEETS);

    const rows = file.sheet('Despesas');
    const descriptions = rows.map(row => row['Descrição']);
    // Só novembro: despesas do mock (i % 12 → mês) mais as criadas aqui.
    expect(descriptions).toContain('Dia um & <b>"aspas"</b> =SOMA(1)');
    expect(descriptions).toContain('Último dia do mês');
    expect(descriptions).not.toContain('Fora outubro');
    expect(descriptions).not.toContain('Fora dezembro');
    for (const row of rows) {
      const date = row.Data;
      expect(date instanceof Date).toBe(true);
      expect(iso(date).slice(0, 7)).toBe(MONTH);
    }
    // Datas das bordas sem deslocar por fuso.
    expect(iso(rows.find(r => r['Descrição'].startsWith('Dia um')).Data)).toBe('2026-11-01');
    expect(iso(rows.find(r => r['Descrição'] === 'Último dia do mês').Data)).toBe('2026-11-30');
    // Ordenado por data.
    const times = rows.map(r => r.Data.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));

    // Lançada e derivada ligada: a lançada fica, a derivada "Internet" (Contas) não; o Seguro derivado entra uma vez.
    expect(rows.filter(r => r['Descrição'] === 'Internet fibra lançada')).toHaveLength(1);
    expect(rows.filter(r => r['Descrição'] === 'Internet')).toHaveLength(0);
    const insurance = rows.filter(r => r['Descrição'] === 'Seguro do caminhão');
    expect(insurance).toHaveLength(1);
    expect(insurance[0]['Valor (R$)']).toBe(960);
    expect(insurance[0].Origem).toBe('Aviso de conta');
    expect(rows.filter(r => r['Descrição'] === 'Conta de energia')).toHaveLength(0); // paga em outubro

    // Valores numéricos (não texto) e Resumo = soma da aba.
    for (const row of rows) expect(typeof row['Valor (R$)']).toBe('number');
    const sum = Math.round(rows.reduce((total, r) => total + r['Valor (R$)'], 0) * 100) / 100;
    const summary = file.aoa('Resumo');
    expect(cellOf(summary, 'Total no mês (R$)')).toBe(sum);
    expect(cellOf(summary, 'Quantidade de lançamentos')).toBe(rows.length);
    // Total por categoria também fecha com o total.
    const start = summary.findIndex(row => row[0] === 'Categoria');
    const end = summary.findIndex((row, i) => i > start && row[0] === '');
    const byCategory = summary.slice(start + 1, end).reduce((total, row) => total + row[1], 0);
    expect(Math.round(byCategory * 100) / 100).toBe(sum);
    // A conferência manual dos itens criados aqui.
    const mine = rows.filter(r => ['Dia um & <b>"aspas"</b> =SOMA(1)', 'Último dia do mês', 'Internet fibra lançada', 'Seguro do caminhão'].includes(r['Descrição']));
    expect(mine.reduce((total, r) => total + r['Valor (R$)'], 0)).toBeCloseTo(100 + 250.5 + 189.9 + 960, 2);
    // Sem fórmula injetada: o texto "=SOMA(1)" é só texto na célula.
    const cell = Object.values(file.book.Sheets.Despesas).find(c => c && c.v === 'Dia um & <b>"aspas"</b> =SOMA(1)');
    expect(cell.t).toBe('s');
    expect(noJunk(file.book)).not.toMatch(/NaN|undefined|Invalid/);
  });

  test('muitas despesas no mês (3000 importadas): o arquivo sai em tempo razoável e o total bate', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const sheet = XLSX.utils.aoa_to_sheet([['Data', 'Descrição', 'Categoria', 'Forma de pagamento', 'Valor', 'Comprovante', 'Observações'],
      ...Array.from({ length: 3000 }, (_, i) => [`${pad((i % 28) + 1)}/11/2026`, `Volume ${i}`, 'Contas', 'Pix', 10 + (i % 7), '', ''])]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Lançamentos');
    await openExpenses(page, { month: null });
    await page.locator('#fileInput').setInputFiles({ name: 'muitas.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from(XLSX.write(book, { type: 'array', bookType: 'xlsx' })) });
    await expect(page.locator('#status')).toContainText('3.000 despesa(s) importada(s)', { timeout: 60_000 });
    const started = Date.now();
    const file = await exportMonth(page, MONTH, testInfo, { goToExpenses: false });
    expect(Date.now() - started).toBeLessThan(15_000);
    const rows = file.sheet('Despesas').filter(r => /^Volume \d+$/.test(r['Descrição']));
    expect(rows).toHaveLength(3000);
    const expected = Array.from({ length: 3000 }, (_, i) => 10 + (i % 7)).reduce((a, b) => a + b, 0);
    expect(rows.reduce((total, r) => total + r['Valor (R$)'], 0)).toBe(expected);
    const total = file.sheet('Despesas').reduce((t, r) => t + r['Valor (R$)'], 0);
    expect(cellOf(file.aoa('Resumo'), 'Total no mês (R$)')).toBeCloseTo(total, 2);
  });

  test('Notas emitidas e Notas de entrada trazem as linhas do mock (números e valores)', async ({ page }, testInfo) => {
    const file = await exportMonth(page, CURRENT, testInfo);
    const issued = file.sheet('Notas emitidas');
    expect(issued).toHaveLength(9);
    expect(issued.map(r => r['Número']).sort()).toEqual([100, 101, 102, 103, 104, 105, 106, 107, 108]);
    const expectedValue = i => Math.round((40 + i * 37.5) * 100) / 100;
    for (let i = 0; i < 9; i++) {
      const row = issued.find(r => r['Número'] === 100 + i);
      expect(row['Valor (R$)']).toBe(expectedValue(i));
      expect(row['Situação']).toBe(i === 4 ? 'Cancelada' : 'Autorizada');
      expect(row.Modelo).toBe(i % 3 ? 'NFC-e' : 'NF-e');
      expect(row['Emissão']).toMatch(new RegExp(`^\\d{2}/${CURRENT.slice(5)}/${CURRENT.slice(0, 4)}$`));
      expect(row.Chave).toHaveLength(44);
    }
    expect(issued.find(r => r['Número'] === 100)['CPF/CNPJ']).toBe('11.222.333/0001-81');
    // Ordenadas por emissão.
    const days = issued.map(r => r['Emissão'].split('/').reverse().join('-'));
    expect(days).toEqual([...days].sort());

    const incoming = file.sheet('Notas de entrada');
    expect(incoming).toHaveLength(2);
    const a = incoming.find(r => r['Número'] === 501);
    const b = incoming.find(r => r['Número'] === 502);
    expect(a).toMatchObject({ Fornecedor: 'Embalagens Paulista S.A.', CNPJ: '12.345.678/0001-90', 'Valor (R$)': 1840.5, 'Lançada em Despesas': 'Não', Emissão: `05/${CURRENT.slice(5)}/${CURRENT.slice(0, 4)}` });
    expect(b).toMatchObject({ Fornecedor: 'Água Pura Distribuidora Ltda', 'Valor (R$)': 960, 'Lançada em Despesas': 'Sim', Emissão: `12/${CURRENT.slice(5)}/${CURRENT.slice(0, 4)}` });

    const authorized = [0, 1, 2, 3, 5, 6, 7, 8].reduce((total, i) => total + expectedValue(i), 0);
    const summary = file.aoa('Resumo');
    const auth = summary.find(r => r[0] === 'Autorizadas');
    expect(auth.slice(1)).toEqual([8, 'Valor autorizado (R$)', Math.round(authorized * 100) / 100]);
    expect(summary.find(r => r[0] === 'Canceladas').slice(1)).toEqual([1, 'Valor cancelado (R$)', expectedValue(4)]);
    expect(summary.find(r => r[0] === 'Quantidade').slice(1)).toEqual([2, 'Valor total (R$)', 2800.5]);
    await expect(page.locator('#status')).toContainText('9 notas emitidas');
    await expect(page.locator('#status')).toContainText('2 notas de entrada');
    expect(noJunk(file.book)).not.toMatch(/NaN|undefined|Invalid/);
  });

  test('Folha: contas da folha fechada do mês (Adiantamento/Saldo) e mês sem folha com aviso', async ({ page }, testInfo) => {
    await closePayroll(page, MONTH);
    const file = await exportMonth(page, MONTH, testInfo);
    const payroll = file.sheet('Folha');
    expect(payroll.length).toBeGreaterThanOrEqual(3);
    const advance = payroll.find(r => r['Descrição'] === 'Folha novembro/2026 · João Martins · Adiantamento');
    const balance = payroll.find(r => r['Descrição'] === 'Folha novembro/2026 · João Martins · Saldo');
    expect(advance).toMatchObject({ Parte: 'Adiantamento', Vencimento: '20/11/2026', 'Valor (R$)': 720, 'Situação': 'A pagar', 'Paga em': '', 'Valor pago (R$)': '' });
    expect(balance).toMatchObject({ Parte: 'Saldo', Vencimento: '05/12/2026', 'Valor (R$)': 1080, 'Situação': 'A pagar' });
    const other = payroll.find(r => r['Descrição'].includes('João Souza Lima · Adiantamento'));
    expect(other['Valor (R$)']).toBe(600);
    // Todas as linhas são do mês e com valor numérico.
    for (const row of payroll) {
      expect(row['Descrição']).toContain('Folha novembro/2026');
      expect(typeof row['Valor (R$)']).toBe('number');
    }
    expect(payroll).toHaveLength(5); // Marcos (mensal), João Martins e João Souza Lima (adiantamento + saldo)
    expect(payroll.find(r => r['Descrição'].endsWith('Marcos Almeida'))).toMatchObject({ Vencimento: '05/12/2026', 'Valor (R$)': 2400 });
    const total = Math.round(payroll.reduce((t, r) => t + r['Valor (R$)'], 0) * 100) / 100;
    const summary = file.aoa('Resumo');
    expect(total).toBe(6200.01); // 720 + 1080 + 600 + 1400,01 + 2400
    expect(summary.find(r => r[0] === 'Total previsto (R$)').slice(1)).toEqual([6200.01, 'Já pago (R$)', 0]);
    // Folha de novembro não vaza para outro mês.
    const dec = await exportMonth(page, '2026-12', testInfo);
    expect(dec.sheet('Folha')).toEqual([{ Aviso: 'Folha do mês não fechada ou sem contas geradas.' }]);
    expect(dec.aoa('Resumo').flat()).toContain('Folha do mês não fechada ou sem contas geradas.');
  });

  // (corrigido) conhecido: a conta de pagamento mensal (payroll_part 'full') sai com a coluna Parte vazia (accountant-export.js PAYROLL_PARTS só tem advance/balance).
  test('Folha: pagamento mensal (sem adiantamento) tem Parte preenchida', async ({ page }, testInfo) => {
    await closePayroll(page, MONTH);
    const file = await exportMonth(page, MONTH, testInfo);
    const row = file.sheet('Folha').find(r => r['Descrição'].endsWith('Marcos Almeida'));
    expect(row.Parte).not.toBe('');
  });

  test('Folha: conta da folha paga aparece como Paga com valor pago', async ({ page }, testInfo) => {
    await closePayroll(page, MONTH);
    await payBill(page, 'João Martins · Adiantamento', { date: '2026-11-19', amount: '700,00' });
    const file = await exportMonth(page, MONTH, testInfo);
    const row = file.sheet('Folha').find(r => r['Descrição'].includes('João Martins · Adiantamento'));
    expect(row).toMatchObject({ 'Situação': 'Paga', 'Paga em': '19/11/2026', 'Valor (R$)': 720, 'Valor pago (R$)': 700 });
    expect(file.aoa('Resumo').find(r => r[0] === 'Total previsto (R$)').slice(2)).toEqual(['Já pago (R$)', 700]);
    // A conta da folha paga entra uma vez em Despesas (salário), não em dobro.
    const expenses = file.sheet('Despesas').filter(r => r['Descrição'].includes('João Martins · Adiantamento'));
    expect(expenses).toHaveLength(1);
    expect(expenses[0]['Valor (R$)']).toBe(700);
  });

  test('falha da consulta fiscal vira aviso: arquivo sai, aba e Resumo avisam, status diz Atenção', async ({ page }, testInfo) => {
    await page.route(/\/api\/fiscal\?view=notes/, route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Brasil NFe fora do ar' }) }));
    const file = await exportMonth(page, CURRENT, testInfo);
    expect(file.book.SheetNames).toEqual(SHEETS);
    expect(file.sheet('Notas emitidas')).toEqual([{ Aviso: 'Não foi possível consultar as notas emitidas.' }]);
    expect(file.sheet('Notas de entrada')).toHaveLength(2); // a outra consulta segue
    const summary = file.aoa('Resumo').flat();
    expect(summary).toContain('AVISOS');
    expect(summary.some(text => /Notas emitidas não entraram \(Brasil NFe fora do ar\)/.test(String(text)))).toBe(true);
    expect(summary).toContain('Não foi possível consultar as notas emitidas.');
    const info = page.locator('#status');
    await expect(info).toContainText('Atenção');
    await expect(info).toContainText('notas emitidas indisponíveis');
    await expect(info).toContainText('2 notas de entrada');
  });

  test('sem permissão fiscal (403 nas duas views): vira aviso, não erro', async ({ page }, testInfo) => {
    await page.route(/\/api\/fiscal\?view=(notes|incoming)/, route => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Sem permissão.' }) }));
    const file = await exportMonth(page, CURRENT, testInfo);
    expect(file.book.SheetNames).toEqual(SHEETS);
    expect(file.sheet('Notas emitidas')).toEqual([{ Aviso: 'Não foi possível consultar as notas emitidas.' }]);
    expect(file.sheet('Notas de entrada')).toEqual([{ Aviso: 'Não foi possível consultar as notas de entrada.' }]);
    await expect(page.locator('#status')).toContainText('Atenção');
    await expect(page.locator('#status')).toContainText('Sem permissão.');
  });

  test('falha de rede e resposta que não é JSON também viram aviso', async ({ page }, testInfo) => {
    await page.route(/\/api\/fiscal\?view=notes/, route => route.abort());
    await page.route(/\/api\/fiscal\?view=incoming/, route => route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' }));
    const file = await exportMonth(page, CURRENT, testInfo);
    expect(file.sheet('Notas emitidas')).toEqual([{ Aviso: 'Não foi possível consultar as notas emitidas.' }]);
    expect(file.sheet('Notas de entrada')).toEqual([{ Aviso: 'Não foi possível consultar as notas de entrada.' }]);
    await expect(page.locator('#status')).toContainText('Atenção');
  });

  test('diálogo: mês sugerido, validação, Esc e Cancelar', async ({ page }) => {
    await openExpenses(page, { month: null });
    const dialog = page.locator('#accountantDialog');
    const monthInput = page.locator('#accountantMonth');
    // Sem mês escolhido no filtro: sugere o mês passado.
    await page.locator('#accountantExportButton').click();
    await expect(dialog).toBeVisible();
    await expect(monthInput).toHaveValue(PREVIOUS);
    await expect(monthInput).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Com mês no filtro de Despesas: sugere esse mês.
    await page.locator('#yearFilter').selectOption('2026');
    await page.locator('#monthFilter').selectOption('2'); // março
    await page.locator('#accountantExportButton').click();
    await expect(monthInput).toHaveValue('2026-03');
    await page.getByRole('button', { name: 'Cancelar' }).filter({ visible: true }).last().click();
    await expect(dialog).toBeHidden();

    // Mês vazio: mensagem, sem download, diálogo continua.
    let downloaded = false;
    page.on('download', () => { downloaded = true; });
    await page.locator('#accountantExportButton').click();
    await monthInput.fill('');
    await page.locator('#accountantSubmit').click();
    await expect(page.locator('#accountantStatus')).toContainText('Informe o mês no formato AAAA-MM');
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(500);
    expect(downloaded).toBe(false);
    // A mensagem some ao reabrir.
    await page.locator('#accountantCancel').click();
    await page.locator('#accountantExportButton').click();
    await expect(page.locator('#accountantStatus')).toHaveText('');
    await page.locator('#accountantCancel').click();
  });

  test('valor inválido em navegador sem seletor de mês (campo vira texto) é recusado', async ({ page }) => {
    await openExpenses(page, { month: null });
    await page.locator('#accountantExportButton').click();
    await page.evaluate(() => { document.getElementById('accountantMonth').type = 'text'; });
    let downloaded = false;
    page.on('download', () => { downloaded = true; });
    for (const bad of ['2026-13', '2026-00', '26-11', '2026/11', 'novembro', '2026-1']) {
      await page.locator('#accountantMonth').fill(bad);
      await page.locator('#accountantSubmit').click();
      await expect(page.locator('#accountantStatus')).toContainText('AAAA-MM');
      await expect(page.locator('#accountantDialog')).toBeVisible();
    }
    expect(downloaded).toBe(false);
  });

  test('mês sem nenhum dado: arquivo sai com avisos "Sem ..." e sem NaN', async ({ page }, testInfo) => {
    const file = await exportMonth(page, '2020-01', testInfo);
    expect(file.name).toBe('Fechamento contador 2020-01.xlsx');
    expect(file.book.SheetNames).toEqual(SHEETS);
    expect(file.sheet('Despesas')).toEqual([{ Aviso: 'Sem despesas no mês.' }]);
    expect(file.sheet('Folha')).toEqual([{ Aviso: 'Folha do mês não fechada ou sem contas geradas.' }]);
    const summary = file.aoa('Resumo');
    expect(summary[1][0]).toBe('Janeiro de 2020');
    expect(cellOf(summary, 'Total no mês (R$)')).toBe(0);
    expect(cellOf(summary, 'Quantidade de lançamentos')).toBe(0);
    expect(cellOf(summary, 'Lançamentos sem comprovante')).toBe(0);
    expect(noJunk(file.book)).not.toMatch(/NaN|undefined|Invalid/);
    // O mock devolve as mesmas notas de emitidas em qualquer mês; as de entrada usam o mês pedido.
    expect(file.sheet('Notas de entrada').map(r => r['Emissão'])).toEqual(['05/01/2020', '12/01/2020']);
    await expect(page.locator('#status')).toContainText('Fechamento de Janeiro de 2020 gerado (Fechamento contador 2020-01.xlsx)');
  });
});
