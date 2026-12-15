'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { profitMonths, costGroup, destinationOf, unitText } = require('../profit.js');

const ICE = { key: 'gelo-5kg', name: 'Gelo 5 kg', unit: 'saco', unitPlural: 'sacos' };
const WATER = { key: 'galao-20l', name: 'Galão de água', unit: 'galão', unitPlural: 'galões' };
const BEER = { key: 'cerveja-lata', name: 'Cerveja lata', unit: 'lata', unitPlural: 'latas', group: 'Bebidas' };

const sale = (monthKey, items) => ({
  monthKey,
  amount: items.reduce((sum, item) => sum + item.total, 0),
  items
});
const line = (product, qty, total) => ({ ...product, qty, total });
const expense = (monthKey, category, amount, extra = {}) => ({ monthKey, category, amount, description: '', ...extra });

// O cálculo de antes desta mudança (por saco), copiado do app.js, como referência da regressão.
// A classificação das despesas também é uma cópia congelada: se alguém mudar costGroup() de propósito, este teste avisa.
function legacyCostGroup(entry) {
  const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const category = normalize(entry.category);
  if (category.startsWith('materia')) return 'raw';
  if (category.startsWith('embalage')) return 'packaging';
  if (category.startsWith('salario')) return 'labor';
  if (/energia|eletric/.test(category)) return 'energy';
  if (/\b(energia|luz|eletrica|enel|eletropaulo)\b/.test(normalize(entry.description))) return 'energy';
  return 'fixed';
}
function legacyProfitMonths(sales, expenses) {
  const months = new Map();
  const month = key => {
    if (!months.has(key)) months.set(key, { key, sales: 0, saleCount: 0, bags: 0, bagSales: 0, unknownQty: 0, expenses: 0, expenseCount: 0, raw: 0, packaging: 0, energy: 0, labor: 0, fixed: 0 });
    return months.get(key);
  };
  const roundMoney = value => Math.round(value * 100) / 100;
  sales.forEach(entry => {
    const item = month(entry.monthKey);
    item.sales += entry.amount;
    item.saleCount += 1;
    if (Number.isFinite(entry.iceQty)) {
      item.bags += entry.iceQty;
      item.bagSales += Number.isFinite(entry.iceAmount) ? entry.iceAmount : entry.amount;
    } else {
      item.unknownQty += 1;
    }
  });
  expenses.forEach(entry => {
    const item = month(entry.monthKey);
    item.expenses += entry.amount;
    item.expenseCount += 1;
    item[legacyCostGroup(entry)] += entry.amount;
  });
  months.forEach(item => {
    ['sales', 'bagSales', 'expenses', 'raw', 'packaging', 'energy', 'labor', 'fixed'].forEach(field => { item[field] = roundMoney(item[field]); });
    item.profit = roundMoney(item.sales - item.expenses);
    item.margin = item.sales > 0 ? item.profit / item.sales : null;
    item.variable = roundMoney(item.raw + item.packaging + item.energy);
    item.fixedTotal = roundMoney(item.labor + item.fixed);
    item.costPerBag = item.bags > 0 ? item.variable / item.bags : null;
    item.pricePerBag = item.bags > 0 ? item.bagSales / item.bags : null;
    item.spread = item.costPerBag === null ? null : item.pricePerBag - item.costPerBag;
    item.breakEven = item.spread === null ? null : item.spread <= 0 ? Infinity : item.fixedTotal <= 0 ? 0 : Math.ceil(item.fixedTotal / item.spread);
  });
  return months;
}

