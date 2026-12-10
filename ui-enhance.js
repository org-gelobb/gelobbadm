// Melhorias de uso que não mexem nas regras do painel:
// 1) rótulos nas células das tabelas, para o CSS montar cartões no celular;
// 2) fecha o menu lateral e leva a tela ao topo quando a pessoa troca de área.
(() => {
  const labelCells = table => {
    const headers = Array.from(table.querySelectorAll('thead th')).map(cell => cell.textContent.trim());
    table.classList.add('stack');
    table.querySelectorAll('tbody tr').forEach(row => {
      Array.from(row.cells).forEach((cell, index) => {
        if (cell.classList.contains('empty-row')) return;
        const label = headers[index];
        if (label && cell.dataset.label !== label) cell.dataset.label = label;
      });
    });
  };

  const watched = new WeakSet();
  const watch = table => {
    if (watched.has(table)) return;
    watched.add(table);
    labelCells(table);
    new MutationObserver(() => labelCells(table)).observe(table, { childList: true, subtree: true, characterData: true });
  };

  // Só as tabelas largas de dados; a folha de ponto continua em tabela com rolagem.
  const selector = '.table-scroll table, .payroll-table';
  document.querySelectorAll(selector).forEach(watch);
  new MutationObserver(() => document.querySelectorAll(selector).forEach(watch))
    .observe(document.body, { childList: true, subtree: true });

  // O logo do menu lateral leva à página inicial sem recarregar.
  const brand = document.querySelector('.sidebar-brand');
  if (brand) brand.addEventListener('click', event => { event.preventDefault(); document.getElementById('sidebarHome').click(); });

  // Ao trocar de área, volta ao topo (a página não recarrega, então a rolagem ficaria onde estava).
  const content = document.querySelector('.workspace-content');
  if (content) {
    let current = '';
    const key = () => Array.from(content.children).filter(node => !node.hidden).map(node => node.id).join('|');
    new MutationObserver(() => {
      const next = key();
      if (next !== current) {
        if (current) window.scrollTo({ top: 0, behavior: 'auto' });
        current = next;
      }
    }).observe(content, { attributes: true, attributeFilter: ['hidden'], subtree: true });
  }
})();
