'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  STATUS, createUpdater, friendlyError, parseFeedConfig, releaseNotesText, validateUpdateToken,
} = require('../src/updater');

const TOKEN = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnop';
const FEED = Object.freeze({ owner: 'empresa', repo: 'tv-painel', private: true });
const PUBLIC_FEED = Object.freeze({ owner: 'empresa', repo: 'tv-painel-releases', private: false });
const silent = { warn() {} };

/** Imita o autoUpdater do electron-updater: só o que o updater.js usa. */
function fakeUpdater({ latest = '1.1.0', current = '1.0.0', failWith = null, downloadFails = null } = {}) {
  const updater = new EventEmitter();
  updater.feeds = [];
  updater.installs = [];
  updater.setFeedURL = (options) => updater.feeds.push(options);
  updater.checkForUpdates = async () => {
    if (failWith) {
      throw failWith;
    }
    const updateInfo = { version: latest, releaseNotes: '<p>Corrige o rodízio</p>' };
    if (latest !== current) {
      updater.emit('update-available', updateInfo);
    }
    return { updateInfo };
  };
  updater.downloadUpdate = async () => {
    if (downloadFails) {
      throw downloadFails;
    }
    updater.emit('download-progress', { percent: 42.4 });
    return ['setup.exe'];
  };
  updater.quitAndInstall = (silentInstall, runAfter) => updater.installs.push({ silentInstall, runAfter });
  return updater;
}

function memoryTokenStore(initial = null) {
  let token = initial;
  return { get: () => token, set: (value) => { token = value; } };
}

