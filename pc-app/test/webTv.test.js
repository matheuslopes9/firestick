'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createWebTvHub, hashToken, normalizeCode, cleanStats, frameBlockReason, PAIRING_TTL_MS,
} = require('../src/webTv');

function setup({ pollTimeoutMs = 50, answerTimeoutMs = 50 } = {}) {
  let clock = 1_000_000;
  const tvs = [];
  const idle = new Map();
  const hub = createWebTvHub({
    findTvByTokenHash: (hash) => tvs.find((tv) => tv.tokenHash === hash) ?? null,
    idleFor: (id) => idle.get(id) ?? { id: null, fit: 'cover' },
    now: () => clock,
    pollTimeoutMs,
    answerTimeoutMs,
  });
  const tick = (ms) => { clock += ms; };
  /** Pareia uma TV do começo ao fim e devolve o token que o navegador guardaria. */
  async function pair(name = 'Recepção') {
    const { pairId, code } = hub.hello('10.0.0.9');
    const waiting = hub.waitPairing(pairId);
    const found = hub.findPairing(code.toLowerCase());
    const tv = { id: `tv-${tvs.length + 1}`, name, tokenHash: found.tokenHash };
    tvs.push(tv);
    hub.confirmPairing(found.pairId, tv);
    const result = await waiting;
    return { tv, token: result.token, result };
  }
  return { hub, tvs, idle, tick, pair };
}

test('normalizeCode aceita minúsculas, espaço e hífen', () => {
  assert.equal(normalizeCode(' abc-23 4 '), 'ABC234');
});

test('pareamento: código na TV, PC confirma, a página recebe o token', async () => {
  const { hub, pair } = setup();
  const { tv, token, result } = await pair();
  assert.equal(result.status, 'paired');
  assert.equal(result.name, 'Recepção');
  assert.equal(hashToken(token), tv.tokenHash);
  assert.equal(hub.authenticate(token).id, tv.id);
});

test('código usa só letras/números fáceis de ler e não se repete', () => {
  const { hub } = setup();
  const codes = new Set();
  for (let i = 0; i < 40; i++) {
    const { code } = hub.hello(`10.0.0.${i}`);
    assert.match(code, /^[A-HJKMNP-Z2-9]{6}$/);
    codes.add(code);
  }
  assert.equal(codes.size, 40);
});

test('código errado, mal digitado ou vencido é recusado', async () => {
  const { hub, tick } = setup();
  assert.throws(() => hub.findPairing('12'), /6 letras/);
  assert.throws(() => hub.findPairing('ZZZZZZ'), /não encontrado/);
  const { code, pairId } = hub.hello('1.1.1.1');
  tick(PAIRING_TTL_MS + 1);
  assert.throws(() => hub.findPairing(code), /não encontrado/);
  assert.deepEqual(await hub.waitPairing(pairId), { status: 'expired' });
});

test('long-poll do código vence com pending e entrega o token se o PC confirmar entre dois pedidos', async () => {
  const { hub, tvs } = setup();
  const { pairId, code } = hub.hello('1.1.1.1');
  assert.deepEqual(await hub.waitPairing(pairId), { status: 'pending' });
  const found = hub.findPairing(code);
  const tv = { id: 'tv-1', name: 'Sala', tokenHash: found.tokenHash };
  tvs.push(tv);
  hub.confirmPairing(found.pairId, tv);
  const result = await hub.waitPairing(pairId);
  assert.equal(result.status, 'paired');
  // O token só é entregue uma vez.
  assert.deepEqual(await hub.waitPairing(pairId), { status: 'expired' });
});

test('cada IP tem no máximo 5 códigos abertos (o mais antigo cai)', () => {
  const { hub } = setup();
  const first = hub.hello('9.9.9.9');
  for (let i = 0; i < 5; i++) {
    hub.hello('9.9.9.9');
  }
  assert.throws(() => hub.findPairing(first.code), /não encontrado/);
});

test('token desconhecido ou de TV removida dá 401', async () => {
  const { hub, tvs, pair } = setup();
  assert.throws(() => hub.authenticate('curto'), (err) => err.status === 401);
  const { token } = await pair();
  tvs.length = 0;
  assert.throws(() => hub.authenticate(token), (err) => err.status === 401);
});

