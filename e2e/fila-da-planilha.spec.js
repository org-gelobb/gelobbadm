const { test, expect } = require('@playwright/test');

// Tela "Fila da planilha" (menu do perfil, só administrador): uma linha por venda, com a situação do backup,
// Corrigir / Excluir / Reenviar na linha, paginação, remoções que falharam e a conferência diária.
test.describe('Fila da planilha', () => {
  async function openQueue(page) {
    await page.goto('/');
    await expect(page.locator('#profileMenuSheetQueue')).toBeAttached();
    await page.evaluate(() => document.getElementById('profileMenuSheetQueue').click());
    await expect(page.getByRole('heading', { level: 1, name: 'Fila da planilha' })).toBeVisible();
    await expect(page.locator('#sheetQueueList tr').first()).toBeVisible();
  }

  const cards = page => page.locator('#sheetQueueList tr');

  test('lista as vendas com a situação do backup, os dados da fila e as ações na linha', async ({ page }) => {
    await openQueue(page);
    await expect(page.locator('header, .topbar').first()).toContainText('Minha conta / Fila da planilha');
    await expect(cards(page)).toHaveCount(50);
    const list = page.locator('#sheetQueueList');
    await expect(list).toContainText('No backup');
    await expect(list).toContainText('Na fila');
    await expect(list).toContainText('Erro no backup');
    await expect(list).toContainText('5 tentativas');
    await expect(list).toContainText('Senha da planilha não confere');
    await expect(list).toContainText('próxima tentativa');
    await expect(list.getByRole('button', { name: 'Corrigir' }).first()).toBeVisible();
    await expect(list.locator('[data-sale-action="delete"]').first()).toBeVisible();
    // Reenviar só em venda na fila ou com erro, nunca em venda que já está no backup.
    const synced = list.locator('tr', { hasText: 'No backup' }).first();
    await expect(synced.locator('[data-sale-action="resync"]')).toHaveCount(0);
    const failed = list.locator('tr', { hasText: 'Erro no backup' }).first();
    await expect(failed.locator('[data-sale-action="resync"]')).toHaveCount(1);
  });

  test('não existe aba Vendas do app e Financeiro > Vendas não tem Lançamentos do app', async ({ page }) => {
    await openQueue(page);
    await expect(page.getByRole('tab')).toHaveText(['Vendas', 'Despesas', 'Conferência diária']);
    await expect(page.locator('#sheetQueueTabSales, #salesAppSalesPanel, #salesAppMonth, #salesAppBody')).toHaveCount(0);
    await page.goto('/');
    await page.evaluate(() => document.getElementById('sidebarVendas').click());
    await expect(page.getByRole('tab', { name: 'Resumo' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Lançamentos do app/ })).toHaveCount(0);
    await expect(page.locator('#salesAppSalesTab')).toHaveCount(0);
  });

  test('pagina de 50 em 50 e as vendas antigas continuam na lista', async ({ page }) => {
    await openQueue(page);
    await expect(page.locator('#sheetQueueCount')).toContainText('50+');
    await page.locator('#sheetQueueMore').click();
    await expect(cards(page)).toHaveCount(64);
    await expect(page.locator('#sheetQueueMore')).toBeHidden();
    await expect(page.locator('#sheetQueueList')).toContainText('R. Antiga, 100');
    // A venda importada não tem Corrigir nem Excluir.
    const imported = page.locator('#sheetQueueList tr', { hasText: 'Importada' });
    await expect(imported).toHaveCount(1);
    await expect(imported.locator('[data-sale-action="edit"], [data-sale-action="delete"]')).toHaveCount(0);
  });

  test('filtra por situação, busca e período, e Limpar volta tudo', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueStatus').selectOption('error');
    await page.getByRole('button', { name: 'Filtrar' }).click();
    await expect(cards(page).first()).toContainText('Erro no backup');
    const errors = await cards(page).count();
    expect(errors).toBeGreaterThan(0);
    expect(errors).toBeLessThan(50);
    await expect(page.locator('#sheetQueueList')).not.toContainText('No backup');

    await page.getByRole('button', { name: 'Limpar' }).click();
    await expect(cards(page)).toHaveCount(50);
    await page.locator('#sheetQueueSearch').fill('Antiga, 105');
    await page.getByRole('button', { name: 'Filtrar' }).click();
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page).first()).toContainText('R. Antiga, 105');

    await page.getByRole('button', { name: 'Limpar' }).click();
    await page.locator('#sheetQueueFrom').fill('2025-01-01');
    await page.locator('#sheetQueueTo').fill('2025-01-31');
    await page.getByRole('button', { name: 'Filtrar' }).click();
    await expect(cards(page).first()).toContainText('R. Antiga');
    await expect(page.locator('#sheetQueueList')).not.toContainText('No backup · ');
  });

  test('Reenviar coloca a venda na fila', async ({ page }) => {
    await openQueue(page);
    const failed = page.locator('#sheetQueueList tr', { hasText: 'Erro no backup' }).first();
    const address = (await failed.locator('td.sales-address').innerText()).trim();
    await failed.locator('[data-sale-action="resync"]').click();
    await expect(page.locator('#salesAppStatus')).toContainText('Venda na fila do backup');
    const same = page.locator('#sheetQueueList tr', { hasText: address }).first();
    await expect(same).toContainText('Na fila');
    await expect(same.locator('[data-sale-action="resync"]')).toHaveCount(1);
  });

  test('Corrigir abre o formulário na própria tela e Cancelar fecha', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueList [data-sale-action="edit"]').first().click();
    await expect(page.locator('#salesEditForm')).toBeVisible();
    await expect(page.locator('#salesEditAddress')).not.toHaveValue('');
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.locator('#salesEditForm')).toBeHidden();
  });

  test('Excluir pede confirmação e tira a venda da lista', async ({ page }) => {
    await openQueue(page);
    page.once('dialog', dialog => dialog.dismiss());
    const first = cards(page).first();
    const address = (await first.locator('td.sales-address').innerText()).trim();
    await first.locator('[data-sale-action="delete"]').click();
    await expect(page.locator('#sheetQueueList')).toContainText(address);
    page.once('dialog', dialog => dialog.accept());
    await first.locator('[data-sale-action="delete"]').click();
    await expect(page.locator('#salesAppStatus')).toContainText('Venda excluída');
    await expect(cards(page).first()).not.toContainText(address);
  });

  test('remoções que falharam aparecem no topo e podem ser reenviadas', async ({ page }) => {
    await openQueue(page);
    const removals = page.locator('#sheetQueueRemovals');
    await expect(removals).toBeVisible();
    await expect(removals).toContainText('Venda excluída (gone0000)');
    await expect(removals).toContainText('Planilha ocupada');
    await removals.getByRole('button', { name: 'Reenviar' }).click();
    await expect(page.locator('#sheetQueueStatusText')).toContainText('Remoção reenviada');
    await expect(removals).toBeHidden();
  });

  test('a aba Conferência diária lista as correções e esconde situação e busca', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueTabLog').click();
    await expect(cards(page)).toHaveCount(4);
    await expect(page.locator('#sheetQueueList')).toContainText('Venda ausente na planilha: reenviada');
    await expect(page.locator('#sheetQueueList')).toContainText('Linha sobrando na planilha: removida');
    // Correções das despesas: uma linha por tipo, com a quantidade.
    await expect(page.locator('#sheetQueueList')).toContainText('3 despesas ausentes na planilha: reenviadas');
    await expect(page.locator('#sheetQueueList')).toContainText('1 linha sobrando na aba Despesas: removida');
    await expect(page.locator('#sheetQueueStatus')).toBeHidden();
    await expect(page.locator('#sheetQueueSearch')).toBeHidden();
    await expect(page.locator('#sheetQueueRemovals')).toBeHidden();
  });

  // Chama o mock direto (o servidor de QA aceita qualquer token): põe o envio das despesas em falha ou volta ao normal.
  const mockAction = (page, action) => page.evaluate(async name => {
    const response = await fetch('/api/sales-admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: name }) });
    return response.status;
  }, action);

  test('a aba Despesas lista cada despesa com a situação, o resumo do envio e os filtros', async ({ page }) => {
    await openQueue(page);
    const block = page.locator('#sheetQueueExpenses');
    await expect(block).toBeHidden();
    await page.locator('#sheetQueueTabExpenses').click();
    await expect(block).toBeVisible();
    await expect(block).toContainText('48 despesas na planilha');
    await expect(block.getByRole('button', { name: 'Reenviar' })).toHaveCount(0);
    await expect(cards(page)).toHaveCount(2);
    await expect(cards(page).first()).toContainText('Na planilha');
    await expect(cards(page).first()).toContainText('Conta de luz');
    await expect(cards(page).last()).toContainText('Na fila');
    await expect(page.locator('#sheetQueueStatus option[value="skipped"]')).toBeDisabled();
    await page.locator('#sheetQueueSearch').fill('gasolina');
    await page.locator('#sheetQueueApply').click();
    await expect(cards(page)).toHaveCount(1);
    await page.locator('#sheetQueueTabLog').click();
    await expect(block).toBeHidden();
  });

  test('envio das despesas que falhou: aviso em Despesas com link, Reenviar na Fila e o aviso some', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#sidebarCompras')).toBeAttached();
    expect(await mockAction(page, 'qaFailExpenses')).toBe(200);
    try {
      await page.reload();
      await expect(page.locator('#sidebarCompras')).toBeAttached();
      await page.evaluate(() => document.getElementById('sidebarCompras').click());
      const notice = page.locator('#expenseBackupNotice');
      await expect(notice).toBeVisible();
      await expect(notice).toContainText('As despesas não foram enviadas para a planilha de backup');
      await expect(notice).toContainText('Planilha ocupada');
      await notice.getByRole('button', { name: 'Ver fila da planilha' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Fila da planilha' })).toBeVisible();

      await expect(page.locator('#sheetQueueTabExpenses')).toHaveAttribute('aria-selected', 'true');
      const block = page.locator('#sheetQueueExpenses');
      await expect(block).toContainText('Falhou');
      await expect(block).toContainText('5 tentativas');
      await expect(block).toContainText('Planilha ocupada');
      await block.getByRole('button', { name: 'Reenviar' }).click();
      await expect(page.locator('#sheetQueueStatusText')).toContainText('Despesas reenviadas');
      await expect(block).toContainText('Na fila');
      await expect(block).toContainText('Próximo envio');
      await expect(block.getByRole('button', { name: 'Reenviar' })).toHaveCount(0);

      // De volta em Despesas o aviso já não aparece.
      await page.evaluate(() => document.getElementById('sidebarCompras').click());
      await expect(page.getByRole('heading', { level: 1, name: 'Despesas' })).toBeVisible();
      await expect(page.locator('#expenseBackupNotice')).toBeHidden();
    } finally {
      await mockAction(page, 'qaResetExpenses');
    }
  });

  test('as abas se movem pelo teclado', async ({ page }) => {
    await openQueue(page);
    await page.locator('#sheetQueueTabQueue').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#sheetQueueTabExpenses')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#sheetQueueTabLog')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#sheetQueuePanel')).toHaveAttribute('aria-labelledby', 'sheetQueueTabLog');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#sheetQueueTabQueue')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(page.locator('#sheetQueueTabLog')).toHaveAttribute('aria-selected', 'true');
  });

  test('em 1366 px a tela não ganha rolagem horizontal', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 800 });
    await openQueue(page);
    for (const tab of ['#sheetQueueTabQueue', '#sheetQueueTabExpenses', '#sheetQueueTabLog']) {
      await page.locator(tab).click();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });

  test('a mensagem de uma ação some ao filtrar e o foco volta ao Corrigir ao cancelar', async ({ page }) => {
    await openQueue(page);
    const failed = page.locator('#sheetQueueList tr', { hasText: 'Erro no backup' }).first();
    await failed.locator('[data-sale-action="resync"]').click();
    await expect(page.locator('#salesAppStatus')).toContainText('Venda na fila do backup');
    await page.locator('#sheetQueueSearch').fill('zzzz');
    await page.getByRole('button', { name: 'Filtrar' }).click();
    await expect(page.locator('#sheetQueueStatusText')).toContainText('Nenhuma venda para esse filtro');
    await expect(page.locator('#salesAppStatus')).toBeEmpty();

    await page.getByRole('button', { name: 'Limpar' }).click();
    await expect(cards(page).first()).toBeVisible();
    const edit = page.locator('#sheetQueueList [data-sale-action="edit"]').first();
    const saleId = await edit.getAttribute('data-sale-id');
    await edit.click();
    await expect(page.locator('#salesEditForm')).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.locator(`[data-sale-action="edit"][data-sale-id="${saleId}"]`)).toBeFocused();
  });
});
