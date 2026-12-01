'use strict';

/**
 * Certificado autoassinado para a página pela rede em HTTPS. O navegador só deixa
 * capturar a tela (transmitir pela página) em conexão segura; sem uma autoridade
 * da empresa, o jeito é um certificado próprio (o navegador avisa uma vez).
 * Sem dependências: monta o X.509 em DER à mão e assina com node:crypto.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const VALID_DAYS = 3650;
/** Refaz antes de vencer (e se faltar algum nome/IP de agora). */
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

// ---- DER mínimo ------------------------------------------------------------------------

function derLength(length) {
  if (length < 0x80) {
    return Buffer.from([length]);
  }
  const bytes = [];
  for (let n = length; n > 0; n >>= 8) {
    bytes.unshift(n & 0xff);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag, ...parts) => {
  const content = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);

function oid(text) {
  const [first, second, ...rest] = text.split('.').map(Number);
  const bytes = [first * 40 + second];
  for (const value of rest) {
    const chunk = [value & 0x7f];
    for (let n = value >> 7; n > 0; n >>= 7) {
      chunk.unshift((n & 0x7f) | 0x80);
    }
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function integer(buffer) {
  const bytes = buffer[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buffer]) : buffer;
  return tlv(0x02, bytes);
}

const utf8 = (text) => tlv(0x0c, Buffer.from(text, 'utf8'));
const bitString = (buffer) => tlv(0x03, Buffer.from([0]), buffer);
const octetString = (buffer) => tlv(0x04, buffer);
const explicit = (n, ...parts) => tlv(0xa0 + n, ...parts);

/** UTCTime até 2049, GeneralizedTime depois (regra do X.509). */
function time(date) {
  const iso = date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return date.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${iso}Z`));
}

function ipBytes(ip) {
  if (net.isIPv4(ip)) {
    return Buffer.from(ip.split('.').map(Number));
  }
  return null; // IPv6 fica de fora (a página é aberta por IPv4)
}

/** subjectAltName: o Chrome só olha aqui (não no CN). */
function altNames(names) {
  const entries = names.map((name) => {
    const ip = ipBytes(name);
    return ip ? tlv(0x87, ip) : tlv(0x82, Buffer.from(name, 'ascii'));
  });
  return seq(...entries);
}

/**
 * Gera chave RSA + certificado autoassinado para os nomes/IPs dados.
 * @returns {{ key: string, cert: string }} em PEM
 */
function createSelfSignedCert(names, { now = new Date(), commonName = 'TV Painel Controle' } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sha256WithRsa = seq(oid('1.2.840.113549.1.1.11'), tlv(0x05));
  const subject = seq(set(seq(oid('2.5.4.3'), utf8(commonName))));
  const notAfter = new Date(now.getTime() + VALID_DAYS * 24 * 60 * 60 * 1000);
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const extensions = seq(
    seq(oid('2.5.29.19'), octetString(seq())), // basicConstraints: não é CA
    seq(oid('2.5.29.15'), tlv(0x01, Buffer.from([0xff])), octetString(tlv(0x03, Buffer.from([0x05, 0xa0])))), // keyUsage
    seq(oid('2.5.29.37'), octetString(seq(oid('1.3.6.1.5.5.7.3.1')))), // serverAuth
    seq(oid('2.5.29.17'), octetString(altNames(names))),
  );
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))), // v3
    integer(serial),
    sha256WithRsa,
    subject, // emissor = o próprio
    seq(time(new Date(now.getTime() - 60 * 60 * 1000)), time(notAfter)),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    explicit(3, extensions),
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, sha256WithRsa, bitString(signature));
  const body = der.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
  };
}

/** Nomes que o certificado cobre (IPs e nomes DNS), sem repetição. */
function normalizeNames(names) {
  return [...new Set(names.filter(Boolean).map((name) => String(name).toLowerCase()))];
}

/**
 * Guarda o certificado na pasta e reaproveita; refaz se faltar, vencer ou se
 * surgir um IP/nome novo (ex.: o PC trocou de IP).
 */
function loadOrCreateCert(dir, names, { now = new Date(), logger = console } = {}) {
  const wanted = normalizeNames(['localhost', '127.0.0.1', ...names]);
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  try {
    const key = fs.readFileSync(keyFile, 'utf8');
    const cert = fs.readFileSync(certFile, 'utf8');
    const parsed = new crypto.X509Certificate(cert);
    const covered = (parsed.subjectAltName ?? '').toLowerCase();
    const fresh = new Date(parsed.validTo).getTime() - now.getTime() > RENEW_BEFORE_MS;
    const coversAll = wanted.every((name) => covered.includes(net.isIP(name) ? `ip address:${name}` : `dns:${name}`));
    if (fresh && coversAll && parsed.checkPrivateKey(crypto.createPrivateKey(key))) {
      return { key, cert };
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      logger.warn('Certificado HTTPS ilegível; gerando outro.', err.message);
    }
  }
  const created = createSelfSignedCert(wanted, { now });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyFile, created.key, { mode: 0o600 });
  fs.writeFileSync(certFile, created.cert);
  return created;
}

module.exports = { createSelfSignedCert, loadOrCreateCert };
