'use strict';

/**
 * Site que não abre em iframe (X-Frame-Options / frame-ancestors) na TV pelo navegador:
 * o PC controlador abre o site numa janela escondida e transmite a imagem dela por
 * WebRTC, como a transmissão de tela. O login fica salvo na mesma sessão dos painéis
 * dos monitores, e o controle remoto age direto nessa janela.
 */
const path = require('node:path');
const { BrowserWindow } = require('electron');
const {
  allowCaptureOf, keepInPage, pageCopy, pageFrame, pageInput, panelSession,
} = require('./pageControl');

const SIZE = Object.freeze({ width: 1920, height: 1080 });
/** A conexão com a TV caiu (rede oscilou): tenta de novo depois de um tempo. */
const RETRY_MS = 5000;
/** A captura só funciona com a página já carregada; site lento não trava para sempre. */
const FIRST_LOAD_TIMEOUT_MS = 15000;
const STREAM_PAGE = path.join(__dirname, 'renderer', 'site-stream.html');

/**
 * @param {{
 *   url: string,
 *   sessionId: string,
 *   offer: (sdp: string) => Promise<{ sdp: string }>,
 *   logger?: Pick<Console, 'warn'>,
 * }} options
 */
function createSiteStreamer({ url, sessionId, offer, logger = console }) {
  const site = new BrowserWindow({
    ...SIZE,
    useContentSize: true,
    show: false,
    webPreferences: {
      session: panelSession(sessionId),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  site.setBackgroundColor('#ffffff');
  // Na criação o Windows limita a janela ao tamanho da tela (PC com tela menor ou escala 125%);
  // depois de criada ela aceita 1920×1080, e a página fica do tamanho de uma TV Full HD.
  site.setContentSize(SIZE.width, SIZE.height);
  keepInPage(site.webContents);
  const revokeCapture = allowCaptureOf(site.webContents);
  // Abrir a janela escondida não deve mexer no foco nem aparecer na barra de tarefas.
  site.setSkipTaskbar(true);

  const streamer = new BrowserWindow({
    width: 320,
    height: 180,
    show: false,
    skipTaskbar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  streamer.webContents.on('will-navigate', (event) => event.preventDefault());
  const ready = streamer.loadFile(STREAM_PAGE);

  let currentUrl = null;
  let closed = false;
  let starting = null;
  const firstLoad = new Promise((resolve) => {
    site.webContents.once('did-stop-loading', resolve);
    setTimeout(resolve, FIRST_LOAD_TIMEOUT_MS);
  });

  /** Chama siteStream.<fn> na página e traz o erro de lá com mensagem (o Electron perde a do DOMException). */
  async function callPage(fn, arg) {
    const result = await streamer.webContents.executeJavaScript(
      `window.siteStream.${fn}(${JSON.stringify(arg)}).then((value) => ({ ok: true, value }), (e) => ({ ok: false, error: \`\${e && e.name}: \${e && e.message}\` }))`,
      true,
    );
    if (!result?.ok) {
      throw new Error(result?.error ?? 'falha na página de transmissão');
    }
    return result.value;
  }

  function load(next) {
    currentUrl = next;
    site.webContents.loadURL(next).catch(() => { /* a página mostra o próprio erro */ });
  }

  /** (Re)começa o vídeo: nova oferta para a TV (página recarregada, conexão caiu...). */
  function start() {
    if (closed) {
      return Promise.resolve(false);
    }
    if (starting) {
      return starting;
    }
    starting = (async () => {
      await ready;
      await firstLoad;
      const sourceId = site.webContents.getMediaSourceId(streamer.webContents);
      const sdp = await callPage('start', sourceId);
      const answer = await offer(sdp);
      await callPage('answer', answer.sdp);
      return true;
    })().finally(() => {
      starting = null;
    });
    return starting;
  }

  // site-stream.js troca o título para "ended-…" quando a conexão com a TV cai.
  streamer.webContents.on('page-title-updated', (_event, title) => {
    if (title.startsWith('ended') && !closed) {
      setTimeout(() => {
        start().catch((err) => logger.warn('Site transmitido: nova tentativa falhou:', err.message));
      }, RETRY_MS);
    }
  });

  load(url);

  return Object.freeze({
    start,
    get url() {
      return currentUrl;
    },
    /** Outro site na mesma janela (o vídeo continua). */
    setUrl: (next) => load(next),
    reload: () => site.webContents.reload(),
    input: (command) => pageInput(site.webContents, SIZE, command),
    frame: () => pageFrame(site.webContents),
    copy: () => pageCopy(site.webContents),
    close() {
      if (closed) {
        return;
      }
      closed = true;
      revokeCapture();
      streamer.webContents.executeJavaScript('window.siteStream?.stop()').catch(() => {});
      for (const win of [streamer, site]) {
        if (!win.isDestroyed()) {
          win.destroy();
        }
      }
    },
  });
}

module.exports = { createSiteStreamer };
