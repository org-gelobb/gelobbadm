const { test, expect } = require('@playwright/test');

// Tela "Fila da planilha" (menu do perfil, só administrador): lista da fila, conferência diária e reenvio.
test.describe('Fila da planilha', () => {
  async function openQueue(page) {
    await page.goto('/');
    await expect(page.locator('#profileMenuSheetQueue')).toBeAttached();
    await page.evaluate(() => document.getElementById('profileMenuSheetQueue').click());
    await expect(page.getByRole('heading', { level: 1, name: 'Fila da planilha' })).toBeVisible();
  }

  test('o administrador abre a fila pelo menu do perfil e vê os itens com situação e erro', async ({ page }) => {
    await openQueue(page);
    await expect(page.locator('header, .topbar').first()).toContainText('Minha conta / Fila da planilha');
    const list = page.locator('#sheetQueueList');
    await expect(list.locator('.audit-entry')).toHaveCount(4);
    await expect(list).toContainText('R. Vitória, 32 · 09/12/2026');
    await expect(list).toContainText('Falhou');
    await expect(list).toContainText('5 tentativas');
    await expect(list).toContainText('Senha da planilha não confere');
    // Só o item que falhou tem Reenviar.
    await expect(list.getByRole('button', { name: 'Reenviar' })).toHaveCount(1);
  });

  test('filtra por situação', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueStatus').selectOption('sent');
    await page.getByRole('button', { name: 'Filtrar' }).click();
    await expect(page.locator('#sheetQueueList .audit-entry')).toHaveCount(2);
    await expect(page.locator('#sheetQueueList')).not.toContainText('Falhou');
    await page.getByRole('button', { name: 'Limpar' }).click();
    await expect(page.locator('#sheetQueueList .audit-entry')).toHaveCount(4);
  });

  test('a aba Conferência diária lista as correções', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueTabLog').click();
    await expect(page.locator('#sheetQueueList .audit-entry')).toHaveCount(2);
    await expect(page.locator('#sheetQueueList')).toContainText('Venda ausente na planilha: reenviada');
    await expect(page.locator('#sheetQueueList')).toContainText('Linha sobrando na planilha: removida');
    await expect(page.locator('#sheetQueueType')).toBeHidden();
  });

  test('Reenviar cria um novo item pendente e o item que falhou deixa de ser reenviável', async ({ page }) => {
    await openQueue(page);
    await page.getByRole('button', { name: 'Reenviar' }).click();
    await expect(page.locator('#sheetQueueStatusText')).toContainText('Item reenviado');
    await expect(page.locator('#sheetQueueList .audit-entry')).toHaveCount(5);
    await expect(page.locator('#sheetQueueList').getByRole('button', { name: 'Reenviar' })).toHaveCount(0);
  });

  test('as abas se movem pelo teclado e o painel acompanha a aba', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueTabQueue').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#sheetQueueTabLog')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#sheetQueuePanel')).toHaveAttribute('aria-labelledby', 'sheetQueueTabLog');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#sheetQueueTabSales')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#sheetQueuePanel')).toBeHidden();
    await expect(page.locator('#salesAppSalesPanel')).toBeVisible();
    await page.keyboard.press('Home');
    await expect(page.locator('#sheetQueueTabQueue')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#salesAppSalesPanel')).toBeHidden();
  });

  test('a aba Vendas do app traz as vendas do mês com situação do backup e ações', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueTabSales').click();
    await expect(page.locator('#salesAppSalesPanel')).toBeVisible();
    await expect(page.locator('#salesAppMonth')).not.toHaveValue('');
    // Espera a lista carregar (antes disso há só a linha "Carregando…").
    await expect(page.locator('#salesAppBody [data-sale-action="edit"]').first()).toBeVisible();
    expect(await page.locator('#salesAppBody tr').count()).toBeGreaterThan(1);
    await expect(page.locator('#salesAppBody')).toContainText(/No backup|Na fila|Erro no backup/);
    await expect(page.locator('#salesAppBody').getByRole('button', { name: 'Corrigir' }).first()).toBeVisible();
    await expect(page.locator('#salesAppBody [data-sale-action="delete"]').first()).toBeVisible();
    // Vendas com erro ou na fila têm Reenviar.
    await expect(page.locator('#salesAppBody [data-sale-action="resync"]').first()).toBeVisible();
    // Corrigir abre o formulário de correção.
    await page.locator('#salesAppBody [data-sale-action="edit"]').first().click();
    await expect(page.locator('#salesEditForm')).toBeVisible();
    // Sair da aba esconde o formulário e o painel.
    await page.locator('#sheetQueueTabQueue').click();
    await expect(page.locator('#salesAppSalesPanel')).toBeHidden();
  });

  test('Financeiro > Vendas não tem mais a aba Lançamentos do app', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => document.getElementById('sidebarVendas').click());
    await expect(page.getByRole('tab', { name: 'Resumo' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Planilhas' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Lançamentos do app/ })).toHaveCount(0);
    await expect(page.locator('#salesAppSalesTab')).toHaveCount(0);
  });

  test('em 1366 px a tela não ganha rolagem horizontal', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 800 });
    await openQueue(page);
    for (const tab of ['#sheetQueueTabQueue', '#sheetQueueTabLog']) {
      await page.locator(tab).click();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});