test('primeiro pedido da página recebe o nome e a tela de descanso atual', async () => {
  const { hub, idle, pair } = setup();
  const { tv } = await pair();
  idle.set(tv.id, { id: 'a'.repeat(32), fit: 'contain' });
  const messages = await hub.poll(tv, 'pagina-0001');
  assert.deepEqual(messages, [
    { type: 'idle', id: 'a'.repeat(32), fit: 'contain' },
    { type: 'hello', name: 'Recepção' },
  ]);
  assert.equal(hub.isOnline(tv.id), true);
  // Sem nada novo, o pedido seguinte espera e volta vazio.
  assert.deepEqual(await hub.poll(tv, 'pagina-0001'), []);
});

test('imagem de descanso nova chega para a página que está esperando (e só se mudou)', async () => {
  const { hub, idle, pair } = setup({ pollTimeoutMs: 500 });
  const { tv } = await pair();
  await hub.poll(tv, 'pagina-0001');
  const waiting = hub.poll(tv, 'pagina-0001');
  hub.refreshIdle([tv.id]); // igual ao que ela já tem: nada
  idle.set(tv.id, { id: 'b'.repeat(32), fit: 'cover' });
  hub.refreshIdle([tv.id]);
  assert.deepEqual(await waiting, [{ type: 'idle', id: 'b'.repeat(32), fit: 'cover' }]);
});

test('transmissão: oferta vai pela fila, a resposta volta para o PC e o status mostra AO VIVO', async () => {
  const { hub, pair } = setup({ pollTimeoutMs: 500, answerTimeoutMs: 500 });
  const { tv } = await pair();
  await hub.poll(tv, 'pagina-0001');
  const waiting = hub.poll(tv, 'pagina-0001');
  const offered = hub.offer(tv, 'v=0 oferta');
  const [message] = await waiting;
  assert.equal(message.type, 'offer');
  assert.equal(message.sdp, 'v=0 oferta');
  assert.equal(hub.status(tv).casting, true);
  hub.answer(tv, 'pagina-0001', { id: message.id, sdp: 'v=0 resposta' });
  assert.deepEqual(await offered, { sdp: 'v=0 resposta' });
  hub.report(tv, 'pagina-0001', { state: 'active', stats: { fps: 29.6, width: 1280, codec: 'H264', extra: 'x' } });
  const status = hub.status(tv);
  assert.equal(status.kind, 'web');
  assert.equal(status.casting, true);
  assert.equal(status.castStats.fps, 30);
  assert.equal(status.castStats.extra, undefined);
  hub.castStop(tv);
  assert.equal(hub.status(tv).casting, false);
  assert.deepEqual(await hub.poll(tv, 'pagina-0001'), [{ type: 'stop' }]);
});

test('erro do navegador, resposta atrasada e TV offline viram mensagens claras', async () => {
  const { hub, pair, tick } = setup({ pollTimeoutMs: 20, answerTimeoutMs: 20 });
  const { tv } = await pair();
  await assert.rejects(hub.offer(tv, 'v=0'), /offline/);
  await hub.poll(tv, 'pagina-0001');
  const rejected = hub.offer(tv, 'v=0');
  const [offerMessage] = await hub.poll(tv, 'pagina-0001');
  hub.answer(tv, 'pagina-0001', { id: offerMessage.id, error: 'sem WebRTC' });
  await assert.rejects(rejected, /não aceitou o vídeo: sem WebRTC/);
  await assert.rejects(hub.offer(tv, 'v=0'), /não respondeu a tempo/);
  assert.throws(() => hub.answer(tv, 'pagina-0001', { id: 'velha', sdp: 'x' }), (err) => err.status === 409);
  tick(60_000);
  assert.throws(() => hub.status(tv), /offline/);
});

test('outra aba com o mesmo token assume; a antiga recebe replaced e não responde mais', async () => {
  const { hub, pair } = setup({ pollTimeoutMs: 500 });
  const { tv } = await pair();
  await hub.poll(tv, 'aba-antiga-1');
  const old = hub.poll(tv, 'aba-antiga-1');
  const fresh = await hub.poll(tv, 'aba-nova-0001');
  assert.deepEqual(await old, [{ type: 'replaced' }]);
  assert.equal(fresh.at(-1).type, 'hello');
  assert.throws(() => hub.report(tv, 'aba-antiga-1', { state: 'idle' }), (err) => err.status === 409);
  assert.throws(() => hub.poll(tv, 'x'), /inválido/);
});

test('TV removida: a página volta para a tela de código', async () => {
  const { hub, pair } = setup({ pollTimeoutMs: 500 });
  const { tv } = await pair();
  await hub.poll(tv, 'pagina-0001');
  const waiting = hub.poll(tv, 'pagina-0001');
  hub.forget(tv.id);
  assert.deepEqual(await waiting, [{ type: 'unpaired' }]);
});

