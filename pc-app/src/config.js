'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { normalizeTargetIdle } = require('./idleScreen');

/** Mesmos limites validados pelo app da TV (PanelConfig.java). */
const LIMITS = Object.freeze({
  MAX_SCREENS: 12,
  MAX_URL_LENGTH: 2048,
  MIN_ROTATE_SEC: 10,
  MAX_ROTATE_SEC: 3600,
  DEFAULT_ROTATE_SEC: 60,
  MAX_RELOAD_MIN: 1440,
  AUTO_ZOOM: 0,
  DEFAULT_ZOOM: 100,
  MIN_ZOOM: 25,
  MAX_ZOOM: 400,
});

/** Layouts de tela dividida → quantidade de painéis (Layouts.java). */
const LAYOUTS = Object.freeze({
  full: 1,
  'cols-2': 2,
  'rows-2': 2,
  'cols-3': 3,
  'main-2': 3,
  'grid-4': 4,
});

const DEFAULT_PORT = 8765;
const TOKEN_PATTERN = /^[A-Z0-9]{8}$/;
const HOST_PATTERN = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

const DEFAULT_PANELS = Object.freeze({
  screens: Object.freeze([]),
  rotateSec: LIMITS.DEFAULT_ROTATE_SEC,
  reloadMin: 0,
});

const EMPTY_STATE = Object.freeze({ tvs: Object.freeze([]), activeTvId: null });

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** Aceita só http/https e devolve a URL normalizada (com escapes que o Java também aceita). */
function validateUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    throw new ValidationError('Informe uma URL.');
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new ValidationError(`URL inválida: ${text}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new ValidationError(`Use http:// ou https:// (${text}).`);
  }
  if (parsed.href.length > LIMITS.MAX_URL_LENGTH) {
    throw new ValidationError('URL longa demais.');
  }
  return parsed.href;
}

function intInRange(label, value, fallback, min, max) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new ValidationError(`${label} deve ser um número inteiro entre ${min} e ${max}.`);
  }
  return number;
}

function validateSettings(input) {
  const source = input ?? {};
  const host = String(source.host ?? '').trim();
  if (!HOST_PATTERN.test(host)) {
    throw new ValidationError('Informe o IP ou nome da TV (ex.: 10.100.1.148).');
  }
  const port = intInRange('Porta', source.port, DEFAULT_PORT, 1, 65535);
  const token = String(source.token ?? '').trim().toUpperCase();
  if (!TOKEN_PATTERN.test(token)) {
    throw new ValidationError('O código da TV tem 8 letras/números (aparece na TV ao apertar ☰).');
  }
  return Object.freeze({ host, port, token });
}

function withLabel(label, fn) {
  try {
    return fn();
  } catch (err) {
    throw new ValidationError(`${label}: ${err.message}`);
  }
}

function validateZoom(value) {
  const zoom = intInRange('zoom', value, LIMITS.AUTO_ZOOM, LIMITS.AUTO_ZOOM, LIMITS.MAX_ZOOM);
  if (zoom !== LIMITS.AUTO_ZOOM && zoom < LIMITS.MIN_ZOOM) {
    throw new ValidationError(`zoom deve estar entre ${LIMITS.MIN_ZOOM} e ${LIMITS.MAX_ZOOM}%.`);
  }
  return zoom;
}

function validateScreen(raw, position) {
  const label = `Tela ${position}`;
  const layout = raw?.layout;
  if (!Object.hasOwn(LAYOUTS, layout)) {
    throw new ValidationError(`${label}: layout desconhecido.`);
  }
  const expected = LAYOUTS[layout];
  if (!Array.isArray(raw.panes) || raw.panes.length !== expected) {
    throw new ValidationError(`${label}: este layout precisa de ${expected} painel(is).`);
  }
  const panes = raw.panes.map((pane, index) => withLabel(`${label}, painel ${String.fromCharCode(65 + index)}`,
    () => Object.freeze({ url: validateUrl(pane?.url), zoom: validateZoom(pane?.zoom) })));
  return Object.freeze({ layout, panes: Object.freeze(panes) });
}

