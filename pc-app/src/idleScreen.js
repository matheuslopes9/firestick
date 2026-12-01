'use strict';

/**
 * Tela de descanso: a imagem mostrada quando a TV/monitor não tem nenhuma tela
 * configurada. Há uma imagem geral (Sistema) e cada destino escolhe entre usar a
 * geral, ter a sua própria ou mostrar a tela padrão do app.
 *
 * As imagens chegam já reduzidas pela interface (JPEG até 1920×1080) e ficam na
 * pasta "descanso", com o nome tirado do conteúdo (sha256): o mesmo nome serve de
 * identificador para saber se a TV já tem a imagem certa.
 * Sem Electron, para poder ser testado no Node puro.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const IDLE_LIMITS = Object.freeze({
  /** Já reduzida pela interface fica bem abaixo disso; é o teto do que o PC aceita. */
  MAX_BYTES: 3 * 1024 * 1024,
  /** Mesmo teto do app da TV (ApiRouter.MAX_IDLE_BASE64). */
  MAX_BASE64: 4 * 1024 * 1024,
});

/** global: usa a imagem geral · custom: imagem própria · default: tela padrão do app. */
const IDLE_MODES = Object.freeze(['global', 'custom', 'default']);
/** cover: preenche a tela (pode cortar as bordas) · contain: imagem inteira (pode sobrar faixa preta). */
const IDLE_FITS = Object.freeze(['cover', 'contain']);

const IMAGE_NAME_PATTERN = /^[a-f0-9]{32}\.jpg$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const DATA_URL_PREFIX = /^data:image\/jpeg;base64,/;

const DEFAULT_TARGET_IDLE = Object.freeze({ mode: 'global', fit: 'cover', image: null });
const DEFAULT_GLOBAL_IDLE = Object.freeze({ fit: 'cover', image: null });

class IdleError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IdleError';
  }
}

const isImageName = (value) => typeof value === 'string' && IMAGE_NAME_PATTERN.test(value);
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

/** Lê o que está salvo (tv-painel.json): o que estiver estragado volta ao padrão. */
function normalizeTargetIdle(raw) {
  return Object.freeze({
    mode: pick(raw?.mode, IDLE_MODES, DEFAULT_TARGET_IDLE.mode),
    fit: pick(raw?.fit, IDLE_FITS, DEFAULT_TARGET_IDLE.fit),
    image: isImageName(raw?.image) ? raw.image : null,
  });
}

/** Idem para a imagem geral (sistema.json). */
function normalizeGlobalIdle(raw) {
  return Object.freeze({
    fit: pick(raw?.fit, IDLE_FITS, DEFAULT_GLOBAL_IDLE.fit),
    image: isImageName(raw?.image) ? raw.image : null,
  });
}

/** Mudança de opções vinda da interface (modo e/ou encaixe); o que faltar fica como está. */
function validateIdleOptions(input, { allowMode }) {
  const source = input ?? {};
  const changes = {};
  if (source.fit !== undefined) {
    if (!IDLE_FITS.includes(source.fit)) {
      throw new IdleError('Encaixe da imagem desconhecido.');
    }
    changes.fit = source.fit;
  }
  if (source.mode !== undefined) {
    if (!allowMode || !IDLE_MODES.includes(source.mode)) {
      throw new IdleError('Opção de tela de descanso desconhecida.');
    }
    changes.mode = source.mode;
  }
  return changes;
}

/** Imagem enviada pela interface (base64 de um JPEG, com ou sem o prefixo data:). */
function decodeIdleImage(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new IdleError('Escolha uma imagem.');
  }
  const base64 = value.replace(DATA_URL_PREFIX, '');
  if (base64.length > IDLE_LIMITS.MAX_BASE64 || !BASE64_PATTERN.test(base64)) {
    throw new IdleError('Imagem inválida ou grande demais.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > IDLE_LIMITS.MAX_BYTES) {
    throw new IdleError('Imagem grande demais (máx. 3 MB depois de reduzida).');
  }
  if (bytes.length < JPEG_MAGIC.length || !bytes.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) {
    throw new IdleError('A imagem precisa chegar como JPEG.');
  }
  return bytes;
}

/**
 * Qual imagem um destino mostra agora.
 * @returns {{ image: string|null, fit: string, source: 'global'|'custom'|'default' }}
 */
function resolveIdle(targetIdle, globalIdle) {
  const target = normalizeTargetIdle(targetIdle);
  const global = normalizeGlobalIdle(globalIdle);
  if (target.mode === 'custom' && target.image) {
    return Object.freeze({ image: target.image, fit: target.fit, source: 'custom' });
  }
  if (target.mode === 'global' && global.image) {
    return Object.freeze({ image: global.image, fit: global.fit, source: 'global' });
  }
  return Object.freeze({ image: null, fit: target.mode === 'global' ? global.fit : target.fit, source: 'default' });
}

/** Identificador da imagem (o nome sem .jpg): é o que a TV guarda e devolve no status. */
const imageId = (name) => (name ? name.slice(0, -'.jpg'.length) : null);

/** Pasta das imagens: grava pelo conteúdo, lê e apaga as que ninguém usa mais. */
function createIdleFiles(dir, { fsImpl = fs, logger = console } = {}) {
  const fullPath = (name) => {
    if (!isImageName(name)) {
      throw new IdleError('Nome de imagem inválido.');
    }
    return path.join(dir, name);
  };

  function write(bytes) {
    const name = `${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.jpg`;
    const target = fullPath(name);
    if (!fsImpl.existsSync(target)) {
      fsImpl.mkdirSync(dir, { recursive: true });
      const tmp = `${target}.tmp`;
      fsImpl.writeFileSync(tmp, bytes);
      fsImpl.renameSync(tmp, target);
    }
    return name;
  }

  function read(name) {
    if (!isImageName(name)) {
      return null;
    }
    try {
      return fsImpl.readFileSync(fullPath(name));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn(`Não foi possível ler a imagem de descanso ${name}:`, err.message);
      }
      return null;
    }
  }

  /** Apaga as imagens que não estão em `keep` (trocadas ou removidas). */
  function prune(keep) {
    let names = [];
    try {
      names = fsImpl.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (isImageName(name) && !keep.has(name)) {
        try {
          fsImpl.unlinkSync(path.join(dir, name));
        } catch (err) {
          logger.warn(`Não foi possível apagar a imagem antiga ${name}:`, err.message);
        }
      }
    }
  }

  return Object.freeze({ write, read, prune, path: fullPath });
}

module.exports = {
  IDLE_LIMITS,
  IDLE_MODES,
  IDLE_FITS,
  DEFAULT_TARGET_IDLE,
  DEFAULT_GLOBAL_IDLE,
  IdleError,
  normalizeTargetIdle,
  normalizeGlobalIdle,
  validateIdleOptions,
  decodeIdleImage,
  resolveIdle,
  imageId,
  createIdleFiles,
};
