'use strict';

/**
 * Servidor que o navegador da TV abre (http://IP-do-PC:8790). Separado da página de
 * configuração (8780): não precisa de senha — quem libera uma TV é o código digitado
 * no app do PC — e cada TV pareada se identifica com o próprio token (cabeçalho, não cookie).
 */
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { lanAddresses } = require('./remoteAccess');
const { validatePort } = require('./systemSettings');
const { WebTvError } = require('./webTv');

const LISTEN_HOST = '0.0.0.0';
const MAX_BODY_BYTES = 256 * 1024;
/** Long-polls abertos ao mesmo tempo (cada TV usa 1; o resto é aba esquecida ou abuso). */
const MAX_OPEN_POLLS = 200;
const FILES = Object.freeze({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/receiver.js': ['receiver.js', 'text/javascript; charset=utf-8'],
  '/receiver.css': ['receiver.css', 'text/css; charset=utf-8'],
});
const PAGE_CSP = [
  "default-src 'self'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob: mediastream:",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  // Sites abertos pelo "Mostrar uma URL agora" ficam num iframe.
  'frame-src http: https:',
  "frame-ancestors 'none'",
].join('; ');

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(body);
}

const sendJson = (res, status, payload) => send(res, status, JSON.stringify(payload), { 'Content-Type': 'application/json; charset=utf-8' });

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new WebTvError('Pedido grande demais.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw new Error('not an object');
        }
        resolve(value);
      } catch {
        reject(new WebTvError('JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

function bearer(req) {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  return match ? match[1] : null;
}

/**
 * @param {{
 *   hub: ReturnType<import('./webTv').createWebTvHub>,
 *   receiverDir: string,
 *   iconFile?: string,
 *   readIdleImage: (id: string) => Buffer | null,
 *   logger?: Pick<Console, 'warn' | 'error'>,
 * }} options
 */
function createWebTvServer({ hub, receiverDir, iconFile, readIdleImage, logger = console }) {
  let server = null;
  let openPolls = 0;

  function serveFile(res, file, type) {
    fs.readFile(file, (err, data) => {
      if (err) {
        send(res, 404, 'Não encontrado.', { 'Content-Type': 'text/plain; charset=utf-8' });
        return;
      }
      const extra = type.startsWith('text/html') ? { 'Content-Security-Policy': PAGE_CSP } : {};
      send(res, 200, data, { 'Content-Type': type, ...extra });
    });
  }

  /** Long-poll: conta os abertos e não responde se o navegador já desistiu. */
  async function longPoll(req, res, wait) {
    if (openPolls >= MAX_OPEN_POLLS) {
      throw new WebTvError('Servidor ocupado. Tente de novo em instantes.', 503);
    }
    openPolls += 1;
    try {
      const result = await wait();
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, 200, { ok: true, data: result });
      }
    } finally {
      openPolls -= 1;
    }
  }

  async function handleGet(req, res, url) {
    const file = FILES[url.pathname];
    if (file) {
      serveFile(res, path.join(receiverDir, file[0]), file[1]);
      return;
    }
    if (url.pathname === '/favicon.png' && iconFile) {
      serveFile(res, iconFile, 'image/png');
      return;
    }
    if (url.pathname === '/api/pair') {
      await longPoll(req, res, () => hub.waitPairing(url.searchParams.get('id')));
      return;
    }
    if (url.pathname === '/api/events') {
      const tv = hub.authenticate(bearer(req));
      const client = url.searchParams.get('client');
      await longPoll(req, res, () => hub.poll(tv, client).then((messages) => ({ name: tv.name, messages })));
      return;
    }
    if (url.pathname === '/api/idle-image') {
      hub.authenticate(bearer(req));
      const id = url.searchParams.get('id') ?? '';
      const bytes = /^[a-f0-9]{32}$/.test(id) ? readIdleImage(id) : null;
      if (!bytes) {
        throw new WebTvError('Imagem não encontrada.', 404);
      }
      send(res, 200, bytes, { 'Content-Type': 'image/jpeg' });
      return;
    }
    throw new WebTvError('Não encontrado.', 404);
  }

  async function handlePost(req, res, url) {
    if (url.pathname === '/api/hello') {
      sendJson(res, 200, { ok: true, data: hub.hello(req.socket.remoteAddress ?? '') });
      return;
    }
    const tv = hub.authenticate(bearer(req));
    const body = await readJson(req);
    if (url.pathname === '/api/answer') {
      sendJson(res, 200, { ok: true, data: hub.answer(tv, body.client, body) });
    } else if (url.pathname === '/api/state') {
      sendJson(res, 200, { ok: true, data: hub.report(tv, body.client, body) });
    } else {
      throw new WebTvError('Não encontrado.', 404);
    }
  }

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://local');
    } catch {
      throw new WebTvError('Endereço inválido.');
    }
    if (req.method === 'GET') {
      await handleGet(req, res, url);
    } else if (req.method === 'POST') {
      await handlePost(req, res, url);
    } else {
      throw new WebTvError('Método não permitido.', 405);
    }
  }

  function onRequest(req, res) {
    handle(req, res).catch((err) => {
      const status = err.status ?? 500;
      if (status === 500) {
        logger.error('Erro no servidor da TV pelo navegador:', err);
      }
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, status, { ok: false, error: status === 500 ? 'Erro interno.' : err.message });
      }
    });
  }

  return Object.freeze({
    listen(port, host = LISTEN_HOST) {
      return new Promise((resolve, reject) => {
        const next = http.createServer(onRequest);
        next.headersTimeout = 15000;
        next.requestTimeout = 60000; // acima do long-poll de 25 s
        next.once('error', reject);
        next.listen(port, host, () => {
          next.off('error', reject);
          next.on('error', (err) => logger.error('Servidor da TV pelo navegador:', err));
          server = next;
          resolve(next.address().port);
        });
      });
    },
    close() {
      const current = server;
      server = null;
      hub.closeAll();
      if (!current) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        current.close(() => resolve());
        current.closeAllConnections?.();
      });
    },
    isListening: () => server !== null,
  });
}