/** Formato antigo ({urls: [...]}) vira uma tela cheia por URL. */
function legacyScreens(urls) {
  return urls
    .filter((url) => typeof url === 'string' && url.trim() !== '')
    .map((url) => ({ layout: 'full', panes: [{ url, zoom: LIMITS.AUTO_ZOOM }] }));
}

function validatePanels(input) {
  const source = input ?? {};
  let rawScreens;
  if (Array.isArray(source.screens)) {
    rawScreens = source.screens;
  } else if (Array.isArray(source.urls)) {
    rawScreens = legacyScreens(source.urls);
  } else {
    throw new ValidationError('Lista de telas inválida.');
  }
  if (rawScreens.length > LIMITS.MAX_SCREENS) {
    throw new ValidationError(`No máximo ${LIMITS.MAX_SCREENS} telas.`);
  }
  return Object.freeze({
    screens: Object.freeze(rawScreens.map((screen, index) => validateScreen(screen, index + 1))),
    rotateSec: intInRange('Tempo de troca', source.rotateSec, LIMITS.DEFAULT_ROTATE_SEC,
      LIMITS.MIN_ROTATE_SEC, LIMITS.MAX_ROTATE_SEC),
    reloadMin: intInRange('Recarregar a cada', source.reloadMin, 0, 0, LIMITS.MAX_RELOAD_MIN),
  });
}

function tryValidate(validator, value, fallback) {
  try {
    return validator(value);
  } catch {
    return fallback;
  }
}

const TV_ID_PATTERN = /^tv-[a-z0-9-]{1,40}$/;
const MAX_TV_NAME = 40;

/** Ajuste da imagem (horizontal/vertical, % da tela): mesmos limites de DisplayFit.java. */
const DISPLAY_FIT = Object.freeze({ MIN: 80, MAX: 110, DEFAULT: 100 });
const DEFAULT_DISPLAY = Object.freeze({ horizontal: DISPLAY_FIT.DEFAULT, vertical: DISPLAY_FIT.DEFAULT });

/** Aceita ajuste parcial ({horizontal} ou {vertical}); o que faltar vem de `current`. */
function validateDisplayFit(input, current = DEFAULT_DISPLAY) {
  const source = input ?? {};
  const pick = (key, label) => intInRange(`Ajuste ${label}`, source[key], current[key], DISPLAY_FIT.MIN, DISPLAY_FIT.MAX);
  return Object.freeze({ horizontal: pick('horizontal', 'horizontal'), vertical: pick('vertical', 'vertical') });
}

/**
 * Tipos de destino: TV com o app (rede), monitor ligado a este PC (HDMI, VGA, DVI...)
 * ou TV pelo navegador (Smart TV sem app, pareada por código).
 */
const TARGET_KINDS = Object.freeze({ TV: 'tv', MONITOR: 'monitor', WEB: 'web' });
/** sha256 (hex) do token que o navegador da TV guarda: o token em si nunca fica no PC. */
const TOKEN_HASH_PATTERN = /^[a-f0-9]{64}$/;
const DISPLAY_ID_PATTERN = /^\d{1,20}$/;
const MAX_DISPLAY_NUMBER = 64;
const MAX_MONITOR_LABEL = 80;
const MAX_CONNECTION_LABEL = 30;

/** Qual monitor do PC: id do Electron (casa primeiro) + número do Windows (DISPLAYn, se o id mudar). */
function validateMonitorTarget(source) {
  const displayId = String(source.displayId ?? '').trim();
  if (!DISPLAY_ID_PATTERN.test(displayId)) {
    throw new ValidationError('Escolha o monitor (HDMI, VGA, DVI...) na lista.');
  }
  const displayNumber = intInRange('Número do monitor', source.displayNumber, null, 1, MAX_DISPLAY_NUMBER);
  const text = (value, max) => String(value ?? '').trim().slice(0, max);
  return {
    kind: TARGET_KINDS.MONITOR,
    displayId,
    displayNumber,
    monitorLabel: text(source.monitorLabel, MAX_MONITOR_LABEL),
    connection: text(source.connection, MAX_CONNECTION_LABEL),
    enabled: source.enabled !== false,
    display: tryValidate(validateDisplayFit, source.display, DEFAULT_DISPLAY),
  };
}