test('só gelo: lucro, margem, custo por saco e equilíbrio iguais aos de antes', () => {
  const iceSales = [
    { monthKey: '2026-12', amount: 70, iceQty: 10, iceAmount: 70 },
    { monthKey: '2026-12', amount: 35, iceQty: 5, iceAmount: 35 },
    { monthKey: '2026-12', amount: 40, iceQty: 5, iceAmount: 40 },
    { monthKey: '2026-12', amount: 25, iceQty: null, iceAmount: null },
    { monthKey: '2026-11', amount: 140, iceQty: 20, iceAmount: 140 }
  ];
  const expenses = [
    expense('2026-12', 'Matéria-prima', 120.5),
    expense('2026-12', 'Embalagem', 30.25),
    expense('2026-12', 'Contas', 80, { description: 'Conta de luz Enel' }),
    expense('2026-12', 'Contas', 50, { description: 'Água e esgoto' }),
    expense('2026-12', 'Salários/pagamentos', 400),
    expense('2026-12', 'Aluguel', 300),
    expense('2026-11', 'Matéria-prima', 60)
  ];
  const old = legacyProfitMonths(iceSales, expenses);
  const next = profitMonths({
    // Venda sem quantidade (iceQty nulo): antes era "quantidade desconhecida", agora é uma venda sem itens.
    sales: iceSales.map(entry => ({ monthKey: entry.monthKey, amount: entry.amount, items: entry.iceQty ? [line(ICE, entry.iceQty, entry.iceAmount)] : [] })),
    expenses
  });
  ['2026-12', '2026-11'].forEach(key => {
    const before = old.get(key);
    const after = next.get(key);
    assert.equal(after.sales, before.sales, `${key} vendas`);
    assert.equal(after.expenses, before.expenses, `${key} despesas`);
    assert.equal(after.profit, before.profit, `${key} lucro`);
    assert.equal(after.margin, before.margin, `${key} margem`);
    assert.equal(after.variable, before.variable, `${key} custo variável`);
    assert.equal(after.fixedTotal, before.fixedTotal, `${key} despesas fixas`);
    assert.equal(after.labor, before.labor, `${key} mão de obra`);
    assert.equal(after.products.length, 1);
    const [product] = after.products;
    assert.equal(product.qty, before.bags, `${key} sacos`);
    assert.ok(Math.abs(product.unitCost - before.costPerBag) < 1e-9, `${key} custo por saco`);
    assert.ok(Math.abs(product.avgPrice - before.pricePerBag) < 1e-9, `${key} preço médio`);
    assert.equal(product.breakEven, before.breakEven, `${key} equilíbrio em sacos`);
  });
  // A conta de luz lançada como "Contas" continua sendo custo variável (energia).
  assert.equal(next.get('2026-12').variable, 230.75);
});

test('categorias e descrições: o padrão de matéria-prima, embalagem e energia é rateado; o resto é geral', () => {
  assert.equal(destinationOf({ category: 'Matéria-prima' }, {}).to, 'shared');
  assert.equal(destinationOf({ category: 'Embalagem' }, {}).to, 'shared');
  assert.equal(destinationOf({ category: 'Energia elétrica' }, {}).to, 'shared');
  assert.equal(destinationOf({ category: 'Contas', description: 'Luz de dezembro' }, {}).to, 'shared');
  assert.equal(destinationOf({ category: 'Aluguel' }, {}).to, 'general');
  assert.equal(destinationOf({ category: 'Salários/pagamentos' }, {}).to, 'general');
});

test('gelo e água: o custo rateado divide pela receita e o lucro total não muda', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 100, 700), line(WATER, 30, 300)])],
    expenses: [expense('2026-12', 'Matéria-prima', 500), expense('2026-12', 'Aluguel', 200)]
  });
  const month = months.get('2026-12');
  assert.equal(month.sales, 1000);
  assert.equal(month.expenses, 700);
  assert.equal(month.profit, 300);
  const ice = month.products.find(product => product.key === 'gelo-5kg');
  const water = month.products.find(product => product.key === 'galao-20l');
  assert.equal(ice.shared, 350);
  assert.equal(water.shared, 150);
  assert.equal(ice.unitCost, 3.5);
  assert.equal(water.unitCost, 5);
  assert.equal(ice.avgPrice, 7);
  assert.equal(water.avgPrice, 10);
  assert.equal(ice.margin, 0.5);
  assert.equal(month.fixedTotal, 200);
  // Equilíbrio dos dois: 200 ÷ (1 − 500/1000) = 400 em reais.
  assert.equal(month.breakEvenSales, 400);
  // Parte fixa do gelo = 200 × 700/1000 = 140; sobra por saco = 3,50 → 40 sacos.
  assert.equal(ice.fixedShare, 140);
  assert.equal(ice.breakEven, 40);
});

