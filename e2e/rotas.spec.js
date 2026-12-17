const { test, expect } = require('@playwright/test');
const { routes } = require('../router.js');

// Uma URL por tela e aba, voltar/avançar, login em /entrar e as visitas contadas no Web Analytics.
test.describe('Rotas do painel', () => {
  const click = (page, id) => page.evaluate(target => document.getElementById(target).click(), id);
  const trail = page => page.locator('#topbarTrail');
  const views = page => page.evaluate(() => (window.vaq || []).filter(item => item[0] === 'pageview').map(item => item[1].path));
  // Espera o roteador tirar a entrada da janela do histórico (um clique humano sempre chega depois).
  const settled = page => page.waitForFunction(() => !(history.state && history.state.overlay));
  const overlayReady = page => page.waitForFunction(() => Boolean(history.state && history.state.overlay));
  const open = async (page, route) => {
    await page.goto(route);
    await expect(page.locator('#dashboardApp')).toBeVisible();
  };

  test('cada rota abre a tela certa e sobrevive ao recarregar, com uma visita só', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const route of routes) {
      await open(page, route.path);
      await expect(page).toHaveURL(route.path);
      await expect(page).toHaveTitle(route.title ? `${route.title} · Gelo B&B` : 'Gelo B&B');
      await expect.poll(() => views(page)).toEqual([route.path]);
    }
    await page.reload();
    await expect(page).toHaveURL(routes.at(-1).path);
    await expect(page.locator('#sheetQueueTabLog')).toHaveAttribute('aria-selected', 'true');
    expect(errors).toEqual([]);
  });

  test('menu e abas mudam a URL; voltar e avançar percorrem o caminho', async ({ page }) => {
    await open(page, '/');
    await click(page, 'sidebarVendas');
    await expect(page).toHaveURL('/financeiro/vendas');
    await click(page, 'salesSourcesTab');
    await expect(page).toHaveURL('/financeiro/vendas/planilhas');
    await click(page, 'profileMenuSettings');
    await expect(page).toHaveURL('/conta/configuracoes');
    await page.goBack();
    await expect(page).toHaveURL('/financeiro/vendas/planilhas');
    await expect(page.locator('#salesSourcesTab')).toHaveAttribute('aria-selected', 'true');
    await page.goBack();
    await expect(page).toHaveURL('/financeiro/vendas');
    await page.goBack();
    await expect(page).toHaveURL('/');
    await page.goForward();
    await expect(page).toHaveURL('/financeiro/vendas');
    await expect(trail(page)).toHaveText('Financeiro / Vendas');
    await expect.poll(() => views(page)).toEqual(['/', '/financeiro/vendas', '/financeiro/vendas/planilhas', '/conta/configuracoes',
      '/financeiro/vendas/planilhas', '/financeiro/vendas', '/', '/financeiro/vendas']);
  });

  test('voltar na ficha de pessoa retorna à lista, mesmo entrando por link direto', async ({ page }) => {
    await open(page, '/gestao-de-pessoas/pessoas');
    await page.locator('[data-person-open]').first().click();
    await expect(page.locator('#personDetailPanel')).toBeVisible();
    await overlayReady(page);
    await page.goBack();
    await expect(page.locator('#personDetailPanel')).toBeHidden();
    await expect(page.locator('#personsListPanel')).toBeVisible();
    await expect(page).toHaveURL('/gestao-de-pessoas/pessoas');
    await expect.poll(() => views(page)).toEqual(['/gestao-de-pessoas/pessoas']);
  });

  test('voltar fecha só o formulário ou a janela; cancelar não deixa passo sobrando', async ({ page }) => {
    await open(page, '/');
    await click(page, 'sidebarCompras');
    await click(page, 'sidebarAvisos');
    await page.locator('#billsPageNewButton').click();
    await expect(page.locator('#billEditForm')).toBeVisible();
    await overlayReady(page);
    await page.goBack();
    await expect(page.locator('#billEditForm')).toBeHidden();
    await expect(page).toHaveURL('/financeiro/contas-a-pagar');

    await page.locator('#billsPageNewButton').click();
    await page.locator('#billEditCancel').click();
    await settled(page);
    await expect(page.locator('#billEditForm')).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL('/financeiro/despesas');

    await page.evaluate(() => document.getElementById('accountantDialog').showModal());
    await overlayReady(page);
    await page.goBack();
    await expect(page.locator('#accountantDialog')).toBeHidden();
    await expect(page).toHaveURL('/financeiro/despesas');
  });

  test('link direto sem sessão passa por /entrar e, após o Google, abre a tela pedida', async ({ page }) => {
    await open(page, '/');
    await page.evaluate(() => sessionStorage.setItem('qa-logged-out', '1'));
    await page.goto('/financeiro/vendas/planilhas');
    await expect(page).toHaveURL('/entrar');
    await expect(page).toHaveTitle('Entrar · Gelo B&B');
    await expect.poll(() => views(page)).toEqual(['/entrar']);
    await page.locator('#googleLoginButton').click();
    await expect(page).toHaveURL('/financeiro/vendas/planilhas');
    await expect.poll(() => views(page)).toEqual(['/financeiro/vendas/planilhas']);
  });

  test('sair leva a /entrar', async ({ page }) => {
    await open(page, '/financeiro/despesas');
    await page.evaluate(() => sessionStorage.setItem('qa-logged-out', '1'));
    await click(page, 'logoutButton');
    await expect(page).toHaveURL('/entrar');
  });

  test('rota sem permissão ou inexistente vai para o Início sem sobrar no histórico', async ({ page }) => {
    await open(page, '/financeiro');
    await page.evaluate(() => sessionStorage.setItem('qa-permissions', '{"finance":true}'));
    for (const route of ['/gestao-de-pessoas/pessoas', '/conta/historico', '/conta/usuarios', '/financeiro/notas-fiscais/controle']) {
      await page.goto(route);
      await expect(page).toHaveURL('/');
      await expect(page.locator('#homeAccessMessage')).toContainText('não tem acesso');
    }
    await page.goto('/financeiro/nao-existe');
    await expect(page).toHaveURL('/');
    await expect(page.locator('#homeAccessMessage')).toHaveText('');
    await page.goBack();
    await expect(page).toHaveURL('/');
  });

  const newExpense = async page => {
    await page.locator('#expenseNewButton').click();
    await expect(page.locator('#expenseForm')).toBeVisible();
  };

  test('formulário esquecido aberto não volta aberto nem corta o avançar', async ({ page }) => {
    await open(page, '/financeiro/despesas');
    await newExpense(page);
    await page.locator('#sidebarHome').click();
    await expect(page).toHaveURL('/');
    await page.goBack();
    await expect(page).toHaveURL('/financeiro/despesas');
    await expect(page.locator('#expenseForm')).toBeHidden();
    await page.goForward();
    await expect(page).toHaveURL('/');
  });

  test('janela fechada ou recarregada não deixa passo morto no histórico', async ({ page }) => {
    await open(page, '/');
    await click(page, 'sidebarCompras');
    await expect(page).toHaveURL('/financeiro/despesas');
    await newExpense(page);
    await page.locator('#expenseCancel').click();
    await settled(page);
    await page.goForward();
    await expect(page.locator('#expenseForm')).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL('/');

    await page.goForward();
    await expect(page).toHaveURL('/financeiro/despesas');
    await newExpense(page);
    await overlayReady(page);
    await page.reload();
    await expect(page.locator('#dashboardApp')).toBeVisible();
    await page.waitForFunction(() => !history.state);
    await page.goBack();
    await expect(page).toHaveURL('/');
  });

  test('voltar vários passos com formulário aberto vai para a tela escolhida', async ({ page }) => {
    await open(page, '/');
    await click(page, 'sidebarVendas');
    await expect(page).toHaveURL('/financeiro/vendas');
    await click(page, 'sidebarCompras');
    await expect(page).toHaveURL('/financeiro/despesas');
    await newExpense(page);
    await overlayReady(page);
    await page.evaluate(() => history.go(-3));
    await expect(page).toHaveURL('/');
    await expect(page.locator('#expenseForm')).toBeHidden();
  });

  test('voltar depois de sair não escolhe a tela do próximo login', async ({ page }) => {
    await open(page, '/financeiro/despesas');
    await click(page, 'sidebarVendas');
    await expect(page).toHaveURL('/financeiro/vendas');
    await page.evaluate(() => sessionStorage.setItem('qa-logged-out', '1'));
    await click(page, 'logoutButton');
    await expect(page).toHaveURL('/entrar');
    await page.goBack();
    await expect(page).toHaveURL('/entrar');
    await page.locator('#googleLoginButton').click();
    await expect(page.locator('#dashboardApp')).toBeVisible();
    await expect(page).toHaveURL('/');
  });
});
