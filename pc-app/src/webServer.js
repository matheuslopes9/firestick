'use strict';

/**
 * Mini servidor da página de configuração pela rede (http://IP-do-PC:porta).
 * Serve a mesma interface do app; as chamadas que no app vão por IPC aqui vão por
 * POST /api/call/<método>, só com sessão aberta por senha.
 *
 * Proteções: senha (hash scrypt), cookie HttpOnly + SameSite=Strict, cabeçalho
 * X-TV-Painel obrigatório em todo POST (bloqueia formulários/scripts de outros sites),
 * conferência de Origin, limite de tentativas de senha e de tamanho do corpo.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');

/** Primeiro byte de um handshake TLS: a mesma porta atende http:// e https://. */
const TLS_HANDSHAKE = 0x16;
/** Conexão aberta que não manda nada (nem HTTP nem TLS) é derrubada. */
const FIRST_BYTE_TIMEOUT_MS = 15000;

const SESSION_COOKIE = 'tvp_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 50;
const MAX_BODY_BYTES = 512 * 1024;
/** Quem já entrou pode enviar mais: a imagem da tela de descanso vai em base64 (até ~4 MB). */
const MAX_CALL_BODY_BYTES = 6 * 1024 * 1024;
const MAX_FAILURES_BEFORE_LOCK = 5;
const LOCK_BASE_MS = 60 * 1000;
const MAX_LOCK_MS = 15 * 60 * 1000;
const MAX_TRACKED_IPS = 1000;
/** Logins verificados ao mesmo tempo (contra rajadas que furariam o limite por IP). */
const MAX_LOGINS_IN_FLIGHT = 2;
const CSRF_HEADER = 'x-tv-painel';
const METHOD_PATTERN = /^[a-zA-Z]{1,40}$/;
const WEB_BRIDGE = 'web-api.js';
const PUBLIC_EXTRA_FILES = Object.freeze(['login.html', 'login.js', 'logo.svg', WEB_BRIDGE]);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
});

const PAGE_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
  + "connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

const BASE_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Arquivos que a interface usa (scripts e estilos do index.html) + login e ponte web. */
function publicFiles(indexHtml) {
  const referenced = [...indexHtml.matchAll(/(?:src|href)="([\w.-]+\.(?:js|css))"/g)].map((match) => match[1]);
  return new Set([...referenced, ...PUBLIC_EXTRA_FILES]);
}

/** index.html do app com a ponte web antes dos outros scripts e rede liberada para a própria origem. */
function webIndex(indexHtml) {
  return indexHtml
    .replace("connect-src 'none'", "connect-src 'self'")
    .replace('</title>', '</title>\n  <link rel="icon" href="favicon.png">')
    .replace('<script ', `<script src="${WEB_BRIDGE}"></script>\n  <script `);
}

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) {
      cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
    }
  }
  return cookies;
}

function clientIp(req) {
  return req.socket.remoteAddress ?? 'desconhecido';
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...BASE_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, payload, headers = {}) {
  send(res, status, JSON.stringify(payload), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'Pedido grande demais.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req, limit = MAX_BODY_BYTES) {
  const text = await readBody(req, limit);
  if (!text) {
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Pedido inválido.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Pedido inválido.');
  }
  return parsed;
}

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Nome do host do cabeçalho Host, sem porta nem colchetes (IPv6). */
function hostnameOf(hostHeader) {
  const host = String(hostHeader ?? '').trim().toLowerCase();
  if (host.startsWith('[')) {
    return host.slice(1, host.indexOf(']'));
  }
  return host.replace(/:\d+$/, '');
}

/**
 * Contra DNS rebinding: só atende pelo IP, por localhost, pelo nome do próprio PC ou
 * pelo DNS personalizado da aba Sistema — sempre o nome exato (um site de fora que
 * aponta o domínio dele para este IP chega com outro Host).
 */
function isAllowedHost(hostHeader, ownNames) {
  const name = hostnameOf(hostHeader);
  if (!name) {
    return false;
  }
  if (IPV4_LITERAL.test(name) || name.includes(':') || name === 'localhost') {
    return true;
  }
  return ownNames.includes(name);
}

/** Todo POST precisa do cabeçalho próprio e, se o navegador mandar Origin, da mesma origem. */
function assertSameOrigin(req) {
  if (req.headers[CSRF_HEADER] !== '1') {
    throw new HttpError(403, 'Pedido recusado.');
  }
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {
      // Origin ilegível: recusa abaixo
    }
    if (host !== req.headers.host) {
      throw new HttpError(403, 'Pedido recusado (outra origem).');
    }
  }
}

