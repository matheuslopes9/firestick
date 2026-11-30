'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/** Carrega o script do renderer (IIFE que publica window.ScreenSender) numa sandbox. */
function loadSender() {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'sender.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox);
  return sandbox.window.ScreenSender;
}

const OFFER = [
  'v=0',
  'o=- 1 2 IN IP4 127.0.0.1',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=rtpmap:111 opus/48000/2',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 97 102 103 45',
  'a=rtpmap:96 VP8/90000',
  'a=rtpmap:97 rtx/90000',
  'a=rtpmap:102 H264/90000',
  'a=rtpmap:103 rtx/90000',
  'a=rtpmap:45 AV1/90000',
  '',
].join('\r\n');

test('preferH264InSdp põe o H.264 primeiro só na linha m=video', () => {
  const { preferH264InSdp } = loadSender();

  const result = preferH264InSdp(OFFER);

  assert.match(result, /\r\nm=video 9 UDP\/TLS\/RTP\/SAVPF 102 96 97 103 45\r\n/);
  assert.match(result, /\r\nm=audio 9 UDP\/TLS\/RTP\/SAVPF 111\r\n/);
  assert.equal(result.split('\r\n').length, OFFER.split('\r\n').length);
});

test('summarizeOutbound resume fps, codec, codificador e banda', () => {
  const { summarizeOutbound } = loadSender();
  const report = (bytesSent, timestamp) => new Map([
    ['o', { id: 'o', type: 'outbound-rtp', kind: 'video', codecId: 'c', frameWidth: 1280, frameHeight: 720, framesPerSecond: 29.6,
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator', powerEfficientEncoder: true,
      qualityLimitationReason: 'none', bytesSent, timestamp }],
    ['c', { id: 'c', type: 'codec', mimeType: 'video/H264' }],
  ]);

  const first = summarizeOutbound(report(1_000_000, 10_000), null);
  const second = summarizeOutbound(report(1_625_000, 11_000), first);

  assert.equal(second.fps, 30);
  assert.equal(second.codec, 'H264');
  assert.equal(second.hardware, true);
  assert.equal(second.kbps, 5000);
  assert.equal(first.kbps, 0);
  assert.equal(summarizeOutbound(new Map(), null), null);
});

test('applyBitrateFloor adiciona piso de banda em todos os codecs de vídeo', () => {
  const { applyBitrateFloor } = loadSender();
  const answer = [
    'v=0',
    'm=video 9 UDP/TLS/RTP/SAVPF 102 96 103',
    'a=rtpmap:102 H264/90000',
    'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
    'a=rtpmap:96 VP8/90000',
    'a=rtpmap:103 rtx/90000',
    'a=fmtp:103 apt=102',
    '',
  ].join('\r\n');

  const result = applyBitrateFloor(answer, { minKbps: 2500, startKbps: 4000, maxBitrate: 6_000_000 });

  const floor = 'x-google-min-bitrate=2500;x-google-start-bitrate=4000;x-google-max-bitrate=6000';
  assert.match(result, new RegExp(`a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f;${floor}`));
  assert.match(result, new RegExp(`a=rtpmap:96 VP8/90000\\r\\na=fmtp:96 ${floor}`));
  assert.match(result, /a=fmtp:103 apt=102\r\n/, 'rtx não recebe piso');
});

test('preferH264InSdp não mexe na oferta quando não há H.264', () => {
  const { preferH264InSdp } = loadSender();
  const withoutH264 = OFFER.replace('a=rtpmap:102 H264/90000', 'a=rtpmap:102 VP9/90000');

  assert.equal(preferH264InSdp(withoutH264), withoutH264);
});
