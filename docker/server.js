// Servidor local que imita o Vercel: arquivos estáticos + funções em api/*.js.
// Só para desenvolvimento; não é usado em produção.
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(process.env.APP_ROOT || process.cwd());
const port = Number(process.env.PORT || 3000);
const qa = process.env.QA_MOCK === '1' ? require('./qa-mock') : null;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.svg': 'image/svg+xml' };
const blocked = /^(\.|\/(\.|supabase|apps-script|node_modules|docker|SETUP\.md|\.env))/;

// Cabeçalhos do vercel.json, sem HSTS nem upgrade-insecure-requests (o local é http).
let baseHeaders = {};
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  for (const h of (cfg.headers || []).find(x => x.source === '/(.*)')?.headers || []) {
    if (h.key === 'Strict-Transport-Security') continue;
    baseHeaders[h.key] = h.value.replace(/;?\s*upgrade-insecure-requests/, '');
  }
} catch {}

function wrap(res) {
  res.status = code => { res.statusCode = code; return res; };
  res.send = body => { res.end(typeof body === 'object' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body); return res; };
  res.json = body => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(body)); return res; };
  return res;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.statusCode = 400; return res.end('Bad request');
  }
  for (const [k, v] of Object.entries(baseHeaders)) res.setHeader(k, v);
  if (qa && qa.handle(req, res, url)) return;

  if (pathname.startsWith('/api/')) {
    const name = pathname.slice(5).replace(/\/+$/, '');
    const file = path.join(root, 'api', `${name}.js`);
    if (!/^[\w-]+$/.test(name) || !fs.existsSync(file)) { res.statusCode = 404; return res.end('Not found'); }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    req.query = Object.fromEntries(url.searchParams);
    req.body = raw;
    if ((req.headers['content-type'] || '').includes('json') && raw) { try { req.body = JSON.parse(raw); } catch {} }
    try {
      const mod = require(file);
      await (mod.default || mod)(req, wrap(res));
    } catch (e) {
      console.error(e);
      if (!res.headersSent) { res.statusCode = 500; res.end('Erro na função'); }
    }
    return;
  }

  // Resolve o caminho primeiro (inclusive "..%2f" já decodificado) e só depois confere
  // se ele está dentro da pasta e fora da lista de bloqueio.
  let file = path.resolve(root, '.' + path.posix.normalize('/' + (pathname === '/' ? 'index.html' : pathname)));
  // Como o rewrite do vercel.json: caminho sem extensão que não é arquivo é uma rota do painel.
  if (!pathname.includes('.') && !pathname.includes('\0') && !blocked.test(pathname) && !/^\/(assets|vendor|_vercel)\//.test(pathname) && !fs.existsSync(file)) file = path.join(root, 'index.html');
  const inside = path.relative(root, file);
  const rel = '/' + inside.split(path.sep).join('/');
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || pathname.includes('\0') ||
      blocked.test(rel) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.statusCode = 404; return res.end('Not found');
  }
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`Servindo ${root} em http://localhost:${port}`));