/** Sessões em memória (reiniciar o app pede a senha de novo). */
function createSessions(now) {
  const sessions = new Map();

  function prune() {
    const time = now();
    for (const [id, session] of sessions) {
      if (session.expiresAt <= time) {
        sessions.delete(id);
      }
    }
  }

  return Object.freeze({
    create(ip) {
      prune();
      if (sessions.size >= MAX_SESSIONS) {
        sessions.delete(sessions.keys().next().value); // a mais antiga
      }
      const id = crypto.randomBytes(32).toString('hex');
      const session = { id, ip, data: {}, expiresAt: now() + SESSION_TTL_MS };
      sessions.set(id, session);
      return session;
    },
    /** Sessão válida do cookie (renova o prazo a cada uso). */
    get(id) {
      const session = id ? sessions.get(id) : undefined;
      if (!session) {
        return null;
      }
      if (session.expiresAt <= now()) {
        sessions.delete(id);
        return null;
      }
      session.expiresAt = now() + SESSION_TTL_MS;
      return session;
    },
    delete: (id) => sessions.delete(id),
    /** Derruba todas as sessões (menos uma): usado ao trocar a senha. */
    clear(exceptId = null) {
      for (const id of [...sessions.keys()]) {
        if (id !== exceptId) {
          sessions.delete(id);
        }
      }
    },
    get size() {
      return sessions.size;
    },
  });
}

/** Tentativas de senha por IP: depois de 5 erros, espera cada vez maior. */
function createLoginThrottle(now) {
  const attempts = new Map();
  function prune() {
    if (attempts.size < MAX_TRACKED_IPS) {
      return;
    }
    for (const [ip, entry] of attempts) {
      if (entry.lockedUntil <= now()) {
        attempts.delete(ip);
      }
    }
  }
  return Object.freeze({
    waitMs(ip) {
      const entry = attempts.get(ip);
      return entry ? Math.max(0, entry.lockedUntil - now()) : 0;
    },
    fail(ip) {
      prune();
      const entry = attempts.get(ip) ?? { failures: 0, lockedUntil: 0 };
      entry.failures += 1;
      if (entry.failures >= MAX_FAILURES_BEFORE_LOCK) {
        const extra = entry.failures - MAX_FAILURES_BEFORE_LOCK;
        entry.lockedUntil = now() + Math.min(MAX_LOCK_MS, LOCK_BASE_MS * 2 ** extra);
      }
      attempts.set(ip, entry);
    },
    succeed: (ip) => attempts.delete(ip),
  });
}

