const { test, expect } = require('@playwright/test');
const path = require('path');

// Conta paga x despesa lançada (issue #42): ligação automática, ambiguidade, importação de Excel,
// conta paga sem valor e persistência. O mock do QA tem as contas b3 Internet (189,90), b4 Seguro do
// caminhão (960,00), b7 Contador (sem valor), b10 Licença da vigilância (420,00), todas em aberto.
const MONTH = '2026-11';

test.describe('Conta paga x despesa lançada', () => {
  test.beforeEach(async ({ page }) => {
    page.on('dialog', dialog => dialog.accept());
    // Permite derrubar o salvamento da área (rpc save_dashboard_state do mock) dentro de um teste.
    await page.addInitScript(() => {
      let client;
      Object.defineProperty(window, 'supabase', {
        configurable: true,
        get: () => client,
        set: value => {
          client = { ...value, createClient: (...args) => {
            const real = value.createClient(...args);
            const rpc = real.rpc;
            // Conta paga sem valor (b7 Contador): o formulário não consegue criar uma (ver bug de parseMoneyInput), então o mock já a traz paga.
            if (sessionStorage.getItem('qa-seed-no-value')) {
              real.from('bill_reminders').update({ paid_at: '2026-11-20T15:00:00.000Z', paid_on: '2026-11-20', paid_amount: null }).eq('id', 'b7').then(() => {});
            }
            real.rpc = (fn, params) => (window.__failSave && fn === 'save_dashboard_state' ? Promise.resolve({ data: null, error: { message: 'falha simulada' } }) : rpc(fn, params));
            return real;
          } };
        }
      });
    });
    await page.goto('/');
    await expect(page.locator('#sidebarCompras')).toBeAttached();
  });

  const parseMoney = text => Number(text.replace(/[^\d,-]/g, '').replace(',', '.'));

  async function openBills(page) {
    await page.evaluate(() => document.getElementById('sidebarAvisos').click());
    await expect(page.locator('#billsPage')).toBeVisible();
  }

  async function openExpenses(page) {
    await page.evaluate(() => document.getElementById('sidebarCompras').click());
    await expect(page.getByRole('heading', { level: 1, name: 'Despesas' })).toBeVisible();
    // A tabela pagina de 25 em 25: filtra novembro/2026 para os lançamentos do teste aparecerem.
    await expect(page.locator('#monthFilter')).toBeEnabled();
    await page.locator('#yearFilter').selectOption('2026');
    const november = await page.locator('#monthFilter option').evaluateAll(options => (options.find(option => /^nov/i.test(option.textContent.trim())) || {}).value);
    await page.locator('#monthFilter').selectOption(november);
  }

  async function openProfit(page) {
    await page.evaluate(() => document.getElementById('sidebarLucro').click());
    await expect(page.locator('#profitPage')).toBeVisible();
    await page.locator('#profitMonth').selectOption(MONTH);
  }

  // Despesas do mês no Lucro mensal (conta cada lançada e cada derivada uma vez).
  async function profitExpenses(page) {
    await openProfit(page);
    return parseMoney(await page.locator('#profitExpenses').innerText());
  }

  async function addExpense(page, { date, amount, description }) {
    await openExpenses(page);
    await page.locator('#expenseNewButton').click();
    await page.locator('#expenseDate').fill(date);
    await page.locator('#expenseAmount').fill(amount);
    await page.locator('#expenseDescription').fill(description);
    await page.locator('#expenseCategory').selectOption({ index: 1 }); // 0 é o "Escolha a categoria"
    await page.locator('#expenseSave').click();
    await expect(page.locator('#expenseForm')).toBeHidden();
  }

  async function payBill(page, title, { date, amount } = {}) {
    await openBills(page);
    await page.locator('#billsPage tbody tr', { hasText: title }).getByRole('button', { name: 'Marcar paga' }).click();
    if (date) await page.locator('#billPayDate').fill(date);
    if (amount !== undefined) await page.locator('#billPayAmount').fill(amount);
    await page.locator('#billPaySubmit').click();
  }

  // Linha de despesa lançada (as derivadas de conta paga têm data-expense-id="bill:ID"; os botões delas citam a lançada).
  const row = (page, text) => page.locator('#entriesBody tr:not([data-expense-id^="bill:"])', { hasText: text });
  const derivedRow = (page, billId) => page.locator(`#entriesBody tr[data-expense-id="bill:${billId}"]`);
  const savedLinks = page => page.evaluate(() => (JSON.parse(sessionStorage.getItem('qa-dashboard-states') || '{}').finance || {}).billLinks || {});

  test('uma candidata (mesmo valor, até 3 dias): liga sozinha e o Lucro conta uma vez', async ({ page }) => {
    const base = await profitExpenses(page);
    await addExpense(page, { date: '2026-11-10', amount: '189,90', description: 'Internet fibra lançada' });
    expect(await profitExpenses(page)).toBeCloseTo(base + 189.9, 2);

    await payBill(page, 'Internet', { date: '2026-11-13' }); // 3 dias depois: ainda liga
    await expect(page.locator('#billsActionStatus, #billsPage [role=status]').filter({ hasText: 'Ligada à despesa lançada' }).first()).toBeVisible();

    // Lucro: ainda só 189,90 a mais (a derivada "Internet / Contas" sumiu).
    expect(await profitExpenses(page)).toBeCloseTo(base + 189.9, 2);

    await openExpenses(page);
    const launched = row(page, 'Internet fibra lançada');
    await expect(launched).toHaveCount(1);
    await expect(launched).toContainText('Ligada à conta paga “Internet”');
    await expect(launched.getByRole('button', { name: 'Desfazer vínculo' })).toBeVisible();
    await expect(page.locator('#entriesBody tr', { has: page.locator('td', { hasText: /^Internet$/ }) })).toHaveCount(0);

    // Vínculo guardado em billLinks no estado 'finance' (o mock persiste em sessionStorage).
    const links = await savedLinks(page);
    expect(Object.keys(links)).toEqual(['b3']);
    expect(links.b3).toBeTruthy();
    // Sobrevive a recarregar a página (as contas do mock voltam ao estado inicial, o vínculo não).
    await page.reload();
    expect(await savedLinks(page)).toEqual(links);
  });

  test('excluir a lançada deixa o vínculo órfão e a conta derivada reaparece (uma vez só)', async ({ page }) => {
    const base = await profitExpenses(page);
    await addExpense(page, { date: '2026-11-10', amount: '189,90', description: 'Internet fibra lançada' });
    await payBill(page, 'Internet', { date: '2026-11-12' });
    await openExpenses(page);
    await expect(derivedRow(page, 'b3')).toHaveCount(0);
    await row(page, 'Internet fibra lançada').getByRole('button', { name: 'Editar' }).click();
    await page.locator('#expenseDelete').click(); // o diálogo de confirmação é aceito no beforeEach
    await expect(row(page, 'Internet fibra lançada')).toHaveCount(0);
    await expect(derivedRow(page, 'b3')).toContainText('R$ 189,90');
    await expect(derivedRow(page, 'b3')).toContainText('Contas');
    expect(await profitExpenses(page)).toBeCloseTo(base + 189.9, 2); // a derivada voltou: uma vez
    expect(Object.keys(await savedLinks(page))).toEqual(['b3']); // o vínculo órfão continua guardado
  });

  test('valor diferente ou data a 4+ dias: não liga e não marca', async ({ page }) => {
    await addExpense(page, { date: '2026-11-10', amount: '189,91', description: 'Valor diferente 1c' });
    await addExpense(page, { date: '2026-11-01', amount: '960,00', description: 'Seguro longe no tempo' });
    await payBill(page, 'Internet', { date: '2026-11-10' });
    await payBill(page, 'Seguro do caminhão', { date: '2026-11-05' }); // 4 dias de diferença
    await openExpenses(page);
    for (const text of ['Valor diferente 1c', 'Seguro longe no tempo']) {
      const launched = row(page, text);
      await expect(launched).toHaveCount(1);
      await expect(launched).not.toContainText('Possível duplicada');
      await expect(launched).not.toContainText('Ligada');
    }
    await expect(page.locator('#entriesBody tr', { hasText: 'Possível duplicada' })).toHaveCount(0);
    // As duas derivadas continuam (categoria Contas).
    await expect(derivedRow(page, 'b3')).toHaveCount(1);
    await expect(derivedRow(page, 'b4')).toHaveCount(1);
    expect(await savedLinks(page)).toEqual({});
  });

  test('duas candidatas: não liga, mostra Possível duplicada; Não é duplicada e Desfazer vínculo', async ({ page }) => {
    const base = await profitExpenses(page);
    await addExpense(page, { date: '2026-11-09', amount: '420,00', description: 'Vigilância A' });
    await addExpense(page, { date: '2026-11-11', amount: '420,00', description: 'Vigilância B' });
    await payBill(page, 'Licença da vigilância', { date: '2026-11-10' });
    await expect(page.locator('#billsPage [role=status]').filter({ hasText: 'mais de uma despesa lançada parecida' }).first()).toBeVisible();

    // Sem ligação: o valor entra duas vezes (2 lançadas + derivada), e a tela avisa.
    expect(await profitExpenses(page)).toBeCloseTo(base + 3 * 420, 2);
    await openExpenses(page);
    const derived = derivedRow(page, 'b10');
    await expect(derived).toContainText('Possível duplicada: há 2 despesas lançadas');
    await expect(derived.getByRole('button', { name: /à despesa lançada “Vigilância A”/ })).toBeVisible();
    await expect(derived.getByRole('button', { name: /à despesa lançada “Vigilância B”/ })).toBeVisible();
    await expect(row(page, 'Vigilância A')).toContainText('Possível duplicada de uma conta paga');

    // Escolher a B liga: derivada some, B mostra o vínculo, A deixa de ser "possível duplicada".
    await derived.getByRole('button', { name: /à despesa lançada “Vigilância B”/ }).click();
    await expect(derived).toHaveCount(0);
    await expect(row(page, 'Vigilância B')).toContainText('Ligada à conta paga “Licença da vigilância sanitária”');
    await expect(row(page, 'Vigilância A')).not.toContainText('Possível duplicada');
    expect(await profitExpenses(page)).toBeCloseTo(base + 2 * 420, 2);

    // Desfazer vínculo (na lançada): a derivada volta e a dúvida também.
    await openExpenses(page);
    await row(page, 'Vigilância B').getByRole('button', { name: 'Desfazer vínculo' }).click();
    await expect(derivedRow(page, 'b10')).toHaveCount(1);
    await expect(derivedRow(page, 'b10')).toContainText('Possível duplicada');

    // Não é duplicada: grava '' e para de marcar, sem ligar.
    await derivedRow(page, 'b10').getByRole('button', { name: 'Não é duplicada' }).click();
    await expect(page.locator('#entriesBody tr', { hasText: 'Possível duplicada' })).toHaveCount(0);
    await expect(row(page, 'Vigilância A')).not.toContainText('Possível duplicada');
    expect(await savedLinks(page)).toEqual({ b10: '' });
    await page.reload(); // o mock devolve as contas ao estado inicial; a decisão "não é duplicada" fica guardada
    expect(await savedLinks(page)).toEqual({ b10: '' });
    await openExpenses(page);
    await expect(page.locator('#entriesBody tr', { hasText: 'Possível duplicada' })).toHaveCount(0);
  });

  test('uma despesa lançada que serve a duas contas não liga sozinha', async ({ page }) => {
    // Duas contas pagas com o mesmo valor e uma só lançada: ambígua do lado da lançada.
    await addExpense(page, { date: '2026-11-10', amount: '960,00', description: 'Seguro unico' });
    await payBill(page, 'Seguro do caminhão', { date: '2026-11-10' });
    // Liga (1 conta x 1 lançada). Criamos agora outra conta de 960 paga no mesmo dia: lançada já tomada, não liga.
    await openBills(page);
    await page.locator('#billsPageNewButton').click();
    await page.locator('#billEditTitle').fill('Seguro duplo');
    await page.locator('#billEditDueDate').fill('2026-11-10');
    await page.locator('#billEditAmount').fill('960,00');
    await page.locator('#billEditSubmit').click();
    await page.locator('#billsPage tbody tr', { hasText: 'Seguro duplo' }).getByRole('button', { name: 'Marcar paga' }).click();
    await page.locator('#billPayDate').fill('2026-11-10');
    await page.locator('#billPaySubmit').click();
    await openExpenses(page);
    await expect(row(page, 'Seguro unico')).toContainText('Ligada à conta paga “Seguro do caminhão”');
    await expect(row(page, 'Seguro unico')).not.toContainText('Seguro duplo');
    const second = page.locator('#entriesBody tr[data-expense-id^="bill:"]', { hasText: 'Seguro duplo' });
    await expect(second).toHaveCount(1);
    await expect(second).not.toContainText('Possível duplicada');
  });

  // Regressão: o app já teve duas parseMoneyInput no mesmo escopo (a do fluxo de caixa, "" → NaN, vencia por hoisting)
  // e o valor pago em branco virava "valor inválido", escondendo o aviso "Esta conta não tem valor".
  test('conta sem valor: pede o valor na 1ª tentativa, marca na 2ª', async ({ page }) => {
    await openBills(page);
    const accountant = () => page.locator('#billsPage tbody tr', { hasText: 'Contador' });
    await accountant().getByRole('button', { name: 'Marcar paga' }).click();
    await page.locator('#billPayDate').fill('2026-11-20');
    await page.locator('#billPaySubmit').click();
    await expect(page.locator('#billPayStatus')).toContainText('Esta conta não tem valor', { timeout: 2000 });
    await expect(page.locator('#billPayForm')).toBeVisible();
    await expect(accountant().getByRole('button', { name: 'Marcar paga' })).toHaveCount(1); // ainda não marcou
    await page.locator('#billPaySubmit').click(); // 2ª confirmação
    await expect(page.locator('#billPayForm')).toBeHidden();
    await expect(accountant().getByRole('button', { name: 'Marcar paga' })).toHaveCount(0);
  });

  test('conta com valor na conta e sem valor pago NÃO é "sem valor"; informando valor marca direto', async ({ page }) => {
    await payBill(page, 'Internet', { date: '2026-11-21' }); // valor da conta 189,90 vem preenchido
    await expect(page.locator('#billPayForm')).toBeHidden();
    await payBill(page, 'Contador', { date: '2026-11-20', amount: '300,00' }); // sem valor na conta, valor pago informado
    await expect(page.locator('#billPayForm')).toBeHidden();
    await openProfit(page);
    await expect(page.locator('#profitNotice')).not.toContainText('sem valor');
  });

  test('Lucro mensal avisa das contas pagas sem valor do mês (entram como R$ 0,00)', async ({ page }) => {
    await page.evaluate(() => sessionStorage.setItem('qa-seed-no-value', '1'));
    await page.reload();
    await expect(page.locator('#sidebarCompras')).toBeAttached();
    await openProfit(page);
    await expect(page.locator('#profitNotice')).toContainText('1 conta paga está sem valor em Novembro de 2026');
    await expect(page.locator('#profitNotice')).toContainText('Contador');
    await expect(page.locator('#profitPage')).not.toContainText(/NaN|undefined/);
    // Em outro mês o aviso não aparece.
    await page.locator('#profitMonth').selectOption('2026-10');
    await expect(page.locator('#profitNotice')).not.toContainText('sem valor');
    // Em Despesas a conta aparece com R$ 0,00, sem NaN.
    await openExpenses(page);
    await expect(page.locator('#entriesBody tr', { hasText: 'Contador' })).toContainText('0,00');
    await expect(page.locator('#entriesBody')).not.toContainText(/NaN|undefined/);
  });

  test('importar Excel: linha nova que casa com UMA conta paga liga; repetida continua pulada', async ({ page }, testInfo) => {
    const XLSX = require(path.join(__dirname, '..', 'vendor', 'xlsx-0.20.3.full.min.js'));
    await payBill(page, 'Internet', { date: '2026-11-10' });
    await payBill(page, 'Seguro do caminhão', { date: '2026-11-10' });
    const base = await profitExpenses(page);

    const build = rows => {
      const sheet = XLSX.utils.aoa_to_sheet([['Data', 'Descrição', 'Categoria', 'Forma de pagamento', 'Valor', 'Comprovante', 'Observações'], ...rows]);
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, 'Lançamentos');
      return Buffer.from(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
    };
    const rows = [
      ['11/11/2026', 'Internet importada', 'Contas', 'Pix', 189.9, '', ''], // casa com a conta Internet (1 dia)
      ['10/11/2026', 'Seguro A', 'Contas', 'Pix', 960, '', ''], // 2 lançadas casam com a conta: ambíguo
      ['10/11/2026', 'Seguro B', 'Contas', 'Pix', 960, '', ''],
      ['10/11/2026', 'Seguro A', 'Contas', 'Pix', 960, '', ''] // repetida entre lançadas: pulada
    ];
    await openExpenses(page);
    await page.locator('#fileInput').setInputFiles({ name: 'despesas.xlsx', mimeType: 'application/octet-stream', buffer: build(rows) });
    const info = page.locator('#status');
    await expect(info).toContainText('3 despesa(s) importada(s)');
    await expect(info).toContainText('1 já estavam no painel');
    await expect(info).toContainText('1 ligada(s) a contas já pagas');
    await expect(info).toContainText('2 parece(m) duplicada(s)');
    await expect(row(page, 'Internet importada')).toContainText('Ligada à conta paga “Internet”');
    await expect(row(page, 'Seguro A')).toContainText('Possível duplicada');
    await expect(row(page, 'Seguro B')).toContainText('Possível duplicada');
    // Lucro: a Internet continua contando uma vez; o seguro conta 3 vezes até a pessoa decidir.
    expect(await profitExpenses(page)).toBeCloseTo(base + 2 * 960, 2); // base já tinha as duas derivadas: a Internet troca de derivada para lançada (líquido 0); o seguro ganha 2 lançadas

    // Reimportar o mesmo arquivo não duplica nada.
    await openExpenses(page);
    await page.locator('#fileInput').setInputFiles({ name: 'despesas.xlsx', mimeType: 'application/octet-stream', buffer: build(rows) });
    await expect(page.locator('#status')).toContainText('Nenhuma despesa nova');
  });

  test('falha ao salvar reverte o vínculo (billLinks volta ao snapshot)', async ({ page }) => {
    await addExpense(page, { date: '2026-11-10', amount: '420,00', description: 'Vigilância única' });
    await payBill(page, 'Licença da vigilância', { date: '2026-11-10' });
    await openExpenses(page);
    await row(page, 'Vigilância única').getByRole('button', { name: 'Desfazer vínculo' }).waitFor();
    // Derruba o salvamento da área finance e tenta desfazer o vínculo.
    await page.evaluate(() => { window.__failSave = true; });
    await row(page, 'Vigilância única').getByRole('button', { name: 'Desfazer vínculo' }).click();
    await expect(page.locator('#status')).toContainText('Não foi possível salvar o vínculo');
    // Se o estado local tivesse mudado sem salvar, a derivada teria voltado; o vínculo deve continuar.
    await expect(row(page, 'Vigilância única')).toContainText('Ligada à conta paga');
    await expect(derivedRow(page, 'b10')).toHaveCount(0);
  });
  test('desmarcar o pagamento limpa o vínculo: pagar de novo com outro valor conta os dois', async ({ page }) => {
    const base = await profitExpenses(page);
    await addExpense(page, { date: '2026-11-10', amount: '189,90', description: 'Internet fibra lançada' });
    await payBill(page, 'Internet', { date: '2026-11-12' });
    await expect(page.locator('#billsActionStatus, #billsPage [role=status]').filter({ hasText: 'Ligada à despesa lançada' }).first()).toBeVisible();
    expect(Object.keys(await savedLinks(page))).toEqual(['b3']);

    await openBills(page);
    await page.locator('#billsStatusFilter').selectOption('paid');
    await page.locator('#billsPage tbody tr', { hasText: 'Internet' }).getByRole('button', { name: /Desmarcar/ }).click();
    await page.locator('#billsStatusFilter').selectOption('pending');
    await expect(page.locator('#billsActionStatus')).toContainText('desmarcado');
    expect(await savedLinks(page)).toEqual({});

    // Paga de novo com outro valor (sem lançada igual): conta a lançada de 189,90 e os 50,00 pagos.
    await payBill(page, 'Internet', { date: '2026-11-28', amount: '50,00' });
    expect(await profitExpenses(page)).toBeCloseTo(base + 189.9 + 50, 2);
  });
});
