const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSaleInput, saleTotal, publicSale, sheetRows, summarizeDay, publicProduct, MAX_SALE_ITEMS } = require('../api/_lib/sales');

const ID = {
  gelo: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  agua: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  cerveja: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  velho: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
};
const product = (id, name, extra = {}) => ({ id, key: name.toLowerCase().replace(/\W+/g, '-'), name, unit: 'un', unit_plural: 'uns', active: true, sort_order: 10, ...extra });
const products = new Map([
  [ID.gelo, product(ID.gelo, 'Gelo 5 kg', { sort_order: 10 })],
  [ID.agua, product(ID.agua, 'Galão de água', { sort_order: 20 })],
  [ID.cerveja, product(ID.cerveja, 'Cerveja lata', { sort_order: 100 })],
  [ID.velho, product(ID.velho, 'Produto antigo', { active: false })]
]);
const body = (items, extra = {}) => ({ address: 'Rua A, 1', payment: 'pix', saleDate: '2026-03-10', notes: '', items, ...extra });

test('venda com 1 gelo e 1 água: dois itens, total somado', () => {
  const { sale, items, error } = parseSaleInput(body([{ productId: ID.gelo, qty: 1, unitPrice: 8 }, { productId: ID.agua, qty: 1, unitPrice: '15,00' }]), products);
  assert.equal(error, undefined);
  assert.deepEqual(items, [{ productId: ID.gelo, qty: 1, unitPrice: 8 }, { productId: ID.agua, qty: 1, unitPrice: 15 }]);
  assert.deepEqual(Object.keys(sale).sort(), ['address', 'notes', 'payment', 'sale_date']);
});

test('um terceiro produto entra na venda sem nenhuma mudança de código', () => {
  const { items, error } = parseSaleInput(body([{ productId: ID.gelo, qty: 2, unitPrice: 7 }, { productId: ID.cerveja, qty: 12, unitPrice: 4.5 }]), products);
  assert.equal(error, undefined);
  assert.equal(items.length, 2);
  const row = { items: items.map(item => ({ product_id: item.productId, qty: item.qty, unit_price: item.unitPrice, product: products.get(item.productId) })), total_amount: null };
  assert.equal(saleTotal(row), 68);
});

test('venda sem itens ou com item inválido é recusada com mensagem', () => {
  assert.match(parseSaleInput(body([]), products).error, /ao menos um produto/);
  assert.match(parseSaleInput(body(undefined), products).error, /ao menos um produto/);
  assert.match(parseSaleInput(body([{ productId: 'x', qty: 1, unitPrice: 1 }]), products).error, /Produto não encontrado/);
  assert.match(parseSaleInput(body([{ productId: ID.gelo, qty: 0, unitPrice: 8 }]), products).error, /quantidade de Gelo 5 kg/);
  assert.match(parseSaleInput(body([{ productId: ID.gelo, qty: 1.5, unitPrice: 8 }]), products).error, /quantidade/);
  assert.match(parseSaleInput(body([{ productId: ID.gelo, qty: 1, unitPrice: 0 }]), products).error, /valor unitário de Gelo 5 kg/);
  assert.match(parseSaleInput(body([{ productId: ID.gelo, qty: 100001, unitPrice: 8 }]), products).error, /quantidade/);
  assert.match(parseSaleInput(body([{ productId: ID.gelo, qty: 1, unitPrice: 8 }, { productId: ID.gelo, qty: 1, unitPrice: 8 }]), products).error, /duas vezes/);
});

test('limite de itens por venda', () => {
  const many = Array.from({ length: MAX_SALE_ITEMS + 1 }, (_, index) => ({ productId: ID.gelo, qty: index + 1, unitPrice: 1 }));
  assert.match(parseSaleInput(body(many), products).error, /até 30 produtos/);
});

test('produto desativado só vale em venda que já o tinha', () => {
  const line = [{ productId: ID.velho, qty: 1, unitPrice: 5 }];
  assert.match(parseSaleInput(body(line), products).error, /desativado/);
  assert.equal(parseSaleInput(body(line), products, { keepIds: [ID.velho] }).error, undefined);
});

