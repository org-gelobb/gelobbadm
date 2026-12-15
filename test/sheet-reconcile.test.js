const test = require('node:test');
const assert = require('node:assert/strict');
const { diffSheet, reconcile } = require('../api/_lib/sheet-reconcile');

const db = (id, extra = {}) => ({ id, address: `Rua ${id}`, seller_name: 'Ana', items: [{ qty: 2, product: { name: 'Gelo 5 kg' } }], ...extra });
const onSheet = (id, extra = {}) => ({ id, address: `RUA ${id}`, seller: 'ANA', items: [{ product: 'GELO 5 KG', qty: 2 }], ...extra });

test('ausente, diferente e sobrando', () => {
  const result = diffSheet(
    [db('a'), db('b'), db('c')],
    [onSheet('a'), onSheet('b', { items: [{ product: 'Gelo 5 kg', qty: 3 }] }), onSheet('z')]
  );
  assert.deepEqual(result.missing, ['c']);
  assert.deepEqual(result.divergent, ['b']);
  assert.deepEqual(result.orphans.map(row => row.id), ['z']);
});

test('maiúsculas, acento e espaços não contam como diferença', () => {
  const result = diffSheet([db('a', { address: ' Av. São João ', seller_name: 'joão' })], [onSheet('a', { address: 'AV. SÃO JOÃO', seller: 'JOÃO' })]);
  assert.deepEqual(result, { missing: [], divergent: [], orphans: [], duplicated: [] });
});

test('item repetido na planilha vira linha duplicada', () => {
  const result = diffSheet([db('a')], [onSheet('a', { duplicate: true })]);
  assert.equal(result.duplicated.length, 1);
});

// Banco de mentira só com o que a reconciliação usa.
function fakeClient({ sales, pending = [] }) {
  const inserted = { sheet_outbox: [], sheet_sync_log: [] };
  const query = table => {
    const api = {
      select: () => api, neq: () => api, order: () => api, in: () => api,
      range: async from => ({ data: table === 'sales' ? sales.slice(from, from + 1000) : pending.slice(from, from + 1000).map(sale_id => ({ sale_id })), error: null }),
      insert: async rows => { inserted[table].push(...rows); return { error: null }; }
    };
    return api;
  };
  return { inserted, from: query };
}

test('reconcile: reenvia o que falta, remove o que sobra e registra tudo', async () => {
  const client = fakeClient({ sales: [db('a'), db('b'), db('c')], pending: ['c'] });
  const sheet = { async call(action) {
    assert.equal(action, 'listIds');
    return { ok: true, legacyRows: 12, rows: [onSheet('a', { items: [{ product: 'Gelo 5 kg', qty: 9 }] }), onSheet('z')] };
  } };
  const report = await reconcile({ client, sheet });
  // b ausente (reenvia); a diferente (reenvia); c ausente mas já está na fila (não duplica); z sobra (remove).
  assert.equal(report.resent, 2);
  assert.equal(report.removed, 1);
  assert.equal(report.legacyRows, 12);
  const queued = client.inserted.sheet_outbox;
  assert.deepEqual(queued.filter(row => row.op === 'upsert').map(row => row.sale_id).sort(), ['a', 'b']);
  assert.deepEqual(queued.find(row => row.op === 'delete').payload, { id: 'z' });
  assert.deepEqual(client.inserted.sheet_sync_log.map(row => row.kind).sort(), ['ausente', 'diferente', 'sobrando']);
});

test('reconcile: planilha quase toda desconhecida não é apagada (provável planilha errada)', async () => {
  const client = fakeClient({ sales: [db('a')] });
  const rows = Array.from({ length: 30 }, (_, index) => onSheet(`x${index}`));
  const report = await reconcile({ client, sheet: { call: async () => ({ ok: true, rows }) } });
  assert.equal(report.aborted, true);
  assert.equal(report.removed, 0);
  assert.equal(client.inserted.sheet_outbox.some(row => row.op === 'delete'), false);
});

test('reconcile: Apps Script antigo sem listIds não é erro', async () => {
  const report = await reconcile({ client: fakeClient({ sales: [] }), sheet: { call: async () => { throw new Error('Ação desconhecida.'); } } });
  assert.equal(report.reconcile, 'skipped');
});

test('reconcile: item repetido na planilha só reenvia a venda (o Apps Script mantém uma linha); nunca apaga', async () => {
  const client = fakeClient({ sales: [db('a')] });
  const sheet = { call: async () => ({ ok: true, rows: [onSheet('a', { duplicate: true })] }) };
  const report = await reconcile({ client, sheet });
  assert.equal(report.removed, 0);
  assert.equal(report.resent, 1);
  assert.equal(client.inserted.sheet_outbox.some(row => row.op === 'delete'), false);
  assert.deepEqual(client.inserted.sheet_sync_log.map(row => row.kind), ['duplicada']);
});

test('venda com vários produtos: compara o conjunto (produto, quantidade)', () => {
  const sale = db('a', { items: [{ qty: 1, product: { name: 'Gelo 5 kg' } }, { qty: 2, product: { name: 'Galão de água' } }] });
  const same = onSheet('a', { items: [{ product: 'Galão de água', qty: 2 }, { product: 'Gelo 5 kg', qty: 1 }] });
  assert.deepEqual(diffSheet([sale], [same]).divergent, []);
  const missingItem = onSheet('a', { items: [{ product: 'Gelo 5 kg', qty: 1 }] });
  assert.deepEqual(diffSheet([sale], [missingItem]).divergent, ['a']);
});

test('produto renomeado ou item trocado conta como diferença (a planilha é corrigida)', () => {
  const renamed = onSheet('a', { items: [{ product: 'Gelo em saco', qty: 2 }] });
  assert.deepEqual(diffSheet([db('a')], [renamed]).divergent, ['a']);
});

test('venda importada sem itens: a planilha tem a linha "Sem detalhe"', () => {
  const sale = db('a', { items: [] });
  const row = onSheet('a', { items: [{ product: 'Sem detalhe', qty: '' }] });
  assert.deepEqual(diffSheet([sale], [row]).divergent, []);
});
