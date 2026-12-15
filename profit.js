// Lucro mensal por produto: dados puros, sem DOM nem datas (o painel entrega o mês de cada lançamento já pronto).
// O painel carrega este arquivo antes do app.js; os testes (test/profit.test.js) usam o mesmo arquivo.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ProfitCalc = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const round = value => Math.round((Number(value) || 0) * 100) / 100;
  const GENERAL = 'general';
  const SHARED = 'shared';
  const PRODUCT_PREFIX = 'product:';

  // Só para vendas sem o cadastro à mão (planilhas anexadas, no formato antigo). O cadastro do banco vale sempre que vier.
  const FALLBACK_PRODUCTS = {
    'gelo-5kg': { name: 'Gelo 5 kg', unit: 'saco', unitPlural: 'sacos', group: '' },
    'galao-20l': { name: 'Galão de água', unit: 'galão', unitPlural: 'galões', group: '' }
  };

  const normalize = value => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  // Grupo do custo, pelo nome da categoria (e pela descrição, para a conta de luz). Vale quando ninguém definiu o destino.
  function costGroup(entry) {
    const category = normalize(entry.category);
    if (category.startsWith('materia')) return 'raw';
    if (category.startsWith('embalage')) return 'packaging';
    if (category.startsWith('salario')) return 'labor';
    if (/energia|eletric/.test(category)) return 'energy';
    if (/\b(energia|luz|eletrica|enel|eletropaulo)\b/.test(normalize(entry.description))) return 'energy';
    return 'fixed';
  }

  const isDestination = value => value === GENERAL || value === SHARED
    || (typeof value === 'string' && value.startsWith(PRODUCT_PREFIX) && value.length > PRODUCT_PREFIX.length);

  function categoryRule(categoryAllocations, category) {
    if (!categoryAllocations || typeof categoryAllocations !== 'object') return null;
    const wanted = normalize(category);
    for (const name of Object.keys(categoryAllocations)) {
      const rule = categoryAllocations[name];
      if (normalize(name) === wanted && rule && isDestination(rule.to)) return rule;
    }
    return null;
  }

  // Destino de uma despesa: o dela, o da categoria, ou o padrão pelo nome (matéria-prima, embalagem e energia são rateadas).
  function destinationOf(entry, categoryAllocations) {
    if (isDestination(entry.allocation)) return { to: entry.allocation, split: (categoryRule(categoryAllocations, entry.category) || {}).split };
    const rule = categoryRule(categoryAllocations, entry.category);
    if (rule) return { to: rule.to, split: rule.split };
    const group = costGroup(entry);
    return { to: group === 'raw' || group === 'packaging' || group === 'energy' ? SHARED : GENERAL, split: undefined };
  }

  // Divide um valor em centavos exatos pelos pesos (maior resto): a soma das partes é sempre o valor inteiro.
  // Peso zero, negativo ou inválido não recebe nada. Sem nenhum peso válido, devolve null.
  function splitCents(amount, weights) {
    const clean = weights.map(weight => (Number.isFinite(weight) && weight > 0 ? weight : 0));
    const total = clean.reduce((sum, weight) => sum + weight, 0);
    if (!(total > 0)) return null;
    const cents = Math.round(amount * 100);
    const sign = cents < 0 ? -1 : 1;
    const whole = Math.abs(cents);
    const exact = clean.map(weight => (whole * weight) / total);
    const parts = exact.map(Math.floor);
    let left = whole - parts.reduce((sum, part) => sum + part, 0);
    exact.map((value, index) => [value - parts[index], index]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
      .forEach(([, index]) => { if (left > 0 && clean[index] > 0) { parts[index] += 1; left -= 1; } });
    return parts.map(part => (sign * part) / 100);
  }

  function emptyMonth(key) {
    return {
      key, sales: 0, saleCount: 0, expenses: 0, expenseCount: 0, profit: 0, margin: null,
      noDetailCount: 0, noDetailSales: 0, itemsGap: 0,
      products: [], costLines: [],
      direct: 0, shared: 0, sharedUnallocated: 0, variable: 0,
      labor: 0, fixed: 0, fixedTotal: 0,
      variableRatio: null, breakEvenSales: null
    };
  }

  function productInfo(item) {
    const fallback = FALLBACK_PRODUCTS[item.key] || {};
    return {
      key: item.key,
      name: item.name || fallback.name || item.key,
      unit: item.unit || fallback.unit || 'un.',
      unitPlural: item.unitPlural || item.unit || fallback.unitPlural || fallback.unit || 'un.',
      group: item.group || fallback.group || ''
    };
  }

  // sales: [{ monthKey, amount, items: [{ key, qty, total, name?, unit?, unitPlural?, group? }] }]
  // expenses: [{ monthKey, amount, category, description?, allocation? }]
  // categoryAllocations: { [categoria]: { to: 'general' | 'shared' | 'product:<chave>', split?: { [chave]: percentual } } }
  // Devolve Map 'AAAA-MM' → mês. Lucro, margem, vendas e despesas totais não dependem dos destinos.
  function profitMonths({ sales = [], expenses = [], categoryAllocations = {} } = {}) {
    const months = new Map();
    const month = key => {
      if (!months.has(key)) months.set(key, Object.assign(emptyMonth(key), { _products: new Map(), _lines: new Map(), _expenses: [] }));
      return months.get(key);
    };

    sales.forEach(sale => {
      if (!sale.monthKey) return;
      const item = month(sale.monthKey);
      const amount = Number(sale.amount) || 0;
      item.sales += amount;
      item.saleCount += 1;
      const lines = (sale.items || []).filter(line => line && line.key && Number(line.qty) > 0);
      if (!lines.length) {
        item.noDetailCount += 1;
        item.noDetailSales += amount;
        return;
      }
      // Venda importada pode ter total diferente da soma dos itens: a diferença vira aviso, não some em silêncio.
      const itemsTotal = lines.reduce((sum, line) => sum + (Number(line.total) || 0), 0);
      if (Math.abs(amount - itemsTotal) >= 0.005) item.itemsGap += amount - itemsTotal;
      lines.forEach(line => {
        const product = item._products.get(line.key) || Object.assign(productInfo(line), { qty: 0, revenue: 0, direct: 0, shared: 0 });
        product.qty += Number(line.qty);
        product.revenue += Number(line.total) || 0;
        item._products.set(line.key, product);
      });
    });

    expenses.forEach(entry => {
      if (!entry.monthKey) return;
      const item = month(entry.monthKey);
      const amount = Number(entry.amount) || 0;
      item.expenses += amount;
      item.expenseCount += 1;
      item._expenses.push({ entry, amount, destination: destinationOf(entry, categoryAllocations) });
    });

    months.forEach(item => {
      item.sales = round(item.sales);
      item.noDetailSales = round(item.noDetailSales);
      item.itemsGap = round(item.itemsGap);
      item.expenses = round(item.expenses);
      item.profit = round(item.sales - item.expenses);
      item.margin = item.sales > 0 ? item.profit / item.sales : null;

      const products = [...item._products.values()];
      products.forEach(product => { product.revenue = round(product.revenue); });
      const revenueTotal = products.reduce((sum, product) => sum + Math.max(0, product.revenue), 0);

      item._expenses.forEach(({ entry, amount, destination }) => {
        const label = String(entry.category || 'Sem categoria');
        const lineKey = `${destination.to}|${normalize(label)}`;
        const line = item._lines.get(lineKey) || { category: label, to: destination.to, amount: 0 };
        line.amount += amount;
        item._lines.set(lineKey, line);

        if (destination.to === GENERAL) {
          if (costGroup(entry) === 'labor') item.labor += amount; else item.fixed += amount;
          return;
        }
        if (destination.to.startsWith(PRODUCT_PREFIX)) {
          const key = destination.to.slice(PRODUCT_PREFIX.length);
          const product = products.find(candidate => candidate.key === key);
          if (product) product.direct += amount;
          else item.sharedUnallocated += amount;
          item.direct += amount;
          return;
        }
        // Rateado: percentual manual da categoria (soma > 0) ou a fatia da receita de cada produto no mês.
        item.shared += amount;
        const split = destination.split && typeof destination.split === 'object' && !Array.isArray(destination.split) ? destination.split : null;
        const manualWeights = split ? products.map(product => Number(Object.prototype.hasOwnProperty.call(split, product.key) ? split[product.key] : 0)) : [];
        const parts = splitCents(amount, manualWeights) || splitCents(amount, products.map(product => product.revenue));
        if (parts) products.forEach((product, index) => { product.shared += parts[index]; });
        else item.sharedUnallocated += amount;
      });

      item.fixed = round(item.fixed);
      item.labor = round(item.labor);
      item.fixedTotal = round(item.labor + item.fixed);
      item.direct = round(item.direct);
      item.shared = round(item.shared);
      item.sharedUnallocated = round(item.sharedUnallocated);
      item.variable = round(item.direct + item.shared);

      products.forEach(product => {
        product.direct = round(product.direct);
        product.shared = round(product.shared);
        product.cost = round(product.direct + product.shared);
        product.profit = round(product.revenue - product.cost);
        product.avgPrice = product.qty > 0 ? product.revenue / product.qty : null;
        product.unitCost = product.qty > 0 ? product.cost / product.qty : null;
        product.spread = product.avgPrice === null ? null : product.avgPrice - product.unitCost;
        product.margin = product.revenue > 0 ? product.profit / product.revenue : null;
        // Parte das despesas fixas que cabe ao produto, pela fatia da receita; com um produto só, é tudo.
        product.fixedShare = revenueTotal > 0 && product.revenue > 0 ? round(item.fixedTotal * (product.revenue / revenueTotal)) : 0;
        product.breakEven = product.spread === null ? null
          : product.spread <= 0 ? Infinity
            : product.fixedShare <= 0 ? 0 : Math.ceil(product.fixedShare / product.spread);
      });
      item.products = products.sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name, 'pt-BR'));
      item.costLines = [...item._lines.values()]
        .map(line => ({ ...line, amount: round(line.amount) }))
        .sort((a, b) => b.amount - a.amount);

      // Equilíbrio da empresa em reais: despesas fixas ÷ (1 − custo variável ÷ vendas).
      item.variableRatio = item.sales > 0 ? item.variable / item.sales : null;
      item.breakEvenSales = item.variableRatio === null ? null
        : item.variableRatio >= 1 ? Infinity
          : item.fixedTotal <= 0 ? 0 : round(item.fixedTotal / (1 - item.variableRatio));

      delete item._products;
      delete item._lines;
      delete item._expenses;
    });
    return months;
  }

  // Quantidade com a unidade certa do produto (1 saco, 2 sacos).
  function unitText(count, product) {
    const rounded = Math.round(count * 100) / 100;
    return `${rounded.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} ${rounded === 1 ? product.unit : product.unitPlural}`;
  }

  return { profitMonths, emptyMonth, costGroup, destinationOf, isDestination, unitText, GENERAL, SHARED, PRODUCT_PREFIX, FALLBACK_PRODUCTS };
}));
