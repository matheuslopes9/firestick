'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  REMOTE, createSystemStore, hashPassword, normalizeSystem, validateCustomHost, validatePassword, validatePort,
  verifyPassword,
} = require('../src/systemSettings');

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tvp-sys-')), 'sistema.json');
const silent = { warn() {} };

test('hashPassword never stores the password and verifyPassword checks it', () => {
  const stored = hashPassword('senha-forte');
  assert.ok(!JSON.stringify(stored).includes('senha-forte'));
  assert.equal(stored.hash.length, 64);
  assert.equal(verifyPassword('senha-forte', stored), true);
  assert.equal(verifyPassword('senha-errada', stored), false);
  assert.equal(verifyPassword('senha-forte', null), false);
});

test('same password gets a different salt each time', () => {
  assert.notEqual(hashPassword('abcdef').salt, hashPassword('abcdef').salt);
});

test('validatePassword enforces length limits', () => {
  assert.throws(() => validatePassword('12345'), /pelo menos 6/);
  assert.throws(() => validatePassword('x'.repeat(REMOTE.MAX_PASSWORD + 1)), /no máximo/);
  assert.throws(() => validatePassword(123456), /pelo menos 6/);
  assert.equal(validatePassword('123456'), '123456');
});

test('validatePort accepts only unprivileged ports', () => {
  assert.equal(validatePort('8780'), 8780);
  assert.throws(() => validatePort(80), /entre 1024/);
  assert.throws(() => validatePort(70000), /entre 1024/);
  assert.throws(() => validatePort('abc'), /entre 1024/);
});

test('validateCustomHost keeps only the DNS name, empty means none', () => {
  assert.equal(validateCustomHost(''), null);
  assert.equal(validateCustomHost('   '), null);
  assert.equal(validateCustomHost(null), null);
  assert.equal(validateCustomHost('Paineis.Empresa.Local'), 'paineis.empresa.local');
  assert.equal(validateCustomHost('http://paineis.empresa.local:8780/'), 'paineis.empresa.local');
  assert.equal(validateCustomHost('telas'), 'telas');
  assert.throws(() => validateCustomHost('10.100.3.215'), /já funciona sem configurar/);
  assert.throws(() => validateCustomHost('localhost'), /Nome inválido/);
  assert.throws(() => validateCustomHost('meu painel.local'), /Nome inválido/);
  assert.throws(() => validateCustomHost('-ruim.local'), /Nome inválido/);
  assert.throws(() => validateCustomHost(`${'a'.repeat(64)}.local`), /Nome inválido/);
});

test('normalizeSystem falls back to defaults on broken data', () => {
  const system = normalizeSystem({
    remote: { enabled: 'yes', port: 1, password: { salt: 'zz', hash: 'nope' }, customHost: 'com espaço' },
  });
  assert.deepEqual(system.remote, { enabled: true, port: REMOTE.DEFAULT_PORT, password: null, customHost: null });
  assert.equal(normalizeSystem(null).remote.enabled, true);
  assert.equal(normalizeSystem({ remote: { enabled: false } }).remote.enabled, false);
});

test('store starts with defaults and persists remote changes', () => {
  const file = tempFile();
  const store = createSystemStore(file, silent);
  assert.deepEqual(store.load().remote, { enabled: true, port: REMOTE.DEFAULT_PORT, password: null, customHost: null });

  const password = hashPassword('segredo1');
  store.updateRemote({ port: 9000, password });
  const reloaded = createSystemStore(file, silent).load();
  assert.equal(reloaded.remote.port, 9000);
  assert.equal(reloaded.remote.enabled, true);
  assert.equal(verifyPassword('segredo1', reloaded.remote.password), true);
});

test('updates block keeps only a sealed (base64) token', () => {
  assert.equal(normalizeSystem(null).updates.token, null);
  assert.equal(normalizeSystem({ updates: { token: 'QUJDRA==' } }).updates.token, 'QUJDRA==');
  assert.equal(normalizeSystem({ updates: { token: 'github_pat_texto puro' } }).updates.token, null);
  assert.equal(normalizeSystem({ updates: { token: 'A'.repeat(5000) } }).updates.token, null);

  const file = tempFile();
  const store = createSystemStore(file, silent);
  store.updateRemote({ port: 9100 });
  store.updateUpdates({ token: 'c2VsYWRv' });
  const reloaded = createSystemStore(file, silent).load();
  assert.equal(reloaded.updates.token, 'c2VsYWRv');
  assert.equal(reloaded.remote.port, 9100, 'mexer no token não apaga o resto');
  assert.equal(store.updateUpdates({ token: null }).updates.token, null);
});

test('store survives an unreadable file', () => {
  const file = tempFile();
  fs.writeFileSync(file, '{ quebrado');
  assert.equal(createSystemStore(file, silent).load().remote.port, REMOTE.DEFAULT_PORT);
});
