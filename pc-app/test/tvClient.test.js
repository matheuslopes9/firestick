'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createTvClient, TvError } = require('../src/tvClient');

const TOKEN = 'ABCD2345';

/** Servidor falso que imita a API do app da TV. */
function startFakeTv() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, token: req.headers['x-tv-token'], body });
      const send = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
      };
      if (req.headers['x-tv-token'] !== TOKEN) {
        send(401, { ok: false, error: 'Código da TV inválido.' });
      } else if (req.url === '/api/status') {
        send(200, { ok: true, data: { mode: 'panels', ip: '10.0.0.2' } });
      } else if (req.url === '/api/cast/offer') {
        send(200, { ok: true, data: { sdp: 'v=0 answer' } });
      } else if (req.url === '/api/show') {
        send(400, { ok: false, error: 'URL inválida (use http:// ou https://).' });
      } else if (req.url === '/api/reload') {
        send(500, '<html>não é json</html>');
      } else if (req.url === '/api/resume') {
        setTimeout(() => send(200, { ok: true, data: null }), 300);
      } else {
        send(200, { ok: true, data: null });
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, requests }));
  });
}

describe('createTvClient', () => {
  let tv;

  before(async () => { tv = await startFakeTv(); });
  after(() => tv.server.close());

  const client = (overrides = {}, options = {}) =>
    createTvClient({ host: '127.0.0.1', port: tv.port, token: TOKEN, ...overrides }, options);

  test('status envia o token e devolve só o data', async () => {
    const status = await client().status();

    assert.deepEqual(status, { mode: 'panels', ip: '10.0.0.2' });
    assert.equal(tv.requests.at(-1).token, TOKEN);
  });

  test('castOffer envia o SDP em JSON e devolve a resposta', async () => {
    const answer = await client().castOffer('v=0 offer');

    assert.equal(answer.sdp, 'v=0 answer');
    const last = tv.requests.at(-1);
    assert.equal(last.method, 'POST');
    assert.deepEqual(JSON.parse(last.body), { sdp: 'v=0 offer' });
  });

  test('controle remoto envia step, pause e screen', async () => {
    await client().step(-1);
    assert.deepEqual({ url: tv.requests.at(-1).url, body: JSON.parse(tv.requests.at(-1).body) },
      { url: '/api/step', body: { delta: -1 } });
    await client().pause(true);
    assert.deepEqual(JSON.parse(tv.requests.at(-1).body), { paused: true });
    await client().showScreen(2);
    assert.deepEqual({ url: tv.requests.at(-1).url, body: JSON.parse(tv.requests.at(-1).body) },
      { url: '/api/screen', body: { index: 2 } });
  });

  test('setPanels e castStop usam POST com corpo JSON', async () => {
    await client().setPanels({ urls: ['https://a.local/'], rotateSec: 30 });
    assert.deepEqual(JSON.parse(tv.requests.at(-1).body).urls, ['https://a.local/']);

    await client().castStop();
    assert.equal(tv.requests.at(-1).url, '/api/cast/stop');
  });

  test('setDisplay envia o ajuste horizontal/vertical com moldura por padrão', async () => {
    await client().setDisplay({ horizontal: 95, vertical: 92 });
    const last = tv.requests.at(-1);
    assert.equal(last.url, '/api/display');
    assert.deepEqual(JSON.parse(last.body), { horizontal: 95, vertical: 92, guide: true });
  });

  test('token errado vira mensagem orientando a ver o código na TV', async () => {
    await assert.rejects(client({ token: 'ERRADO00' }).status(), (err) => {
      assert.ok(err instanceof TvError);
      assert.equal(err.status, 401);
      assert.match(err.message, /Código da TV incorreto/);
      return true;
    });
  });

  test('erro de negócio da TV é repassado', async () => {
    await assert.rejects(client().show('x'), /URL inválida/);
  });

  test('resposta que não é JSON vira erro legível', async () => {
    await assert.rejects(client().reload(), /Resposta inesperada da TV \(HTTP 500\)/);
  });

  test('timeout e TV desligada viram TvError com status 0', async () => {
    await assert.rejects(client({}, { timeoutMs: 50 }).resume(), (err) => {
      assert.equal(err.status, 0);
      assert.match(err.message, /tempo esgotado/);
      return true;
    });
    await assert.rejects(client({ port: 1 }).ping(), /Não foi possível falar com a TV/);
  });
});
