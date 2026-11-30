'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createRemoteAccess, lanAddresses } = require('../src/remoteAccess');
const { createSystemStore, verifyPasswordAsync } = require('../src/systemSettings');

const silent = { warn() {}, error() {} };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvp-remote-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><head><title>x</title></head><body><script src="a.js"></script></body></html>');
  const systemStore = createSystemStore(path.join(dir, 'sistema.json'), silent);
  const access = createRemoteAccess({
    systemStore,
    rendererDir: dir,
    isAllowed: () => true,
    call: async () => null,
    interfaces: () => ({ eth: [{ family: 'IPv4', internal: false, address: '10.0.0.7' }] }),
    hostname: () => 'PC-CONTROLE',
    logger: silent,
  });
  return { access, systemStore };
}

/** Porta livre agora (o SO escolhe) para não depender da 8780 estar desocupada. */
function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

test('lanAddresses keeps external IPv4 only', () => {
  const list = lanAddresses({
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    eth: [{ family: 'IPv6', internal: false, address: 'fe80::1' }, { family: 'IPv4', internal: false, address: '10.100.1.20' }],
    wifi: [{ family: 4, internal: false, address: '192.168.0.5' }],
  });
  assert.deepEqual(list, ['10.100.1.20', '192.168.0.5']);
});

test('lanAddresses skips virtual adapters unless they are all there is', () => {
  const ipv4 = (address) => [{ family: 'IPv4', internal: false, address }];
  assert.deepEqual(lanAddresses({ Ethernet: ipv4('10.100.3.215'), 'vEthernet (WSL)': ipv4('172.18.144.1') }), ['10.100.3.215']);
  assert.deepEqual(lanAddresses({ 'vEthernet (WSL)': ipv4('172.18.144.1') }), ['172.18.144.1']);
});

test('configure opens the page on the chosen port and lists the URLs', async (t) => {
  const { access } = setup();
  t.after(access.stop);
  const port = await freePort();
  const info = await access.configure({ port });
  assert.equal(info.running, true);
  assert.equal(info.hasPassword, false);
  assert.deepEqual(info.urls, [`http://10.0.0.7:${port}/`, `http://PC-CONTROLE:${port}/`]);
  const res = await fetch(`http://127.0.0.1:${port}/api/session`);
  assert.equal(res.status, 200);
});

test('custom DNS name is listed first, accepted as Host and can be cleared', async (t) => {
  const { access } = setup();
  t.after(access.stop);
  const port = await freePort();
  await access.configure({ port });
  const statusFor = (host) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/session', headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(await statusFor('paineis.empresa.local'), 421);

  const info = access.setCustomHost('http://Paineis.Empresa.Local:8780/');
  assert.equal(info.customHost, 'paineis.empresa.local');
  assert.equal(info.urls[0], `http://paineis.empresa.local:${port}/`);
  assert.deepEqual(info.ips, ['10.0.0.7']);
  assert.equal(await statusFor('paineis.empresa.local'), 200);

  const cleared = access.setCustomHost('');
  assert.equal(cleared.customHost, null);
  assert.equal(cleared.urls.length, 2);
  assert.equal(await statusFor('paineis.empresa.local'), 421);
  assert.throws(() => access.setCustomHost('nome inválido'), /Nome inválido/);
});

test('disabling stops the server; a taken port reports a friendly error', async (t) => {
  const { access } = setup();
  t.after(access.stop);
  const port = await freePort();
  await access.configure({ port });
  const off = await access.configure({ enabled: false });
  assert.equal(off.running, false);
  assert.deepEqual(off.urls, []);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/session`));

  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '0.0.0.0', resolve));
  t.after(() => blocker.close());
  const busy = await access.configure({ enabled: true, port: blocker.address().port });
  assert.equal(busy.running, false);
  assert.match(busy.error, /já está em uso/);
});

test('setPassword: local sets freely, remote must confirm the current one', async () => {
  const { access, systemStore } = setup();
  assert.equal((await access.setPassword({ next: 'primeira1' })).hasPassword, true);
  const session = { id: 'abc', data: {} };
  await assert.rejects(
    access.setPassword({ current: 'errada', next: 'segunda2' }, { session }),
    /senha atual está incorreta/,
  );
  await access.setPassword({ current: 'primeira1', next: 'segunda2' }, { session });
  assert.equal(await verifyPasswordAsync('segunda2', systemStore.load().remote.password), true);
  await assert.rejects(access.setPassword({ next: '123' }), /pelo menos 6/);
});

test('three wrong current passwords end the web session', async () => {
  const { access } = setup();
  await access.setPassword({ next: 'primeira1' });
  const session = { id: 'abc', data: {} };
  await assert.rejects(access.setPassword({ current: 'x', next: 'segunda2' }, { session }), /incorreta\./);
  await assert.rejects(access.setPassword({ current: 'x', next: 'segunda2' }, { session }), /incorreta\./);
  await assert.rejects(access.setPassword({ current: 'x', next: 'segunda2' }, { session }), /3 vezes/);
});
