'use strict';

/**
 * Janela em tela cheia num monitor do PC (HDMI, VGA, DVI...) que mostra as telas
 * do rodízio lado a lado, como o app da TV. Cada painel é um WebContentsView
 * com sessão própria e persistente (o login nas páginas sobrevive ao reiniciar).
 */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BrowserWindow, WebContentsView, session } = require('electron');
const { paneBounds } = require('./layouts');

const PANEL_PARTITION = 'persist:paineis-monitor';
const PANE_GAP_PX = 4;
const MAX_PANES = 4;
const FRAME_JPEG_QUALITY = 70;
const WHEEL_PIXELS_PER_NOTCH = 100;
const BACKGROUND = '#0a0d12';
const RENDERER_DIR = path.join(__dirname, 'renderer');
const GUIDE_VISIBLE_MS = 8000;

/** Área útil com o ajuste horizontal/vertical, centralizada (acima de 100% sai da tela). */
function fitArea(width, height, display) {
  const w = Math.round(width * display.horizontal / 100);
  const h = Math.round(height * display.vertical / 100);
  return { x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), width: w, height: h };
}

/** Teclas do controle remoto → teclas do Electron (sendInputEvent). */
const KEY_CODES = Object.freeze({
  enter: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', escape: 'Escape',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right',
});

const isWebUrl = (url) => /^https?:\/\//i.test(url);

let panelSessionReady = false;

/** Sessão das páginas dos painéis: sem permissões especiais nem downloads. */
function panelSession() {
  const ses = session.fromPartition(PANEL_PARTITION);
  if (!panelSessionReady) {
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'fullscreen'));
    ses.on('will-download', (event) => event.preventDefault());
    panelSessionReady = true;
  }
  return ses;
}

/** JS que devolve o texto selecionado na página (nunca de campo de senha). */
const SELECTED_TEXT_JS = `(() => {
  const el = document.activeElement;
  if (el && el.type === 'password') return '';
  if (el && typeof el.selectionStart === 'number' && typeof el.value === 'string') {
    return el.value.slice(el.selectionStart, el.selectionEnd);
  }
  return String(window.getSelection() || '');
})()`;

/** Seleciona tudo no campo em foco ou, sem campo, na página inteira. */
const SELECT_ALL_JS = `(() => {
  const el = document.activeElement;
  if (el && /^(INPUT|TEXTAREA)$/.test(el.tagName) && typeof el.select === 'function') {
    el.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(document.body);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
})()`;

function createPane(win) {
  const view = new WebContentsView({
    webPreferences: {
      session: panelSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  view.setBackgroundColor('#ffffff');
  const wc = view.webContents;
  // Links que abririam janela nova abrem no próprio painel.
  wc.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) {
      wc.loadURL(url);
    }
    return { action: 'deny' };
  });
  const pane = { view, url: null, zoom: 0, cssKey: null };
  wc.on('dom-ready', () => applyZoom(pane));
  win.contentView.addChildView(view);
  return pane;
}

/** Zoom por painel via CSS (o zoom do Chromium é por site e misturaria dois painéis do mesmo site). */
async function applyZoom(pane) {
  const wc = pane.view.webContents;
  if (pane.cssKey) {
    await wc.removeInsertedCSS(pane.cssKey).catch(() => {});
    pane.cssKey = null;
  }
  if (pane.zoom > 0 && pane.zoom !== 100) {
    pane.cssKey = await wc.insertCSS(`html { zoom: ${pane.zoom / 100} !important; }`).catch(() => null);
  }
}

/** Query da página de descanso: nome do painel e, se houver, a imagem e o encaixe. */
function idleQuery(title, idle) {
  const query = { name: title };
  if (idle?.file) {
    query.img = pathToFileURL(idle.file).href;
    query.fit = idle.fit === 'contain' ? 'contain' : 'cover';
  }
  return query;
}

/**
 * @param {{ bounds: Electron.Rectangle, title: string, idle?: { file: string|null, fit: string } }} options
 */
