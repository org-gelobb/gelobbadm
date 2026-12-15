const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeImportRow, normalizeChunk, dedupeKey } = require('../api/_lib/sales-import');

const BATCH = '11111111-1111-4111-8111-111111111111';
const IDS = { 'gelo-5kg': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'galao-20l': 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
const row = overrides => ({
  date: '2026-03-10', address: '  Rua  das Flores, 10 ', iceQty: 10, iceUnit: 12, iceTotal: 120,
  waterQty: 2, waterUnit: 5, waterTotal: 10, amount: 130, seller: 'JOÃO', notes: 'portão azul',
  payment: 'Á RECEBER', region: '', receipt: '', occurrence: 1, ...overrides
});

test('venda completa vira cabeçalho de sales mais um item por produto, com forma de pagamento', () => {
  const { row: { sale, items }, error } = normalizeImportRow(row(), BATCH, IDS);
  assert.equal(error, undefined);
  assert.equal(sale.sale_date, '2026-03-10');
  assert.equal(sale.address, 'Rua das Flores, 10');
  assert.deepEqual(items, [
    { productId: IDS['gelo-5kg'], qty: 10, unitPrice: 12 },
    { productId: IDS['galao-20l'], qty: 2, unitPrice: 5 }
  ]);
  assert.equal(sale.payment, 'a_receber');
  assert.equal(sale.payment_text, null);
  assert.equal(sale.total_amount, null, 'total bate com quantidade x unitário: não precisa de total_amount');
  assert.equal(sale.seller_name, 'JOÃO');
  assert.equal(sale.source, 'import');
  assert.equal(sale.import_batch_id, BATCH);
});

test('unitário que falta sai do total dividido pela quantidade', () => {
  const { row: { sale, items } } = normalizeImportRow(row({ iceUnit: 0, iceTotal: 120, waterQty: 0, waterUnit: 0, waterTotal: 0, amount: 120 }), BATCH, IDS);
  assert.deepEqual(items, [{ productId: IDS['gelo-5kg'], qty: 10, unitPrice: 12 }], 'só o gelo vira item');
  assert.equal(sale.total_amount, null);
});

test('valor total do arquivo que não bate com a conta vira total_amount', () => {
  const { row: { sale } } = normalizeImportRow(row({ amount: 150 }), BATCH, IDS);
  assert.equal(sale.total_amount, 150);
});

test('venda só com valor total (sem quantidades) é aceita com total_amount', () => {
  const { row: { sale, items } } = normalizeImportRow(row({ iceQty: 0, iceUnit: 0, iceTotal: 0, waterQty: 0, waterUnit: 0, waterTotal: 0, amount: 80 }), BATCH, IDS);
  assert.equal(sale.total_amount, 80);
  assert.deepEqual(items, [], 'sem quantidade não há itens');
});

test('forma de pagamento desconhecida vira outro e guarda o texto original', () => {
  const { row: { sale } } = normalizeImportRow(row({ payment: 'BOLETO - PARIS 6' }), BATCH, IDS);
  assert.equal(sale.payment, 'outro');
  assert.equal(sale.payment_text, 'BOLETO - PARIS 6');
  const pix = normalizeImportRow(row({ payment: 'pix' }), BATCH, IDS).row.sale;
  assert.equal(pix.payment, 'pix');
  assert.equal(pix.payment_text, null);
});

test('responsável vazio ou inválido vira Importado', () => {
  assert.equal(normalizeImportRow(row({ seller: '' }), BATCH, IDS).row.sale.seller_name, 'Importado');
  assert.equal(normalizeImportRow(row({ seller: '=SOMA(A1)' }), BATCH, IDS).row.sale.seller_name, 'Importado');
});

test('linhas inválidas são recusadas com o motivo', () => {
  assert.equal(normalizeImportRow(row({ date: '2026-02-31' }), BATCH, IDS).error, 'data inválida');
  assert.equal(normalizeImportRow(row({ date: '1999-01-01' }), BATCH, IDS).error, 'data fora do período');
  assert.equal(normalizeImportRow(row({ iceQty: -1 }), BATCH, IDS).error, 'valor inválido');
  assert.equal(normalizeImportRow(row({ iceQty: 0, iceUnit: 0, iceTotal: 0, waterQty: 0, waterUnit: 0, waterTotal: 0, amount: 0 }), BATCH, IDS).error, 'sem valor');
  assert.equal(normalizeImportRow(null, BATCH, IDS).error, 'linha inválida');
});

test('endereço e observação respeitam os limites do banco', () => {
  const sale = normalizeImportRow(row({ address: 'x'.repeat(500), notes: 'y'.repeat(500) }), BATCH, IDS).row.sale;
  assert.equal(sale.address.length, 200);
  assert.equal(sale.notes.length, 200);
  assert.equal(normalizeImportRow(row({ address: '   ' }), BATCH, IDS).row.sale.address, 'Endereço não informado');
});

test('duas vendas iguais no mesmo arquivo têm chaves diferentes; o mesmo arquivo de novo gera as mesmas chaves', () => {
  const a1 = normalizeImportRow(row({ occurrence: 1 }), BATCH, IDS).row.sale.dedupe_key;
  const a2 = normalizeImportRow(row({ occurrence: 2 }), BATCH, IDS).row.sale.dedupe_key;
  const again = normalizeImportRow(row({ occurrence: 1 }), BATCH, IDS).row.sale.dedupe_key;
  assert.notEqual(a1, a2);
  assert.equal(a1, again);
  // Endereço com maiúsculas e acento diferentes é a mesma venda.
  const upper = normalizeImportRow(row({ address: 'RUA DAS FLORES, 10' }), BATCH, IDS).row.sale.dedupe_key;
  assert.equal(a1, upper);
  const other = normalizeImportRow(row({ amount: 131, waterTotal: 11 }), BATCH, IDS).row.sale.dedupe_key;
  assert.notEqual(a1, other);
  assert.match(dedupeKey({ sale_date: '2026-01-01', address: 'a', total_amount: null, ice_qty: 1, ice_unit: 1, water_qty: 0, water_unit: 0, payment: 'pix' }, 3), /^[0-9a-f]{40}:3$/);
});

test('pedaço: separa linhas válidas e conta os descartes por motivo', () => {
  const { valid, skipped } = normalizeChunk([row(), row({ date: 'x' }), row({ date: 'y' }), row({ iceQty: -5 })], BATCH, IDS);
  assert.equal(valid.length, 1);
  assert.deepEqual(skipped, { 'data inválida': 2, 'valor inválido': 1 });
});

test('caractere de controle (NUL) é trocado por espaço e não chega ao banco', () => {
  const sale = normalizeImportRow(row({ address: 'Rua\u0000 A\t\n1', notes: 'a\u0000b', payment: 'Pi\u0000x' }), BATCH, IDS).row.sale;
  assert.equal(sale.address, 'Rua A 1');
  assert.equal(sale.notes, 'a b');
  assert.doesNotMatch(JSON.stringify(sale), /\\u0000/);
});

test('formas de pagamento diferentes e desconhecidas não geram a mesma chave', () => {
  const credit = normalizeImportRow(row({ payment: 'Cartão crédito' }), BATCH, IDS).row.sale.dedupe_key;
  const debit = normalizeImportRow(row({ payment: 'Cartão débito' }), BATCH, IDS).row.sale.dedupe_key;
  assert.notEqual(credit, debit);
});

test('endereços que só diferem depois do caractere 200 não geram a mesma chave', () => {
  const base = 'x'.repeat(220);
  const a = normalizeImportRow(row({ address: `${base}A` }), BATCH, IDS).row.sale;
  const b = normalizeImportRow(row({ address: `${base}B` }), BATCH, IDS).row.sale;
  assert.equal(a.address.length, 200);
  assert.notEqual(a.dedupe_key, b.dedupe_key);
});
