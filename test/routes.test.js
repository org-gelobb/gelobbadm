const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { routes, findByPath, findByKey } = require('../router.js');

test('cada rota tem caminho e tela próprios', () => {
  assert.equal(new Set(routes.map(route => route.path)).size, routes.length);
  assert.equal(new Set(routes.map(route => route.key)).size, routes.length);
  assert.equal(findByPath('/financeiro/vendas/').key, 'sales');
  assert.equal(findByKey('invoice:control').path, '/financeiro/notas-fiscais/controle');
  assert.equal(findByPath('/nao-existe'), undefined);
});

test('o rewrite do vercel.json cobre as rotas e o login, sem pegar arquivos nem APIs', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const rewrite = new RegExp(`^${config.rewrites[0].source}$`);
  for (const route of ['/entrar', ...routes.map(item => item.path).filter(item => item !== '/')]) assert.match(route, rewrite);
  for (const other of ['/app.js', '/api/config', '/assets/logo.webp', '/vendor/x', '/_vercel/insights/view', '/vendas-app']) assert.doesNotMatch(other, rewrite);
});
