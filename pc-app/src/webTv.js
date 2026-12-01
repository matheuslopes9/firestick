'use strict';

/**
 * TV pelo navegador (sem app instalado): pareamento por código e a "caixa de correio"
 * de cada TV. O navegador da TV fica num long-poll (GET /api/events) e recebe por ali
 * a oferta de vídeo (WebRTC), o pedido de parar e a imagem de descanso; responde por POST.
 * Sem HTTP nem Electron aqui: dá para testar com node:test.
 */
const crypto = require('node:crypto');

/** Sem 0/O, 1/I/L: fácil de ler na TV e digitar no PC. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const MAX_PAIRINGS = 50;
const MAX_PAIRINGS_PER_IP = 5;
/** Long-poll: abaixo dos 30 s do requestTimeout do servidor e dos proxies comuns. */
const POLL_TIMEOUT_MS = 25 * 1000;
/** Sem pedido aberto há mais que isto: a TV está offline (navegador fechado, TV desligada). */
const ONLINE_GRACE_MS = 40 * 1000;
const ANSWER_TIMEOUT_MS = 20 * 1000;
const MAX_QUEUE = 20;
const MAX_SDP_LENGTH = 100000;
const MAX_ERROR_LENGTH = 300;
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN_HASH_PATTERN = /^[a-f0-9]{64}$/;
const CAST_STATES = new Set(['idle', 'connecting', 'active', 'ended']);

class WebTvError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'WebTvError';
    this.status = status;
  }
}

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

/** Código digitado no PC: aceita minúsculas, espaços e hífen ("abc-234"). */
function normalizeCode(value) {
  return String(value ?? '').toUpperCase().replace(/[\s-]/g, '');
}

function isValidCode(code) {
  return code.length === CODE_LENGTH && [...code].every((ch) => CODE_ALPHABET.includes(ch));
}

/**
 * Por que um site não abre dentro da página da TV (iframe), pelos cabeçalhos da resposta.
 * @param {(name: string) => string | null} header leitor de cabeçalho (ex.: Headers.get)
 * @returns {string | null} motivo, ou null se pode abrir
 */
function frameBlockReason(header) {
  const xfo = String(header('x-frame-options') ?? '').trim().toLowerCase();
  if (xfo === 'deny' || xfo === 'sameorigin') {
    return 'X-Frame-Options';
  }
  const csp = String(header('content-security-policy') ?? '').toLowerCase();
  const ancestors = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('frame-ancestors'));
  if (ancestors && !/\s\*(\s|$)/.test(`${ancestors} `)) {
    return 'Content-Security-Policy';
  }
  return null;
}

/** Só os números que a página da TV mede (nada de texto livre indo para a interface). */
function cleanStats(input) {
  if (!input || typeof input !== 'object') {
    return null;
  }
  const num = (value) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : null);
  const text = (value) => (typeof value === 'string' ? value.slice(0, 40) : '?');
  return Object.freeze({
    fps: num(input.fps) ?? 0,
    width: num(input.width) ?? 0,
    height: num(input.height) ?? 0,
    codec: text(input.codec),
    decoder: text(input.decoder),
    hardware: input.hardware === true,
    kbps: num(input.kbps) ?? 0,
    bufferMs: num(input.bufferMs),
    decodeMs: num(input.decodeMs),
    framesDropped: num(input.framesDropped) ?? 0,
    packetsLost: num(input.packetsLost) ?? 0,
    rttMs: num(input.rttMs),
  });
}

/**
 * @param {{
 *   findTvByTokenHash: (hash: string) => ({ id: string, name: string } | null),
 *   idleFor: (tvId: string) => ({ id: string|null, fit: string }),
 *   now?: () => number,
 *   randomBytes?: (n: number) => Buffer,
 *   pollTimeoutMs?: number,
 *   answerTimeoutMs?: number,
 *   onPageReady?: (tvId: string) => void,
 * }} options  onPageReady: a página da TV abriu/recarregou (o site transmitido precisa de nova oferta)
 */