function createMonitorSurface({ bounds, title, idle = null }) {
  const win = new BrowserWindow({
    ...bounds,
    title,
    frame: false,
    show: false,
    backgroundColor: BACKGROUND,
    skipTaskbar: true,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  const loadIdlePage = (next) => win.loadFile(path.join(RENDERER_DIR, 'panel-idle.html'), { query: idleQuery(title, next) })
    .catch(() => { /* janela fechada no meio do carregamento */ });
  loadIdlePage(idle);
  win.once('ready-to-show', () => {
    win.showInactive();
    win.setFullScreen(true);
  });

  const panes = [];
  let screen = null;
  let mirrorView = null;
  let display = { horizontal: 100, vertical: 100 };
  let guideView = null;
  let guideTimer = null;

  function layout() {
    if (win.isDestroyed()) {
      return;
    }
    const content = win.getContentBounds();
    const area = fitArea(content.width, content.height, display);
    if (mirrorView) {
      mirrorView.setBounds(area);
    }
    if (guideView) {
      guideView.setBounds(area);
    }
    const count = screen?.panes.length ?? 0;
    panes.forEach((pane, i) => {
      const visible = i < count && !mirrorView;
      pane.view.setVisible(visible);
      if (i < count) {
        const box = paneBounds(screen.layout, i, area.width, area.height, PANE_GAP_PX);
        pane.view.setBounds({ ...box, x: box.x + area.x, y: box.y + area.y });
      }
    });
  }

  function hideGuide() {
    clearTimeout(guideTimer);
    if (guideView && !win.isDestroyed()) {
      win.contentView.removeChildView(guideView);
      guideView.webContents.close();
    }
    guideView = null;
  }

  /** Moldura azul na borda da área visível (some sozinha). */
  function showGuide() {
    hideGuide();
    guideView = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    guideView.setBackgroundColor('#00000000');
    win.contentView.addChildView(guideView);
    guideView.webContents.loadFile(path.join(RENDERER_DIR, 'fit-guide.html'), {
      query: { h: String(display.horizontal), v: String(display.vertical) },
    });
    guideTimer = setTimeout(hideGuide, GUIDE_VISIBLE_MS);
  }

  function setFit(next, withGuide) {
    display = next;
    if (withGuide) {
      showGuide();
    }
    layout();
  }

  win.on('resize', layout);
  win.on('enter-full-screen', layout);

  function paneAt(index) {
    const pane = panes[index];
    if (!pane) {
      throw new Error('Painel não está na tela.');
    }
    return pane;
  }

  function render(next) {
    screen = next;
    const wanted = next?.panes ?? [];
    while (panes.length < Math.min(wanted.length, MAX_PANES)) {
      panes.push(createPane(win));
      if (guideView) {
        win.contentView.addChildView(guideView); // a moldura continua por cima
      }
    }
    wanted.forEach((spec, i) => {
      const pane = panes[i];
      const zoomChanged = pane.zoom !== spec.zoom;
      pane.zoom = spec.zoom;
      // Mesma URL: mantém a página (e o que foi digitado/logado nela).
      if (pane.url !== spec.url) {
        pane.url = spec.url;
        pane.view.webContents.loadURL(spec.url).catch(() => { /* a página mostra o próprio erro */ });
      } else if (zoomChanged) {
        applyZoom(pane);
      }
    });
    layout();
  }

  function visiblePanes() {
    return panes.slice(0, screen?.panes.length ?? 0);
  }

  function sendKey(wc, key) {
    if (key === 'selectall') {
      // Pela página: o atalho do Chromium não age com a janela sem foco.
      wc.executeJavaScript(SELECT_ALL_JS).catch(() => {});
      return;
    }
    const keyCode = KEY_CODES[key];
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (key === 'enter') {
      wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    }
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }

  async function paneInput(index, input) {
    const { view } = paneAt(index);
    const wc = view.webContents;
    const { width, height } = view.getBounds();
    const x = Math.round((input.x ?? 0) * width);
    const y = Math.round((input.y ?? 0) * height);
    switch (input.action) {
      case 'tap':
        wc.sendInputEvent({ type: 'mouseMove', x, y });
        wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        break;
      case 'scroll':
        wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -input.notches * WHEEL_PIXELS_PER_NOTCH, canScroll: true });
        break;
      case 'text':
        await wc.insertText(input.text);
        break;
      case 'key':
        sendKey(wc, input.key);
        break;
      case 'back':
        if (wc.navigationHistory.canGoBack()) {
          wc.navigationHistory.goBack();
        }
        break;
      case 'reload':
        wc.reload();
        break;
      default:
        throw new Error('Ação de controle desconhecida.');
    }
  }

  async function paneFrame(index) {
    const image = await paneAt(index).view.webContents.capturePage();
    const size = image.getSize();
    return {
      mime: 'image/jpeg',
      width: size.width,
      height: size.height,
      data: image.toJPEG(FRAME_JPEG_QUALITY).toString('base64'),
    };
  }

  async function paneCopy(index) {
    const text = await paneAt(index).view.webContents.executeJavaScript(SELECTED_TEXT_JS);
    return { text: typeof text === 'string' ? text : '' };
  }

  /** Espelho: página local que mostra ao vivo a tela/janela escolhida do PC. */
  function mirror(sourceId) {
    stopMirror();
    mirrorView = new WebContentsView({
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    mirrorView.setBackgroundColor('#000000');
    mirrorView.webContents.on('will-navigate', (event) => event.preventDefault());
    win.contentView.addChildView(mirrorView);
    if (guideView) {
      win.contentView.addChildView(guideView); // continua por cima
    }
    layout();
    return mirrorView.webContents.loadFile(path.join(RENDERER_DIR, 'mirror.html'), { query: { source: sourceId } });
  }

  function stopMirror() {
    if (!mirrorView) {
      return;
    }
    if (!win.isDestroyed()) {
      win.contentView.removeChildView(mirrorView);
    }
    mirrorView.webContents.close();
    mirrorView = null;
    layout();
  }

  return Object.freeze({
    render,
    reload: () => visiblePanes().forEach((pane) => pane.view.webContents.reload()),
    paneFrame,
    paneInput,
    paneCopy,
    mirror,
    stopMirror,
    setFit,
    /** Troca a imagem da tela de descanso (o fundo da janela, visível quando não há telas). */
    setIdle(next) {
      if (!win.isDestroyed()) {
        loadIdlePage(next);
      }
    },
    /** O monitor mudou de lugar/resolução: a janela acompanha. */
    moveTo(nextBounds) {
      if (win.isDestroyed()) {
        return;
      }
      win.setFullScreen(false);
      win.setBounds(nextBounds);
      win.setFullScreen(true);
    },
    close() {
      hideGuide();
      stopMirror();
      panes.forEach((pane) => pane.view.webContents.close());
      panes.length = 0;
      if (!win.isDestroyed()) {
        win.destroy();
      }
    },
  });
}

module.exports = { createMonitorSurface };
