const test = require('node:test');
const assert = require('node:assert/strict');
const { parseProduct, slugify } = require('../api/sales-admin');

const base = { name: 'Cerveja lata', unit: 'unidade', unitPlural: 'unidades' };

test('produto novo: campos obrigatórios, preço sugerido opcional e ordem padrão no fim', () => {
  const { values } = parseProduct({ ...base, defaultPrice: '5.50', group: ' Cervejas ', featured: true }, false);
  assert.deepEqual(values, { name: 'Cerveja lata', unit: 'unidade', unit_plural: 'unidades', default_price: 5.5, product_group: 'Cervejas', featured: true, sort_order: 100 });
  assert.equal(parseProduct(base, false).values.default_price, null);
  assert.equal(parseProduct({ ...base, defaultPrice: '' }, false).values.default_price, null);
});

test('produto novo: nome, unidade e unidade no plural são exigidos', () => {
  assert.throws(() => parseProduct({ ...base, name: '  ' }, false), /nome do produto/);
  assert.throws(() => parseProduct({ ...base, unit: '' }, false), /unidade/);
  assert.throws(() => parseProduct({ ...base, unitPlural: undefined }, false), /plural/);
  assert.throws(() => parseProduct({ ...base, name: 'x'.repeat(81) }, false), /até 80/);
});

test('texto que o Google Sheets leria como fórmula é recusado (nome vai para a planilha)', () => {
  assert.throws(() => parseProduct({ ...base, name: '=SOMA(A1)' }, false), /começar com/);
  assert.throws(() => parseProduct({ ...base, group: '+x' }, false), /começar com/);
});

test('preço, ordem e flags inválidos', () => {
  assert.throws(() => parseProduct({ ...base, defaultPrice: -1 }, false), /preço sugerido/);
  assert.throws(() => parseProduct({ ...base, defaultPrice: 'abc' }, false), /preço sugerido/);
  assert.throws(() => parseProduct({ ...base, sortOrder: 1.5 }, false), /ordem/);
  assert.throws(() => parseProduct({ ...base, featured: 'sim' }, false), /Destaque/);
  assert.throws(() => parseProduct({ ...base, active: 1 }, false), /Situação/);
});

test('alteração parcial só leva os campos enviados', () => {
  assert.deepEqual(parseProduct({ active: false }, true).values, { active: false });
  assert.deepEqual(parseProduct({ defaultPrice: null, group: '' }, true).values, { default_price: null, product_group: null });
  assert.deepEqual(parseProduct({}, true).values, {});
});

test('chave a partir do nome: sem acento, minúscula, com hífens', () => {
  assert.equal(slugify('Cerveja lata'), 'cerveja-lata');
  assert.equal(slugify('Água Mineral 500 ml!'), 'agua-mineral-500-ml');
  assert.equal(slugify('###'), 'produto');
  assert.ok(slugify('x'.repeat(100)).length <= 36);
  assert.match(slugify('Refrigerante 2L'), /^[a-z0-9][a-z0-9-]{0,39}$/);
});
