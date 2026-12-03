module.exports = function handler(request, response) {
  response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    response.status(405).send('window.APP_CONFIG = null;');
    return;
  }

  // Só valores públicos: a URL do projeto e a chave anon (protegida pelas políticas RLS).
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl)) {
    response.status(503).send('window.APP_CONFIG = null;');
    return;
  }

  response.status(200).send(`window.APP_CONFIG = Object.freeze(${JSON.stringify({ supabaseUrl, supabaseAnonKey })});`);
};
