const { createClient } = require('@supabase/supabase-js');
const { recordAudit } = require('./_lib/audit');

const permissionKeys = ['finance', 'invoice', 'people', 'suppliers'];
const profileColumns = 'user_id, email, username, is_admin, permissions, full_name, birth_date, profile_photo_path';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const usernamePattern = /^[\p{L}\p{N} ._-]{3,50}$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createClients() {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const missing = [
    ['SUPABASE_URL', url],
    ['SUPABASE_ANON_KEY', anonKey],
    ['SUPABASE_SERVICE_ROLE_KEY', serviceRoleKey]
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) {
    const error = new Error(`Variáveis ausentes no Vercel: ${missing.join(', ')}.`);
    error.publicDetail = error.message;
    throw error;
  }

  return {
    authClient: createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } }),
    adminClient: createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  };
}

function sendError(response, status, message) {
  response.status(status).json({ error: message });
}

// O token já foi validado pelo Supabase em getUser; aqui só lemos as declarações dele.
function readTokenClaims(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function isGoogleSession(claims) {
  if (!claims || !Array.isArray(claims.amr)) return false;
  const usedOAuth = claims.amr.some(entry => entry && entry.method === 'oauth');
  const providers = claims.app_metadata && Array.isArray(claims.app_metadata.providers)
    ? claims.app_metadata.providers
    : [];
  return usedOAuth && providers.includes('google');
}

async function getAdminContext(request, response, clients) {
  const authorization = request.headers.authorization || '';
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
  if (!match) {
    sendError(response, 401, 'Faça login para continuar.');
    return null;
  }

  const { data: authData, error: authError } = await clients.authClient.auth.getUser(match[1]);
  if (authError && authError.status !== 401 && authError.status !== 403) {
    authError.publicDetail = `Falha ao validar o login no Supabase: ${authError.message}`;
    throw authError;
  }
  if (authError || !authData.user) {
    sendError(response, 401, 'Sua sessão expirou. Entre novamente.');
    return null;
  }
  if (!isGoogleSession(readTokenClaims(match[1]))) {
    sendError(response, 401, 'Entre com a sua conta Google.');
    return null;
  }

  const { data: profile, error: profileError } = await clients.adminClient
    .from('user_profiles')
    .select('user_id, is_admin')
    .eq('user_id', authData.user.id)
    .maybeSingle();
  if (profileError) throw profileError;
  if (!profile || !profile.is_admin) {
    sendError(response, 403, 'Somente administradores podem gerenciar usuários.');
    return null;
  }

  return { user: authData.user, profile };
}

function auditActor(context) {
  return { id: context.user.id, email: context.user.email || '' };
}

function parsePermissions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const permissions = {};
  for (const key of permissionKeys) {
    if (typeof value[key] !== 'boolean') return null;
    permissions[key] = value[key];
  }
  return permissions;
}

// Busca o usuário alvo e recusa alterações em administradores ou na própria conta.
async function getEditableTarget(response, clients, context, userId) {
  if (typeof userId !== 'string' || !uuidPattern.test(userId)) {
    sendError(response, 400, 'Usuário inválido.');
    return null;
  }
  if (userId === context.user.id) {
    sendError(response, 400, 'Não é possível alterar ou excluir a própria conta.');
    return null;
  }
  const { data: target, error } = await clients.adminClient
    .from('user_profiles')
    .select('user_id, is_admin, permissions, email, username')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  if (!target) {
    sendError(response, 404, 'Usuário não encontrado.');
    return null;
  }
  if (target.is_admin) {
    sendError(response, 403, 'Administradores só podem ser alterados diretamente no Supabase.');
    return null;
  }
  return target;
}