function sessionCookie(id, maxAgeSec) {
  return `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
}

/**
 * @param {{
 *   rendererDir: string,
 *   iconFile?: string,
 *   hasPassword: () => boolean,
 *   checkPassword: (password: string) => boolean,
 *   isAllowed: (method: string) => boolean,
 *   call: (method: string, args: unknown[], session: { id: string, data: object }) => Promise<unknown>,
 *   now?: () => number,
 *   logger?: Pick<Console, 'warn' | 'error'>,
 * }} options
 */
function createWebServer({
  rendererDir, iconFile, hasPassword, checkPassword, isAllowed, call,
  ownHostnames = () => [], now = Date.now, logger = console,
}) {
  const indexHtml = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
  const indexPage = webIndex(indexHtml);
  const allowedFiles = publicFiles(indexHtml);
  const sessions = createSessions(now);
  const throttle = createLoginThrottle(now);
  let server = null;
  let loginsInFlight = 0;

  const currentSession = (req) => sessions.get(parseCookies(req.headers.cookie)[SESSION_COOKIE]);

  function serveFile(res, filePath) {
    fs.readFile(filePath, (err, data) => {
      if (err) {
        send(res, 404, 'Não encontrado.', { 'Content-Type': 'text/plain; charset=utf-8' });
        return;
      }
      const type = MIME_TYPES[path.extname(filePath)] ?? 'application/octet-stream';
      const extra = type.startsWith('text/html') ? { 'Content-Security-Policy': PAGE_CSP } : {};
      send(res, 200, data, { 'Content-Type': type, ...extra });
    });
  }

  function handleGet(req, res, pathname) {
    if (pathname === '/' || pathname === '/index.html') {
      if (!currentSession(req)) {
        send(res, 302, '', { Location: '/login.html' });
        return;
      }
      send(res, 200, indexPage, { 'Content-Type': MIME_TYPES['.html'], 'Content-Security-Policy': PAGE_CSP });
      return;
    }
    if (pathname === '/favicon.png' && iconFile) {
      serveFile(res, iconFile);
      return;
    }
    if (pathname === '/api/session') {
      sendJson(res, 200, { ok: true, data: { authenticated: Boolean(currentSession(req)), hasPassword: hasPassword() } });
      return;
    }
    // Só nomes simples da lista (nada de "../" nem subpastas).
    const name = pathname.slice(1);
    if (!allowedFiles.has(name)) {
      send(res, 404, 'Não encontrado.', { 'Content-Type': 'text/plain; charset=utf-8' });
      return;
    }
    serveFile(res, path.join(rendererDir, name));
  }

  function assertNotLocked(ip) {
    const waitMs = throttle.waitMs(ip);
    if (waitMs > 0) {
      throw new HttpError(429, `Muitas tentativas. Tente de novo em ${Math.ceil(waitMs / 1000)} s.`);
    }
  }

  async function handleLogin(req, res) {
    const ip = clientIp(req);
    assertNotLocked(ip);
    if (!hasPassword()) {
      throw new HttpError(409, 'Ainda não há senha. Defina uma no app do PC controlador (aba Sistema).');
    }
    const { password } = await readJson(req);
    // Confere de novo depois de ler o corpo e conta a tentativa ANTES de verificar:
    // várias conexões abertas juntas não passam todas pelo limite.
    assertNotLocked(ip);
    if (loginsInFlight >= MAX_LOGINS_IN_FLIGHT) {
      throw new HttpError(429, 'Muitas tentativas ao mesmo tempo. Tente de novo em alguns segundos.');
    }
    throttle.fail(ip);
    loginsInFlight += 1;
    let valid = false;
    try {
      valid = await checkPassword(typeof password === 'string' ? password : '');
    } finally {
      loginsInFlight -= 1;
    }
    if (!valid) {
      throw new HttpError(401, 'Senha incorreta.');
    }
    throttle.succeed(ip);
    const session = sessions.create(ip);
    sendJson(res, 200, { ok: true, data: true }, { 'Set-Cookie': sessionCookie(session.id, SESSION_TTL_MS / 1000) });
  }

  async function handleCall(req, res, method) {
    const session = currentSession(req);
    if (!session) {
      throw new HttpError(401, 'Sessão expirada. Entre de novo.');
    }
    if (!METHOD_PATTERN.test(method) || !isAllowed(method)) {
      throw new HttpError(404, 'Função indisponível pela rede.');
    }
    const body = await readJson(req, MAX_CALL_BODY_BYTES);
    const args = Array.isArray(body.args) ? body.args : [];
    try {
      sendJson(res, 200, { ok: true, data: await call(method, args, session) ?? null });
    } catch (err) {
      sendJson(res, 200, { ok: false, error: err.message });
    }
  }

  async function handlePost(req, res, pathname) {
    assertSameOrigin(req);
    if (pathname === '/api/login') {
      await handleLogin(req, res);
      return;
    }
    if (pathname === '/api/logout') {
      const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      sessions.delete(id);
      sendJson(res, 200, { ok: true, data: true }, { 'Set-Cookie': sessionCookie('', 0) });
      return;
    }
    const match = /^\/api\/call\/([^/]+)$/.exec(pathname);
    if (!match) {
      throw new HttpError(404, 'Não encontrado.');
    }
    await handleCall(req, res, match[1]);
  }

  async function handle(req, res) {
    const names = ownHostnames().filter(Boolean).map((name) => name.toLowerCase());
    if (!isAllowedHost(req.headers.host, names)) {
      throw new HttpError(421, 'Endereço não reconhecido. Abra pelo IP deste PC ou cadastre esse nome em Sistema → Endereço personalizado (DNS).');
    }
    // Com certificado, quem abre por http:// vai para https:// (mesma porta): só assim o
    // navegador deixa transmitir a tela. POST de página antiga ainda aberta segue funcionando.
    if (req.method === 'GET' && server?.secure && !req.socket.encrypted) {
      send(res, 302, '', { Location: `https://${req.headers.host}${req.url}` });
      return;
    }
    let pathname;
    try {
      pathname = new URL(req.url, 'http://local').pathname;
    } catch {
      throw new HttpError(400, 'Endereço inválido.');
    }
    if (req.method === 'GET') {
      handleGet(req, res, pathname);
    } else if (req.method === 'POST') {
      await handlePost(req, res, pathname);
    } else {
      throw new HttpError(405, 'Método não permitido.');
    }
  }

  function onRequest(req, res) {
    handle(req, res).catch((err) => {
      const status = err.status ?? 500;
      if (status === 500) {
        logger.error('Erro na página de configuração pela rede:', err);
      }
      if (!res.headersSent) {
        sendJson(res, status, { ok: false, error: status === 500 ? 'Erro interno.' : err.message });
      }
    });
  }

  /**
   * Uma porta, dois protocolos: olha o primeiro byte e entrega a conexão ao servidor
   * HTTP ou ao HTTPS (o HTTPS existe para o navegador liberar a captura de tela).
   */
  function createFront(plain, secure) {
    const sockets = new Set();
    const front = net.createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.on('error', () => {}); // conexão que caiu no meio: nada a fazer
      socket.setTimeout(FIRST_BYTE_TIMEOUT_MS, () => socket.destroy());
      socket.once('data', (first) => {
        socket.setTimeout(0);
        socket.pause();
        socket.unshift(first);
        const target = secure && first[0] === TLS_HANDSHAKE ? secure : plain;
        target.emit('connection', socket);
        process.nextTick(() => socket.resume());
      });
    });
    front.dropAll = () => sockets.forEach((socket) => socket.destroy());
    return front;
  }

  return Object.freeze({
    /**
     * Começa a escutar; rejeita se a porta estiver ocupada.
     * @param {{ key: string, cert: string } | null} [tls] com certificado, também atende https:// na mesma porta
     */
    listen(port, host = '0.0.0.0', tls = null) {
      return new Promise((resolve, reject) => {
        const plain = http.createServer(onRequest);
        const secure = tls ? https.createServer({ key: tls.key, cert: tls.cert }, onRequest) : null;
        for (const item of [plain, secure].filter(Boolean)) {
          item.headersTimeout = 15000;
          item.requestTimeout = 30000;
          item.on('tlsClientError', () => {}); // navegador recusando o certificado (antes do "continuar")
        }
        const front = createFront(plain, secure);
        front.once('error', reject);
        front.listen(port, host, () => {
          front.off('error', reject);
          front.on('error', (err) => logger.error('Servidor da página de configuração:', err));
          server = { front, plain, secure };
          resolve(front.address().port);
        });
      });
    },
    close() {
      const current = server;
      server = null;
      sessions.clear();
      if (!current) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        current.front.close(() => resolve());
        current.front.dropAll();
        current.plain.closeAllConnections?.();
        current.secure?.closeAllConnections?.();
      });
    },
    isListening: () => server !== null,
    endSessions: (exceptId) => sessions.clear(exceptId),
    endSession: (id) => sessions.delete(id),
    get sessionCount() {
      return sessions.size;
    },
  });
}

module.exports = { createWebServer, webIndex, publicFiles, parseCookies, isAllowedHost, SESSION_COOKIE };
