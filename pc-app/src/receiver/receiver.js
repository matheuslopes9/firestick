/*
 * TV pelo navegador: pareia por código, mostra a tela de descanso e recebe a
 * transmissão do PC (WebRTC). ES5 de propósito (sem arrow/let/async/fetch): os
 * navegadores de Smart TV (Tizen, webOS) costumam ser Chromium antigos.
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'tvpainel.receiver.token';
  var POLL_TIMEOUT_MS = 40000; // acima dos 25 s que o PC segura o pedido
  var REQUEST_TIMEOUT_MS = 15000;
  var RETRY_MIN_MS = 2000;
  var RETRY_MAX_MS = 15000;
  var ICE_GATHER_TIMEOUT_MS = 3000;
  var DISCONNECT_GRACE_MS = 5000;
  var STATS_INTERVAL_MS = 2000;
  var HINT_MS = 8000;
  var OK_KEYS = { 13: true, 32: true, 29443: true, 65376: true }; // Enter, espaço, OK (Samsung/LG)

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    pair: $('pair'),
    code: $('pair-code'),
    pairNote: $('pair-note'),
    webrtcWarn: $('webrtc-warn'),
    idle: $('idle'),
    idleImage: $('idle-image'),
    idleDefault: $('idle-default'),
    tvName: $('tv-name'),
    page: $('page'),
    video: $('screen'),
    hint: $('hint'),
    notice: $('notice')
  };

  var hasWebRtc = typeof window.RTCPeerConnection !== 'undefined';
  var clientId = randomId();
  var token = loadToken();
  var stopped = false;       // outra aba assumiu esta TV
  var failures = 0;
  var idleKey = null;
  var idleUrl = null;
  var pc = null;
  var casting = false;
  var graceTimer = null;
  var statsTimer = null;
  var lastBytes = 0;
  var lastTimestamp = 0;
  var hintTimer = null;
  var needsUnmute = false;
  var shownUrl = null;       // site avulso aberto pelo PC (null = tela de descanso)
  var shownStreamed = false; // o site vem como vídeo do PC (não abre em iframe)

  // ---- Utilidades ------------------------------------------------------------------

  function randomId() {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    var out = '';
    var values = null;
    if (window.crypto && window.crypto.getRandomValues) {
      values = new Uint8Array(24);
      window.crypto.getRandomValues(values);
    }
    for (var i = 0; i < 24; i++) {
      var n = values ? values[i] : Math.floor(Math.random() * 256);
      out += chars.charAt(n % chars.length);
    }
    return out;
  }

  function loadToken() {
    try { return window.localStorage.getItem(TOKEN_KEY); } catch (err) { return null; }
  }

  function saveToken(value) {
    token = value;
    try {
      if (value) { window.localStorage.setItem(TOKEN_KEY, value); } else { window.localStorage.removeItem(TOKEN_KEY); }
    } catch (err) {
      // Sem armazenamento (modo privado): vale até recarregar a página.
    }
  }

  /** XHR com JSON {ok,data,error}; rejeita com {status, message}. */
  function request(method, url, body, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.timeout = timeoutMs || REQUEST_TIMEOUT_MS;
      if (token) { xhr.setRequestHeader('Authorization', 'Bearer ' + token); }
      if (body) { xhr.setRequestHeader('Content-Type', 'application/json'); }
      xhr.onload = function () {
        var payload = null;
        try { payload = JSON.parse(xhr.responseText); } catch (err) { payload = null; }
        if (xhr.status === 200 && payload && payload.ok) {
          resolve(payload.data);
        } else {
          reject({ status: xhr.status, message: (payload && payload.error) || ('HTTP ' + xhr.status) });
        }
      };
      xhr.onerror = function () { reject({ status: 0, message: 'Sem conexão com o PC.' }); };
      xhr.ontimeout = function () { reject({ status: 0, message: 'O PC não respondeu.' }); };
      xhr.send(body ? JSON.stringify(body) : null);
    });
  }

  function retryDelay() {
    return Math.min(RETRY_MAX_MS, RETRY_MIN_MS * Math.pow(2, Math.max(0, failures - 1)));
  }

  function later(fn, ms) { setTimeout(fn, ms); }

  function show(screen) {
    el.pair.hidden = screen !== 'pair';
    el.idle.hidden = screen !== 'idle';
    el.page.hidden = screen !== 'page';
    el.video.hidden = screen !== 'video';
  }

  /** O que aparece sem transmissão: o site avulso ou a tela de descanso. */
  function restScreen() {
    return shownUrl && !shownStreamed ? 'page' : 'idle';
  }

  function openUrl(url, reload, streamed) {
    if (streamed) {
      // O PC abre o site e manda o vídeo logo em seguida (oferta normal).
      shownUrl = url;
      shownStreamed = true;
      el.page.setAttribute('src', 'about:blank');
      if (!casting) { show('idle'); }
      return;
    }
    shownStreamed = false;
    shownUrl = url;
    if (reload || el.page.getAttribute('src') !== url) {
      el.page.setAttribute('src', 'about:blank');
      later(function () { if (shownUrl === url) { el.page.setAttribute('src', url); } }, 50);
    }
    if (!casting) { show('page'); }
  }

  function closeUrl() {
    if (shownStreamed) {
      shownStreamed = false;
      shownUrl = null;
      endCast();
    }
    shownUrl = null;
    el.page.setAttribute('src', 'about:blank');
    if (!casting) { show(token ? 'idle' : 'pair'); }
  }

  function setNotice(text) {
    el.notice.textContent = text || '';
    el.notice.hidden = !text;
  }

  function setHint(text, ms) {
    clearTimeout(hintTimer);
    el.hint.textContent = text || '';
    el.hint.hidden = !text;
    if (text && ms) {
      hintTimer = setTimeout(function () { el.hint.hidden = true; }, ms);
    }
  }

  function canFullscreen() {
    var root = document.documentElement;
    return Boolean(root.requestFullscreen || root.webkitRequestFullscreen);
  }

  function isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function enterFullscreen() {
    var root = document.documentElement;
    try {
      var result = root.requestFullscreen ? root.requestFullscreen() : root.webkitRequestFullscreen();
      if (result && result.catch) { result.catch(function () {}); }
    } catch (err) {
      // Alguns navegadores de TV já abrem em tela cheia ou não deixam.
    }
  }

  function suggestFullscreen() {
    if (canFullscreen() && !isFullscreen()) {
      setHint('Aperte OK no controle para tela cheia', HINT_MS);
    }
  }

  // ---- Pareamento -------------------------------------------------------------------

  function formatCode(code) {
    return code.slice(0, 3) + ' ' + code.slice(3);
  }

  function startPairing() {
    show('pair');
    el.webrtcWarn.hidden = hasWebRtc;
    request('POST', '/api/hello', {}).then(function (data) {
      failures = 0;
      setNotice('');
      el.code.textContent = formatCode(data.code);
      waitPairing(data.pairId);
    }, function (err) {
      failures += 1;
      el.code.textContent = '······';
      setNotice(err.message + ' Tentando de novo…');
      later(startPairing, retryDelay());
    });
  }

  function waitPairing(pairId) {
    request('GET', '/api/pair?id=' + encodeURIComponent(pairId), null, POLL_TIMEOUT_MS).then(function (data) {
      failures = 0;
      setNotice('');
      if (data.status === 'paired') {
        saveToken(data.token);
        el.tvName.textContent = data.name || 'TV';
        startEvents();
      } else if (data.status === 'expired') {
        startPairing();
      } else {
        waitPairing(pairId);
      }
    }, function (err) {
      failures += 1;
      setNotice(err.message + ' Tentando de novo…');
      later(function () { waitPairing(pairId); }, retryDelay());
    });
  }

  // ---- Mensagens do PC -----------------------------------------------------------------

  function startEvents() {
    if (!casting) { show(restScreen()); }
    poll();
  }

  function unpair() {
    endCast();
    closeUrl();
    saveToken(null);
    idleKey = null;
    startPairing();
  }

  function poll() {
    if (stopped) { return; }
    request('GET', '/api/events?client=' + clientId, null, POLL_TIMEOUT_MS).then(function (data) {
      failures = 0;
      setNotice('');
      if (data.name) { el.tvName.textContent = data.name; }
      var keepGoing = true;
      for (var i = 0; i < data.messages.length; i++) {
        keepGoing = handle(data.messages[i]) && keepGoing;
      }
      if (keepGoing) { poll(); }
    }, function (err) {
      if (err.status === 401) { unpair(); return; }
      failures += 1;
      if (failures >= 2) { setNotice('Sem conexão com o PC. Tentando de novo…'); }
      later(poll, retryDelay());
    });
  }

  /** @returns {boolean} false para parar de ouvir o PC */
  function handle(message) {
    switch (message.type) {
      case 'hello':
        el.tvName.textContent = message.name || 'TV';
        return true;
      case 'idle':
        applyIdle(message.id, message.fit);
        return true;
      case 'offer':
        acceptOffer(message.id, message.sdp);
        return true;
      case 'stop':
        endCast();
        return true;
      case 'url':
        openUrl(message.url, message.reload === true, message.streamed === true);
        return true;
      case 'home':
        closeUrl();
        return true;
      case 'unpaired':
        unpair();
        return false;
      case 'replaced':
        stopped = true;
        endCast();
        setNotice('');
        setHint('Esta TV foi aberta em outra aba ou aparelho. Aperte OK para usar aqui.', 0);
        return false;
      default:
        return true;
    }
  }

  // ---- Tela de descanso --------------------------------------------------------------

  function applyIdle(id, fit) {
    var key = (id || '') + '|' + fit;
    if (key === idleKey) { return; }
    idleKey = key;
    el.idleImage.className = fit === 'contain' ? 'contain' : '';
    if (!id) {
      el.idleImage.hidden = true;
      el.idleDefault.hidden = false;
      return;
    }
    // <img src> não manda o token: baixa por XHR e mostra como blob.
    var xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/idle-image?id=' + encodeURIComponent(id), true);
    xhr.responseType = 'blob';
    xhr.timeout = 30000;
    xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.onload = function () {
      if (xhr.status !== 200 || idleKey !== key) { return; }
      if (idleUrl) { URL.revokeObjectURL(idleUrl); }
      idleUrl = URL.createObjectURL(xhr.response);
      el.idleImage.src = idleUrl;
      el.idleImage.hidden = false;
      el.idleDefault.hidden = true;
    };
    xhr.onerror = function () { idleKey = null; }; // tenta de novo na próxima mensagem
    xhr.send(null);
  }

  // ---- Transmissão (WebRTC) ------------------------------------------------------------

  function report(state, stats) {
    request('POST', '/api/state', { client: clientId, state: state, stats: stats || null }).then(null, function () {});
  }

  function stopStats() {
    if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
    lastBytes = 0;
    lastTimestamp = 0;
  }

  /** Como o vídeo está chegando: aparece no app do PC (aba Transmitir). */
  function collectStats(conn) {
    if (conn !== pc || !conn.getStats) { return; }
    conn.getStats().then(function (statsReport) {
      var inbound = null;
      var codecs = {};
      var pair = null;
      statsReport.forEach(function (s) {
        if (s.type === 'inbound-rtp' && (s.kind === 'video' || s.mediaType === 'video')) { inbound = s; }
        else if (s.type === 'codec') { codecs[s.id] = s; }
        else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') { pair = s; }
      });
      if (!inbound) { return; }
      var kbps = lastTimestamp ? Math.round((inbound.bytesReceived - lastBytes) * 8 / (inbound.timestamp - lastTimestamp)) : 0;
      lastBytes = inbound.bytesReceived;
      lastTimestamp = inbound.timestamp;
      var codec = codecs[inbound.codecId];
      report('active', {
        fps: Math.round(inbound.framesPerSecond || 0),
        width: inbound.frameWidth || 0,
        height: inbound.frameHeight || 0,
        codec: codec && codec.mimeType ? codec.mimeType.replace('video/', '') : '?',
        decoder: inbound.decoderImplementation || '?',
        hardware: inbound.powerEfficientDecoder === true,
        kbps: kbps,
        bufferMs: inbound.jitterBufferEmittedCount ? Math.round(1000 * inbound.jitterBufferDelay / inbound.jitterBufferEmittedCount) : null,
        decodeMs: inbound.framesDecoded ? Math.round(1000 * inbound.totalDecodeTime / inbound.framesDecoded) : null,
        framesDropped: inbound.framesDropped || 0,
        packetsLost: inbound.packetsLost || 0,
        rttMs: pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null
      });
    }).then(null, function () { /* estatística é opcional */ });
  }

  function clearGrace() {
    if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
  }

  function closePeer() {
    clearGrace();
    stopStats();
    if (pc) {
      pc.ontrack = null;
      pc.onaddstream = null;
      pc.oniceconnectionstatechange = null;
      try { pc.close(); } catch (err) { /* já fechada */ }
      pc = null;
    }
    el.video.srcObject = null;
  }

  function endCast() {
    var was = casting || pc !== null;
    closePeer();
    casting = false;
    needsUnmute = false;
    show(token ? restScreen() : 'pair');
    if (was && token && !stopped) { report('ended'); }
  }

  function waitIceGathering(conn) {
    return new Promise(function (resolve) {
      if (conn.iceGatheringState === 'complete') { resolve(); return; }
      var timer = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS);
      conn.addEventListener('icegatheringstatechange', function () {
        if (conn.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
      });
    });
  }

  /** Decodificar H.264 costuma ser em hardware nas TVs: pede ele primeiro (se der). */
  function preferH264(conn) {
    try {
      if (!window.RTCRtpReceiver || !RTCRtpReceiver.getCapabilities || !conn.getTransceivers) { return; }
      var codecs = RTCRtpReceiver.getCapabilities('video').codecs;
      var isH264 = function (c) { return c.mimeType.toLowerCase() === 'video/h264'; };
      var h264 = codecs.filter(isH264);
      if (h264.length === 0) { return; }
      var ordered = h264.concat(codecs.filter(function (c) { return !isH264(c); }));
      conn.getTransceivers().forEach(function (t) {
        if (t.receiver.track && t.receiver.track.kind === 'video' && t.setCodecPreferences) {
          t.setCodecPreferences(ordered);
        }
      });
    } catch (err) {
      // Opcional: sem isso o WebRTC negocia VP8/VP9.
    }
  }

  function playVideo(stream) {
    el.video.srcObject = stream;
    el.video.muted = false;
    var played = el.video.play();
    if (played && played.catch) {
      played.catch(function () {
        // Autoplay com som bloqueado: toca mudo e pede um OK para o som.
        el.video.muted = true;
        needsUnmute = true;
        el.video.play();
        setHint('Aperte OK no controle para ativar o som', 0);
      });
    }
  }

  function watchConnection(conn) {
    conn.oniceconnectionstatechange = function () {
      if (conn !== pc) { return; }
      var state = conn.iceConnectionState;
      if (state === 'connected' || state === 'completed') {
        clearGrace();
        casting = true;
        show('video');
        setNotice('');
        if (!statsTimer) {
          statsTimer = setInterval(function () { collectStats(conn); }, STATS_INTERVAL_MS);
        }
        report('active');
      } else if (state === 'failed' || state === 'closed') {
        endCast();
      } else if (state === 'disconnected' && !graceTimer) {
        graceTimer = setTimeout(endCast, DISCONNECT_GRACE_MS);
      }
    };
  }

  function answerError(id, message) {
    request('POST', '/api/answer', { client: clientId, id: id, error: message }).then(null, function () {});
  }

  function acceptOffer(id, sdp) {
    if (!hasWebRtc) {
      answerError(id, 'este navegador não tem WebRTC');
      return;
    }
    closePeer();
    var conn;
    try {
      conn = new RTCPeerConnection({ iceServers: [] });
    } catch (err) {
      answerError(id, String((err && err.message) || err));
      return;
    }
    pc = conn;
    if ('ontrack' in conn) {
      conn.ontrack = function (event) {
        playVideo((event.streams && event.streams[0]) || new MediaStream([event.track]));
      };
    } else {
      conn.onaddstream = function (event) { playVideo(event.stream); }; // Chromium bem antigo
    }
    watchConnection(conn);
    report('connecting');
    conn.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: sdp })).then(function () {
      preferH264(conn);
      return conn.createAnswer();
    }).then(function (answer) {
      return conn.setLocalDescription(answer);
    }).then(function () {
      return waitIceGathering(conn);
    }).then(function () {
      if (conn !== pc) { return; }
      return request('POST', '/api/answer', { client: clientId, id: id, sdp: conn.localDescription.sdp });
    }).then(null, function (err) {
      if (conn === pc) { closePeer(); }
      answerError(id, String((err && err.message) || err));
    });
  }

  // ---- Controle remoto da TV --------------------------------------------------------

  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || event.which;
    if (!OK_KEYS[code]) { return; }
    if (stopped) {
      // Retoma esta aba: a outra passa a receber "replaced".
      stopped = false;
      setHint('', 0);
      startEvents();
      return;
    }
    if (needsUnmute) {
      needsUnmute = false;
      el.video.muted = false;
      setHint('', 0);
    }
    if (canFullscreen() && !isFullscreen()) {
      enterFullscreen();
      setHint('', 0);
    }
  });
  document.addEventListener('click', function () {
    if (canFullscreen() && !isFullscreen()) { enterFullscreen(); }
  });

  // ---- Início ---------------------------------------------------------------------

  suggestFullscreen();
  if (token) {
    startEvents();
  } else {
    startPairing();
  }
})();
