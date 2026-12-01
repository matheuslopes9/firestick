'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/** Mesmos nomes da tabela API do main.js (e de web-api.js, a versão pela rede). */
const METHODS = Object.freeze([
  'getState', 'saveTv', 'removeTv', 'selectTv', 'setMonitorEnabled', 'listMonitors', 'mirrorStart',
  'setDisplay', 'statusAll', 'savePanels', 'status', 'show', 'resume', 'reload', 'step', 'pause',
  'showScreen', 'paneFrame', 'paneInput', 'paneCopy', 'readClipboard', 'writeClipboard',
  'listSources', 'identifyMonitors', 'selectCapture', 'castOffer', 'castStop',
  'getSystem', 'setRemoteAccess', 'setRemotePassword', 'setRemoteHost', 'setWebTv', 'setAutostart',
  'getUpdate', 'setUpdateToken', 'checkUpdate', 'installUpdate',
  'getIdle', 'setIdleImage', 'setIdleOptions',
]);

async function invoke(method, ...args) {
  const result = await ipcRenderer.invoke('api', method, ...args);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.data;
}

const api = Object.fromEntries(METHODS.map((method) => [method, (...args) => invoke(method, ...args)]));

contextBridge.exposeInMainWorld('tv', {
  ...api,
  isRemote: false,
  /** A bandeja (ou a página web) pediu para parar a transmissão (quem transmite é o renderer). */
  onStopCastRequest: (callback) => {
    ipcRenderer.on('cast:stop-request', () => callback());
  },
  /** Alguém mudou TVs/telas pela página web: a janela recarrega o estado. */
  onStateChanged: (callback) => {
    ipcRenderer.on('state:changed', () => callback());
  },
});