test('despesa direta num produto não entra no custo dos outros', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 100, 700), line(BEER, 50, 250)])],
    expenses: [expense('2026-12', 'Compra de mercadoria', 150), expense('2026-12', 'Embalagem', 100)],
    categoryAllocations: { 'Compra de mercadoria': { to: 'product:cerveja-lata' } }
  });
  const month = months.get('2026-12');
  const beer = month.products.find(product => product.key === 'cerveja-lata');
  const ice = month.products.find(product => product.key === 'gelo-5kg');
  assert.equal(beer.direct, 150);
  assert.equal(ice.direct, 0);
  // Embalagem (100) é rateada por receita: gelo 700/950, cerveja 250/950.
  assert.equal(ice.shared, 73.68);
  assert.equal(beer.shared, 26.32);
  assert.equal(month.variable, 250);
  assert.equal(month.profit, 700);
  assert.equal(beer.group, 'Bebidas');
});

test('despesa com destino próprio vence o da categoria', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 10, 70), line(BEER, 10, 50)])],
    expenses: [expense('2026-12', 'Matéria-prima', 60, { allocation: 'product:gelo-5kg' }), expense('2026-12', 'Matéria-prima', 40)]
  });
  const month = months.get('2026-12');
  const ice = month.products.find(product => product.key === 'gelo-5kg');
  const beer = month.products.find(product => product.key === 'cerveja-lata');
  assert.equal(ice.direct, 60);
  assert.equal(ice.shared, 23.33);
  assert.equal(beer.shared, 16.67);
});

test('rateio por percentual manual da categoria', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 10, 70), line(WATER, 10, 100)])],
    expenses: [expense('2026-12', 'Embalagem', 100)],
    categoryAllocations: { Embalagem: { to: 'shared', split: { 'gelo-5kg': 20, 'galao-20l': 80 } } }
  });
  const month = months.get('2026-12');
  assert.equal(month.products.find(product => product.key === 'gelo-5kg').shared, 20);
  assert.equal(month.products.find(product => product.key === 'galao-20l').shared, 80);
});

test('categoria marcada como geral sai do custo variável', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 10, 70)])],
    expenses: [expense('2026-12', 'Energia elétrica', 100)],
    categoryAllocations: { 'Energia elétrica': { to: 'general' } }
  });
  const month = months.get('2026-12');
  assert.equal(month.variable, 0);
  assert.equal(month.fixedTotal, 100);
  assert.equal(month.products[0].cost, 0);
});

test('venda sem produto fica fora do custo por produto, mas entra no total', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 10, 70)]), { monthKey: '2026-12', amount: 200, items: [] }],
    expenses: [expense('2026-12', 'Matéria-prima', 35)]
  });
  const month = months.get('2026-12');
  assert.equal(month.sales, 270);
  assert.equal(month.noDetailCount, 1);
  assert.equal(month.noDetailSales, 200);
  assert.equal(month.products.length, 1);
  assert.equal(month.products[0].unitCost, 3.5);
  assert.equal(month.profit, 235);
});

test('custo rateado sem nenhum produto vendido no mês fica sem dono', () => {
  const months = profitMonths({
    sales: [{ monthKey: '2026-12', amount: 100, items: [] }],
    expenses: [expense('2026-12', 'Matéria-prima', 40)]
  });
  const month = months.get('2026-12');
  assert.equal(month.products.length, 0);
  assert.equal(month.sharedUnallocated, 40);
  assert.equal(month.variable, 40);
  assert.equal(month.breakEvenSales, 0);
});