test('site avulso: abre por cima do descanso, volta a aparecer se a página recarregar e fecha', async () => {
  const { hub, pair } = setup({ pollTimeoutMs: 500 });
  const { tv } = await pair();
  assert.throws(() => hub.showUrl(tv, 'https://exemplo.com/'), /offline/);
  await hub.poll(tv, 'pagina-0001');
  const shown = hub.showUrl(tv, 'https://exemplo.com/');
  assert.equal(shown.mode, 'url');
  assert.deepEqual(shown.urls, ['https://exemplo.com/']);
  assert.deepEqual(await hub.poll(tv, 'pagina-0001'), [{ type: 'url', url: 'https://exemplo.com/', streamed: false }]);
  hub.reloadUrl(tv);
  assert.deepEqual(await hub.poll(tv, 'pagina-0001'), [{ type: 'url', url: 'https://exemplo.com/', reload: true }]);
  // TV recarregou o navegador: recebe o site de novo depois do descanso e do nome.
  const again = await hub.poll(tv, 'pagina-0002');
  assert.deepEqual(again.map((m) => m.type), ['idle', 'hello', 'url']);
  assert.equal(hub.home(tv).mode, 'idle');
  assert.deepEqual(await hub.poll(tv, 'pagina-0002'), [{ type: 'home' }]);
  assert.deepEqual(hub.status(tv).urls, []);
});

test('site aberto pelo PC: o vídeo não conta como transmissão e a TV recarregada pede nova oferta', async () => {
  const ready = [];
  let clock = 0;
  const tvs = [];
  const hub = createWebTvHub({
    findTvByTokenHash: (h) => tvs.find((tv) => tv.tokenHash === h) ?? null,
    idleFor: () => ({ id: null, fit: 'cover' }),
    now: () => clock,
    pollTimeoutMs: 500,
    answerTimeoutMs: 500,
    onPageReady: (id) => ready.push(id),
  });
  const { pairId, code } = hub.hello('x');
  const found = hub.findPairing(code);
  const tv = { id: 'tv-1', name: 'Sala', tokenHash: found.tokenHash };
  tvs.push(tv);
  hub.confirmPairing(found.pairId, tv);
  await hub.waitPairing(pairId);
  await hub.poll(tv, 'pagina-0001');
  hub.showUrl(tv, 'https://painel/', { streamed: true });
  const offered = hub.offer(tv, 'v=0 site', { kind: 'site' });
  const messages = await hub.poll(tv, 'pagina-0001');
  assert.deepEqual(messages.map((m) => m.type), ['url', 'offer']);
  assert.equal(messages[0].streamed, true);
  hub.answer(tv, 'pagina-0001', { id: messages[1].id, sdp: 'v=0 r' });
  await offered;
  hub.report(tv, 'pagina-0001', { state: 'active', stats: { fps: 30 } });
  const status = hub.status(tv);
  assert.equal(status.casting, false);
  assert.equal(status.streamed, true);
  assert.equal(status.castStats, null);
  assert.deepEqual(status.urls, ['https://painel/']);
  await hub.poll(tv, 'pagina-0002');
  await new Promise((r) => setTimeout(r, 5));
  // Toda página nova avisa o PC (a primeira e a recarregada).
  assert.deepEqual(ready, ['tv-1', 'tv-1']);
});

test('frameBlockReason reconhece sites que não deixam abrir em iframe', () => {
  const headers = (map) => (name) => map[name] ?? null;
  assert.equal(frameBlockReason(headers({})), null);
  assert.equal(frameBlockReason(headers({ 'x-frame-options': 'SAMEORIGIN' })), 'X-Frame-Options');
  assert.equal(frameBlockReason(headers({ 'x-frame-options': 'DENY' })), 'X-Frame-Options');
  assert.equal(frameBlockReason(headers({ 'content-security-policy': "default-src 'self'; frame-ancestors 'self'" })), 'Content-Security-Policy');
  assert.equal(frameBlockReason(headers({ 'content-security-policy': 'frame-ancestors *' })), null);
  assert.equal(frameBlockReason(headers({ 'content-security-policy': "script-src 'self'" })), null);
});

test('cleanStats guarda só números e textos curtos', () => {
  assert.equal(cleanStats(null), null);
  const stats = cleanStats({ fps: -3, codec: 'x'.repeat(100), bufferMs: 'muito', hardware: 'sim' });
  assert.equal(stats.fps, 0);
  assert.equal(stats.codec.length, 40);
  assert.equal(stats.bufferMs, null);
  assert.equal(stats.hardware, false);
});