function setup(options = {}) {
  const updater = fakeUpdater(options);
  const tokenStore = memoryTokenStore(options.token === undefined ? TOKEN : options.token);
  const timers = [];
  const subject = createUpdater({
    updater,
    feed: options.feed === undefined ? FEED : options.feed,
    currentVersion: '1.0.0',
    tokenStore,
    logger: silent,
    delay: (fn) => timers.push(fn),
  });
  return { subject, updater, tokenStore, timers };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('parseFeedConfig reads owner/repo from app-update.yml and ignores other providers', () => {
  const yml = 'owner: empresa\nrepo: tv-painel\nprovider: github\nprivate: true\nupdaterCacheDirName: tv-painel-controle-updater\n';
  assert.deepEqual(parseFeedConfig(yml), { owner: 'empresa', repo: 'tv-painel', private: true });
  assert.deepEqual(parseFeedConfig("owner: 'empresa'\r\nrepo: \"tv-painel\"\r\nprovider: github"),
    { owner: 'empresa', repo: 'tv-painel', private: false });
  assert.equal(parseFeedConfig('provider: generic\nurl: http://x'), null);
  assert.equal(parseFeedConfig('provider: github\nowner: ../evil\nrepo: x'), null);
  assert.equal(parseFeedConfig(''), null);
});

test('validateUpdateToken trims, accepts GitHub formats and empty means remove', () => {
  assert.equal(validateUpdateToken(`  ${TOKEN}\n`), TOKEN);
  assert.equal(validateUpdateToken(`ghp_${'a'.repeat(36)}`), `ghp_${'a'.repeat(36)}`);
  assert.equal(validateUpdateToken(''), null);
  assert.equal(validateUpdateToken(null), null);
  assert.throws(() => validateUpdateToken('curto'), /Token inválido/);
  assert.throws(() => validateUpdateToken(`${TOKEN} extra`), /Token inválido/);
  assert.throws(() => validateUpdateToken('x'.repeat(300)), /Token inválido/);
});

test('info never exposes the token', () => {
  const { subject } = setup();
  const info = subject.info();
  assert.equal(info.hasToken, true);
  assert.equal(info.repo, 'empresa/tv-painel');
  assert.ok(!JSON.stringify(info).includes(TOKEN));
});

test('without feed (npm start/portable) the updater is unavailable', async () => {
  const { subject } = setup({ feed: null });
  assert.equal(subject.info().available, false);
  await assert.rejects(subject.check(), /só funciona no app instalado/);
});

test('check without token asks for it', async () => {
  const { subject } = setup({ token: null });
  await assert.rejects(subject.check(), /Cadastre antes o token/);
});

test('check finds a newer version and passes the token only to the feed', async () => {
  const { subject, updater } = setup();
  const info = await subject.check();
  assert.equal(info.status, STATUS.AVAILABLE);
  assert.equal(info.latest, '1.1.0');
  assert.equal(info.notes, 'Corrige o rodízio');
  assert.deepEqual(updater.feeds[0], { provider: 'github', owner: 'empresa', repo: 'tv-painel', private: true, token: TOKEN });
  assert.equal(updater.listenerCount('update-available'), 0);
});

test('check reports when already up to date', async () => {
  const { subject } = setup({ latest: '1.0.0' });
  const info = await subject.check();
  assert.equal(info.status, STATUS.CURRENT);
  assert.equal(info.latest, '1.0.0');
});

test('check turns GitHub failures into friendly errors', async () => {
  const unauthorized = setup({ failWith: new Error('HttpError: 401 Unauthorized "Bad credentials"') });
  const info = await unauthorized.subject.check();
  assert.equal(info.status, STATUS.ERROR);
  assert.match(info.error, /recusou o token/);

  const offline = setup({ failWith: Object.assign(new Error('getaddrinfo ENOTFOUND api.github.com'), { code: 'ENOTFOUND' }) });
  assert.match((await offline.subject.check()).error, /Sem acesso ao GitHub/);
});

test('install requires a found update, downloads, then quits and installs silently', async () => {
  const { subject, updater, timers } = setup();
  assert.throws(() => subject.install(), /Procure a atualização primeiro/);
  await subject.check();
  assert.equal(subject.install().status, STATUS.DOWNLOADING);
  assert.throws(() => subject.install(), /em andamento/);
  await flush();
  assert.equal(subject.info().status, STATUS.INSTALLING);
  assert.equal(subject.info().percent, 100);
  assert.equal(updater.installs.length, 0, 'espera a resposta chegar à página antes de fechar');
  timers.forEach((fn) => fn());
  assert.deepEqual(updater.installs, [{ silentInstall: true, runAfter: true }]);
});

test('installer that fails to start (error event) leaves "installing" and can retry', async () => {
  const { subject, updater, timers } = setup();
  await subject.check();
  subject.install();
  await flush();
  timers.shift()();
  updater.emit('error', new Error('spawn EACCES'));
  assert.equal(subject.info().status, STATUS.ERROR);
  assert.match(subject.info().error, /spawn EACCES/);
  assert.equal((await subject.check()).status, STATUS.AVAILABLE);
});

test('quitAndInstall throwing or the app never closing both end in error', async () => {
  const throwing = setup();
  throwing.updater.quitAndInstall = () => { throw new Error('No valid update available'); };
  await throwing.subject.check();
  throwing.subject.install();
  await flush();
  throwing.timers.shift()();
  assert.equal(throwing.subject.info().status, STATUS.ERROR);

  const stuck = setup();
  await stuck.subject.check();
  stuck.subject.install();
  await flush();
  stuck.timers.shift()(); // chama o quitAndInstall (o app "não fecha")
  assert.equal(stuck.subject.info().status, STATUS.INSTALLING);
  stuck.timers.shift()(); // vigia
  assert.equal(stuck.subject.info().status, STATUS.ERROR);
  assert.match(stuck.subject.info().error, /não conseguiu fechar o app/);
});

test('error events outside download/install do not change the state', async () => {
  const { subject, updater } = setup({ latest: '1.0.0' });
  await subject.check();
  updater.emit('error', new Error('qualquer'));
  assert.equal(subject.info().status, STATUS.CURRENT);
});

test('rate limit is not blamed on the token', () => {
  assert.match(friendlyError(new Error('HttpError: 403 Forbidden "API rate limit exceeded"'), FEED), /limitou as consultas/);
});

test('a failed download goes to error and can be retried after a new check', async () => {
  const { subject } = setup({ downloadFails: new Error('sha512 checksum mismatch') });
  await subject.check();
  subject.install();
  await flush();
  assert.equal(subject.info().status, STATUS.ERROR);
  assert.match(subject.info().error, /veio diferente do publicado/);
  assert.equal((await subject.check()).status, STATUS.AVAILABLE);
});

test('download progress is reported as a whole percent', () => {
  const { subject, updater } = setup();
  updater.emit('download-progress', { percent: 12.6 });
  assert.equal(subject.info().percent, 13);
});

test('setToken stores, clears and resets the state', async () => {
  const { subject, tokenStore } = setup();
  await subject.check();
  const cleared = subject.setToken('');
  assert.equal(tokenStore.get(), null);
  assert.equal(cleared.hasToken, false);
  assert.equal(cleared.status, STATUS.IDLE);
  subject.setToken(TOKEN);
  assert.equal(tokenStore.get(), TOKEN);
  assert.throws(() => subject.setToken('inválido!'), /Token inválido/);
});

test('releaseNotesText strips HTML, joins lists and caps the size', () => {
  assert.equal(releaseNotesText('<h2>Novidades</h2><ul><li>A</li></ul>'), 'NovidadesA');
  assert.equal(releaseNotesText([{ note: 'um' }, { note: 'dois' }]), 'um\ndois');
  assert.equal(releaseNotesText(null), null);
  assert.equal(releaseNotesText('x'.repeat(5000)).length, 2000);
});

test('friendlyError covers missing releases and falls back to the raw message', () => {
  assert.match(friendlyError({ code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND', message: '' }, FEED), /Nenhuma versão publicada em empresa\/tv-painel/);
  assert.match(friendlyError(new Error('algo estranho'), FEED), /Falha na atualização: algo estranho/);
});

test('public releases repo: no token needed and the feed goes without one', async () => {
  const { subject, updater } = setup({ feed: PUBLIC_FEED, token: null });
  const before = subject.info();
  assert.equal(before.needsToken, false);
  assert.equal(before.releasesUrl, 'https://github.com/empresa/tv-painel-releases/releases/latest');
  assert.equal(before.installerUrl,
    'https://github.com/empresa/tv-painel-releases/releases/latest/download/TV-Painel-Controle-Setup.exe');

  const info = await subject.check();

  assert.equal(info.status, STATUS.AVAILABLE);
  assert.deepEqual(updater.feeds.at(-1), { provider: 'github', owner: 'empresa', repo: 'tv-painel-releases' });
});

test('private repo keeps asking for the token and hides the public download link', async () => {
  const { subject } = setup({ token: null });
  assert.equal(subject.info().needsToken, true);
  assert.equal(subject.info().releasesUrl, null);
  assert.equal(subject.info().installerUrl, null);
  await assert.rejects(subject.check(), /token/);
});

test('autoCheck only looks for updates when it can and never installs', async () => {
  const { subject, updater } = setup({ feed: PUBLIC_FEED, token: null });

  const found = await subject.autoCheck();
  assert.equal(found.status, STATUS.AVAILABLE);
  assert.equal(updater.feeds.length, 1);

  // Já achou: não consulta de novo nem baixa.
  await subject.autoCheck();
  assert.equal(updater.feeds.length, 1);
  assert.equal(updater.installs.length, 0);

  const offline = setup({ feed: null });
  assert.equal((await offline.subject.autoCheck()).available, false);
  const noToken = setup({ token: null });
  assert.equal((await noToken.subject.autoCheck()).status, STATUS.IDLE);
  assert.equal(noToken.updater.feeds.length, 0);
});

test('friendlyError talks about the public repo when there is no token', () => {
  assert.match(friendlyError(new Error('HttpError: 404 Not Found'), PUBLIC_FEED), /Nenhuma versão publicada em empresa\/tv-painel-releases ainda/);
  assert.match(friendlyError(new Error('403 Forbidden'), PUBLIC_FEED), /público/);
});
