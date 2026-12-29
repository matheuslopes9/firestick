'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createWebServer, isAllowedHost, parseCookies, publicFiles, webIndex } = require('../src/webServer');

const INDEX = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'">
<title>TV</title><link rel="stylesheet" href="styles.css"></head>
<body><script src="ui.js"></script><script src="app.js"></script></body></html>`;

function rendererDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvp-web-'));
  fs.writeFileSync(path.join(dir, 'index.html'), INDEX);
  for (const name of ['styles.css', 'ui.js', 'app.js', 'login.html', 'login.js', 'web-api.js', 'secret.txt']) {
    fs.writeFileSync(path.join(dir, name), `/* ${name} */`);
  }
  return dir;
}

const silent = { warn() {}, error() {} };

async function startServer(overrides = {}) {
  let password = 'certa123';
  const calls = [];
  const server = createWebServer({
    rendererDir: rendererDir(),
    hasPassword: () => password !== null,
    checkPassword: (value) => value === password,
    isAllowed: (method) => ['getState', 'boom'].includes(method),
    call: async (method, args, session) => {
      calls.push({ method, args, sessionId: session.id });
      if (method === 'boom') {
        throw new Error('Falhou do jeito esperado.');
      }
      return { method, args };
    },
    logger: silent,
    ...overrides,
  });
  const port = await server.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  return {
    server,
    calls,
    base,
    setPassword: (value) => { password = value; },
    close: () => server.close(),
  };
}

const post = (url, body, headers = {}) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-TV-Painel': '1', ...headers },
  body: JSON.stringify(body ?? {}),
  redirect: 'manual',
});

async function login(base, password = 'certa123') {
  const res = await post(`${base}/api/login`, { password });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? null;
  return { res, cookie, body: await res.json() };
}

test('webIndex injects the web bridge first and allows same-origin fetch', () => {
  const html = webIndex(INDEX);
  assert.ok(html.indexOf('web-api.js') < html.indexOf('ui.js'));
  assert.match(html, /connect-src 'self'/);
  assert.match(html, /rel="icon"/);
});

test('publicFiles lists index scripts/styles plus login files only', () => {
  assert.deepEqual([...publicFiles(INDEX)].sort(),
    ['app.js', 'login.html', 'login.js', 'logo.svg', 'styles.css', 'ui.js', 'web-api.js']);
});

test('parseCookies reads simple cookie headers', () => {
  assert.deepEqual(parseCookies('a=1; tvp_session=abc'), { a: '1', tvp_session: 'abc' });
  assert.deepEqual(parseCookies(undefined), {});
});

test('index redirects to login without a session and opens after login', async (t) => {
  const app = await startServer();
  t.after(app.close);

  const anonymous = await fetch(`${app.base}/`, { redirect: 'manual' });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/login.html');

  const { res, cookie } = await login(app.base);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);

  const page = await fetch(`${app.base}/`, { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await page.text(), /web-api\.js/);
});

test('wrong password is rejected and repeated failures lock the IP', async (t) => {
  let clock = 1_000_000;
  const app = await startServer({ now: () => clock });
  t.after(app.close);

  for (let i = 0; i < 5; i++) {
    const { res, body } = await login(app.base, 'errada');
    assert.equal(res.status, 401);
    assert.equal(body.error, 'Senha incorreta.');
  }
  const locked = await login(app.base);
  assert.equal(locked.res.status, 429);
  assert.match(locked.body.error, /Muitas tentativas/);

  clock += 61_000;
  const after = await login(app.base);
  assert.equal(after.res.status, 200);
});

test('login without a configured password explains how to set one', async (t) => {
  const app = await startServer();
  t.after(app.close);
  app.setPassword(null);
  const { res, body } = await login(app.base, 'qualquer');
  assert.equal(res.status, 409);
  assert.match(body.error, /aba Sistema/);
  const session = await (await fetch(`${app.base}/api/session`)).json();
  assert.deepEqual(session.data, { authenticated: false, hasPassword: false });
});

test('API calls need a session, the custom header and an allowed method', async (t) => {
  const app = await startServer();
  t.after(app.close);
  const { cookie } = await login(app.base);

  assert.equal((await post(`${app.base}/api/call/getState`, { args: [] })).status, 401);
  assert.equal((await post(`${app.base}/api/call/getState`, {}, { cookie, 'X-TV-Painel': '' })).status, 403);
  assert.equal((await post(`${app.base}/api/call/getState`, {}, { cookie, Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post(`${app.base}/api/call/castOffer`, {}, { cookie })).status, 404);

  const ok = await post(`${app.base}/api/call/getState`, { args: [1, 'x'] }, { cookie, Origin: app.base });
  assert.deepEqual(await ok.json(), { ok: true, data: { method: 'getState', args: [1, 'x'] } });

  const failed = await post(`${app.base}/api/call/boom`, {}, { cookie });
  assert.deepEqual(await failed.json(), { ok: false, error: 'Falhou do jeito esperado.' });
  assert.equal(app.calls.length, 2);
});

test('each browser session keeps its own data object', async (t) => {
  const app = await startServer();
  t.after(app.close);
  const first = await login(app.base);
  const second = await login(app.base);
  await post(`${app.base}/api/call/getState`, {}, { cookie: first.cookie });
  await post(`${app.base}/api/call/getState`, {}, { cookie: second.cookie });
  assert.notEqual(app.calls[0].sessionId, app.calls[1].sessionId);
});

test('logout and endSessions invalidate cookies', async (t) => {
  const app = await startServer();
  t.after(app.close);
  const a = await login(app.base);
  const b = await login(app.base);
  const c = await login(app.base);

  await post(`${app.base}/api/logout`, {}, { cookie: a.cookie });
  assert.equal((await post(`${app.base}/api/call/getState`, {}, { cookie: a.cookie })).status, 401);

  const keepId = b.cookie.split('=')[1];
  app.server.endSessions(keepId);
  assert.equal((await post(`${app.base}/api/call/getState`, {}, { cookie: b.cookie })).status, 200);
  assert.equal((await post(`${app.base}/api/call/getState`, {}, { cookie: c.cookie })).status, 401);
});

test('only listed files are served (no traversal, no other files)', async (t) => {
  const app = await startServer();
  t.after(app.close);
  assert.equal((await fetch(`${app.base}/ui.js`)).status, 200);
  assert.equal((await fetch(`${app.base}/login.html`)).status, 200);
  assert.equal((await fetch(`${app.base}/secret.txt`)).status, 404);
  assert.equal((await fetch(`${app.base}/..%2Fpackage.json`)).status, 404);
  assert.equal((await fetch(`${app.base}/sub/ui.js`)).status, 404);
  const css = await fetch(`${app.base}/styles.css`);
  assert.equal(css.headers.get('x-content-type-options'), 'nosniff');
  assert.match(css.headers.get('content-type'), /text\/css/);
});

test('oversized and malformed bodies are rejected', async (t) => {
  const app = await startServer();
  t.after(app.close);
  const { cookie } = await login(app.base);
  const bad = await fetch(`${app.base}/api/call/getState`, {
    method: 'POST', headers: { 'X-TV-Painel': '1', cookie }, body: '{nope',
  });
  assert.equal(bad.status, 400);
  // Logado, cabe a imagem da tela de descanso (~4 MB em base64); acima de 6 MB, não.
  const image = await post(`${app.base}/api/call/getState`, { args: ['x'.repeat(600 * 1024)] }, { cookie });
  assert.equal(image.status, 200);
  const huge = await post(`${app.base}/api/call/getState`, { args: ['x'.repeat(7 * 1024 * 1024)] }, { cookie })
    .catch(() => ({ status: 413 }));
  assert.equal(huge.status, 413);
  // Sem login o teto continua pequeno.
  const bigLogin = await post(`${app.base}/api/login`, { password: 'x'.repeat(600 * 1024) })
    .catch(() => ({ status: 413 }));
  assert.equal(bigLogin.status, 413);
  assert.equal((await fetch(`${app.base}/`, { method: 'PUT' })).status, 405);
});

test('a burst of parallel logins cannot get past the lock', async (t) => {
  const app = await startServer();
  t.after(app.close);
  const results = await Promise.all(Array.from({ length: 12 }, () => login(app.base, 'errada')));
  const statuses = results.map((r) => r.res.status);
  assert.ok(statuses.filter((s) => s === 401).length <= 5, `401 demais: ${statuses}`);
  assert.ok(statuses.every((s) => s === 401 || s === 429));
  assert.equal((await login(app.base)).res.status, 429); // a certa também espera
});

test('requests with a foreign Host header are refused (DNS rebinding)', async (t) => {
  const app = await startServer({ ownHostnames: () => ['PC-CONTROLE', 'paineis.empresa.local', null] });
  t.after(app.close);
  const { port } = new URL(app.base);
  const statusFor = (host) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/login.html', headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(await statusFor('evil.example'), 421);
  assert.equal(await statusFor(`10.0.0.7:${port}`), 200);
  assert.equal(await statusFor(`pc-controle:${port}`), 200);
  assert.equal(await statusFor(`paineis.empresa.local:${port}`), 200); // DNS personalizado
  assert.equal(await statusFor(`localhost:${port}`), 200);
  // Só o nome exato: um domínio de fora que começa com o nome do PC não passa.
  assert.equal(await statusFor('pc-controle.site-malicioso.com'), 421);
  assert.equal(await statusFor('paineis.empresa.local.site-malicioso.com'), 421);
});

test('isAllowedHost handles IPv6 and empty hosts', () => {
  assert.equal(isAllowedHost('[::1]:8780', []), true);
  assert.equal(isAllowedHost('', []), false);
  assert.equal(isAllowedHost('rebind.attacker.net', ['pc']), false);
});

test('JSON bodies that are not objects are rejected with 400', async (t) => {
  const app = await startServer();
  t.after(app.close);
  const res = await fetch(`${app.base}/api/login`, {
    method: 'POST', headers: { 'X-TV-Painel': '1' }, body: 'null',
  });
  assert.equal(res.status, 400);
});

test('listen rejects when the port is taken', async (t) => {
  const app = await startServer();
  t.after(app.close);
  const port = Number(new URL(app.base).port);
  const other = createWebServer({
    rendererDir: rendererDir(), hasPassword: () => true, checkPassword: () => true,
    isAllowed: () => true, call: async () => null, logger: silent,
  });
  await assert.rejects(other.listen(port, '127.0.0.1'), { code: 'EADDRINUSE' });
});