module.exports = async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');

  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(request.method)) {
    response.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    sendError(response, 405, 'Método não permitido.');
    return;
  }
  if (request.method !== 'GET' && !/^application\/json\b/i.test(request.headers['content-type'] || '')) {
    sendError(response, 415, 'Formato de requisição inválido.');
    return;
  }

  let clients;
  let context = null;
  let step = 'configuração';
  try {
    clients = createClients();
    step = 'verificação do administrador';
    context = await getAdminContext(request, response, clients);
    if (!context) return;
    step = request.method === 'POST' ? 'liberação do acesso' : 'gerenciamento do usuário';

    if (request.method === 'GET') {
      const { data, error } = await clients.adminClient
        .from('user_profiles')
        .select(profileColumns)
        .order('username');
      if (error) throw error;
      response.status(200).json({ users: data });
      return;
    }

    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};

    if (request.method === 'POST') {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const permissions = parsePermissions(body.permissions);
      if (email.length > 254 || !emailPattern.test(email)) {
        sendError(response, 400, 'Informe um e-mail válido.');
        return;
      }
      if (!usernamePattern.test(username)) {
        sendError(response, 400, 'O nome de usuário deve ter entre 3 e 50 caracteres (letras, números, espaço, ponto, hífen ou sublinhado).');
        return;
      }
      if (!permissions) {
        sendError(response, 400, 'As permissões enviadas são inválidas.');
        return;
      }

      step = 'verificação de duplicidade';
      const [byEmail, byUsername] = await Promise.all([
        clients.adminClient.from('user_profiles').select('user_id').eq('email', email).limit(1),
        clients.adminClient.from('user_profiles').select('user_id').eq('username', username).limit(1)
      ]);
      if (byEmail.error) throw byEmail.error;
      if (byUsername.error) throw byUsername.error;
      if (byEmail.data.length || byUsername.data.length) {
        sendError(response, 409, 'Já existe uma conta com esse nome de usuário ou e-mail.');
        return;
      }

      // Cria a conta sem senha e sem enviar e-mail. O e-mail fica confirmado para que o
      // Supabase vincule automaticamente o login do Google com o mesmo endereço.
      const { data: created, error: createError } = await clients.adminClient.auth.admin.createUser({
        email,
        email_confirm: true,
        user_metadata: { username }
      });
      if (createError) {
        console.error('Create user failed:', createError.message);
        sendError(response, 422, `Não foi possível liberar esse e-mail. Resposta do Supabase: ${String(createError.message || '').slice(0, 200)}`);
        return;
      }

      step = 'gravação das permissões do perfil';
      const { data: profile, error: profileError } = await clients.adminClient
        .from('user_profiles')
        .update({ username, permissions })
        .eq('user_id', created.user.id)
        .select(profileColumns)
        .single();
      if (profileError) {
        const { error: deleteError } = await clients.adminClient.auth.admin.deleteUser(created.user.id);
        if (deleteError) console.error('Failed to remove incomplete user:', deleteError.message);
        throw profileError;
      }

      await recordAudit(clients.adminClient, auditActor(context), {
        entityType: 'user', entityId: created.user.id, label: username, action: 'create',
        after: { email, username, permissions }, meta: { email }
      });
      response.status(201).json({ user: profile });
      return;
    }

    const target = await getEditableTarget(response, clients, context, body.userId);
    if (!target) return;

    if (request.method === 'PATCH') {
      if (!permissionKeys.includes(body.area) || typeof body.allowed !== 'boolean') {
        sendError(response, 400, 'A permissão enviada é inválida.');
        return;
      }

      const permissions = parsePermissions({
        ...Object.fromEntries(permissionKeys.map(key => [key, Boolean(target.permissions && target.permissions[key])])),
        [body.area]: body.allowed
      });
      const { data: user, error } = await clients.adminClient
        .from('user_profiles')
        .update({ permissions })
        .eq('user_id', target.user_id)
        .select('user_id, permissions')
        .single();
      if (error) throw error;
      const before = Boolean(target.permissions && target.permissions[body.area]);
      if (before !== body.allowed) {
        await recordAudit(clients.adminClient, auditActor(context), {
          entityType: 'user', entityId: target.user_id, label: target.username || target.email || '',
          field: `permissions.${body.area}`, before, after: body.allowed, meta: { email: target.email }
        });
      }
      response.status(200).json({ user });
      return;
    }

    // DELETE: remove a conta e encerra imediatamente todas as sessões dela.
    const { error: deleteError } = await clients.adminClient.auth.admin.deleteUser(target.user_id);
    if (deleteError) {
      if (deleteError.status === 404) {
        sendError(response, 404, 'Usuário não encontrado.');
        return;
      }
      throw deleteError;
    }
    await recordAudit(clients.adminClient, auditActor(context), {
      entityType: 'user', entityId: target.user_id, label: target.username || target.email || '', action: 'delete',
      before: { email: target.email, username: target.username, permissions: target.permissions }, meta: { email: target.email }
    });
    response.status(200).json({ deleted: true });
  } catch (error) {
    console.error('User management request failed:', step, error);
    if (response.headersSent) return;
    // Só chega às etapas com Supabase quem enviou um login válido; o detalhe não contém chaves.
    const reachedSupabase = step !== 'configuração';
    const rawDetail = error && (error.publicDetail || (reachedSupabase && [error.code, error.message, error.hint].filter(Boolean).join(' · ')));
    const detail = typeof rawDetail === 'string' ? rawDetail.slice(0, 300) : '';
    sendError(response, 500, detail
      ? `Erro na etapa "${step}": ${detail}`
      : 'Não foi possível concluir a operação. Tente novamente.');
  }
};