test('campos da venda continuam validados', () => {
  const item = [{ productId: ID.gelo, qty: 1, unitPrice: 8 }];
  assert.match(parseSaleInput(body(item, { address: '' }), products).error, /endereço/);
  assert.match(parseSaleInput(body(item, { address: '=CMD()' }), products).error, /começar com/);
  assert.match(parseSaleInput(body(item, { payment: 'fiado' }), products).error, /pagamento/);
  assert.match(parseSaleInput(body(item, { saleDate: '2026-02-31' }), products).error, /data válida/);
});

test('total: valor do arquivo (total_amount) vale mais que os itens; sem nada, zero', () => {
  assert.equal(saleTotal({ items: [{ qty: 2, unit_price: 10 }], total_amount: '25.00' }), 25);
  assert.equal(saleTotal({ items: [{ qty: 3, unit_price: 3.33 }], total_amount: null }), 9.99);
  assert.equal(saleTotal({ items: [], total_amount: null }), 0);
  assert.equal(saleTotal({ total_amount: 80 }), 80);
});

test('fechamento do dia soma pelo total da venda, com itens', () => {
  const sale = (payment, items, total_amount = null) => ({ payment, items, total_amount });
  const day = summarizeDay([
    sale('dinheiro', [{ qty: 2, unit_price: 10 }, { qty: 1, unit_price: 15 }]),
    sale('pix', [{ qty: 1, unit_price: 8 }]),
    sale('dinheiro', [], 55)
  ]);
  assert.equal(day.total, 98);
  assert.equal(day.cash, 90);
  assert.equal(day.count, 3);
});

test('publicSale lista os itens na ordem do cadastro, com total por item', () => {
  const row = {
    id: 's1', sale_date: '2026-03-10', employee_id: null, seller_name: 'Ana', address: 'Rua A', payment: 'pix', notes: '', total_amount: null,
    sheet_status: 'synced', sheet_error: null, created_at: '2026-03-10T15:00:00Z',
    items: [
      { product_id: ID.cerveja, qty: 6, unit_price: 5, product: products.get(ID.cerveja) },
      { product_id: ID.gelo, qty: 2, unit_price: 10, product: products.get(ID.gelo) }
    ]
  };
  const sale = publicSale(row);
  assert.deepEqual(sale.items.map(item => [item.name, item.qty, item.total]), [['Gelo 5 kg', 2, 20], ['Cerveja lata', 6, 30]]);
  assert.equal(sale.total, 50);
  assert.equal('sheetTab' in sale, false);
});

test('linhas da planilha: terceiro produto aparece pelo nome, uma linha por item', () => {
  const rows = sheetRows({
    address: 'Rua A', seller_name: 'Ana', payment: 'cartao', payment_text: null, notes: '', total_amount: null,
    items: [
      { product_id: ID.cerveja, qty: 6, unit_price: 5, product: products.get(ID.cerveja) },
      { product_id: ID.gelo, qty: 1, unit_price: 8, product: products.get(ID.gelo) }
    ]
  });
  assert.deepEqual(rows, [
    ['Rua A', 'Gelo 5 kg', 1, 8, 8, 'CARTÃO', 'Ana', ''],
    ['Rua A', 'Cerveja lata', 6, 5, 30, 'CARTÃO', 'Ana', '']
  ]);
});

test('produto público usa nomes em português e preço sugerido numérico', () => {
  const result = publicProduct({ id: 'x', key: 'k', name: 'N', unit: 'saco', unit_plural: 'sacos', default_price: '7.00', featured: true, product_group: 'G', sort_order: 10, active: true, is_system: false });
  assert.deepEqual(result, { id: 'x', key: 'k', name: 'N', unit: 'saco', unitPlural: 'sacos', defaultPrice: 7, featured: true, group: 'G', sortOrder: 10, active: true, isSystem: false });
  assert.equal(publicProduct({ id: 'y', key: 'k', name: 'N', unit: 'u', unit_plural: 'us', default_price: null }).defaultPrice, null);
});
