const { test, expect } = require('@playwright/test');

// Filtros das listas e relatórios na URL: sobrevivem ao recarregar, sem texto de busca e sem passo no histórico.
test.describe('Filtros na URL', () => {
  const click = (page, id) => page.evaluate(target => document.getElementById(target).click(), id);
  const open = async (page, url) => {
    await page.goto(url);
    await expect(page.locator('#dashboardApp')).toBeVisible();
  };
  const query = page => () => Object.fromEntries(new URL(page.url()).searchParams);
  const value = (page, id) => page.locator(`#${id}`);
  const errors = [];
  test.beforeEach(({ page }) => {
    errors.length = 0;
    page.on('pageerror', error => errors.push(error.message));
  });
  test.afterEach(() => expect(errors).toEqual([]));

  // Escolhe a segunda opção diferente da atual e devolve o valor.
  const pickOther = async (page, id) => {
    await expect.poll(() => page.evaluate(target => document.getElementById(target).options.length, id)).toBeGreaterThan(1);
    const next = await page.evaluate(target => {
      const select = document.getElementById(target);
      return [...select.options].map(option => option.value).find(item => item !== select.value && item !== '');
    }, id);
    await page.locator(`#${id}`).selectOption(next);
    return next;
  };

  const screens = [
    ['/financeiro/despesas', [['mes', 'monthFilter'], ['categoria', 'categoryFilter']]],
    ['/financeiro/vendas', [['mes', 'monthFilter'], ['regiao', 'categoryFilter'], ['pagamento', 'paymentFilter']]],
    ['/financeiro/contas-a-pagar', [['situacao', 'billsStatusFilter'], ['mes', 'billsMonthFilter']]],
    ['/conta/fila-da-planilha', [['situacao', 'sheetQueueStatus']], 'sheetQueueFilters'],
    ['/conta/historico', [['tipo', 'auditType']], 'auditFilters']
  ];
  for (const [route, filters, form] of screens) {
    test(`${route}: o filtro vai para a URL e volta ao recarregar`, async ({ page }) => {
      await open(page, route);
      const chosen = {};
      for (const [param, id] of filters) chosen[param] = [id, await pickOther(page, id)];
      if (form) await page.evaluate(target => document.getElementById(target).requestSubmit(), form);
      await expect.poll(() => Object.keys(query(page)()).sort()).toEqual(Object.keys(chosen).sort());
      const url = page.url();
      await page.reload();
      await expect(page.locator('#dashboardApp')).toBeVisible();
      for (const [id, expected] of Object.values(chosen)) await expect(value(page, id)).toHaveValue(expected);
      await expect(page).toHaveURL(url);
    });
  }

  test('períodos, ano e caixas de seleção abrem pelo link', async ({ page }) => {
    const links = [
      ['/financeiro/despesas?ano=todos&mes=3', [['yearFilter', ''], ['monthFilter', '2']]],
      ['/financeiro/vendas/fechamento?dia=2026-03-10', [['salesClosingDate', '2026-03-10']]],
      ['/financeiro/notas-fiscais?mes=2026-03', [['fiscalMonth', '2026-03']]],
      ['/financeiro/notas-fiscais/lancadas?mes=2026-03', [['incomingMonth', '2026-03']]],
      ['/financeiro/notas-fiscais/controle?ano=2025', [['controlYear', '2025']]],
      ['/gestao-de-pessoas/folha-de-ponto?mes=2026-03', [['timesheetMonth', '2026-03']]],
      ['/gestao-de-pessoas/folha-de-pagamentos?mes=2026-03', [['payrollMonth', '2026-03']]],
      ['/conta/historico?de=2026-01-01&ate=2026-12-31', [['auditFrom', '2026-01-01'], ['auditTo', '2026-12-31']]],
      ['/conta/fila-da-planilha/conferencia?de=2026-01-01', [['sheetQueueFrom', '2026-01-01']]]
    ];
    for (const [link, controls] of links) {
      await open(page, link);
      for (const [id, expected] of controls) await expect(value(page, id)).toHaveValue(expected);
      await expect(page).toHaveURL(link);
    }
    await open(page, '/gestao-de-pessoas/pessoas?arquivadas=1');
    await expect(page.locator('#personsShowArchived')).toBeChecked();
    await open(page, '/gestao-de-fornecedores/contratos?situacao=ended');
    await expect(page.locator('[data-contract-category="suppliers"][data-contract-filter="ended"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL('/gestao-de-fornecedores/contratos?situacao=ended');
  });

  test('mudar filtro não cria passo no histórico, e voltar recupera o que estava', async ({ page }) => {
    await open(page, '/');
    await click(page, 'sidebarCompras');
    await expect(page).toHaveURL('/financeiro/despesas');
    await page.locator('#monthFilter').selectOption('2');
    await page.locator('#monthFilter').selectOption('4');
    await expect(page).toHaveURL('/financeiro/despesas?mes=5');
    await click(page, 'sidebarAvisos');
    await expect(page).toHaveURL('/financeiro/contas-a-pagar');
    await page.goBack();
    await expect(page).toHaveURL('/financeiro/despesas?mes=5');
    await expect(page.locator('#monthFilter')).toHaveValue('4');
    await page.goBack();
    await expect(page).toHaveURL('/');
    await page.goForward();
    await expect(page).toHaveURL('/financeiro/despesas?mes=5');
  });

  test('valor inválido é ignorado e busca de texto não vai para a URL', async ({ page }) => {
    await open(page, '/financeiro/despesas?mes=99&ano=1900&categoria=nada&pagina=3');
    await expect(page).toHaveURL('/financeiro/despesas');
    await page.locator('#searchInput').fill('12345678909');
    await open(page, '/financeiro/contas-a-pagar?situacao=xx');
    await page.locator('#billsSearch').fill('Aluguel');
    await expect(page).toHaveURL('/financeiro/contas-a-pagar');
    await open(page, '/conta/fila-da-planilha');
    await page.locator('#sheetQueueSearch').fill('Antiga, 105');
    await page.locator('#sheetQueueFilters').evaluate(form => form.requestSubmit());
    await expect(page.locator('#sheetQueueList tr')).toHaveCount(1);
    await expect(page).toHaveURL('/conta/fila-da-planilha');
  });

  test('o Analytics recebe só o caminho', async ({ page }) => {
    await open(page, '/financeiro/despesas?mes=3');
    await expect.poll(() => page.evaluate(() => window.vaq.filter(item => item[0] === 'pageview').map(item => item[1].path))).toEqual(['/financeiro/despesas']);
    const sent = await page.evaluate(() => window.vaq.find(item => item[0] === 'beforeSend')[1]({ type: 'pageview', url: location.href }).url);
    expect(sent).toBe('http://localhost:3299/financeiro/despesas');
  });

  test('link com filtro sem sessão mantém o filtro depois do login', async ({ page }) => {
    await open(page, '/');
    await page.evaluate(() => sessionStorage.setItem('qa-logged-out', '1'));
    await page.goto('/financeiro/despesas?mes=3');
    await expect(page).toHaveURL('/entrar');
    await page.locator('#googleLoginButton').click();
    await expect(page).toHaveURL('/financeiro/despesas?mes=3');
    await expect(page.locator('#monthFilter')).toHaveValue('2');
  });
});
