'use strict';

/**
 * window.tv da página aberta pela rede (http://IP-do-PC:porta): as mesmas funções do
 * app, mas por HTTP para o PC controlador. Carregado só pelo servidor web, antes dos
 * outros scripts (o app usa preload.js).
 */
(function exposeWebApi() {
  const LOGIN_PAGE = '/login.html';
  const METHODS = Object.freeze([
    'getState', 'saveTv', 'removeTv', 'selectTv', 'setMonitorEnabled', 'listMonitors', 'mirrorStart',
    'setDisplay', 'statusAll', 'savePanels', 'status', 'show', 'resume', 'reload', 'step', 'pause',
    'showScreen', 'paneFrame', 'paneInput', 'paneCopy', 'listSources', 'identifyMonitors', 'castStop',
    'getSystem', 'setRemoteAccess', 'setRemotePassword', 'setRemoteHost', 'setWebTv', 'setAutostart',
    'getUpdate', 'setUpdateToken', 'checkUpdate', 'installUpdate',
    'getIdle', 'setIdleImage', 'setIdleOptions',
  ]);
  const CAST_MESSAGE = 'Para transmitir a tela deste computador, abra a página pelo endereço https:// (aba Transmitir).';
  const secureClipboard = Boolean(window.isSecureContext && navigator.clipboard?.readText);
  /** O navegador só deixa capturar a tela em conexão segura (https://). */
  const canCast = Boolean(window.isSecureContext && navigator.mediaDevices?.getDisplayMedia);

  async function post(url, body) {
    try {
      return await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-TV-Painel': '1' },
        body: JSON.stringify(body ?? {}),
      });
    } catch {
      throw new Error('Sem conexão com o PC controlador. Ele está ligado e com o TV Painel aberto?');
    }
  }

  async function call(method, ...args) {
    const res = await post(`/api/call/${method}`, { args });
    if (res.status === 401) {
      window.location.assign(LOGIN_PAGE);
      throw new Error('Sessão expirada. Entre de novo.');
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      // resposta sem JSON: tratada abaixo
    }
    if (!body) {
      throw new Error(`O PC controlador respondeu com erro (${res.status}).`);
    }
    if (!body.ok) {
      throw new Error(body.error);
    }
    return body.data;
  }

  /** Copia no computador de quem está usando a página (sem HTTPS, via seleção + copiar). */
  async function writeClipboard(text) {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'offscreen';
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) {
      throw new Error('O navegador não deixou copiar. Selecione o texto e copie manualmente.');
    }
    return true;
  }

  async function readClipboard() {
    if (secureClipboard) {
      return navigator.clipboard.readText();
    }
    throw new Error('Pelo navegador, cole com Ctrl+V com a imagem da TV selecionada.');
  }

  async function logout() {
    await post('/api/logout').catch(() => null);
    window.location.assign(LOGIN_PAGE);
  }

  const unavailable = (message) => async () => {
    throw new Error(message);
  };

  const api = Object.fromEntries(METHODS.map((method) => [method, (...args) => call(method, ...args)]));

  window.tv = Object.freeze({
    ...api,
    // O navegador mostra o próprio seletor de tela/janela/aba: não há fonte para escolher antes.
    selectCapture: canCast ? async () => true : unavailable(CAST_MESSAGE),
    castOffer: canCast ? (sdp) => call('castOffer', sdp) : unavailable(CAST_MESSAGE),
    canCastFromBrowser: canCast,
    readClipboard,
    writeClipboard,
    logout,
    isRemote: true,
    /** Sem HTTPS o navegador não deixa ler a área de transferência: o Ctrl+V vem pelo evento paste. */
    canReadClipboard: secureClipboard,
    onStopCastRequest: () => {},
    onStateChanged: () => {},
  });
  document.documentElement.dataset.remote = 'true';
})();
