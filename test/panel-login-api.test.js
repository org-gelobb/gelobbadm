const test = require('node:test');
const assert = require('node:assert');

const state = {};
function reset() {
  Object.assign(state, { user: { id: 'u1', email: 'ana@x.com' }, profiles: [{ user_id: 'u1', full_name: 'Ana Souza' }], log: [], failInsert: false });
}

// Só o que o endpoint usa do supabase-js.
const fakeClient = {
  auth: { getUser: async token => (token.endsWith('.ok')
    ? { data: { user: state.user }, error: null }
    : { data: { user: null }, error: { status: 401 } }) },
  from(table) {
    const filters = [];
    const rows = () => (table === 'user_profiles' ? state.profiles : state.log).filter(row => filters.every(([c, v]) => row[c] === v));
    const query = {
      select: () => query,
      eq: (column, value) => { filters.push([column, value]); return query; },
      limit: async () => ({ data: rows(), error: null }),
      maybeSingle: async () => ({ data: rows()[0] || null, error: null }),
      insert: async list => {
        if (state.failInsert) return { error: { code: '42501' } };
        state.log.push(...list);
        return { error: null };
      }
    };
    return query;
  }
};
const sdkPath = require.resolve('@supabase/supabase-js');
require.cache[sdkPath] = { id: sdkPath, filename: sdkPath, loaded: true, exports: { createClient: () => fakeClient } };
const handler = require('../api/panel-login');

const token = (claims, suffix = 'ok') => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${suffix}`;
const google = { session_id: 's1', amr: [{ method: 'oauth' }], app_metadata: { providers: ['google'] } };

async function call(bearer, method = 'POST') {
  const response = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; }
  };
  const headers = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1', 'user-agent': 'Navegador' };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  await handler({ method, headers }, response);
  return response;
}

test('um login Google gera uma linha só, mesmo recarregando a página', async () => {
  reset();
  assert.equal((await call(token(google))).code, 200);
  await call(token({ ...google, iat: 999 }));
  assert.equal(state.log.length, 1);
  const [row] = state.log;
  assert.deepEqual([row.entity_type, row.entity_id, row.action, row.actor_email, row.label], ['panel_login', 's1', 'login', 'ana@x.com', 'Ana Souza']);
  assert.deepEqual(row.meta, { ip: '203.0.113.7', user_agent: 'Navegador' });
  await call(token({ ...google, session_id: 's2' }));
  assert.equal(state.log.length, 2);
});

test('sessão que não é Google e conta sem perfil ficam como barradas', async () => {
  reset();
  await call(token({ session_id: 's1', amr: [{ method: 'password' }] }));
  state.profiles = [];
  await call(token({ ...google, session_id: 's2' }));
  assert.deepEqual(state.log.map(row => [row.action, row.meta.reason]), [['login_blocked', 'nao_google'], ['login_blocked', 'sem_perfil']]);
});

test('token inválido ou ausente não grava nada', async () => {
  reset();
  assert.equal((await call(token(google, 'falso'))).code, 401);
  assert.equal((await call(null)).code, 401);
  assert.equal((await call(token(google), 'GET')).code, 405);
  assert.equal(state.log.length, 0);
});

test('falha ao gravar não devolve erro ao painel', async () => {
  reset();
  state.failInsert = true;
  assert.equal((await call(token(google))).code, 200);
});
