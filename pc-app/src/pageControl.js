'use strict';

/**
 * Páginas abertas pelo PC controlador (painéis dos monitores e sites transmitidos para a
 * TV pelo navegador): uma sessão persistente por destino (cada monitor/TV com o próprio
 * login) e o controle remoto (toque, rolagem, texto, teclas, imagem da página e copiar).
 */
const fs = require('node:fs');
const { session } = require('electron');

/** Até a 1.4.1 todos os destinos usavam esta sessão (o mesmo login em todos). */
const LEGACY_PARTITION = 'persist:paineis-monitor';
const TARGET_ID_PATTERN = /^tv-[a-z0-9-]{1,40}$/;
const FRAME_JPEG_QUALITY = 70;
const WHEEL_PIXELS_PER_NOTCH = 100;

/** Teclas do controle remoto → teclas do Electron (sendInputEvent). */
const KEY_CODES = Object.freeze({
  enter: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', escape: 'Escape',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right',
});

const isWebUrl = (url) => /^https?:\/\//i.test(url);

const readySessions = new Set();
/** Páginas que o próprio app transmite (site para a TV pelo navegador): só elas podem ser capturadas. */
const capturable = new Set();

/**
 * Libera a captura desta página pelo app (o pedido chega na sessão dela, sem câmera nem
 * microfone). Devolve a função que revoga.
 */
function allowCaptureOf(wc) {
  capturable.add(wc.id);
  return () => capturable.delete(wc.id);
}

/** Pedido de captura da aba feito pelo app: "media" sem nenhum tipo (câmera/microfone continuam negados). */
const isAppCapture = (wc, permission, details) => permission === 'media'
  && capturable.has(wc?.id) && (details?.mediaTypes?.length ?? 0) === 0;

function partitionFor(targetId) {
  if (!TARGET_ID_PATTERN.test(String(targetId ?? ''))) {
    throw new Error('Destino inválido para a sessão das páginas.');
  }
  return `persist:painel-${targetId}`;
}

/**
 * Sessão das páginas de um destino (monitor ou TV pelo navegador): login salvo entre
 * reinícios e separado dos outros destinos, sem permissões especiais nem downloads.
 */
function panelSession(targetId) {
  const partition = partitionFor(targetId);
  const ses = session.fromPartition(partition);
  if (!readySessions.has(partition)) {
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      callback(permission === 'fullscreen' || isAppCapture(wc, permission, details));
    });
    ses.on('will-download', (event) => event.preventDefault());
    readySessions.add(partition);
  }
  return ses;
}

/** Destino removido: apaga o login e os dados dele (o id pode ser reaproveitado depois). */
async function clearTargetSession(targetId) {
  await session.fromPartition(partitionFor(targetId)).clearStorageData().catch(() => {});
}

function cookieUrl(cookie) {
  const host = String(cookie.domain ?? '').replace(/^\./, '');
  return `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path ?? '/'}`;
}

/**
 * Uma vez só (marcador em markerFile): copia os cookies da sessão comum antiga para cada
 * destino que já existia, para ninguém ficar deslogado ao separar os logins.
 */
async function migrateLegacyLogins(targetIds, markerFile, logger = console) {
  if (fs.existsSync(markerFile)) {
    return;
  }
  try {
    const cookies = await session.fromPartition(LEGACY_PARTITION).cookies.get({});
    for (const targetId of targetIds) {
      const jar = session.fromPartition(partitionFor(targetId)).cookies;
      for (const cookie of cookies) {
        await jar.set({
          url: cookieUrl(cookie),
          name: cookie.name,
          value: cookie.value,
          domain: cookie.hostOnly ? undefined : cookie.domain,
          path: cookie.path,
          secure: cookie.secure,
          httpOnly: cookie.httpOnly,
          expirationDate: cookie.expirationDate,
          sameSite: cookie.sameSite,
        }).catch(() => { /* cookie que o Chromium não aceita de volta: segue */ });
      }
    }
    fs.writeFileSync(markerFile, JSON.stringify({ migratedAt: new Date().toISOString(), targets: targetIds }));
  } catch (err) {
    logger.warn('Não foi possível copiar os logins antigos dos painéis:', err.message);
  }
}

/** Links que abririam janela nova abrem na própria página. */
function keepInPage(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) {
      wc.loadURL(url);
    }
    return { action: 'deny' };
  });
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

/**
 * Comando do controle remoto (já validado) numa página.
 * @param {Electron.WebContents} wc
 * @param {{ width: number, height: number }} size tamanho da página em pixels (x/y vêm de 0 a 1)
 */
async function pageInput(wc, size, input) {
  const x = Math.round((input.x ?? 0) * size.width);
  const y = Math.round((input.y ?? 0) * size.height);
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

/** Imagem da página agora (JPEG em base64) para o controle remoto. */
async function pageFrame(wc) {
  const image = await wc.capturePage();
  const size = image.getSize();
  return {
    mime: 'image/jpeg',
    width: size.width,
    height: size.height,
    data: image.toJPEG(FRAME_JPEG_QUALITY).toString('base64'),
  };
}

async function pageCopy(wc) {
  const text = await wc.executeJavaScript(SELECTED_TEXT_JS);
  return { text: typeof text === 'string' ? text : '' };
}

module.exports = {
  panelSession, clearTargetSession, migrateLegacyLogins, allowCaptureOf, keepInPage, isWebUrl, pageInput, pageFrame, pageCopy,
};
