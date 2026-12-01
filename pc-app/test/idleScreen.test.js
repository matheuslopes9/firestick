'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  IDLE_LIMITS, IdleError, createIdleFiles, decodeIdleImage, imageId, normalizeGlobalIdle,
  normalizeTargetIdle, resolveIdle, validateIdleOptions,
} = require('../src/idleScreen');
const { validateTv } = require('../src/config');
const { normalizeSystem } = require('../src/systemSettings');

/** Um "JPEG" mínimo: só o cabeçalho importa para a validação. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const NAME_A = `${'a'.repeat(32)}.jpg`;
const NAME_B = `${'b'.repeat(32)}.jpg`;

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tvp-idle-'));

describe('normalize', () => {
  test('destino sem nada salvo usa a imagem geral, preenchendo a tela', () => {
    assert.deepEqual(normalizeTargetIdle(undefined), { mode: 'global', fit: 'cover', image: null });
    assert.deepEqual(normalizeGlobalIdle(null), { fit: 'cover', image: null });
  });

  test('valores estragados voltam ao padrão (nome de arquivo nunca vira caminho)', () => {
    const idle = normalizeTargetIdle({ mode: 'x', fit: 'stretch', image: '../../segredo.jpg' });
    assert.deepEqual(idle, { mode: 'global', fit: 'cover', image: null });
    assert.deepEqual(normalizeTargetIdle({ mode: 'custom', fit: 'contain', image: NAME_A }),
      { mode: 'custom', fit: 'contain', image: NAME_A });
  });

  test('validateTv e normalizeSystem guardam o bloco idle', () => {
    const tv = validateTv({ id: 'tv-1', name: 'Recepção', host: '10.0.0.5', token: 'ABCD2345', idle: { mode: 'default' } });
    assert.equal(tv.idle.mode, 'default');
    assert.equal(validateTv({ id: 'tv-1', name: 'R', host: '10.0.0.5', token: 'ABCD2345' }).idle.mode, 'global');
    assert.deepEqual(normalizeSystem({ idle: { image: NAME_A, fit: 'contain' } }).idle, { image: NAME_A, fit: 'contain' });
    assert.deepEqual(normalizeSystem({}).idle, { image: null, fit: 'cover' });
  });
});

describe('resolveIdle', () => {
  const global = { image: NAME_A, fit: 'contain' };

  test('global usa a imagem e o encaixe gerais', () => {
    assert.deepEqual(resolveIdle({ mode: 'global' }, global), { image: NAME_A, fit: 'contain', source: 'global' });
  });

  test('custom usa a própria; sem imagem própria, fica a tela padrão', () => {
    assert.deepEqual(resolveIdle({ mode: 'custom', image: NAME_B, fit: 'cover' }, global),
      { image: NAME_B, fit: 'cover', source: 'custom' });
    assert.equal(resolveIdle({ mode: 'custom', image: null }, global).source, 'default');
  });

  test('default ignora a geral; global sem imagem geral também é a tela padrão', () => {
    assert.equal(resolveIdle({ mode: 'default', image: NAME_B }, global).image, null);
    assert.equal(resolveIdle({ mode: 'global' }, { image: null }).source, 'default');
  });

  test('imageId tira a extensão', () => {
    assert.equal(imageId(NAME_A), 'a'.repeat(32));
    assert.equal(imageId(null), null);
  });
});

describe('validateIdleOptions', () => {
  test('aceita só encaixes e modos conhecidos', () => {
    assert.deepEqual(validateIdleOptions({ fit: 'contain' }, { allowMode: false }), { fit: 'contain' });
    assert.deepEqual(validateIdleOptions({ mode: 'custom' }, { allowMode: true }), { mode: 'custom' });
    assert.deepEqual(validateIdleOptions({}, { allowMode: true }), {});
    assert.throws(() => validateIdleOptions({ fit: 'fill' }, { allowMode: true }), IdleError);
    assert.throws(() => validateIdleOptions({ mode: 'nope' }, { allowMode: true }), IdleError);
  });

  test('a imagem geral não tem modo', () => {
    assert.throws(() => validateIdleOptions({ mode: 'custom' }, { allowMode: false }), IdleError);
  });
});

describe('decodeIdleImage', () => {
  test('aceita JPEG em base64, com ou sem prefixo data:', () => {
    const base64 = JPEG.toString('base64');
    assert.deepEqual(decodeIdleImage(base64), JPEG);
    assert.deepEqual(decodeIdleImage(`data:image/jpeg;base64,${base64}`), JPEG);
  });

  test('recusa vazio, não-JPEG, base64 inválido e grande demais', () => {
    assert.throws(() => decodeIdleImage(''), /Escolha uma imagem/);
    assert.throws(() => decodeIdleImage(undefined), IdleError);
    assert.throws(() => decodeIdleImage(Buffer.from('\x89PNG\r\n').toString('base64')), /JPEG/);
    assert.throws(() => decodeIdleImage('não é base64!'), /inválida/);
    assert.throws(() => decodeIdleImage('A'.repeat(IDLE_LIMITS.MAX_BASE64 + 4)), /grande demais/);
  });
});

describe('createIdleFiles', () => {
  test('grava pelo conteúdo (mesma imagem, mesmo nome) e lê de volta', () => {
    const dir = tempDir();
    const files = createIdleFiles(path.join(dir, 'descanso'));
    const name = files.write(JPEG);
    assert.match(name, /^[a-f0-9]{32}\.jpg$/);
    assert.equal(files.write(JPEG), name);
    assert.deepEqual(files.read(name), JPEG);
    assert.equal(files.path(name), path.join(dir, 'descanso', name));
  });

  test('read devolve null para nome inválido ou arquivo que sumiu', () => {
    const files = createIdleFiles(tempDir());
    assert.equal(files.read('../tv-painel.json'), null);
    assert.equal(files.read(NAME_A), null);
    assert.throws(() => files.path('../x.jpg'), IdleError);
  });

  test('prune apaga só as imagens que ninguém usa', () => {
    const dir = tempDir();
    const files = createIdleFiles(dir);
    const kept = files.write(JPEG);
    const dropped = files.write(Buffer.concat([JPEG, Buffer.from([1])]));
    fs.writeFileSync(path.join(dir, 'outro.txt'), 'não é imagem');
    files.prune(new Set([kept]));
    assert.deepEqual(fs.readdirSync(dir).sort(), [kept, 'outro.txt'].sort());
    assert.notEqual(kept, dropped);
  });

  test('prune sem a pasta não falha', () => {
    const files = createIdleFiles(path.join(tempDir(), 'nao-existe'));
    assert.doesNotThrow(() => files.prune(new Set()));
  });
});
