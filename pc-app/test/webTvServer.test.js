'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createWebTvHub } = require('../src/webTv');
const { createWebTvServer, createWebTvService } = require('../src/webTvServer');

const RECEIVER_DIR = path.join(__dirname, '..', 'src', 'receiver');
const IMAGE_ID = 'c'.repeat(32);
const quiet = { warn() {}, error() {} };

async function start() {
  const tvs = [];
  const hub = createWebTvHub({
    findTvByTokenHash: (hash) => tvs.find((tv) => tv.tokenHash === hash) ?? null,
    idleFor: () => ({ id: IMAGE_ID, fit: 'cover' }),
    pollTimeoutMs: 100,
  });
  const server = createWebTvServer({
    hub,
    receiverDir: RECEIVER_DIR,
    readIdleImage: (id) => (id === IMAGE_ID ? Buffer.from([0xff, 0xd8, 0xff]) : null),
    logger: quiet,
  });
  const port = await server.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, url, { body, token } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') ?? '';
    return { res, json: type.includes('json') ? await res.json() : null };
  };
  return { hub, server, tvs, call, base };
}

test('serve a página da TV com CSP e sem cache; nada fora da lista', async (t) => {
  const { server, base } = await start();
  t.after(() => server.close());
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(await page.text(), /receiver\.js/);
  assert.equal((await fetch(`${base}/receiver.js`)).status, 200);
  assert.equal((await fetch(`${base}/../main.js`)).status, 404);
  assert.equal((await fetch(`${base}/index.html/../../main.js`)).status, 404);
});

test('fluxo HTTP: código, pareamento, mensagens, imagem e resposta da oferta', async (t) => {
  const { hub, server, tvs, call, base } = await start();
  t.after(() => server.close());

  const hello = await call('POST', '/api/hello', { body: {} });
  const { pairId, code } = hello.json.data;
  const found = hub.findPairing(code);
  const tv = { id: 'tv-1', name: 'Sala', tokenHash: found.tokenHash };
  tvs.push(tv);
  hub.confirmPairing(found.pairId, tv);
  const paired = await call('GET', `/api/pair?id=${pairId}`);
  assert.equal(paired.json.data.status, 'paired');
  const { token } = paired.json.data;

  assert.equal((await call('GET', '/api/events?client=pagina-0001')).res.status, 401);
  const events = await call('GET', '/api/events?client=pagina-0001', { token });
  assert.equal(events.json.data.name, 'Sala');
  assert.deepEqual(events.json.data.messages.map((m) => m.type), ['idle', 'hello']);

  const image = await fetch(`${base}/api/idle-image?id=${IMAGE_ID}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.equal((await call('GET', `/api/idle-image?id=${IMAGE_ID}`)).res.status, 401);
  assert.equal((await call('GET', '/api/idle-image?id=../x', { token })).res.status, 404);

  const offered = hub.offer(tv, 'v=0 oferta');
  const next = await call('GET', '/api/events?client=pagina-0001', { token });
  const [offer] = next.json.data.messages;
  assert.equal(offer.type, 'offer');
  const answered = await call('POST', '/api/answer', { token, body: { client: 'pagina-0001', id: offer.id, sdp: 'v=0 resposta' } });
  assert.equal(answered.json.ok, true);
  assert.deepEqual(await offered, { sdp: 'v=0 resposta' });

  const state = await call('POST', '/api/state', { token, body: { client: 'pagina-0001', state: 'active', stats: { fps: 30 } } });
  assert.equal(state.json.ok, true);
  assert.equal(hub.status(tv).casting, true);
  assert.equal((await call('POST', '/api/state', { token, body: { client: 'pagina-0001', state: 'hack' } })).res.status, 400);
  assert.equal((await call('PUT', '/api/state', { token })).res.status, 405);
});

test('corpo grande demais ou que não é JSON é recusado', async (t) => {
  const { server, call, hub, tvs, base } = await start();
  t.after(() => server.close());
  const { pairId, code } = hub.hello('x');
  const found = hub.findPairing(code);
  const tv = { id: 'tv-1', name: 'Sala', tokenHash: found.tokenHash };
  tvs.push(tv);
  hub.confirmPairing(found.pairId, tv);
  const { token } = await hub.waitPairing(pairId);
  const big = await call('POST', '/api/answer', { token, body: { sdp: 'x'.repeat(300 * 1024) } }).catch(() => null);
  assert.ok(big === null || big.res.status === 413);
  const res = await fetch(`${base}/api/state`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: '[1,2]',
  });
  assert.equal(res.status, 400);
});

test('serviço: liga na porta salva, lista os endereços e recusa a porta da página de configuração', async () => {
  let system = { webTv: { enabled: true, port: 0 }, remote: { port: 8780, customHost: 'paineis.local' } };
  const calls = [];
  const fakeServer = {
    listen: async (port) => { calls.push(['listen', port]); return port; },
    close: async () => { calls.push(['close']); },
  };
  const service = createWebTvService({
    systemStore: {
      load: () => system,
      updateWebTv: (changes) => { system = { ...system, webTv: { ...system.webTv, ...changes } }; },
    },
    server: fakeServer,
    interfaces: () => ({ Ethernet: [{ family: 'IPv4', internal: false, address: '10.0.0.20' }] }),
    hostname: () => 'pc',
    logger: quiet,
  });
  await service.apply();
  assert.deepEqual(service.info().urls, ['http://10.0.0.20:0', 'http://paineis.local:0']);
  await assert.rejects(service.configure({ port: 8780 }), /página de configuração/);
  await service.configure({ enabled: false });
  assert.equal(service.info().running, false);
  assert.deepEqual(service.info().urls, []);
  assert.deepEqual(calls.at(-1), ['close']);
});

test('serviço: porta ocupada vira mensagem amigável', async () => {
  const system = { webTv: { enabled: true, port: 8790 }, remote: { port: 8780, customHost: null } };
  const service = createWebTvService({
    systemStore: { load: () => system, updateWebTv() {} },
    server: {
      listen: async () => { throw Object.assign(new Error('busy'), { code: 'EADDRINUSE' }); },
      close: async () => {},
    },
    interfaces: () => ({}),
    logger: quiet,
  });
  await service.apply();
  assert.match(service.info().error, /8790 já está em uso/);
});
