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
// Pessoas (tabela people do Supabase): ficam na memória do servidor de teste. Os contratos guardam só o personId.
const peopleDb = [
  { id: '00000000-0000-4000-8000-000000000001', name: 'Marcos Almeida', document: '12345678909', email: 'marcos@example.invalid', phone: '(11) 90000-0001', birth_date: '1990-12-12', archived: false },
  { id: '00000000-0000-4000-8000-000000000002', name: 'Juliana Prado Nogueira', document: '98765432100', email: '', phone: '(11) 90000-0002', birth_date: '1995-12-30', archived: false },
  { id: '00000000-0000-4000-8000-000000000003', name: 'Rafael Souza', document: '11144477735', email: '', phone: '', birth_date: '1988-03-02', archived: false },
  { id: '00000000-0000-4000-8000-000000000004', name: 'Bianca Lopes', document: '52998224725', email: '', phone: '', birth_date: '1999-07-21', archived: false },
  { id: '00000000-0000-4000-8000-000000000005', name: 'João Martins', document: '39053344705', email: '', phone: '', birth_date: null, archived: false },
  { id: '00000000-0000-4000-8000-000000000006', name: 'João Souza Lima', document: '45317828791', email: '', phone: '', birth_date: null, archived: false }
];
const accessDb = [
  { id: 'e1', person_id: peopleDb[0].id, active: true, locked: false },
  { id: 'e2', person_id: peopleDb[1].id, active: true, locked: true },
  { id: 'e3', person_id: peopleDb[4].id, active: true, locked: false },
  { id: 'e4', person_id: peopleDb[5].id, active: true, locked: false }
];
const wk = (i, status, nature, personIndex, role, amount, comp) => ({ id: `c${i}`, status, natureLabel: nature, startDate: '2026-01-01', endDate: status === 'ended' ? '2026-06-30' : '', amount, compensationType: comp, paymentSchedule: 'monthly', workload: '44 horas semanais', paymentFrequencyLabel: '', notes: i === 1 ? 'Motorista da rota centro.' : '', personId: peopleDb[personIndex].id, role, department: 'Operação', files: [] });
const people = {
  contracts: [wk(1, 'active', 'CLT', 0, 'Motorista entregador', 2400, 'monthly'), wk(2, 'active', 'Diarista', 1, 'Auxiliar de produção', 120, 'daily'), wk(3, 'suspended', 'CLT', 2, 'Ajudante', 1900, 'monthly'), wk(4, 'ended', 'PJ', 3, 'Atendimento', 2100, 'monthly'),
    { ...wk(5, 'active', 'CLT', 4, 'Auxiliar de expedição', 1800, 'monthly'), paymentSchedule: 'advance-20-5', advancePercent: 40 },
    { ...wk(6, 'active', 'CLT', 5, 'Conferente', 2000.01, 'monthly'), paymentSchedule: 'advance-20-5' }],
  timesheets: [['c1|2026-12', { attendance: { '2026-12-01': 'present', '2026-12-02': 'present', '2026-12-03': 'absent' }, attachment: null }]]
};
const suppliers = { contracts: [1, 2].map(i => ({ id: `s${i}`, status: 'active', natureLabel: 'Fornecimento', startDate: '2026-02-01', endDate: '', amount: 4800 * i, compensationType: 'monthly', paymentSchedule: 'monthly', workload: '', paymentFrequencyLabel: 'Mensal', notes: '', party: { name: i === 1 ? 'Água Pura Distribuidora Ltda' : 'Embalagens Paulista S.A.', document: '00.000.000/0001-00', contact: 'Carla', phone: '(11) 3000-0000', email: 'contato@example.invalid', service: i === 1 ? 'Água filtrada' : 'Sacos plásticos' }, files: [] })) };
const states = { finance: { datasets: { expenses, sales: [] } }, people, suppliers };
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
bills.forEach(b => { if (!('series_id' in b)) Object.assign(b, { series_id: null, occurrence: null }); Object.assign(b, { kind: 'bill', payroll_contract_id: null, payroll_month: null, payroll_part: null }); });
const profile = { user_id: 'u-admin', email: 'admin@example.invalid', username: 'Amanda', is_admin: true, permissions: {}, full_name: 'Amanda Dias de Souza', birth_date: '1992-12-10', profile_photo_path: null };
const users = [{ ...profile }, { user_id: 'u2', email: 'financeiro@example.invalid', username: 'Financeiro', is_admin: false, permissions: { finance: true, invoice: true } }, { user_id: 'u3', email: 'rh@example.invalid', username: 'Gestão RH', is_admin: false, permissions: { people: true } }];
const mockProducts = [
  { id: 'p-gelo', key: 'gelo-5kg', name: 'Gelo 5 kg', unit: 'saco', unitPlural: 'sacos', defaultPrice: 7, featured: true, group: '', sortOrder: 10, active: true, isSystem: true },
  { id: 'p-agua', key: 'galao-20l', name: 'Galão de água', unit: 'galão', unitPlural: 'galões', defaultPrice: 15, featured: true, group: '', sortOrder: 20, active: true, isSystem: true },
  { id: 'p-cerveja', key: 'cerveja-lata', name: 'Cerveja lata', unit: 'unidade', unitPlural: 'unidades', defaultPrice: 5, featured: false, group: 'Cervejas', sortOrder: 100, active: true, isSystem: false }
];
const saleItem = (product, qty, unitPrice) => ({ productId: product.id, key: product.key, name: product.name, unit: product.unit, unitPlural: product.unitPlural, qty, unitPrice, total: qty * unitPrice });
const sales = rows.slice(0, 24).map((r, i) => {
  const items = [saleItem(mockProducts[0], 2 + i % 6, 10)];
  if (!(i % 3)) items.push(saleItem(mockProducts[1], 2, 15));
  if (i % 5 === 2) items.push(saleItem(mockProducts[2], 6, 5));
  return { id: `v${i}`, saleDate: iso(2026, today.getMonth() + 1, (i % 27) + 1), sellerName: pick(['Marcos', 'Juliana', 'João M.'], i), address: r[1], items, total: items.reduce((sum, item) => sum + item.total, 0), payment: r[4], sheetStatus: i % 9 === 4 ? 'error' : i % 7 === 3 ? 'pending' : 'synced' };
});

