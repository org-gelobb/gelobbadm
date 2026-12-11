// Modo de teste visual: dados fictícios no lugar do Supabase e das APIs. Só roda com QA_MOCK=1.
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ amr: [{ method: 'oauth' }], app_metadata: { providers: ['google'] }, sub: 'u-admin' })}.x`;
const pick = (list, i) => list[i % list.length];
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

const categories = ['Matéria-prima', 'Energia elétrica', 'Combustível', 'Manutenção', 'Embalagens', 'Salários', 'Aluguel', 'Impostos'];
const expenses = [];
for (let i = 0; i < 160; i++) {
  const m = (i % 12) + 1, d = (i * 7) % 27 + 1;
  expenses.push({
    date: iso(2026, m, d), description: `${pick(['Compra de', 'Pagamento de', 'Serviço de', 'Reposição de'], i)} ${pick(['sacos 5 kg', 'conta de luz', 'diesel caminhão', 'peças do freezer', 'lacres', 'ajudantes', 'galpão', 'DAS'], i * 3)}`,
    category: pick(categories, i), payment: pick(['PIX', 'Boleto', 'Cartão', 'Dinheiro'], i), amount: Math.round((80 + ((i * 937) % 4200)) * 100) / 100,
    receipt: i % 3 ? 'https://example.invalid/comprovante.pdf' : '', notes: ''
  });
}
const addresses = ['R. Conselheiro Nébias, 219', 'Av. Rio Branco, 120', 'R. Santa Ifigênia, 88', 'Al. Barão de Limeira, 410', 'R. Vitória, 32', 'Av. Ipiranga, 900'];
const rows = [];
// 6ª coluna: sacos de gelo (5 kg, R$ 10 cada), como o Apps Script atual devolve.
for (let i = 0; i < 140; i++) { const bags = 3 + (i * 13) % 22; rows.push([iso(2026, (i % 12) + 1, (i * 5) % 27 + 1), pick(addresses, i * 7), bags * 10, i % 4 ? 0 : 15, pick(['pix', 'dinheiro', 'cartao', 'a_receber'], i), bags]); }
const sources = [{ id: 'planilha-2025', name: 'Vendas 2025.xlsx', addedAt: '2026-01-05', rows: rows.slice(0, 60).map(r => [r[0].replace('2026', '2025'), r[1], r[2] + r[3], 'PIX', 'Centro de São Paulo (aproximado)', '']) }];
const person = (name, role, birth) => ({ name, document: '000.000.000-00', role, department: 'Operação', email: 'nome@example.invalid', phone: '(11) 90000-0000', birthDate: birth });
const wk = (i, status, nature, party, amount, comp) => ({ id: `c${i}`, status, natureLabel: nature, startDate: '2026-01-01', endDate: status === 'ended' ? '2026-06-30' : '', amount, compensationType: comp, paymentSchedule: 'monthly', workload: '44 horas semanais', paymentFrequencyLabel: '', notes: i === 1 ? 'Motorista da rota centro.' : '', party, files: [] });
const people = {
  contracts: [wk(1, 'active', 'CLT', person('Marcos Almeida', 'Motorista entregador', '1990-12-12'), 2400, 'monthly'), wk(2, 'active', 'Diarista', person('Juliana Prado Nogueira', 'Auxiliar de produção', '1995-12-30'), 120, 'daily'), wk(3, 'suspended', 'CLT', person('Rafael Souza', 'Ajudante', '1988-03-02'), 1900, 'monthly'), wk(4, 'ended', 'PJ', person('Bianca Lopes', 'Atendimento', '1999-07-21'), 2100, 'monthly')],
  timesheets: [['2026-12:c1', { attendance: { '2026-12-01': 'present', '2026-12-02': 'present', '2026-12-03': 'absent' }, attachment: null }]]
};
const suppliers = { contracts: [1, 2].map(i => ({ id: `s${i}`, status: 'active', natureLabel: 'Fornecimento', startDate: '2026-02-01', endDate: '', amount: 4800 * i, compensationType: 'monthly', paymentSchedule: 'monthly', workload: '', paymentFrequencyLabel: 'Mensal', notes: '', party: { name: i === 1 ? 'Água Pura Distribuidora Ltda' : 'Embalagens Paulista S.A.', document: '00.000.000/0001-00', contact: 'Carla', phone: '(11) 3000-0000', email: 'contato@example.invalid', service: i === 1 ? 'Água filtrada' : 'Sacos plásticos' }, files: [] })) };
const states = { finance: { datasets: { expenses, sales: [] }, salesSources: sources }, people, suppliers };
const today = new Date();
const day = off => { const d = new Date(today.getTime() + off * 864e5); return iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
// paid = [dias desde o pagamento, valor pago] (ou true para pago hoje pelo valor da conta).
const bill = (id, title, amount, off, paid) => {
  const [paidOff, paidAmount] = paid === true ? [0, amount] : paid || [];
  return { id: `b${id}`, title, amount, due_date: day(off), paid_at: paid ? new Date(today.getTime() - paidOff * 864e5).toISOString() : null, paid_on: paid ? day(-paidOff) : null, paid_amount: paid ? paidAmount : null };
};
const bills = [
  bill(1, 'Conta de energia', 1840.5, -2), bill(2, 'Aluguel do galpão', 5200, 0), bill(3, 'Internet', 189.9, 4), bill(4, 'Seguro do caminhão', 960, 12),
  bill(5, 'IPTU', 740, -10, [8, 752.4]), bill(6, 'Manutenção da câmara fria e troca do compressor da máquina de gelo 2', 3450, -18), bill(7, 'Contador', null, 20),
  bill(8, 'Água e esgoto (Sabesp)', 312.75, -35, [33, 312.75]), bill(9, 'Parcela do caminhão', 2890, -40, [40, 2890]), bill(10, 'Licença da vigilância sanitária', 420, 45),
  bill(11, 'Energia (mês anterior)', 1712.3, -32, [30, 1745.1])
];
// Séries de exemplo: aluguel mensal (b2 é a 1ª), parcelas do caminhão (b9 é a 5ª de 12, paga há tempo:
// ao abrir o painel, as parcelas 6 e 7 são criadas) e uma série parada.
const monthDay = off => Number(day(off).slice(8));
const series = [
  { id: 'sr1', title: 'Aluguel do galpão', amount: 5200, rule: { unit: 'month', interval: 1, mode: 'day', day: monthDay(0) }, starts_on: day(0), ends_on: null, max_count: null, occurrence_offset: 0, last_occurrence: 1, last_due_on: day(0), active: true },
  { id: 'sr2', title: 'Parcela do caminhão', amount: 2890, rule: { unit: 'month', interval: 1, mode: 'day', day: monthDay(-40) }, starts_on: day(-40), ends_on: null, max_count: 12, occurrence_offset: 4, last_occurrence: 5, last_due_on: day(-40), active: true },
  { id: 'sr3', title: 'Software de gestão', amount: 99.9, rule: { unit: 'month', interval: 1, mode: 'business', business: 5 }, starts_on: day(-90), ends_on: null, max_count: null, occurrence_offset: 0, last_occurrence: 0, last_due_on: null, active: false }
];
Object.assign(bills.find(b => b.id === 'b2'), { series_id: 'sr1', occurrence: 1 });
Object.assign(bills.find(b => b.id === 'b9'), { series_id: 'sr2', occurrence: 5 });
bills.forEach(b => { if (!('series_id' in b)) Object.assign(b, { series_id: null, occurrence: null }); });
const profile = { user_id: 'u-admin', email: 'admin@example.invalid', username: 'Amanda', is_admin: true, permissions: {}, full_name: 'Amanda Dias de Souza', birth_date: '1992-12-10', profile_photo_path: null };
const users = [{ ...profile }, { user_id: 'u2', email: 'financeiro@example.invalid', username: 'Financeiro', is_admin: false, permissions: { finance: true, invoice: true } }, { user_id: 'u3', email: 'rh@example.invalid', username: 'Gestão RH', is_admin: false, permissions: { people: true } }];
const employees = [{ id: 'e1', name: 'Pedro', active: true, locked_until: null }, { id: 'e2', name: 'Ana Clara', active: true, locked: true }, { id: 'e3', name: 'Lucas', active: false }];
const sales = rows.slice(0, 24).map((r, i) => ({ id: `v${i}`, saleDate: iso(2026, today.getMonth() + 1, (i % 27) + 1), sellerName: pick(['Pedro', 'Ana Clara', 'Lucas'], i), address: r[1], iceQty: 2 + i % 6, iceUnit: 10, waterQty: i % 3 ? 0 : 2, waterUnit: 15, total: r[2], payment: r[4], sheetStatus: i % 9 === 4 ? 'error' : i % 7 === 3 ? 'pending' : 'synced', sheetTab: 'SAÍDA - DEZ26' }));

const stub = `(() => {
  const state = ${JSON.stringify(states)}, bills = ${JSON.stringify(bills)}, series = ${JSON.stringify(series)}, profile = ${JSON.stringify(profile)};
  const session = { access_token: ${JSON.stringify(token)}, user: { id: 'u-admin', email: profile.email } };
  const ok = data => Promise.resolve({ data, error: null });
  const err = () => Promise.resolve({ data: null, error: { message: 'Falha simulada' } });
  // ?qa-fail=bills-load, bills-write ou series-missing (como se a migração das séries não tivesse rodado).
  const fail = () => (location.search.match(/qa-fail=([\\w-]+)/) || [])[1];
  const newId = prefix => prefix + Date.now() + Math.random().toString(36).slice(2, 6);
  const matches = (row, filters) => filters.every(([col, op, val]) => op === 'eq' ? row[col] === val : row[col] >= val);
  const table = (rows, q, defaults, prefix) => {
    if (q.op === 'insert') { const row = { id: newId(prefix), ...defaults, ...q.payload }; rows.push(row); return ok({ ...row }); }
    const hit = rows.filter(row => matches(row, q.filters));
    if (q.op === 'update') { if (!hit.length) return err(); hit.forEach(row => Object.assign(row, q.payload)); return ok({ ...hit[0] }); }
    if (q.op === 'delete') { hit.forEach(row => rows.splice(rows.indexOf(row), 1)); return ok(null); }
    return ok(rows.map(row => ({ ...row })));
  };
  const builder = name => {
    const q = { filters: [] };
    const done = () => {
      if (name === 'user_profiles') return ok(profile);
      if (name === 'dashboard_states') return ok(q.area && state[q.area] ? { payload: state[q.area], version: 1 } : null);
      if (name === 'bill_reminders') {
        if (fail() === 'bills-load' && !q.op) return err();
        if (fail() === 'bills-write' && q.op) return err();
        if (fail() === 'series-missing' && /series_id/.test(q.columns || '')) return err();
        return table(bills, q, { amount: null, paid_at: null, paid_on: null, paid_amount: null, series_id: null, occurrence: null }, 'b');
      }
      if (name === 'bill_series') {
        if (fail() === 'series-missing') return err();
        if (fail() === 'bills-write' && q.op) return err();
        return table(series, q, { amount: null, ends_on: null, max_count: null, occurrence_offset: 0, last_occurrence: 0, last_due_on: null, active: true }, 's');
      }
      return ok(null);
    };
    const chain = new Proxy(q, { get(_, key) {
      if (key === 'then') return (res, rej) => done().then(res, rej);
      if (key === 'eq') return (col, val) => { if (col === 'area') q.area = val; q.filters.push([col, 'eq', val]); return chain; };
      if (key === 'gte') return (col, val) => { q.filters.push([col, 'gte', val]); return chain; };
      if (key === 'select') return cols => { q.columns = cols; return chain; };
      if (key === 'insert' || key === 'update') return payload => { q.op = key; q.payload = payload; return chain; };
      if (key === 'delete') return () => { q.op = 'delete'; return chain; };
      return () => chain;
    } });
    return chain;
  };
  // Mesma regra de public.create_bill_occurrence (supabase/migrations/20261210130000_bill_series.sql).
  const createOccurrence = ({ p_series_id, p_occurrence, p_due_date }) => {
    if (fail() === 'bills-write') return err();
    const s = series.find(row => row.id === p_series_id);
    if (!s) return err();
    if (!s.active || p_occurrence !== s.last_occurrence + 1 || (s.max_count && p_occurrence > s.max_count) || (s.ends_on && p_due_date > s.ends_on)) return ok(null);
    const previous = bills.filter(row => row.series_id === s.id && row.occurrence < p_occurrence).sort((a, b) => b.occurrence - a.occurrence)[0];
    const row = { id: newId('b'), title: s.title, amount: previous ? previous.amount : s.amount, due_date: p_due_date, paid_at: null, paid_on: null, paid_amount: null, series_id: s.id, occurrence: p_occurrence };
    bills.push(row);
    Object.assign(s, { last_occurrence: p_occurrence, last_due_on: p_due_date });
    return ok({ ...row });
  };
  window.supabase = { createClient: () => ({
    auth: { getSession: () => ok({ session }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: () => ok({}), signInWithOAuth: () => ok({}) },
    from: builder,
    rpc: (fn, args) => fn === 'create_bill_occurrence' ? createOccurrence(args) : ok(2),
    storage: { from: () => ({ createSignedUrl: () => ok({ signedUrl: '#' }), upload: () => ok({}), remove: () => ok({}) }) }
  }) };
})();`;

// A receber: vendas á receber de vários dias (algumas antigas) e baixas fictícias, em memória.
const daysAgo = n => day(-n);
const receivableSales = [3, 0, 1, 5, 9, 12, 20, 33, 45, 2].map((n, i) => ({
  id: `ar${i}`, saleDate: daysAgo(n), sellerName: pick(['Pedro', 'Ana Clara', 'Lucas'], i), address: pick(addresses, i * 5) + (i > 5 ? ' (bar)' : ''),
  total: [130, 260, 65, 390, 104, 520, 78, 156, 208, 91][i]
}));
const settlements = [
  { id: 'st1', saleId: 'ar4', receivedOn: daysAgo(2), method: 'pix', settledByName: 'Amanda Dias de Souza', settledAt: new Date(today.getTime() - 2 * 864e5).toISOString() },
  { id: 'st2', saleId: 'ar8', receivedOn: daysAgo(6), method: 'dinheiro', settledByName: 'Financeiro', settledAt: new Date(today.getTime() - 6 * 864e5).toISOString() }
];
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
function receivablesView() {
  const now = day(0);
  const active = new Map(settlements.filter(row => !row.undoneAt).map(row => [row.saleId, row]));
  const open = receivableSales.filter(sale => !active.has(sale.id)).map(sale => ({ ...sale, daysOpen: dayDiff(sale.saleDate, now) })).sort((a, b) => (a.saleDate < b.saleDate ? -1 : 1));
  const settled = receivableSales.filter(sale => active.has(sale.id)).map(sale => {
    const settlement = active.get(sale.id);
    return { ...sale, daysOpen: dayDiff(sale.saleDate, settlement.receivedOn), settlement };
  }).sort((a, b) => (a.settlement.settledAt < b.settlement.settledAt ? 1 : -1));
  return { today: now, open, openTotal: open.reduce((sum, sale) => sum + sale.total, 0), settled, settledDays: 60 };
}
function receivablesAction(body) {
  if (body.action === 'settleSale') {
    const sale = receivableSales.find(item => item.id === body.saleId);
    if (!sale) return [404, { error: 'Venda não encontrada. Atualize a lista.' }];
    if (settlements.some(row => row.saleId === sale.id && !row.undoneAt)) return [409, { error: 'Essa venda já teve baixa. Atualize a lista.' }];
    if (!body.receivedOn || body.receivedOn > day(0) || body.receivedOn < sale.saleDate) return [400, { error: 'Data do recebimento inválida.' }];
    if (!['dinheiro', 'pix', 'cartao', 'boleto'].includes(body.method)) return [400, { error: 'Escolha a forma do recebimento.' }];
    const row = { id: `st${Date.now()}`, saleId: sale.id, receivedOn: body.receivedOn, method: body.method, settledByName: profile.full_name, settledAt: new Date().toISOString() };
    settlements.push(row);
    return [201, { settlement: row }];
  }
  if (body.action === 'undoSettlement') {
    const row = settlements.find(item => item.id === body.id && !item.undoneAt);
    if (!row) return [404, { error: 'Essa baixa já foi desfeita. Atualize a lista.' }];
    row.undoneAt = new Date().toISOString();
    return [200, { undone: true }];
  }
  return [200, {}];
}

function handle(req, res, url) {
  const send = (type, body, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', type); res.end(body); return true; };
  const json = body => send('application/json', JSON.stringify(body));
  if (url.pathname === '/api/config') return send('application/javascript', "window.APP_CONFIG = { supabaseUrl: 'https://mock.supabase.co', supabaseAnonKey: 'mock' };");
  if (url.pathname === '/vendor/supabase-2.120.0.js') return send('application/javascript', stub);
  if (url.pathname === '/api/admin-users') return json({ users });
  // QA_SALES_API=1: /api/sales-admin roda a função de verdade contra o Supabase das variáveis de ambiente
  // (use um banco local de teste, nunca o de produção). O usuário vem do token fictício acima (sub u-admin).
  if (url.pathname === '/api/sales-admin' && process.env.QA_SALES_API !== '1') {
    const view = url.searchParams.get('view');
    if (view === 'rows') return json({ configured: true, ok: true, name: 'Controle de vendas (fictício)', url: 'https://docs.google.com/spreadsheets/d/mock', salesAppUrl: 'http://localhost:3001', rows });
    if (view === 'sales') return json({ sales, total: sales.reduce((s, x) => s + x.total, 0) });
    if (view === 'employees') return json({ employees });
    if (view === 'receivables') return json(receivablesView());
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch {}
        const [code, result] = receivablesAction(body);
        send('application/json', JSON.stringify(result), code);
      });
      return true;
    }
    return json({});
  }
  if (url.pathname === '/api/fiscal' && req.method === 'POST') {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch {}
      if (body.action === 'createCustomer') {
        const c = body.customer || {};
        return json({ customer: { id: Date.now(), document: String(c.document || '').replace(/\D/g, ''), name: c.name || '', tradeName: '', ie: c.ie || '', ieIndicator: c.ieIndicator || 9, email: c.email || '', phone: c.phone || '', status: '', source: 'local', address: c.address || {} } });
      }
      json({ result: { ok: false, message: 'Modo de teste: emissão fictícia.' } });
    });
    return true;
  }
  if (url.pathname === '/api/fiscal') return fiscal(url, json);
  return false;
}

// Notas fictícias da Brasil NFe (homologação).
const fiscalNotes = Array.from({ length: 9 }, (_, i) => ({
  key: `3526121370339500013065001000000${String(100 + i).padStart(3, '0')}1000000${i}`.slice(0, 44).padEnd(44, '0'),
  number: 100 + i, series: 1, model: i % 3 ? 65 : 55, value: Math.round((40 + i * 37.5) * 100) / 100, icms: 0,
  customerName: i % 3 ? '' : pick(['Bar do Zé Ltda', 'Mercadinho Bom Preço', 'Buffet Alegria'], i), customerDocument: i % 3 ? '' : '11222333000181',
  protocol: `13526000000${i}`, status: i === 4 ? 2 : 1, issuedAt: iso(2026, today.getMonth() + 1, 9 - i < 1 ? 1 : 9 - i) + 'T10:3' + i + ':00'
}));
function fiscal(url, json) {
  const view = url.searchParams.get('view');
  if (view === 'config') return json({ configured: true, environment: 2, environmentLabel: 'Homologação', paymentMethods: [['01', 'Dinheiro'], ['03', 'Cartão de crédito'], ['04', 'Cartão de débito'], ['15', 'Boleto'], ['17', 'PIX dinâmico'], ['20', 'PIX estático'], ['90', 'Sem pagamento'], ['99', 'Outros']].map(([code, label]) => ({ code, label })) });
  if (view === 'sefaz') return json({ environmentLabel: 'Homologação', services: [{ model: 55, ok: true, code: 107, message: 'Serviço em Operação', state: 'SP' }, { model: 65, ok: true, code: 107, message: 'Serviço em Operação', state: 'SP' }] });
  if (view === 'notes') return json({ environmentLabel: 'Homologação', notes: fiscalNotes, total: fiscalNotes.filter(n => n.status === 1).reduce((s, n) => s + n.value, 0), warnings: [] });
  if (view === 'taxes') return json({ emitterUf: 'SP', taxes: url.searchParams.get('model') === '65' ? [] : [{ code: '66471edd11', cfop: 5102, description: 'Venda de mercadoria - Estadual', cstIcms: '00' }, { code: '467df3c382', cfop: 6102, description: 'Venda de mercadoria - Interestadual', cstIcms: '00' }, { code: '0b57b39665', cfop: 6108, description: 'Venda interestadual - Nao contribuinte', cstIcms: '00' }] });
  if (view === 'products') return json({ products: [{ code: 'GELO5', description: 'GELO EM CUBOS 5KG', ncm: '22019000', unit: 'PCT', price: 10 }, { code: 'AGUA20', description: 'ÁGUA MINERAL 20L', ncm: '22011000', unit: 'UN', price: 15 }] });
  if (view === 'customers') {
    const addr = city => ({ cep: '01001000', street: 'Rua das Flores', number: '123', complement: '', district: 'Centro', cityCode: '3550308', city, uf: 'SP' });
    const all = [
      { document: '11222333000181', name: 'Comercial Exemplo Ltda', tradeName: 'Exemplo', ie: '110042490114', ieIndicator: 1, email: 'email@exemplo.com.br', phone: '11999990000', status: 'ATIVA', source: 'local', address: addr('São Paulo') },
      { document: '44555666000199', name: 'Bar Demonstração Ltda', tradeName: 'Bar Demo', ie: '', ieIndicator: 9, email: '', phone: '', status: 'ATIVA', source: 'local', address: { ...addr('Rio de Janeiro'), uf: 'RJ', cityCode: '3304557' } },
      { document: '12345678909', name: 'Cliente Pessoa Física Teste', tradeName: '', ie: '', ieIndicator: 9, email: 'pf@exemplo.com.br', phone: '', status: '', source: 'local', address: addr('São Paulo') }
    ];
    if (url.searchParams.get('all') === '1') return json({ customers: all });
    const q = String(url.searchParams.get('q') || '').toLowerCase();
    const qd = q.replace(/\D/g, '');
    if (qd.length === 14 && !all.some(c => c.document === qd)) return json({ customers: [{ document: qd, name: 'EMPRESA DA RECEITA LTDA', tradeName: '', ie: '', ieIndicator: null, email: '', phone: '1133334444', status: 'ATIVA', source: 'brasilapi', address: { cep: '04538133', street: 'Av. Brigadeiro Faria Lima', number: '3477', complement: '', district: 'Itaim Bibi', cityCode: '3550308', city: 'São Paulo', uf: 'SP' } }] });
    return json({ customers: all.filter(c => (qd.length >= 3 && c.document.includes(qd)) || c.name.toLowerCase().includes(q) || c.tradeName.toLowerCase().includes(q)) });
  }
  if (view === 'cep') return json({ address: { cep: '01001000', street: 'Praça da Sé', complement: 'lado ímpar', district: 'Sé', cityCode: '3550308', city: 'São Paulo', uf: 'SP' } });
  return json({ result: { ok: false, message: 'Modo de teste: nada foi enviado à SEFAZ.', errors: [], warnings: [] } });
}
module.exports = { handle };