/** Um destino cadastrado (TV ou monitor do PC): nome + conexão + as telas que ele mostra. */
function validateTv(input) {
  const source = input ?? {};
  const id = String(source.id ?? '');
  if (!TV_ID_PATTERN.test(id)) {
    throw new ValidationError('Identificador de TV inválido.');
  }
  const name = String(source.name ?? '').trim();
  if (!name || name.length > MAX_TV_NAME) {
    throw new ValidationError(`Dê um nome para a TV (até ${MAX_TV_NAME} letras), ex.: Recepção.`);
  }
  const kind = source.kind ?? TARGET_KINDS.TV;
  if (!Object.values(TARGET_KINDS).includes(kind)) {
    throw new ValidationError('Tipo de destino desconhecido.');
  }
  let connection;
  if (kind === TARGET_KINDS.MONITOR) {
    connection = validateMonitorTarget(source);
  } else if (kind === TARGET_KINDS.WEB) {
    if (!TOKEN_HASH_PATTERN.test(String(source.tokenHash ?? ''))) {
      throw new ValidationError('Digite o código que aparece no navegador da TV.');
    }
    connection = { kind, tokenHash: source.tokenHash };
  } else {
    connection = { kind, ...validateSettings(source) };
  }
  return Object.freeze({
    id,
    name,
    ...connection,
    panels: tryValidate(validatePanels, source.panels, DEFAULT_PANELS),
    idle: normalizeTargetIdle(source.idle),
    // Site avulso que o PC mostra agora (monitor/TV pelo navegador): volta sozinho ao reiniciar o app.
    shownUrl: source.shownUrl ? tryValidate(validateUrl, source.shownUrl, null) : null,
  });
}

const isMonitorTarget = (tv) => tv?.kind === TARGET_KINDS.MONITOR;
const isWebTarget = (tv) => tv?.kind === TARGET_KINDS.WEB;
/** Fire TV com o app (fala pela API HTTP da TV). */
const isAppTarget = (tv) => (tv?.kind ?? TARGET_KINDS.TV) === TARGET_KINDS.TV;

/** Identificador novo que não colide com os já usados. */
function newTvId(existingTvs = []) {
  const used = new Set(existingTvs.map((tv) => tv.id));
  let n = existingTvs.length + 1;
  while (used.has(`tv-${n}`)) {
    n += 1;
  }
  return `tv-${n}`;
}

/** Lê o JSON salvo, aceitando o formato antigo (uma TV: {settings, panels}). */
function normalizeState(raw) {
  let candidates;
  if (Array.isArray(raw?.tvs)) {
    candidates = raw.tvs;
  } else if (raw?.settings) {
    candidates = [{ id: 'tv-1', name: 'TV 1', ...raw.settings, panels: raw.panels }];
  } else {
    candidates = [];
  }
  const seen = new Set();
  const tvs = candidates
    .map((tv) => tryValidate(validateTv, tv, null))
    .filter((tv) => tv && !seen.has(tv.id) && seen.add(tv.id));
  const activeTvId = tvs.some((tv) => tv.id === raw?.activeTvId) ? raw.activeTvId : (tvs[0]?.id ?? null);
  return Object.freeze({ tvs: Object.freeze(tvs), activeTvId });
}

/** Guarda as configurações do app do PC num JSON (escrita atômica via arquivo temporário). */
function createStore(filePath, logger = console) {
  function load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn(`Configuração ilegível em ${filePath}; usando padrão.`, err);
      }
      return EMPTY_STATE;
    }
    return normalizeState(raw);
  }

  function save(state) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return state;
  }

  return Object.freeze({ load, save });
}

module.exports = {
  LIMITS,
  LAYOUTS,
  DEFAULT_PORT,
  DEFAULT_PANELS,
  ValidationError,
  validateUrl,
  validateSettings,
  validatePanels,
  validateTv,
  validateDisplayFit,
  DISPLAY_FIT,
  DEFAULT_DISPLAY,
  isMonitorTarget,
  isWebTarget,
  isAppTarget,
  TARGET_KINDS,
  newTvId,
  createStore,
};
