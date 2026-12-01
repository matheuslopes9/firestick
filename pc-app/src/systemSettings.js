'use strict';

/**
 * Configurações do próprio PC controlador (não das TVs): acesso pela rede à página
 * de configuração. Ficam num arquivo separado (sistema.json) ao lado do tv-painel.json.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_GLOBAL_IDLE, normalizeGlobalIdle } = require('./idleScreen');

const REMOTE = Object.freeze({
  DEFAULT_PORT: 8780,
  /** Servidor da TV pelo navegador (sem app). */
  WEB_TV_PORT: 8790,
  MIN_PORT: 1024,
  MAX_PORT: 65535,
  MIN_PASSWORD: 6,
  MAX_PASSWORD: 128,
});

const SALT_BYTES = 16;
const HASH_BYTES = 32;
const HEX_PATTERN = /^[0-9a-f]+$/;

const DEFAULT_SYSTEM = Object.freeze({
  remote: Object.freeze({ enabled: true, port: REMOTE.DEFAULT_PORT, password: null, customHost: null }),
  // token: token do GitHub já cifrado pelo Windows (safeStorage/DPAPI), em base64.
  updates: Object.freeze({ token: null }),
  // Tela de descanso geral: imagem (nome do arquivo na pasta "descanso") e encaixe.
  idle: DEFAULT_GLOBAL_IDLE,
  // TV pelo navegador: a página que a Smart TV abre para receber a transmissão.
  webTv: Object.freeze({ enabled: true, port: REMOTE.WEB_TV_PORT }),
});

/** Token cifrado em base64; o texto do token nunca vai para o arquivo. */
const SEALED_TOKEN_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_SEALED_TOKEN = 4096;

/** Nome DNS: rótulos de letras/números/hífen separados por ponto (ex.: paineis.empresa.local). */
const HOSTNAME_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;

class SettingsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SettingsError';
  }
}

function validatePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < REMOTE.MIN_PORT || port > REMOTE.MAX_PORT) {
    throw new SettingsError(`A porta deve ser um número entre ${REMOTE.MIN_PORT} e ${REMOTE.MAX_PORT}.`);
  }
  return port;
}

/**
 * Endereço personalizado (DNS) da página web; vazio = não usa. Aceita colado como
 * "http://paineis.empresa.local:8780/" e guarda só o nome.
 */
function validateCustomHost(value) {
  const host = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d*$/, '')
    .replace(/\.$/, '');
  if (!host) {
    return null;
  }
  if (IPV4_PATTERN.test(host)) {
    throw new SettingsError('Isso é um IP, e o IP já funciona sem configurar. Aqui vai um nome, ex.: paineis.empresa.local.');
  }
  if (host === 'localhost' || !HOSTNAME_PATTERN.test(host)) {
    throw new SettingsError('Nome inválido. Use só letras, números, pontos e hífens, ex.: paineis.empresa.local.');
  }
  return host;
}

function validatePassword(value) {
  if (typeof value !== 'string' || value.length < REMOTE.MIN_PASSWORD) {
    throw new SettingsError(`A senha precisa de pelo menos ${REMOTE.MIN_PASSWORD} caracteres.`);
  }
  if (value.length > REMOTE.MAX_PASSWORD) {
    throw new SettingsError(`A senha pode ter no máximo ${REMOTE.MAX_PASSWORD} caracteres.`);
  }
  return value;
}

/** Hash scrypt com sal aleatório: a senha em si nunca é gravada. */
function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const hash = crypto.scryptSync(validatePassword(password), salt, HASH_BYTES).toString('hex');
  return Object.freeze({ salt, hash });
}

