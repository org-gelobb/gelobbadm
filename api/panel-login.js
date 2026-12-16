// Registra no Histórico de alterações quem entrou no painel e quem foi barrado. O painel chama ao abrir
// com uma sessão; o servidor decide o que aconteceu a partir do token e do perfil (nada vem do corpo).
// Uma linha por sessão: recarregar a página ou renovar o token mantém o mesmo session_id.
const { createClient } = require('@supabase/supabase-js');
const { recordAudit } = require('./_lib/audit');

const options = { auth: { persistSession: false, autoRefreshToken: false } };

function readTokenClaims(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) || {};
  } catch {
    return {};
  }
}

function isGoogleSession(claims) {
  if (!Array.isArray(claims.amr)) return false;
  const usedOAuth = claims.amr.some(entry => entry && entry.method === 'oauth');
  const providers = claims.app_metadata && Array.isArray(claims.app_metadata.providers) ? claims.app_metadata.providers : [];
  return usedOAuth && providers.includes('google');
}

module.exports = async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return response.status(405).json({ error: 'Método não permitido.' });
  }
  const match = (request.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
  if (!match) return response.status(401).json({ error: 'Faça login para continuar.' });

  try {
    const url = process.env.SUPABASE_URL;
    const { data: authData, error: authError } = await createClient(url, process.env.SUPABASE_ANON_KEY, options).auth.getUser(match[1]);
    if (authError && authError.status !== 401 && authError.status !== 403) throw authError;
    if (authError || !authData.user) return response.status(401).json({ error: 'Sua sessão expirou. Entre novamente.' });

    const client = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, options);
    const user = authData.user;
    const claims = readTokenClaims(match[1]);
    const { data: profile, error: profileError } = await client
      .from('user_profiles')
      .select('full_name, username, email')
      .eq('user_id', user.id)
      .maybeSingle();
    if (profileError) throw profileError;

    let reason = '';
    if (!isGoogleSession(claims)) reason = 'nao_google';
    else if (!profile) reason = 'sem_perfil';
    const action = reason ? 'login_blocked' : 'login';
    const sessionId = String(claims.session_id || `${user.id}:${claims.iat || ''}`);

    const { data: known, error: knownError } = await client
      .from('audit_log')
      .select('id')
      .eq('entity_type', 'panel_login')
      .eq('entity_id', sessionId)
      .eq('action', action)
      .limit(1);
    if (knownError) throw knownError;
    if (!known.length) {
      // x-forwarded-for é preenchido pela Vercel; o primeiro endereço é o do navegador.
      const ip = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim();
      await recordAudit(client, { id: user.id, email: user.email }, {
        area: 'access',
        entityType: 'panel_login',
        entityId: sessionId,
        action,
        label: (profile && (profile.full_name || profile.username)) || user.email || '',
        meta: {
          ip: ip.slice(0, 64) || null,
          user_agent: String(request.headers['user-agent'] || '').slice(0, 200) || null,
          ...(reason ? { reason } : {})
        }
      });
    }
    return response.status(200).json({ ok: true });
  } catch (error) {
    console.error('Panel access log failed:', error && error.code, error && error.message);
    return response.status(500).json({ error: 'Não foi possível registrar o acesso.' });
  }
};
