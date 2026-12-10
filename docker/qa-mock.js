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
for (let i = 0; i < 140; i++) rows.push([iso(2026, (i % 12) + 1, (i * 5) % 27 + 1), pick(addresses, i * 7), Math.round((30 + (i * 13) % 220) * 100) / 100, i % 4 ? 0 : 15, pick(['pix', 'dinheiro', 'cartao', 'a_receber'], i)]);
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
const bill = (id, title, amount, off, paid) => { const d = new Date(today.getTime() + off * 864e5); return { id, title, amount, due_date: iso(d.getFullYear(), d.getMonth() + 1, d.getDate()), paid_at: paid ? today.toISOString() : null }; };
const bills = [bill(1, 'Conta de energia', 1840.5, -2), bill(2, 'Aluguel do galpão', 5200, 0), bill(3, 'Internet', 189.9, 4), bill(4, 'Seguro do caminhão', 960, 12), bill(5, 'IPTU', 740, -10, true)];
const profile = { user_id: 'u-admin', email: 'admin@example.invalid', username: 'Amanda', is_admin: true, permissions: {}, full_name: 'Amanda Dias de Souza', birth_date: '1992-12-10', profile_photo_path: null };
const users = [{ ...profile }, { user_id: 'u2', email: 'financeiro@example.invalid', username: 'Financeiro', is_admin: false, permissions: { finance: true, invoice: true } }, { user_id: 'u3', email: 'rh@example.invalid', username: 'Gestão RH', is_admin: false, permissions: { people: true } }];
const employees = [{ id: 'e1', name: 'Pedro', active: true, locked_until: null }, { id: 'e2', name: 'Ana Clara', active: true, locked: true }, { id: 'e3', name: 'Lucas', active: false }];
const sales = rows.slice(0, 24).map((r, i) => ({ id: `v${i}`, saleDate: iso(2026, today.getMonth() + 1, (i % 27) + 1), sellerName: pick(['Pedro', 'Ana Clara', 'Lucas'], i), address: r[1], iceQty: 2 + i % 6, iceUnit: 10, waterQty: i % 3 ? 0 : 2, waterUnit: 15, total: r[2], payment: r[4], sheetStatus: i % 9 === 4 ? 'error' : i % 7 === 3 ? 'pending' : 'synced', sheetTab: 'SAÍDA - DEZ26' }));

const stub = `(() => {
  const state = ${JSON.stringify(states)}, bills = ${JSON.stringify(bills)}, profile = ${JSON.stringify(profile)};
  const session = { access_token: ${JSON.stringify(token)}, user: { id: 'u-admin', email: profile.email } };
  const ok = data => Promise.resolve({ data, error: null });
  const builder = table => {
    const q = { _single: false };
    const done = () => {
      if (table === 'user_profiles') return ok(profile);
      if (table === 'dashboard_states') return ok(q.area && state[q.area] ? { payload: state[q.area], version: 1 } : null);
      if (table === 'bill_reminders') return ok(bills);
      return ok(null);
    };
    const chain = new Proxy(q, { get(_, key) {
      if (key === 'then') return (res, rej) => done().then(res, rej);
      if (key === 'eq') return (col, val) => { if (col === 'area') q.area = val; return chain; };
      return () => chain;
    } });
    return chain;
  };
  window.supabase = { createClient: () => ({
    auth: { getSession: () => ok({ session }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: () => ok({}), signInWithOAuth: () => ok({}) },
    from: builder,
    rpc: () => ok(2),
    storage: { from: () => ({ createSignedUrl: () => ok({ signedUrl: '#' }), upload: () => ok({}), remove: () => ok({}) }) }
  }) };
})();`;

function handle(req, res, url) {
  const send = (type, body, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', type); res.end(body); return true; };
  const json = body => send('application/json', JSON.stringify(body));
  if (url.pathname === '/api/config') return send('application/javascript', "window.APP_CONFIG = { supabaseUrl: 'https://mock.supabase.co', supabaseAnonKey: 'mock' };");
  if (url.pathname === '/vendor/supabase-2.120.0.js') return send('application/javascript', stub);
  if (url.pathname === '/api/admin-users') return json({ users });
  if (url.pathname === '/api/sales-admin') {
    const view = url.searchParams.get('view');
    if (view === 'rows') return json({ configured: true, ok: true, name: 'Controle de vendas (fictício)', url: 'https://docs.google.com/spreadsheets/d/mock', salesAppUrl: 'http://localhost:3001', rows });
    if (view === 'sales') return json({ sales, total: sales.reduce((s, x) => s + x.total, 0) });
    if (view === 'employees') return json({ employees });
    return json({});
  }
  return false;
}
module.exports = { handle };