function verifyPassword(password, stored) {
  if (!stored || typeof password !== 'string' || password.length > REMOTE.MAX_PASSWORD) {
    return false;
  }
  const expected = Buffer.from(stored.hash, 'hex');
  const actual = crypto.scryptSync(password, stored.salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

/** Igual a verifyPassword, mas sem travar o processo principal enquanto o scrypt calcula. */
async function verifyPasswordAsync(password, stored) {
  if (!stored || typeof password !== 'string' || password.length > REMOTE.MAX_PASSWORD) {
    return false;
  }
  const expected = Buffer.from(stored.hash, 'hex');
  const actual = await new Promise((resolve, reject) => {
    crypto.scrypt(password, stored.salt, expected.length, (err, key) => (err ? reject(err) : resolve(key)));
  });
  return crypto.timingSafeEqual(actual, expected);
}

function isStoredPassword(value) {
  return Boolean(value)
    && typeof value.salt === 'string' && HEX_PATTERN.test(value.salt)
    && typeof value.hash === 'string' && HEX_PATTERN.test(value.hash) && value.hash.length === HASH_BYTES * 2;
}

/** Lê o JSON salvo; o que estiver estragado volta ao padrão. */
function normalizeSystem(raw) {
  const remote = raw?.remote ?? {};
  let port = REMOTE.DEFAULT_PORT;
  try {
    port = validatePort(remote.port ?? REMOTE.DEFAULT_PORT);
  } catch {
    // porta inválida no arquivo: fica a padrão
  }
  let customHost = null;
  try {
    customHost = validateCustomHost(remote.customHost);
  } catch {
    // nome inválido no arquivo: fica sem
  }
  const sealed = raw?.updates?.token;
  const webTv = raw?.webTv ?? {};
  let webTvPort = REMOTE.WEB_TV_PORT;
  try {
    webTvPort = validatePort(webTv.port ?? REMOTE.WEB_TV_PORT);
  } catch {
    // porta inválida no arquivo: fica a padrão
  }
  return Object.freeze({
    remote: Object.freeze({
      enabled: remote.enabled !== false,
      port,
      password: isStoredPassword(remote.password) ? Object.freeze({ ...remote.password }) : null,
      customHost,
    }),
    updates: Object.freeze({
      token: typeof sealed === 'string' && sealed.length <= MAX_SEALED_TOKEN && SEALED_TOKEN_PATTERN.test(sealed)
        ? sealed
        : null,
    }),
    idle: normalizeGlobalIdle(raw?.idle),
    webTv: Object.freeze({ enabled: webTv.enabled !== false, port: webTvPort }),
  });
}

/** Mesmo esquema do tv-painel.json: escrita atômica via arquivo temporário. */
function createSystemStore(filePath, logger = console) {
  function load() {
    try {
      return normalizeSystem(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn(`Configuração do sistema ilegível em ${filePath}; usando padrão.`, err);
      }
      return DEFAULT_SYSTEM;
    }
  }

  function save(system) {
    const clean = normalizeSystem(system);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return clean;
  }

  /** Aplica uma mudança só no bloco "remote" e devolve o estado salvo. */
  function updateRemote(changes) {
    const current = load();
    return save({ ...current, remote: { ...current.remote, ...changes } });
  }

  /** Idem para o bloco "updates" (token de atualização). */
  function updateUpdates(changes) {
    const current = load();
    return save({ ...current, updates: { ...current.updates, ...changes } });
  }

  /** Idem para o bloco "idle" (tela de descanso geral). */
  function updateIdle(changes) {
    const current = load();
    return save({ ...current, idle: { ...current.idle, ...changes } });
  }

  /** Idem para o bloco "webTv" (TV pelo navegador). */
  function updateWebTv(changes) {
    const current = load();
    return save({ ...current, webTv: { ...current.webTv, ...changes } });
  }

  return Object.freeze({ load, save, updateRemote, updateUpdates, updateIdle, updateWebTv });
}

module.exports = {
  REMOTE,
  DEFAULT_SYSTEM,
  SettingsError,
  validatePort,
  validatePassword,
  validateCustomHost,
  hashPassword,
  verifyPassword,
  verifyPasswordAsync,
  normalizeSystem,
  createSystemStore,
};