function listenError(err, port) {
  if (err.code === 'EADDRINUSE') {
    return `A porta ${port} já está em uso por outro programa. Escolha outra.`;
  }
  if (err.code === 'EACCES') {
    return `O Windows não deixou abrir a porta ${port}. Escolha outra.`;
  }
  return `Não foi possível abrir a porta ${port}: ${err.message}`;
}

/**
 * Liga/desliga o servidor conforme o sistema.json (bloco webTv) e monta os endereços.
 * @param {{
 *   systemStore: ReturnType<import('./systemSettings').createSystemStore>,
 *   server: ReturnType<typeof createWebTvServer>,
 *   interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>,
 *   hostname?: () => string,
 *   logger?: Pick<Console, 'warn' | 'error'>,
 * }} options
 */
function createWebTvService({
  systemStore, server, interfaces = os.networkInterfaces, hostname = os.hostname, logger = console,
}) {
  let running = false;
  let error = null;
  let chain = Promise.resolve();

  async function applyNow() {
    await server.close();
    running = false;
    error = null;
    const { webTv } = systemStore.load();
    if (!webTv.enabled) {
      return;
    }
    try {
      await server.listen(webTv.port, LISTEN_HOST);
      running = true;
    } catch (err) {
      error = listenError(err, webTv.port);
      logger.warn(error);
    }
  }

  function apply() {
    chain = chain.then(applyNow).catch((err) => logger.error('Falha ao abrir o servidor da TV pelo navegador:', err));
    return chain;
  }

  function info() {
    const { webTv, remote } = systemStore.load();
    // IP primeiro: no controle remoto da TV é o mais fácil de digitar (e não depende do DNS da TV).
    const hosts = [...lanAddresses(interfaces()), remote.customHost].filter(Boolean);
    return Object.freeze({
      enabled: webTv.enabled,
      port: webTv.port,
      running,
      error,
      urls: running ? hosts.map((host) => `http://${host}:${webTv.port}`) : [],
    });
  }

  async function configure({ enabled, port } = {}) {
    const changes = {};
    if (enabled !== undefined) {
      changes.enabled = Boolean(enabled);
    }
    if (port !== undefined) {
      changes.port = validatePort(port);
      if (changes.port === systemStore.load().remote.port) {
        throw new WebTvError('Essa porta já é a da página de configuração. Escolha outra.');
      }
    }
    systemStore.updateWebTv(changes);
    await apply();
    return info();
  }

  return Object.freeze({ apply, info, configure, stop: () => server.close() });
}

module.exports = { createWebTvServer, createWebTvService, PAGE_CSP };