test('produto que vende abaixo do custo não fecha o equilíbrio', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 10, 20)])],
    expenses: [expense('2026-12', 'Matéria-prima', 50), expense('2026-12', 'Aluguel', 100)]
  });
  const month = months.get('2026-12');
  assert.equal(month.products[0].breakEven, Infinity);
  assert.equal(month.breakEvenSales, Infinity);
});

test('mês só com despesas não quebra e não tem equilíbrio', () => {
  const months = profitMonths({ expenses: [expense('2026-12', 'Aluguel', 300)] });
  const month = months.get('2026-12');
  assert.equal(month.profit, -300);
  assert.equal(month.margin, null);
  assert.equal(month.breakEvenSales, null);
  assert.deepEqual(month.products, []);
});

test('terceiro produto entra sem mudar o código e tem a unidade própria', () => {
  const months = profitMonths({
    sales: [sale('2026-12', [line(ICE, 1, 7), line(WATER, 2, 20), line(BEER, 24, 120)])],
    expenses: []
  });
  const month = months.get('2026-12');
  assert.equal(month.products.length, 3);
  const beer = month.products.find(product => product.key === 'cerveja-lata');
  assert.equal(unitText(24, beer), '24 latas');
  assert.equal(unitText(1, beer), '1 lata');
});

test('produto sem cadastro completo usa os nomes dos produtos iniciais', () => {
  const months = profitMonths({
    sales: [{ monthKey: '2026-12', amount: 70, items: [{ key: 'gelo-5kg', qty: 10, total: 70 }] }]
  });
  const [product] = months.get('2026-12').products;
  assert.equal(product.name, 'Gelo 5 kg');
  assert.equal(product.unitPlural, 'sacos');
});

test('quantidade grande ganha separador de milhar', () => {
  assert.equal(unitText(1540, ICE), '1.540 sacos');
  assert.equal(unitText(1, ICE), '1 saco');
});

test('rateio em centavos: as partes sempre somam o valor inteiro', () => {
  const trio = [line(ICE, 1, 10), line(WATER, 1, 10), line(BEER, 1, 10)];
  [100, 50, 0.01, 0.02, 33.33, 1234.57].forEach(valor => {
    const month = profitMonths({
      sales: [sale('2026-12', trio)],
      expenses: [expense('2026-12', 'Matéria-prima', valor)]
    }).get('2026-12');
    const soma = month.products.reduce((total, product) => total + product.shared, 0);
    assert.equal(Math.round((soma + month.sharedUnallocated) * 100), Math.round(valor * 100), `rateio de ${valor}`);
    assert.equal(month.sharedUnallocated, 0);
  });
});

test('percentual negativo ou inválido no rateio manual é ignorado', () => {
  const month = profitMonths({
    sales: [sale('2026-12', [line(ICE, 1, 70), line(WATER, 1, 30)])],
    expenses: [expense('2026-12', 'Embalagem', 100)],
    categoryAllocations: { Embalagem: { to: 'shared', split: { 'gelo-5kg': -50, 'galao-20l': 100 } } }
  }).get('2026-12');
  assert.equal(month.products.find(product => product.key === 'galao-20l').shared, 100);
  assert.equal(month.products.find(product => product.key === 'gelo-5kg').shared, 0);
});

test('venda com total diferente da soma dos itens deixa a diferença registrada', () => {
  const month = profitMonths({ sales: [{ monthKey: '2026-12', amount: 50, items: [line(ICE, 4, 40)] }] }).get('2026-12');
  assert.equal(month.sales, 50);
  assert.equal(month.itemsGap, 10);
  assert.equal(profitMonths({ sales: [sale('2026-12', [line(ICE, 4, 40)])] }).get('2026-12').itemsGap, 0);
});

test('unitText arredonda antes de escolher singular ou plural', () => {
  assert.equal(unitText(0.999, ICE), '1 saco');
  assert.equal(unitText(1.004, ICE), '1 saco');
  assert.equal(unitText(0, ICE), '0 sacos');
});
