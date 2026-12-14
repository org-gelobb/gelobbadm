const { test, expect } = require('@playwright/test');

// Menu "Despesas" (antes "Compras") e categoria única de salários.
test.describe('Despesas', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#sidebarCompras')).toBeAttached();
    await page.locator('#sidebarFinanceiro, [aria-controls="financeSubmenu"]').first().click({ trial: true }).catch(() => {});
  });

  async function openExpenses(page) {
    await page.evaluate(() => document.getElementById('sidebarCompras').click());
    await expect(page.getByRole('heading', { level: 1, name: 'Despesas' })).toBeVisible();
  }

  test('o menu e a tela se chamam Despesas, sem "Compras"', async ({ page }) => {
    await expect(page.locator('#sidebarCompras')).toHaveText('Despesas');
    await openExpenses(page);
    await expect(page.locator('header, .topbar').first()).toContainText('Financeiro / Despesas');
    await expect(page.getByRole('heading', { level: 1, name: 'Compras e despesas' })).toHaveCount(0);
    await expect(page.locator('#expenseTabs')).toHaveAttribute('aria-label', 'Despesas');
  });

  test('o filtro tem uma só categoria de salários e ela reúne os lançamentos antigos', async ({ page }) => {
    await openExpenses(page);
    const options = await page.locator('#categoryFilter option').allTextContents();
    expect(options.filter(name => /^sal[aá]rios/i.test(name))).toEqual(['Salários/pagamentos']);

    await page.locator('#categoryFilter').selectOption('Salários/pagamentos');
    const rows = page.locator('#entriesBody tr');
    await expect(rows.first()).toBeVisible();
    // O mock traz lançamentos "Salários": todos aparecem agora sob a categoria unificada.
    expect(await rows.count()).toBeGreaterThan(0);
    for (const text of await rows.allInnerTexts()) expect(text).toContain('Salários/pagamentos');
  });

  test('conta da folha paga em Contas a pagar aparece em Despesas como salário', async ({ page }) => {
    await page.evaluate(() => document.getElementById('sidebarPayroll').click());
    await page.getByRole('button', { name: 'Fechar folha do mês' }).click();
    const dialog = page.locator('#payrollCloseDialog');
    // João Souza Lima não tem percentual de adiantamento: preenche para liberar o fechamento.
    await dialog.locator('[data-payroll-percent]:not([value])').last().fill('30');
    await dialog.getByRole('button', { name: /Fechar folha/ }).click();
    await expect(page.locator('#payrollScheduleMessage')).toContainText('fechada');

    await page.evaluate(() => document.getElementById('sidebarAvisos').click());
    const advance = page.locator('#billsPage tbody tr', { hasText: 'João Martins · Adiantamento' });
    await advance.getByRole('button', { name: 'Marcar paga' }).click();
    await page.getByRole('button', { name: 'Marcar como paga' }).click();
    await expect(page.locator('#billsPage tbody tr', { hasText: 'João Martins · Adiantamento' }).getByRole('button', { name: 'Marcar paga' })).toHaveCount(0);

    await openExpenses(page);
    const row = page.locator('#entriesBody tr', { hasText: 'Folha dezembro/2026 · João Martins · Adiantamento' });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Salários/pagamentos');
    await expect(row).toContainText('720,00');
  });
});