const stub = `(() => {
  const peopleNames = ${JSON.stringify(Object.fromEntries(peopleDb.map(person => [person.id, person.name])))};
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
    // Mesma trava do banco (guard_payroll_bill): conta da folha só muda o pagamento e não se exclui.
    const protectedHit = hit.some(row => row.kind === 'payroll');
    if (q.op === 'update') {
      if (!hit.length) return err();
      if (protectedHit && ['title', 'amount', 'due_date', 'series_id', 'occurrence', 'kind'].some(key => key in q.payload)) return Promise.resolve({ data: null, error: { message: 'Conta da folha de pagamentos: só o pagamento pode ser alterado.' } });
      hit.forEach(row => Object.assign(row, q.payload)); return ok({ ...hit[0] });
    }
    if (q.op === 'delete') {
      if (protectedHit) return Promise.resolve({ data: null, error: { message: 'Conta da folha de pagamentos: reabra o mês na folha para excluir.' } });
      hit.forEach(row => rows.splice(rows.indexOf(row), 1)); return ok(null);
    }
    return ok(rows.map(row => ({ ...row })));
  };
  const builder = name => {
    const q = { filters: [] };
    const done = () => {
      // sessionStorage 'qa-permissions' (ex.: {"finance":true}) entra como usuário comum, para testar permissões.
      if (name === 'user_profiles') { const limited = sessionStorage.getItem('qa-permissions'); return ok(limited ? { ...profile, is_admin: false, permissions: JSON.parse(limited) } : profile); }
      if (name === 'audit_log') return auditQuery(q);
      if (name === 'dashboard_states') return ok(q.area && state[q.area] ? { payload: JSON.parse(JSON.stringify(state[q.area])), version: 1 } : null);
      if (name === 'bill_reminders') {
        if (fail() === 'bills-load' && !q.op) return err();
        if (fail() === 'bills-write' && q.op) return err();
        if (fail() === 'series-missing' && /series_id/.test(q.columns || '')) return err();
        if (fail() === 'payroll-missing' && /payroll_month/.test(q.columns || '')) return err();
        return table(bills, q, { amount: null, paid_at: null, paid_on: null, paid_amount: null, series_id: null, occurrence: null, kind: 'bill', payroll_contract_id: null, payroll_month: null, payroll_part: null }, 'b');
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
      if (key === 'lte') return (col, val) => { q.filters.push([col, 'lte', val]); return chain; };
      if (key === 'ilike') return (col, val) => { q.filters.push([col, 'ilike', val]); return chain; };
      if (key === 'order') return (col, opts) => { (q.orders = q.orders || []).push([col, !opts || opts.ascending !== false]); return chain; };
      if (key === 'range') return (from, to) => { q.range = [from, to]; return chain; };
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
  // Mesmas regras de close_payroll_month / reopen_payroll_month (supabase/migrations/20261214120000_payroll_close.sql).

  // Histórico de alterações (audit_log): mesma regra de supabase/migrations/20261215120000_audit_log.sql,
  // em memória (sessionStorage). A lógica de verdade é testada contra um Postgres, não aqui.
  const auditAdminTypes = ['app_access', 'user', 'panel_login'];
  const seedAudit = () => {
    const ago = hours => new Date(Date.now() - hours * 36e5).toISOString();
    const base = { actor_id: 'u-admin', actor_email: 'amanda@example.invalid', area: 'people', action: 'update', field: null, before: null, after: null, person_id: null, label: '', meta: {} };
    const rows = [
      { ...base, created_at: ago(720), actor_email: '', action: 'create', entity_type: 'audit', entity_id: 'start', label: 'Início do registro de alterações', batch_id: 'seed-0' },
      { ...base, created_at: ago(30), entity_type: 'person', entity_id: Object.keys(peopleNames)[0], person_id: Object.keys(peopleNames)[0], label: Object.values(peopleNames)[0], field: 'phone', before: '(11) 90000-0000', after: '(11) 90000-0001', batch_id: 'seed-1' },
      { ...base, created_at: ago(20), entity_type: 'app_access', entity_id: Object.keys(peopleNames)[1], person_id: Object.keys(peopleNames)[1], label: Object.values(peopleNames)[1], field: 'pin', after: 'redefinido', batch_id: 'seed-2' },
      { ...base, created_at: ago(10), entity_type: 'user', entity_id: 'u3', label: 'RH', field: 'permissions.people', before: false, after: true, batch_id: 'seed-3', meta: { email: 'rh@example.invalid' } },
      { ...base, created_at: ago(5), actor_email: 'rh@example.invalid', area: 'access', action: 'login', entity_type: 'panel_login', entity_id: 'sessao-1', label: 'Gestão RH', meta: { ip: '203.0.113.7' }, batch_id: 'seed-4' },
      { ...base, created_at: ago(2), actor_email: 'fora@example.invalid', area: 'access', action: 'login_blocked', entity_type: 'panel_login', entity_id: 'sessao-2', label: 'fora@example.invalid', meta: { ip: '198.51.100.4', reason: 'sem_perfil' }, batch_id: 'seed-5' }
    ];
    return rows.map((row, index) => ({ id: index + 1, ...row }));
  };
  const auditRows = (() => { try { return JSON.parse(sessionStorage.getItem('qa-audit') || 'null') || seedAudit(); } catch (e) { return seedAudit(); } })();
  const pushAudit = rows => {
    const batch = 'b' + Date.now() + Math.random().toString(36).slice(2, 6);
    rows.forEach(row => auditRows.push({ id: auditRows.length + 1, created_at: new Date().toISOString(), actor_id: 'u-admin', actor_email: profile.email, area: 'people', action: 'update', field: null, before: null, after: null, person_id: null, label: '', meta: {}, batch_id: batch, ...row }));
    try { sessionStorage.setItem('qa-audit', JSON.stringify(auditRows)); } catch (e) {}
  };
  const norm = value => (value === undefined || value === null) ? null : value;
  const sameValue = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
  const recordPeopleAudit = (previous, next) => {
    const rows = [];
    const oldContracts = new Map(((previous && previous.contracts) || []).map(item => [item.id, item]));
    const newContracts = new Map(((next && next.contracts) || []).map(item => [item.id, item]));
    const nameOf = id => peopleNames[id] || '';
    newContracts.forEach((contract, id) => {
      const before = oldContracts.get(id);
      if (!before) { rows.push({ entity_type: 'contract', entity_id: id, action: 'create', after: contract, person_id: contract.personId, label: nameOf(contract.personId), meta: { contract_id: id } }); return; }
      new Set([...Object.keys(before), ...Object.keys(contract)]).forEach(key => {
        if (!sameValue(before[key], contract[key])) rows.push({ entity_type: 'contract', entity_id: id, field: key, before: norm(before[key]), after: norm(contract[key]), person_id: contract.personId, label: nameOf(contract.personId), meta: { contract_id: id } });
      });
    });
    oldContracts.forEach((contract, id) => { if (!newContracts.has(id)) rows.push({ entity_type: 'contract', entity_id: id, action: 'delete', before: contract, person_id: contract.personId, label: nameOf(contract.personId), meta: { contract_id: id } }); });
    const oldSheets = new Map(((previous && previous.timesheets) || []));
    const newSheets = new Map(((next && next.timesheets) || []));
    const personOf = contractId => { const contract = newContracts.get(contractId) || oldContracts.get(contractId); return contract ? contract.personId : null; };
    new Set([...oldSheets.keys(), ...newSheets.keys()]).forEach(key => {
      const [contractId, month] = key.split('|');
      const before = oldSheets.get(key) || {}, after = newSheets.get(key) || {};
      const base = { entity_type: 'timesheet', entity_id: key, person_id: personOf(contractId), label: nameOf(personOf(contractId)), meta: { contract_id: contractId, month } };
      const oldDays = before.attendance || {}, newDays = after.attendance || {};
      new Set([...Object.keys(oldDays), ...Object.keys(newDays)]).forEach(day => {
        if (!sameValue(oldDays[day], newDays[day])) rows.push({ ...base, field: day, before: norm(oldDays[day]), after: norm(newDays[day]) });
      });
      if (!sameValue(before.attachment, after.attachment)) rows.push({ ...base, field: 'attachment', before: norm(before.attachment), after: norm(after.attachment) });
    });
    if (rows.length) pushAudit(rows);
  };
  // Fornecedores: mesma regra de supabase/migrations/20261220120000_audit_suppliers.sql.
  const supplierFields = contract => {
    const { id, party, termination, nature, paymentFrequency, compensationType, paymentSchedule, advancePercent, workload, ...rest } = contract;
    const fields = { ...rest };
    Object.entries(party || {}).forEach(([key, value]) => { fields['party.' + key] = value; });
    if (termination) {
      const { files, ...end } = termination;
      Object.assign(fields, { termination: end, terminationFiles: files });
    }
    Object.keys(fields).forEach(key => {
      const value = fields[key];
      if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) delete fields[key];
    });
    return fields;
  };
  const recordSupplierAudit = (previous, next) => {
    const rows = [];
    const oldContracts = new Map(((previous && previous.contracts) || []).map(item => [item.id, item]));
    const newContracts = new Map(((next && next.contracts) || []).map(item => [item.id, item]));
    const base = (contract, id) => ({ area: 'suppliers', entity_type: 'supplier_contract', entity_id: id, label: (contract.party && contract.party.name) || '', meta: { contract_id: id } });
    newContracts.forEach((contract, id) => {
      if (!oldContracts.has(id)) { rows.push({ ...base(contract, id), action: 'create', after: contract }); return; }
      const before = supplierFields(oldContracts.get(id)), after = supplierFields(contract);
      new Set([...Object.keys(before), ...Object.keys(after)]).forEach(key => {
        if (!sameValue(before[key], after[key])) rows.push({ ...base(contract, id), field: key, before: norm(before[key]), after: norm(after[key]) });
      });
    });
    oldContracts.forEach((contract, id) => { if (!newContracts.has(id)) rows.push({ ...base(contract, id), action: 'delete', before: contract }); });
    if (rows.length) pushAudit(rows);
  };
  const auditQuery = q => {
    let rows = auditRows.filter(row => q.filters.every(([col, op, val]) => {
      if (op === 'eq') return row[col] === val;
      if (op === 'gte') return row[col] >= val;
      if (op === 'lte') return row[col] <= val;
      if (op === 'ilike') return String(row[col] || '').toLowerCase().includes(String(val).replace(/^%|%$/g, '').replace(/\\\\([\\\\%_])/g, '$1').toLowerCase());
      return true;
    }));
    // Mesma regra de leitura do banco: tipos de administrador só para o administrador.
    if (!profile.is_admin) rows = rows.filter(row => !auditAdminTypes.includes(row.entity_type));
    (q.orders || []).slice().reverse().forEach(([col, asc]) => { rows = rows.slice().sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1)); });
    if (q.range) rows = rows.slice(q.range[0], q.range[1] + 1);
    if (fail() === 'audit-load') return err();
    return ok(rows.map(row => ({ ...row })));
  };
  // Grava o estado de uma área (ex.: finance) e o mantém ao recarregar a página (sessionStorage).
  const saved = (() => { try { return JSON.parse(sessionStorage.getItem('qa-dashboard-states') || '{}'); } catch (e) { return {}; } })();
  Object.assign(state, saved);
  const saveState = args => {
    if (args.requested_area === 'people') recordPeopleAudit(state.people, args.requested_payload);
    if (args.requested_area === 'suppliers') recordSupplierAudit(state.suppliers, args.requested_payload);
    state[args.requested_area] = JSON.parse(JSON.stringify(args.requested_payload));
    saved[args.requested_area] = args.requested_payload;
    try { sessionStorage.setItem('qa-dashboard-states', JSON.stringify(saved)); } catch (e) {}
    return ok(2);
  };
  const rpcError = message => Promise.resolve({ data: null, error: { message } });
  const closePayroll = ({ p_month, p_items }) => {
    if (fail() === 'bills-write') return err();
    const month = p_month.slice(0, 7) + '-01';
    if (!Array.isArray(p_items) || !p_items.length) return rpcError('Nenhuma conta para gerar.');
    if (bills.some(row => row.kind === 'payroll' && row.payroll_month === month)) return rpcError('Este mês já está fechado.');
    const keys = new Set();
    for (const item of p_items) {
      const key = [item.contract_id, item.part].join('|');
      if (keys.has(key) || !(item.amount > 0)) return rpcError('Falha simulada: parcela repetida ou valor inválido.');
      keys.add(key);
    }
    const created = p_items.map(item => ({ id: newId('b'), title: item.title, amount: item.amount, due_date: item.due_date, paid_at: null, paid_on: null, paid_amount: null, series_id: null, occurrence: null, kind: 'payroll', payroll_contract_id: item.contract_id, payroll_month: month, payroll_part: item.part }));
    created.forEach(row => bills.push(row));
    pushAudit([{ entity_type: 'payroll', entity_id: month.slice(0, 7), field: 'status', before: 'aberta', after: 'fechada', label: 'Folha ' + month.slice(5, 7) + '/' + month.slice(0, 4), meta: { month: month.slice(0, 7), total: p_items.reduce((sum, item) => sum + item.amount, 0), items: p_items.length } }]);
    return ok(created.map(row => ({ ...row })));
  };
  const reopenPayroll = ({ p_month }) => {
    const month = p_month.slice(0, 7) + '-01';
    const hit = bills.filter(row => row.kind === 'payroll' && row.payroll_month === month);
    if (hit.some(row => row.paid_at)) return rpcError('Há contas da folha já pagas. Desfaça os pagamentos antes de reabrir o mês.');
    hit.forEach(row => bills.splice(bills.indexOf(row), 1));
    if (hit.length) pushAudit([{ entity_type: 'payroll', entity_id: month.slice(0, 7), field: 'status', before: 'fechada', after: 'aberta', label: 'Folha ' + month.slice(5, 7) + '/' + month.slice(0, 4), meta: { month: month.slice(0, 7), total: hit.reduce((sum, row) => sum + row.amount, 0), items: hit.length } }]);
    return ok(hit.length);
  };
  window.supabase = { createClient: () => ({
    auth: { getSession: () => ok({ session: sessionStorage.getItem('qa-logged-out') ? null : session }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: () => ok({}), signInWithOAuth: ({ options }) => { sessionStorage.removeItem('qa-logged-out'); location.assign(options.redirectTo + '?code=qa'); return ok({}); } },
    from: builder,
    rpc: (fn, args) => fn === 'save_dashboard_state' ? saveState(args) : fn === 'create_bill_occurrence' ? createOccurrence(args) : fn === 'close_payroll_month' ? closePayroll(args) : fn === 'reopen_payroll_month' ? reopenPayroll(args) : ok(2),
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
  return { today: now, open, openTotal: open.reduce((sum, sale) => sum + sale.total, 0) };
}
function receivablesAction(body) {
  if (body.action === 'createProduct') {
    const product = { id: `p-${mockProducts.length + 1}`, key: String(body.name).toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: body.name, unit: body.unit, unitPlural: body.unitPlural, defaultPrice: body.defaultPrice, featured: Boolean(body.featured), group: body.group || '', sortOrder: body.sortOrder, active: true, isSystem: false };
    mockProducts.push(product);
    return [201, { product }];
  }
  if (body.action === 'updateProduct') {
    const product = mockProducts.find(entry => entry.id === body.id);
    if (!product) return [404, { error: 'Produto não encontrado. Atualize a lista.' }];
    Object.assign(product, Object.fromEntries(['name', 'unit', 'unitPlural', 'defaultPrice', 'featured', 'group', 'sortOrder', 'active'].filter(field => body[field] !== undefined).map(field => [field, body[field]])));
    return [200, { product }];
  }
  if (body.action === 'deleteProduct') {
    const index = mockProducts.findIndex(entry => entry.id === body.id);
    if (index < 0) return [404, { error: 'Produto não encontrado. Atualize a lista.' }];
    if (mockProducts[index].isSystem) return [409, { error: 'Produto inicial não pode ser apagado.' }];
    mockProducts.splice(index, 1);
    return [200, { deleted: true }];
  }
  if (body.action === 'updateSale') {
    const sale = sales.find(entry => entry.id === body.id);
    if (!sale) return [404, { error: 'Venda não encontrada. Atualize a lista.' }];
    sale.address = body.address; sale.saleDate = body.saleDate; sale.payment = body.payment;
    sale.items = (body.items || []).map(item => saleItem(mockProducts.find(product => product.id === item.productId) || mockProducts[0], item.qty, item.unitPrice));
    sale.total = sale.items.reduce((sum, item) => sum + item.total, 0);
    return [200, { sale }];
  }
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

// Fluxo de caixa: usa a mesma função de projeção do servidor, com os dados fictícios acima (contas, séries, vendas á receber).
const { buildCashflow } = require('../api/_lib/cashflow.js');
const cashflowDb = { balances: [], receivableDays: 30 };
const mockNoteReceivables = [
  { key: 'n1', number: 101, customerName: 'Bar do Zé Ltda', value: 1800, dueDate: day(6), paidAt: '' },
  { key: 'n2', number: 102, customerName: 'Buffet Alegria', value: 950, dueDate: day(-3), paidAt: '' },
  { key: 'n3', number: 103, customerName: 'Mercadinho Bom Preço', value: 640, dueDate: day(25), paidAt: '' }
];
function cashflowView() {
  const active = new Set(settlements.filter(row => !row.undoneAt).map(row => row.saleId));
  const latest = cashflowDb.balances[cashflowDb.balances.length - 1];
  return buildCashflow({
    today: day(0),
    balance: latest || null,
    receivableDays: cashflowDb.receivableDays,
    bills: bills.filter(item => !item.paid_at),
    seriesBills: bills.filter(item => item.series_id),
    series: series.filter(item => item.active),
    sales: receivableSales.filter(sale => !active.has(sale.id)).map(sale => ({ id: sale.id, sale_date: sale.saleDate, seller_name: sale.sellerName, address: sale.address, total: sale.total, payment: 'a_receber' })),
    noteReceivables: mockNoteReceivables,
    incoming: {}
  });
}
function cashflowAction(body) {
  if (body.action === 'saveCashflowBalance') {
    if (typeof body.amount !== 'number' || !Number.isFinite(body.amount)) return [400, { error: 'Informe o valor do saldo.' }];
    const date = body.date || day(0);
    if (date > day(0)) return [400, { error: 'A data do saldo não pode ser depois de hoje.' }];
    cashflowDb.balances.push({ amount: Math.round(body.amount * 100) / 100, date, setByName: profile.full_name, setAt: new Date().toISOString() });
    return [201, cashflowView()];
  }
  if (body.action === 'saveCashflowSettings') {
    if (!Number.isInteger(body.receivableDays) || body.receivableDays < 0 || body.receivableDays > 365) return [400, { error: 'O prazo deve ser de 0 a 365 dias.' }];
    cashflowDb.receivableDays = body.receivableDays;
    return [200, cashflowView()];
  }
  return null;
}

// Mesma regra de nome do app (api/_lib/sales.js): primeiro nome, com a inicial do sobrenome se houver igual.
const { displayNames } = require(require('path').join(process.env.APP_ROOT || process.cwd(), 'api/_lib/sales.js'));
const PEOPLE_ACTIONS = ['createPerson', 'updatePerson', 'archivePerson', 'unarchivePerson', 'deletePerson', 'grantAccess', 'updateAccess'];
function peopleView() {
  const byPerson = new Map(accessDb.map(access => [access.person_id, access]));
  const names = displayNames(accessDb.map(access => {
    const person = peopleDb.find(item => item.id === access.person_id);
    return { id: access.id, name: person.name, shown: access.active && !person.archived };
  }));
  return peopleDb.map(person => {
    const access = byPerson.get(person.id);
    return {
      id: person.id, name: person.name, document: person.document, email: person.email, phone: person.phone,
      birthDate: person.birth_date, archived: person.archived,
      access: access ? { id: access.id, active: access.active, displayName: names.get(access.id), locked: access.locked } : null
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}
let nextPersonNumber = 100;
function peopleAction(body) {
  const find = id => peopleDb.find(item => item.id === id);
  const view = id => peopleView().find(item => item.id === id);
  const digits = String(body.document || '').replace(/\D/g, '');
  if (body.action === 'createPerson' || body.action === 'updatePerson') {
    if (String(body.name || '').trim().length < 2) return [400, { error: 'Informe o nome completo da pessoa.' }];
    if (!/^(\d{11}|\d{14})$/.test(digits)) return [400, { error: 'Informe um CPF (11 números) ou CNPJ (14 números) válido.' }];
    if (peopleDb.some(item => item.document === digits && item.id !== body.id)) return [409, { error: 'Já existe uma pessoa com este CPF/CNPJ.' }];
    if (body.action === 'createPerson') {
      const person = { id: `00000000-0000-4000-8000-${String(100000000000 + (nextPersonNumber += 1)).slice(-12)}`, name: body.name.trim(), document: digits, email: body.email || '', phone: body.phone || '', birth_date: body.birthDate || null, archived: false };
      peopleDb.push(person);
      return [201, { person: view(person.id) }];
    }
    const person = find(body.id);
    if (!person) return [404, { error: 'Pessoa não encontrada. Atualize a lista.' }];
    Object.assign(person, { name: body.name.trim(), document: digits, email: body.email || '', phone: body.phone || '', birth_date: body.birthDate || null });
    return [200, { person: view(person.id) }];
  }
  if (['archivePerson', 'unarchivePerson', 'deletePerson'].includes(body.action)) {
    const person = find(body.id);
    if (!person) return [404, { error: 'Pessoa não encontrada. Atualize a lista.' }];
    if (body.action === 'deletePerson') {
      if (people.contracts.some(contract => contract.personId === person.id)) return [409, { error: 'Esta pessoa tem contratos. Arquive em vez de excluir.' }];
      peopleDb.splice(peopleDb.indexOf(person), 1);
      for (let i = accessDb.length - 1; i >= 0; i--) if (accessDb[i].person_id === person.id) accessDb.splice(i, 1);
      return [200, { deleted: true }];
    }
    person.archived = body.action === 'archivePerson';
    if (person.archived) accessDb.filter(access => access.person_id === person.id).forEach(access => { access.active = false; });
    return [200, { person: view(person.id) }];
  }
  if (body.action === 'grantAccess') {
    const person = find(body.personId);
    if (!person) return [404, { error: 'Pessoa não encontrada. Atualize a lista.' }];
    if (person.archived) return [409, { error: 'Esta pessoa está arquivada. Desarquive antes de liberar o acesso.' }];
    if (!/^\d{4,6}$/.test(String(body.pin))) return [400, { error: 'O PIN deve ter de 4 a 6 números.' }];
    if (accessDb.some(access => access.person_id === person.id)) return [409, { error: 'Esta pessoa já tem acesso ao app. Use "Redefinir PIN".' }];
    accessDb.push({ id: `e${accessDb.length + 1}`, person_id: person.id, active: true, locked: false });
    return [201, { person: view(person.id) }];
  }
  const access = accessDb.find(item => item.id === body.id);
  if (!access) return [404, { error: 'Acesso não encontrado.' }];
  if (body.pin !== undefined) {
    if (!/^\d{4,6}$/.test(String(body.pin))) return [400, { error: 'O PIN deve ter de 4 a 6 números.' }];
    access.locked = false;
  }
  if (body.active !== undefined) {
    if (body.active && find(access.person_id).archived) return [409, { error: 'Esta pessoa está arquivada. Desarquive antes de reativar o acesso.' }];
    access.active = body.active;
  }
  return [200, { person: view(access.person_id) }];
}

// Vendas no banco (mesmo formato de /api/sales-admin?view=entries): as do app + lotes de arquivos importados.
// Linha: [data, endereço, total, pagamento, região, comprovante, origem, lote, itens].
const { normalizeChunk } = require(require('path').join(process.env.APP_ROOT || process.cwd(), 'api/_lib/sales-import.js'));
const importBatches = [{ id: 'b0000000-0000-4000-8000-000000000001', name: 'Vendas 2025', status: 'complete', createdAt: '2026-01-05T12:00:00Z', rows: rows.slice(0, 60).map(r => [r[0].replace('2026', '2025'), r[1], r[2] + r[3], r[2], 'PIX', Math.round(r[2] / 10), 'Centro de São Paulo (aproximado)', '']) }];
function entriesView() {
  // Coluna 11: itens [chave, quantidade, total, nome, unidade, unidade no plural, grupo].
  const metaOf = key => { const p = mockProducts.find(product => product.key === key); return [p.name, p.unit, p.unitPlural, p.group]; };
  const itemsOf = (iceQty, iceTotal, waterTotal, i) => [
    ...(iceQty > 0 ? [['gelo-5kg', iceQty, iceTotal, ...metaOf('gelo-5kg')]] : []),
    ...(waterTotal > 0 ? [['galao-20l', Math.round(waterTotal / 15), waterTotal, ...metaOf('galao-20l')]] : []),
    ...(i % 9 === 0 ? [['cerveja-lata', 12, 60, ...metaOf('cerveja-lata')]] : [])
  ];
  // Uma venda a cada 31 vem sem itens (importada sem detalhe), para exercitar a linha "Sem produto".
  const app = rows.map((r, i) => { const items = i % 31 === 7 ? [] : itemsOf(r[5], r[2], r[3], i); return [r[0], r[1], r[2] + r[3] + (i % 9 === 0 ? 60 : 0), r[4], '', '', '', '', items]; });
  const imported = importBatches.filter(b => b.status === 'complete').flatMap(b => b.rows.map(r => [r[0], r[1], r[2], r[4], r[6], r[7], b.name, b.id, itemsOf(r[5], r[3], r[2] - r[3], 1)]));
  return {
    ok: true, rows: [...app, ...imported], salesAppUrl: 'http://localhost:3001',
    imports: importBatches.filter(b => b.status === 'complete').map(b => ({ id: b.id, name: b.name, rows: b.rows.length, mirrorToSheet: true, createdByName: 'Admin', createdAt: b.createdAt })),
    backup: { pending: 2, dead: queueSales.filter(sale => sale.sheetStatus === 'error').length + queueRemovals.length, lastSentAt: new Date().toISOString(), configured: true }
  };
}
function importAction(body) {
  if (body.action === 'importSalesBegin') {
    const batch = { id: `b${String(Date.now()).slice(-8)}-0000-4000-8000-000000000000`, name: body.name, status: 'incomplete', createdAt: new Date().toISOString(), rows: [] };
    importBatches.push(batch);
    return [201, { batchId: batch.id }];
  }
  if (body.action === 'importSalesChunk') {
    const batch = importBatches.find(b => b.id === body.batchId && b.status === 'incomplete');
    if (!batch) return [409, { error: 'Esta importação já foi concluída ou cancelada. Anexe o arquivo de novo.' }];
    const { valid, skipped } = normalizeChunk(body.rows || [], batch.id, { 'gelo-5kg': 'p-gelo', 'galao-20l': 'p-agua' });
    valid.forEach(({ sale: v, items }) => {
      const ice = items.find(item => item.productId === 'p-gelo');
      const itemsTotal = items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);
      batch.rows.push([v.sale_date, v.address, v.total_amount !== null ? v.total_amount : itemsTotal, ice ? ice.qty * ice.unitPrice : (v.total_amount !== null && !items.length ? v.total_amount : 0), v.payment_text || v.payment.toUpperCase(), ice ? ice.qty : 0, v.region || '', v.receipt || '']);
    });
    return [200, { inserted: valid.length, skipped }];
  }
  if (body.action === 'importSalesFinish') {
    const batch = importBatches.find(b => b.id === body.batchId && b.status === 'incomplete');
    if (!batch) return [409, { error: 'Esta importação já foi concluída ou cancelada. Anexe o arquivo de novo.' }];
    const replaced = importBatches.filter(b => b !== batch && b.status === 'complete' && b.name.toLowerCase() === batch.name.toLowerCase());
    replaced.forEach(b => importBatches.splice(importBatches.indexOf(b), 1));
    batch.status = 'complete';
    return [200, { rows: batch.rows.length, alreadyThere: 0, replacedBatches: replaced.length }];
  }
  if (body.action === 'importSalesRemove') {
    const index = importBatches.findIndex(b => b.id === body.batchId);
    if (index < 0) return [404, { error: 'Planilha não encontrada. Atualize a lista.' }];
    importBatches.splice(index, 1);
    return [200, { removed: true }];
  }
  return null;
}

// Fila da planilha (api/_lib/sheet-queue.js): vendas de todas as datas, com a situação do backup e os dados da fila.
const queueAt = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const queueSales = [
  ...sales.map(sale => ({
    ...sale, employeeId: null, notes: '', source: 'app', canEdit: true,
    queue: sale.sheetStatus === 'error'
      ? { status: 'dead', attempts: 5, nextTryAt: null, lastError: 'Senha da planilha não confere: no Apps Script ela tem 32 caracteres, código 1a2b3c4d.' }
      : sale.sheetStatus === 'pending' ? { status: 'pending', attempts: 1, nextTryAt: new Date(Date.now() + 5 * 60000).toISOString(), lastError: 'Planilha ocupada. Tente novamente.' } : null,
    sheetError: sale.sheetStatus === 'error' ? 'Senha da planilha não confere.' : null
  })),
  // Vendas antigas (fora dos 30 dias da fila): continuam na lista, só aparecem nas páginas seguintes.
  ...Array.from({ length: 40 }, (_, i) => ({
    id: `old${i}`, saleDate: iso(2025, (i % 12) + 1, (i % 27) + 1), employeeId: null, sellerName: pick(['Marcos', 'Juliana'], i), address: `R. Antiga, ${100 + i}`,
    items: [saleItem(mockProducts[0], 3, 10)], total: 30, payment: 'pix', notes: '', source: i === 7 ? 'import' : 'app', canEdit: i !== 7,
    sheetStatus: 'synced', sheetError: null, queue: null
  }))
];
const queueRemovals = [
  { id: 5, saleId: 'gone0000-0000-4000-8000-000000000001', label: 'Venda excluída (gone0000)', attempts: 5, lastError: 'Planilha ocupada. Tente novamente.', createdAt: queueAt(180), canResend: true }
];
// Despesas na planilha (um item da fila por vez). Começa saudável; a ação qaFailExpenses do mock a faz falhar.
const queueExpenses = { available: true, status: 'sent', failed: false, itemId: 7, attempts: 0, nextTryAt: null, lastError: '', sentAt: queueAt(3), summary: { added: 2, updated: 1, removed: 0, total: 48 }, canResend: false };
const queueLog = [
  { id: 4, createdAt: queueAt(900), kind: 'despesas_ausente', saleId: null, label: '', detail: { count: 3 } },
  { id: 3, createdAt: queueAt(900), kind: 'despesas_sobrando', saleId: null, label: '', detail: { count: 1 } },
  { id: 2, createdAt: queueAt(1000), kind: 'ausente', saleId: 's2', label: 'Al. Barão de Limeira, 410 · 07/12/2026', detail: {} },
  { id: 1, createdAt: queueAt(1000), kind: 'sobrando', saleId: 's1', label: 'Venda que não existe mais', detail: {} }
];
function queueView(url) {
  const status = url.searchParams.get('status');
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const q = (url.searchParams.get('q') || '').toLowerCase();
  const offset = Number(url.searchParams.get('offset')) || 0;
  const list = queueSales
    .filter(sale => (!status || sale.sheetStatus === status) && (!from || sale.saleDate >= from) && (!to || sale.saleDate <= to)
      && (!q || sale.address.toLowerCase().includes(q) || sale.sellerName.toLowerCase().includes(q)))
    .sort((a, b) => (a.saleDate < b.saleDate ? 1 : a.saleDate > b.saleDate ? -1 : 0));
  return {
    items: list.slice(offset, offset + 50), removals: offset === 0 ? queueRemovals : [], hasMore: list.length > offset + 50, pageSize: 50,
    pending: queueSales.filter(sale => sale.sheetStatus === 'pending').length + (queueExpenses.status === 'pending' ? 1 : 0),
    dead: queueSales.filter(sale => sale.sheetStatus === 'error').length + queueRemovals.length + (queueExpenses.failed ? 1 : 0)
  };
}
const queueExpenseRows = [
  { id: 'e1', date: '2026-12-16', description: 'Conta de luz', category: 'Contas', payment: 'Pix', amount: 10, payee: '', origin: 'Aviso de conta', status: 'synced' },
  { id: 'e2', date: '2026-12-10', description: 'Gasolina', category: 'Combustível', payment: 'Dinheiro', amount: 80, payee: 'Posto', origin: 'Lançamento', status: 'pending' }
];
function expensesView(url) {
  const status = url.searchParams.get('status');
  const q = (url.searchParams.get('q') || '').toLowerCase();
  const items = queueExpenseRows
    .map(item => (queueExpenses.failed && item.status === 'pending' ? { ...item, status: 'error' } : item))
    .filter(item => (!status || item.status === status) && (!q || `${item.description} ${item.category} ${item.payee}`.toLowerCase().includes(q)));
  return { items, hasMore: false, pageSize: 50, expenses: { ...queueExpenses }, pending: 1, dead: queueExpenses.failed ? 1 : 0 };
}
function queueAction(body) {
  if (body.action === 'qaResetExpenses') {
    Object.assign(queueExpenses, { status: 'sent', failed: false, attempts: 0, lastError: '', canResend: false, nextTryAt: null, itemId: 7 });
    return [200, { ok: true }];
  }
  if (body.action === 'qaFailExpenses') {
    Object.assign(queueExpenses, { status: 'dead', failed: true, attempts: 5, lastError: 'Planilha ocupada. Tente novamente.', canResend: true, nextTryAt: null });
    return [200, { ok: true }];
  }
  if (body.action === 'resendQueueItem' && Number(body.id) === queueExpenses.itemId) {
    if (!queueExpenses.canResend) return [400, { error: 'Só dá para reenviar um item que falhou.' }];
    Object.assign(queueExpenses, { status: 'pending', failed: false, attempts: 0, lastError: '', canResend: false, itemId: queueExpenses.itemId + 1, nextTryAt: new Date(Date.now() + 60000).toISOString() });
    return [200, { resent: true, newItemId: queueExpenses.itemId }];
  }
  if (body.action === 'resendQueueItem') {
    const index = queueRemovals.findIndex(entry => entry.id === Number(body.id));
    if (index < 0) return [404, { error: 'Item não encontrado. Atualize a lista.' }];
    queueRemovals.splice(index, 1);
    return [200, { resent: true, newItemId: 99 }];
  }
  const sale = queueSales.find(entry => entry.id === body.id);
  if (body.action === 'resyncSale' && sale) {
    sale.sheetStatus = 'pending';
    sale.sheetError = null;
    sale.queue = { status: 'pending', attempts: 0, nextTryAt: new Date(Date.now() + 60000).toISOString(), lastError: '' };
    return [200, { sale }];
  }
  if (body.action === 'deleteSale' && sale) {
    queueSales.splice(queueSales.indexOf(sale), 1);
    return [200, { deleted: true }];
  }
  if (body.action === 'updateSale' && sale) {
    Object.assign(sale, { address: body.address, sellerName: body.sellerName, saleDate: body.saleDate, payment: body.payment, sheetStatus: 'pending', queue: { status: 'pending', attempts: 0, nextTryAt: new Date(Date.now() + 60000).toISOString(), lastError: '' } });
    return [200, { sale }];
  }
  return null;
}

function handle(req, res, url) {
  const send = (type, body, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', type); res.end(body); return true; };
  const json = body => send('application/json', JSON.stringify(body));
  if (url.pathname === '/api/config') return send('application/javascript', "window.APP_CONFIG = { supabaseUrl: 'https://mock.supabase.co', supabaseAnonKey: 'mock' };");
  if (url.pathname === '/vendor/supabase-2.120.0.js') return send('application/javascript', stub);
  if (url.pathname === '/api/admin-users') return json({ users });
  if (url.pathname === '/api/panel-login') return json({ ok: true });
  // QA_SALES_API=1: /api/sales-admin roda a função de verdade contra o Supabase das variáveis de ambiente
  // (use um banco local de teste, nunca o de produção). O usuário vem do token fictício acima (sub u-admin).
  if (url.pathname === '/api/sales-admin' && process.env.QA_SALES_API !== '1') {
    const view = url.searchParams.get('view');
    if (view === 'entries') return json(entriesView());
    if (view === 'pendingClosings') return json({ from: day(-29), today: day(0), days: [], count: 0 });
    if (view === 'sales') return json({ sales, total: sales.reduce((s, x) => s + x.total, 0) });
    if (view === 'products') return json({ products: mockProducts });
    if (view === 'people') return json({ people: peopleView(), isAdmin: true });
    if (view === 'receivables') return json(receivablesView());
    if (view === 'cashflow') return json(cashflowView());
    if (view === 'sheetQueue') return json(queueView(url));
    if (view === 'sheetExpenses') return json(expensesView(url));
    if (view === 'sheetLog') return json({ items: queueLog, hasMore: false, pageSize: 50 });
    if (view === 'expensesBackup') return json({ ok: true, failed: queueExpenses.failed, status: queueExpenses.status, available: true, sentAt: queueExpenses.sentAt, isAdmin: true, lastError: queueExpenses.lastError });
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch {}
        const [code, result] = importAction(body) || queueAction(body) || cashflowAction(body) || (PEOPLE_ACTIONS.includes(body.action) ? peopleAction(body) : receivablesAction(body));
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
  if (view === 'incoming') {
    // Notas de entrada fictícias do mês pedido (a 2ª já foi lançada em Despesas).
    const month = url.searchParams.get('month') || '';
    const incoming = [
      { key: '3526121370339500013055001000000501100000501'.padEnd(44, '0'), number: 501, series: '1', supplierName: 'Embalagens Paulista S.A.', supplierDocument: '12345678000190', value: 1840.5, issuedAt: `${month}-05T09:00:00`, status: 1, source: 'brasilnfe', manifestation: null, launch: null },
      { key: '3526121370339500013055001000000502100000502'.padEnd(44, '0'), number: 502, series: '1', supplierName: 'Água Pura Distribuidora Ltda', supplierDocument: '98765432000110', value: 960, issuedAt: `${month}-12T14:30:00`, status: 1, source: 'brasilnfe', manifestation: null, launch: { dueDates: [] } }
    ];
    return json({ notes: incoming, warnings: [], categories: [] });
  }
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