function createWebTvHub({
  findTvByTokenHash, idleFor, now = Date.now, randomBytes = crypto.randomBytes,
  pollTimeoutMs = POLL_TIMEOUT_MS, answerTimeoutMs = ANSWER_TIMEOUT_MS, onPageReady = () => {},
}) {
  /** pairId → { code, ip, createdAt, token, tokenHash, tvId, name, waiter } */
  const pairings = new Map();
  /** tvId → canal da TV pareada */
  const channels = new Map();

  const randomId = (bytes = 16) => randomBytes(bytes).toString('base64url');

  function randomCode() {
    const bytes = randomBytes(CODE_LENGTH);
    return [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  }

  // ---- Pareamento ------------------------------------------------------------------

  function prunePairings() {
    const limit = now() - PAIRING_TTL_MS;
    for (const [id, pairing] of pairings) {
      // Confirmado mas a página não voltou para buscar o token: some 10 min depois também.
      if ((pairing.confirmedAt ?? pairing.createdAt) < limit) {
        pairing.waiter?.({ status: 'expired' });
        pairings.delete(id);
      }
    }
  }

  function dropOldest(filter) {
    const oldest = [...pairings].find(([, pairing]) => filter(pairing));
    if (oldest) {
      oldest[1].waiter?.({ status: 'expired' });
      pairings.delete(oldest[0]);
    }
  }

  /** A página da TV abriu sem estar pareada: gera um código para mostrar na tela. */
  function hello(ip = '') {
    prunePairings();
    while ([...pairings.values()].filter((pairing) => pairing.ip === ip).length >= MAX_PAIRINGS_PER_IP) {
      dropOldest((pairing) => pairing.ip === ip);
    }
    if (pairings.size >= MAX_PAIRINGS) {
      dropOldest(() => true);
    }
    const used = new Set([...pairings.values()].map((pairing) => pairing.code));
    let code = randomCode();
    while (used.has(code)) {
      code = randomCode();
    }
    const token = randomId(32);
    const pairId = randomId();
    pairings.set(pairId, {
      code, ip, createdAt: now(), token, tokenHash: hashToken(token), tvId: null, name: null, waiter: null,
    });
    return Object.freeze({ pairId, code, expiresInSec: Math.round(PAIRING_TTL_MS / 1000) });
  }

  /**
   * Long-poll da tela de código: resolve quando o PC confirmar (com o token) ou ao
   * vencer o tempo ({status: 'pending'}); código vencido/desconhecido: 'expired'.
   */
  function waitPairing(pairId) {
    prunePairings();
    const pairing = pairings.get(String(pairId ?? ''));
    if (!pairing) {
      return Promise.resolve({ status: 'expired' });
    }
    const delivered = () => {
      pairings.delete(pairId);
      return { status: 'paired', token: pairing.token, name: pairing.name };
    };
    if (pairing.tvId) {
      return Promise.resolve(delivered());
    }
    pairing.waiter?.({ status: 'pending' }); // outra aba/pedido antigo do mesmo código
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pairing.waiter === finish) {
          pairing.waiter = null;
        }
        resolve({ status: 'pending' });
      }, pollTimeoutMs);
      function finish(result) {
        clearTimeout(timer);
        pairing.waiter = null;
        resolve(result.status === 'paired' ? delivered() : result);
      }
      pairing.waiter = finish;
    });
  }

  /** PC: acha o código digitado (sem confirmar ainda — a TV só é salva depois). */
  function findPairing(codeInput) {
    prunePairings();
    const code = normalizeCode(codeInput);
    if (!isValidCode(code)) {
      throw new WebTvError(`Digite o código de ${CODE_LENGTH} letras/números que aparece na TV.`);
    }
    const entry = [...pairings].find(([, pairing]) => pairing.code === code && !pairing.tvId);
    if (!entry) {
      throw new WebTvError('Código não encontrado. Confira na TV (ele muda a cada 10 minutos) e se a TV abriu o endereço deste PC.');
    }
    return Object.freeze({ pairId: entry[0], tokenHash: entry[1].tokenHash });
  }

  /** PC salvou a TV: entrega o token à página que mostrava o código. */
  function confirmPairing(pairId, tv) {
    const pairing = pairings.get(pairId);
    if (!pairing) {
      return false;
    }
    pairing.tvId = tv.id;
    pairing.name = tv.name;
    pairing.confirmedAt = now();
    // Se a TV pareou de novo (navegador limpo), o canal antigo não vale mais.
    channels.get(tv.id)?.waiter?.([{ type: 'replaced' }]);
    channels.delete(tv.id);
    pairing.waiter?.({ status: 'paired' });
    return true;
  }

  // ---- TVs pareadas ----------------------------------------------------------------

  /** Token do navegador → TV cadastrada (401 se a TV foi removida no PC). */
  function authenticate(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) {
      throw new WebTvError('TV não pareada.', 401);
    }
    const tv = findTvByTokenHash(hashToken(token));
    if (!tv) {
      throw new WebTvError('Esta TV não está mais cadastrada no PC. Pareie de novo.', 401);
    }
    return tv;
  }

  function channelOf(tvId) {
    let channel = channels.get(tvId);
    if (!channel) {
      channel = {
        queue: [], waiter: null, clientId: null, lastSeen: 0, idleSent: null,
        cast: 'idle', stats: null, offer: null, url: null, urlStreamed: false, castKind: null,
      };
      channels.set(tvId, channel);
    }
    return channel;
  }

  function flush(channel) {
    if (channel.waiter && channel.queue.length) {
      const messages = channel.queue.splice(0);
      channel.waiter(messages);
    }
  }

  function push(channel, message) {
    if (channel.queue.length >= MAX_QUEUE) {
      channel.queue.shift();
    }
    channel.queue.push(message);
    flush(channel);
  }

  function queueIdle(tvId, channel, { force = false } = {}) {
    const idle = idleFor(tvId);
    const key = `${idle.id ?? ''}|${idle.fit}`;
    if (!force && channel.idleSent === key) {
      return;
    }
    channel.idleSent = key;
    channel.queue = channel.queue.filter((message) => message.type !== 'idle');
    push(channel, { type: 'idle', id: idle.id, fit: idle.fit });
  }

  function isOnline(channel) {
    return Boolean(channel) && (channel.waiter !== null || now() - channel.lastSeen < ONLINE_GRACE_MS);
  }

  /**
   * Long-poll da TV pareada: devolve as mensagens da fila (ou [] ao vencer o tempo).
   * Outra aba com o mesmo token assume; a antiga recebe {type:'replaced'}.
   */
  function poll(tv, clientId) {
    if (!CLIENT_ID_PATTERN.test(String(clientId ?? ''))) {
      throw new WebTvError('Identificador da página inválido.');
    }
    const channel = channelOf(tv.id);
    channel.lastSeen = now();
    if (channel.clientId !== clientId) {
      if (channel.clientId) {
        channel.waiter?.([{ type: 'replaced' }]);
      }
      // Página nova (ou recarregada): manda o estado atual de novo e esquece a transmissão antiga.
      channel.clientId = clientId;
      channel.queue = [];
      channel.cast = 'idle';
      channel.stats = null;
      failOffer(channel, 'A página da TV foi recarregada.');
      queueIdle(tv.id, channel, { force: true });
      push(channel, { type: 'hello', name: tv.name });
      if (channel.url) {
        push(channel, { type: 'url', url: channel.url, streamed: channel.urlStreamed });
      }
      // O PC reenvia o vídeo do site (ou o link guardado, se o app acabou de abrir).
      setTimeout(() => onPageReady(tv.id), 0);
    } else {
      channel.waiter?.([]);
    }
    if (channel.queue.length) {
      return Promise.resolve(channel.queue.splice(0));
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish([]), pollTimeoutMs);
      function finish(messages) {
        clearTimeout(timer);
        if (channel.waiter === finish) {
          channel.waiter = null; // lastSeen fica o do pedido: navegador fechado cai para offline logo
        }
        resolve(messages);
      }
      channel.waiter = finish;
    });
  }

  function requireClient(tv, clientId) {
    const channel = channels.get(tv.id);
    if (!channel || channel.clientId !== clientId) {
      throw new WebTvError('Esta página não é mais a ativa desta TV.', 409);
    }
    return channel;
  }

  function failOffer(channel, message) {
    const pending = channel.offer;
    if (pending) {
      channel.offer = null;
      clearTimeout(pending.timer);
      pending.reject(new WebTvError(message, 502));
    }
  }

  /**
   * PC → TV: oferta SDP; resolve com a resposta da página ({sdp}).
   * kind 'site': vídeo do site transmitido pelo PC (não conta como "transmitindo a tela").
   */
  function offer(tv, sdp, { kind = 'screen' } = {}) {
    if (typeof sdp !== 'string' || !sdp || sdp.length > MAX_SDP_LENGTH) {
      throw new WebTvError('Oferta de vídeo inválida.');
    }
    const channel = channels.get(tv.id);
    if (!isOnline(channel)) {
      return Promise.reject(new WebTvError(`“${tv.name}” está offline: abra o endereço deste PC no navegador da TV.`, 503));
    }
    failOffer(channel, 'Outra transmissão começou.');
    const id = randomId(8);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (channel.offer?.id === id) {
          channel.offer = null;
          reject(new WebTvError('A TV não respondeu a tempo. Confira se a página está aberta no navegador da TV.', 504));
        }
      }, answerTimeoutMs);
      channel.offer = { id, resolve, reject, timer };
      channel.cast = 'connecting';
      channel.castKind = kind;
      push(channel, { type: 'offer', id, sdp });
    });
  }

  /** TV → PC: resposta (ou erro) da oferta. */
  function answer(tv, clientId, input) {
    const channel = requireClient(tv, clientId);
    const pending = channel.offer;
    if (!pending || pending.id !== input?.id) {
      throw new WebTvError('Essa oferta de vídeo não está mais valendo.', 409);
    }
    channel.offer = null;
    clearTimeout(pending.timer);
    if (typeof input.sdp === 'string' && input.sdp && input.sdp.length <= MAX_SDP_LENGTH) {
      pending.resolve({ sdp: input.sdp });
    } else {
      channel.cast = 'idle';
      const reason = typeof input.error === 'string' && input.error ? input.error.slice(0, MAX_ERROR_LENGTH) : 'resposta inválida';
      pending.reject(new WebTvError(`O navegador da TV não aceitou o vídeo: ${reason}`, 502));
    }
    return true;
  }

  /** TV → PC: como está a transmissão na página (e as estatísticas do vídeo recebido). */
  function report(tv, clientId, input) {
    const channel = requireClient(tv, clientId);
    if (!CAST_STATES.has(input?.state)) {
      throw new WebTvError('Estado inválido.');
    }
    channel.cast = input.state === 'ended' ? 'idle' : input.state;
    channel.stats = channel.cast === 'active' ? cleanStats(input.stats) : null;
    return true;
  }

  function castStop(tv) {
    const channel = channels.get(tv.id);
    if (channel) {
      failOffer(channel, 'Transmissão cancelada.');
      channel.cast = 'idle';
      channel.stats = null;
      push(channel, { type: 'stop' });
    }
    return true;
  }

  function onlineChannel(tv) {
    const channel = channels.get(tv.id);
    if (!isOnline(channel)) {
      throw new WebTvError(`“${tv.name}” está offline: abra o endereço deste PC no navegador da TV.`, 503);
    }
    return channel;
  }

  /**
   * Abre um site na TV (por cima da tela de descanso) até voltar ao descanso.
   * streamed: o site não abre em iframe; o PC abre e manda o vídeo (oferta 'site').
   */
  function showUrl(tv, url, { streamed = false } = {}) {
    const channel = onlineChannel(tv);
    channel.url = url;
    channel.urlStreamed = streamed;
    push(channel, { type: 'url', url, streamed });
    return status(tv);
  }

  /** Recarrega o site aberto (ou nada, se está no descanso). */
  function reloadUrl(tv) {
    const channel = onlineChannel(tv);
    if (channel.url) {
      push(channel, { type: 'url', url: channel.url, reload: true });
    }
    return status(tv);
  }

  /** Fecha o site e volta à tela de descanso. */
  function home(tv) {
    const channel = onlineChannel(tv);
    channel.url = null;
    channel.urlStreamed = false;
    push(channel, { type: 'home' });
    return status(tv);
  }

  /** Imagem de descanso mudou no PC: manda o que cada TV online deve mostrar. */
  function refreshIdle(tvIds) {
    for (const tvId of tvIds) {
      const channel = channels.get(tvId);
      if (channel?.clientId) {
        queueIdle(tvId, channel);
      }
    }
  }

  /** TV removida no PC: a página volta para a tela de código. */
  function forget(tvId) {
    const channel = channels.get(tvId);
    if (channel) {
      failOffer(channel, 'TV removida.');
      channel.waiter?.([{ type: 'unpaired' }]);
      channels.delete(tvId);
    }
  }

  /** No formato do /api/status da Fire TV, para a interface tratar igual. */
  function status(tv) {
    const channel = channels.get(tv.id);
    if (!isOnline(channel)) {
      throw new WebTvError(`“${tv.name}” offline: abra o endereço deste PC no navegador da TV.`, 503);
    }
    const live = channel.cast === 'active' || channel.cast === 'connecting';
    const screenCast = live && channel.castKind !== 'site';
    return {
      kind: 'web',
      casting: screenCast,
      castStats: screenCast ? channel.stats : null,
      streamed: channel.urlStreamed,
      mode: channel.url ? 'url' : 'idle',
      screenCount: 0,
      urls: channel.url ? [channel.url] : [],
      paused: false,
      index: 0,
    };
  }

  /** Fecha os long-polls abertos (servidor parando). */
  function closeAll() {
    for (const channel of channels.values()) {
      channel.waiter?.([]);
      failOffer(channel, 'O PC parou o servidor da TV pelo navegador.');
    }
    for (const pairing of pairings.values()) {
      pairing.waiter?.({ status: 'pending' });
    }
  }

  return Object.freeze({
    hello, waitPairing, findPairing, confirmPairing,
    authenticate, poll, offer, answer, report, castStop, refreshIdle, forget, status, closeAll,
    showUrl, reloadUrl, home,
    isOnline: (tvId) => isOnline(channels.get(tvId)),
  });
}

module.exports = {
  createWebTvHub, hashToken, normalizeCode, cleanStats, frameBlockReason, WebTvError,
  TOKEN_HASH_PATTERN, CODE_LENGTH, CODE_ALPHABET, PAIRING_TTL_MS, ONLINE_GRACE_MS,
};
