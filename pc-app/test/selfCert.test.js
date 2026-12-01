'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { createSelfSignedCert, loadOrCreateCert } = require('../src/selfCert');
const { createWebServer } = require('../src/webServer');

test('certificado autoassinado válido, com IPs e nomes no subjectAltName', () => {
  const { key, cert } = createSelfSignedCert(['10.0.0.7', 'pc-controle', 'paineis.empresa.local']);
  const x509 = new crypto.X509Certificate(cert);
  assert.equal(x509.verify(x509.publicKey), true);
  assert.equal(x509.checkPrivateKey(crypto.createPrivateKey(key)), true);
  assert.match(x509.subjectAltName, /IP Address:10\.0\.0\.7/);
  assert.match(x509.subjectAltName, /DNS:paineis\.empresa\.local/);
  assert.ok(new Date(x509.validTo) > new Date(Date.now() + 365 * 24 * 3600 * 1000));
});

test('loadOrCreateCert reaproveita o salvo e refaz quando aparece um IP novo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvp-cert-'));
  const first = loadOrCreateCert(dir, ['10.0.0.7']);
  assert.equal(loadOrCreateCert(dir, ['10.0.0.7']).cert, first.cert);
  const moved = loadOrCreateCert(dir, ['10.0.0.8']);
  assert.notEqual(moved.cert, first.cert);
  assert.match(new crypto.X509Certificate(moved.cert).subjectAltName, /10\.0\.0\.8/);
  fs.writeFileSync(path.join(dir, 'cert.pem'), 'lixo');
  const quiet = { warn() {} };
  assert.match(loadOrCreateCert(dir, ['10.0.0.8'], { logger: quiet }).cert, /BEGIN CERTIFICATE/);
});

test('a página atende http:// e https:// na mesma porta', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvp-dual-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><script src="a.js"></script></body></html>');
  const server = createWebServer({
    rendererDir: dir,
    hasPassword: () => true,
    checkPassword: async () => false,
    isAllowed: () => true,
    call: async () => null,
    logger: { warn() {}, error() {} },
  });
  const port = await server.listen(0, '127.0.0.1', createSelfSignedCert(['127.0.0.1']));
  t.after(() => server.close());

  // http:// manda para https:// (mesmo endereço e porta); POST antigo ainda é atendido.
  const plain = await fetch(`http://127.0.0.1:${port}/index.html?x=1`, { redirect: 'manual' });
  assert.equal(plain.status, 302);
  assert.equal(plain.headers.get('location'), `https://127.0.0.1:${port}/index.html?x=1`);
  const post = await fetch(`http://127.0.0.1:${port}/api/logout`, { method: 'POST', headers: { 'X-TV-Painel': '1' } });
  assert.equal(post.status, 200);

  const secure = await new Promise((resolve, reject) => {
    https.get(`https://127.0.0.1:${port}/api/session`, { rejectUnauthorized: false }, (res) => {
      const encrypted = res.socket.encrypted === true;
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, encrypted }));
    }).on('error', reject);
  });
  assert.equal(secure.status, 200);
  assert.equal(secure.encrypted, true);
  assert.equal(JSON.parse(secure.body).data.hasPassword, true);
});
