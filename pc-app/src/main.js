'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  app, BrowserWindow, clipboard, desktopCapturer, ipcMain, safeStorage, screen, session,
} = require('electron');
const {
  DISPLAY_FIT, LAYOUTS, LIMITS, createStore, isAppTarget, isMonitorTarget, isWebTarget, newTvId,
  validateDisplayFit, validatePanels, validateTv, validateUrl,
} = require('./config');
const { createWebTvHub, frameBlockReason } = require('./webTv');
const { createWebTvServer, createWebTvService } = require('./webTvServer');
const { createTvClient } = require('./tvClient');
const { createAppTray } = require('./tray');
const { createMonitorQuery, describeDisplays } = require('./monitors');
const { createPanelRunner, validatePaneInput } = require('./panelRunner');
const { createSiteStreamer } = require('./siteStreamer');
const { clearTargetSession, migrateLegacyLogins } = require('./pageControl');
const { createMonitorSurface } = require('./monitorSurface');
const { createSystemStore } = require('./systemSettings');
const { createRemoteAccess } = require('./remoteAccess');
const { loadOrCreateCert } = require('./selfCert');
const { getAutostart, setAutostart, startsInTray } = require('./startup');
const { createUpdater, parseFeedConfig } = require('./updater');
const {
  IdleError, createIdleFiles, decodeIdleImage, imageId, resolveIdle, validateIdleOptions,
} = require('./idleScreen');

const queryMonitors = createMonitorQuery();
const IDENTIFY_MS = 4000;
/** Procura versão nova um pouco depois de abrir (rede e painéis já de pé) e a cada 6 h. */
const UPDATE_FIRST_CHECK_MS = 60 * 1000;
const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const DISPLAY_CHANGE_DEBOUNCE_MS = 800;
const SOURCE_ID_PATTERN = /^(screen|window):[\w:-]{1,100}$/;

const MAX_SDP_LENGTH = 100000;
const MAX_PANE_INDEX = 3;
const MAX_CLIPBOARD_LENGTH = 10000;
const MAX_TVS = 20;
const STATUS_TIMEOUT_MS = 3000;
const THUMBNAIL_SIZE = { width: 320, height: 180 };
const PANE_INPUT_FIELDS = ['action', 'x', 'y', 'text', 'key', 'notches'];
/** Pasta fixa: rodando pelo npm ou pelo .exe, as configurações são as mesmas. */
const SETTINGS_DIR = 'tv-painel-controle';

// Sem isso o Chromium esconde o IP local atrás de nomes .local (mDNS), o que
// atrapalha a conexão direta com o Firestick.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

let store;
let systemStore;
let remoteAccess = null;
/** TV pelo navegador: pareamento/sinalização (hub) e o servidor que a TV abre (porta 8790). */
let webTvHub = null;
let webTv = null;
let appUpdater = null;
let idleFiles = null;
let win = null;
let tray = null;
let pendingCapture = null;
let castTvId = null;
/** Quem transmite: 'local' (janela do app) ou o id da sessão da página web (tela do computador de quem usa). */
let castOwner = null;
let quitting = false;

// ---- TVs cadastradas ---------------------------------------------------------------

const loadState = () => store.load();

/**
 * Qual TV cada cliente controla: o app usa a salva no arquivo; cada sessão da
 * página web tem a sua (dois navegadores não trocam a TV um do outro).
 */
const localContext = Object.freeze({
  remote: false,
  session: null,
  getSelected: () => loadState().activeTvId,
  select: (id) => store.save({ ...loadState(), activeTvId: id }),
});

function webContext(session) {
  return Object.freeze({
    remote: true,
    session,
    getSelected: () => session.data.activeTvId ?? null,
    select: (id) => { session.data.activeTvId = id; },
  });
}

/** TV do cliente; se ela foi apagada, a do app; senão nenhuma. */
function selectedTv(ctx, state = loadState()) {
  const byId = (id) => state.tvs.find((item) => item.id === id);
  return byId(ctx.getSelected()) ?? byId(state.activeTvId) ?? null;
}

function activeTv(ctx, state = loadState()) {
  const tv = selectedTv(ctx, state);
  if (!tv) {
    throw new Error('Cadastre uma TV na aba TVs primeiro.');
  }
  return tv;
}

const FRAME_CHECK_TIMEOUT_MS = 5000;

/**
 * O site deixa abrir dentro de outra página (a TV pelo navegador usa iframe)?
 * @returns {Promise<string|null>} o motivo do bloqueio, ou null. Se o PC não alcançar o
 *   site (intranet só da TV, certificado interno), deixa tentar no iframe.
 */
async function frameBlockedBy(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(FRAME_CHECK_TIMEOUT_MS) });
    res.body?.cancel().catch(() => {});
    return frameBlockReason((name) => res.headers.get(name));
  } catch {
    return null;
  }
}

/** TV pelo navegador → site que o PC abre escondido e transmite (sites que bloqueiam iframe). */
const siteStreams = new Map();

function closeSiteStream(tvId) {
  siteStreams.get(tvId)?.close();
  siteStreams.delete(tvId);
}

/** Abre o site no PC (ou troca o da janela que já existe) e manda o vídeo para a TV. */
async function streamSiteTo(tv, url) {
  let streamer = siteStreams.get(tv.id);
  if (streamer) {
    streamer.setUrl(url);
  } else {
    streamer = createSiteStreamer({ url, sessionId: tv.id, offer: (sdp) => webTvHub.offer(tv, sdp, { kind: 'site' }) });
    siteStreams.set(tv.id, streamer);
  }
  try {
    await streamer.start();
  } catch (err) {
    closeSiteStream(tv.id);
    webTvHub.home(tv);
    throw new Error(`Não foi possível transmitir o site para “${tv.name}”: ${err.message}`);
  }
}

function requireSiteStream(tv) {
  const streamer = siteStreams.get(tv.id);
  if (!streamer) {
    throw new Error('O controle remoto da TV pelo navegador vale para sites abertos pelo PC (os que não abrem direto na TV).');
  }
  return streamer;
}

/**
 * TV pelo navegador: descanso, transmissão e um site avulso. Site que bloqueia iframe é
 * aberto no PC e transmitido (com controle remoto). O rodízio precisa do app ou de um monitor.
 */
function webTvClient(tv) {
  const unsupported = async () => {
    throw new Error(`“${tv.name}” é uma TV pelo navegador: ela mostra a tela de descanso, um site avulso e a transmissão. `
      + 'Para o rodízio de sites, use o app na Fire TV ou um monitor do PC.');
  };
  return Object.freeze({
    status: async () => webTvHub.status(tv),
    castOffer: (sdp) => {
      // A tela de quem transmite toma o lugar do site aberto pelo PC.
      if (siteStreams.has(tv.id)) {
        closeSiteStream(tv.id);
        webTvHub.home(tv);
        rememberShown(tv.id, null);
      }
      return webTvHub.offer(tv, sdp);
    },
    castStop: async () => webTvHub.castStop(tv),
    setPanels: unsupported,
    show: async (url) => {
      const blocked = await frameBlockedBy(url);
      if (!blocked) {
        closeSiteStream(tv.id);
        return webTvHub.showUrl(tv, url);
      }
      webTvHub.showUrl(tv, url, { streamed: true }); // confere antes se a TV está online
      await streamSiteTo(tv, url);
      return webTvHub.status(tv);
    },
    resume: async () => {
      closeSiteStream(tv.id);
      return webTvHub.home(tv);
    },
    reload: async () => {
      const streamer = siteStreams.get(tv.id);
      if (!streamer) {
        return webTvHub.reloadUrl(tv);
      }
      streamer.reload();
      return webTvHub.status(tv);
    },
    step: unsupported,
    pause: unsupported,
    showScreen: unsupported,
    paneFrame: async (pane) => {
      if (pane !== 0) {
        throw new Error('A TV pelo navegador tem um painel só.');
      }
      return requireSiteStream(tv).frame();
    },
    paneInput: async (raw) => {
      const input = validatePaneInput(raw);
      await requireSiteStream(tv).input(input);
      return webTvHub.status(tv);
    },
    paneCopy: async () => requireSiteStream(tv).copy(),
  });
}

/** Cliente do destino: API HTTP da TV, TV pelo navegador ou o rodízio local de um monitor (mesmos métodos). */
function clientFor(tv, options) {
  if (isWebTarget(tv)) {
    return webTvClient(tv);
  }
  if (!isMonitorTarget(tv)) {
    return createTvClient(tv, options);
  }
  const entry = panelRunners.get(tv.id);
  if (!entry) {
    throw new Error(tv.enabled
      ? `O monitor de "${tv.name}" não está ligado ao PC agora.`
      : `O painel "${tv.name}" está desligado. Ligue-o na aba TVs.`);
  }
  return entry.runner;
}

const tvClient = (ctx) => clientFor(activeTv(ctx));

function publicState(ctx) {
  const state = loadState();
  return {
    ...state,
    activeTvId: selectedTv(ctx, state)?.id ?? null,
    layouts: LAYOUTS,
    limits: LIMITS,
    displayFit: DISPLAY_FIT,
  };
}

async function saveTv(ctx, input) {
  const state = loadState();
  const existing = state.tvs.find((tv) => tv.id === input?.id);
  if (!existing && state.tvs.length >= MAX_TVS) {
    throw new Error(`No máximo ${MAX_TVS} TVs.`);
  }
  // TV pelo navegador: o código da tela da TV vira o token dela (na edição, só se digitar um novo).
  const web = (existing?.kind ?? input?.kind) === 'web';
  const code = String(input?.code ?? '').trim();
  const pairing = web && (code || !existing) ? webTvHub.findPairing(code) : null;
  const tv = validateTv({
    ...input,
    id: existing ? existing.id : newTvId(state.tvs),
    enabled: existing?.enabled ?? true,
    panels: existing?.panels,
    idle: existing?.idle,
    shownUrl: existing?.shownUrl,
    tokenHash: pairing?.tokenHash ?? existing?.tokenHash,
  });
  const duplicate = isMonitorTarget(tv)
    && state.tvs.find((item) => item.id !== tv.id && isMonitorTarget(item) && sameMonitor(item, tv));
  if (duplicate) {
    throw new Error(`Esse monitor já está cadastrado como "${duplicate.name}".`);
  }
  const tvs = existing ? state.tvs.map((item) => (item.id === tv.id ? tv : item)) : [...state.tvs, tv];
  store.save({ tvs, activeTvId: state.activeTvId ?? tv.id });
  if (pairing) {
    webTvHub.confirmPairing(pairing.pairId, tv);
  }
  if (!existing) {
    ctx.select(tv.id); // quem cadastrou passa a controlar a TV nova
  }
  await syncMonitorPanels();
  return publicState(ctx);
}

/** Liga/desliga o painel de um monitor do PC (libera o monitor sem apagar o cadastro). */
async function setMonitorEnabled(ctx, id, enabled) {
  const state = loadState();
  if (!state.tvs.some((item) => item.id === id && isMonitorTarget(item))) {
    throw new Error('Monitor não encontrado.');
  }
  store.save({ ...state, tvs: state.tvs.map((item) => (item.id === id ? { ...item, enabled: Boolean(enabled) } : item)) });
  await syncMonitorPanels();
  return publicState(ctx);
}

async function removeTv(ctx, id) {
  const state = loadState();
  const tvs = state.tvs.filter((tv) => tv.id !== id);
  const activeTvId = state.activeTvId === id ? (tvs[0]?.id ?? null) : state.activeTvId;
  store.save({ tvs, activeTvId });
  closeSiteStream(id);
  webTvHub.forget(id);
  clearTargetSession(id); // o login daquele destino some junto (o id pode ser reaproveitado)
  pruneIdleImages();
  await syncMonitorPanels();
  return publicState(ctx);
}

function selectTv(ctx, id) {
  if (!loadState().tvs.some((tv) => tv.id === id)) {
    throw new Error('TV não encontrada.');
  }
  ctx.select(id);
  return publicState(ctx);
}

/** Endereços do próprio PC (e link-local): pela rede, não dá para abrir nos painéis. */
const LOCAL_ONLY_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|169\.254(?:\.\d{1,3}){2})$/i;

/**
 * Quem está na página web não pode pôr num painel uma página interna deste PC
 * (ela apareceria e poderia ser controlada pela imagem do painel).
 */
function assertWebSafeUrl(ctx, url) {
  if (ctx.remote && LOCAL_ONLY_HOST.test(new URL(url).hostname)) {
    throw new Error('Pela página web não dá para usar endereços deste próprio PC (localhost, 127.0.0.1).');
  }
  return url;
}

async function savePanels(ctx, input) {
  const panels = validatePanels(input);
  panels.screens.forEach((screenSpec) => screenSpec.panes.forEach((pane) => assertWebSafeUrl(ctx, pane.url)));
  const state = loadState();
  const tv = activeTv(ctx, state);
  if (isWebTarget(tv)) {
    await webTvClient(tv).setPanels(); // explica que não tem rodízio
  }
  // No monitor, enviar as telas fecha o site avulso (volta ao rodízio).
  store.save({
    ...state,
    tvs: state.tvs.map((item) => (item.id === tv.id
      ? { ...item, panels, shownUrl: isMonitorTarget(item) ? null : item.shownUrl }
      : item)),
  });
  try {
    await clientFor(tv).setPanels(panels);
  } catch (err) {
    throw new Error(`Salvo no PC, mas a TV "${tv.name}" não recebeu: ${err.message}`);
  }
  return panels;
}

/** Ajuste horizontal/vertical da imagem na TV/monitor selecionado (enviado ao vivo). */
async function setDisplay(ctx, input) {
  const display = validateDisplayFit(input);
  const guide = input?.guide !== false;
  const state = loadState();
  const tv = activeTv(ctx, state);
  if (isWebTarget(tv)) {
    throw new Error('No navegador da TV a imagem já se ajusta à tela; o ajuste fino é só no app da Fire TV.');
  }
  if (!isMonitorTarget(tv)) {
    return createTvClient(tv).setDisplay({ ...display, guide });
  }
  store.save({ ...state, tvs: state.tvs.map((item) => (item.id === tv.id ? { ...item, display } : item)) });
  await panelRunners.get(tv.id)?.runner.setDisplay(display, guide);
  return display;
}

/** Status de todas as TVs em paralelo (para os indicadores do topo). */
async function statusAll() {
  const { tvs } = loadState();
  const global = systemStore.load().idle;
  const entries = await Promise.all(tvs.map(async (tv) => {
    try {
      const status = await clientFor(tv, { timeoutMs: STATUS_TIMEOUT_MS }).status();
      if (isAppTarget(tv)) {
        reconcileTvIdle(tv, status, global);
      }
      return [tv.id, { ok: true, status }];
    } catch (err) {
      return [tv.id, { ok: false, error: err.message }];
    }
  }));
  return Object.fromEntries(entries);
}

// ---- Transmissão -------------------------------------------------------------------

function setCastTarget(id, owner = null) {
  castTvId = id;
  castOwner = id === null ? null : owner;
  tray?.setCasting(id !== null);
}

async function castOffer(ctx, sdp) {
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > MAX_SDP_LENGTH) {
    throw new Error('Oferta de vídeo inválida.');
  }
  const tv = activeTv(ctx);
  if (isMonitorTarget(tv) && !ctx.remote) {
    throw new Error('No próprio PC controlador use “Espelhar no monitor” (sem rede).');
  }
  // Monitor: recebe a tela de quem usa a página web; ao terminar, a bandeja deixa de mostrar "transmitindo".
  const answer = await clientFor(tv).castOffer(sdp, () => {
    if (castTvId === tv.id) {
      setCastTarget(null);
    }
  });
  setCastTarget(tv.id, ctx.remote ? ctx.session.id : 'local');
  return answer;
}

/** Para a transmissão na TV/monitor que a recebeu (mesmo que outro esteja selecionado agora). */
async function castStop(ctx) {
  const state = loadState();
  const tv = state.tvs.find((item) => item.id === castTvId) ?? activeTv(ctx, state);
  if (ctx.remote && castOwner === 'local' && castTvId === tv.id && !isMonitorTarget(tv) && win) {
    // Quem transmite é a janela do app: ela encerra o vídeo e avisa a TV.
    win.webContents.send('cast:stop-request');
    return null;
  }
  setCastTarget(null);
  if (isMonitorTarget(tv)) {
    return panelRunners.get(tv.id)?.runner.stopMirror() ?? null;
  }
  return clientFor(tv).castStop();
}

/** Espelha a tela/janela escolhida no monitor selecionado (sem rede: tudo no mesmo PC). */
async function mirrorStart(ctx, sourceId) {
  if (typeof sourceId !== 'string' || !SOURCE_ID_PATTERN.test(sourceId)) {
    throw new Error('Escolha uma tela ou janela.');
  }
  const tv = activeTv(ctx);
  if (!isMonitorTarget(tv)) {
    throw new Error('Espelhar é só para monitores do PC.');
  }
  const status = await clientFor(tv).mirror(sourceId);
  setCastTarget(tv.id, 'local');
  return status;
}

// ---- Monitores (HDMI, VGA, DVI...) -------------------------------------------------

/** Displays do Electron com a origem em pixels físicos (para casar com o Windows). */
function electronDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((display) => {
    const origin = process.platform === 'win32'
      ? screen.dipToScreenPoint({ x: display.bounds.x, y: display.bounds.y })
      : display.bounds;
    return {
      id: display.id,
      bounds: display.bounds,
      physicalX: Math.round(origin.x),
      physicalY: Math.round(origin.y),
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor),
      primary: display.id === primaryId,
    };
  });
}

/** Monitores com modelo e tipo de ligação; se o Windows não responder, só número/posição. */
async function monitorInfo({ fresh = false } = {}) {
  const displays = electronDisplays();
  let monitors = [];
  try {
    monitors = await queryMonitors({ fresh });
  } catch (err) {
    console.warn('Não foi possível ler os dados dos monitores no Windows:', err.message);
  }
  return { displays, info: describeDisplays(displays, monitors) };
}

// ---- Painéis nos monitores do PC -----------------------------------------------------

/** tvId → { runner, surface, displayId, bounds } dos monitores com painel aberto. */
const panelRunners = new Map();
let syncChain = Promise.resolve();
let displayChangeTimer = null;

/**
 * O id do Electron muda entre execuções; o número do Windows (DISPLAYn) é o mais
 * estável, então vale primeiro. O id fica de reserva (Windows não respondeu).
 */
function findDisplay(tv, displays, info) {
  return displays.find((display) => tv.displayNumber && info.get(String(display.id))?.number === tv.displayNumber)
    ?? displays.find((display) => String(display.id) === tv.displayId)
    ?? null;
}

const sameMonitor = (a, b) => (a.displayNumber && b.displayNumber
  ? a.displayNumber === b.displayNumber
  : a.displayId === b.displayId);

const sameBounds = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

function stopRunner(id) {
  panelRunners.get(id)?.runner.stop();
  panelRunners.delete(id);
  if (castTvId === id) {
    setCastTarget(null);
  }
}

/** Abre/fecha/move as janelas de painel conforme o cadastro e os monitores ligados agora. */
async function syncNow() {
  const targets = loadState().tvs.filter(isMonitorTarget);
  const global = systemStore.load().idle;
  const { displays, info } = await monitorInfo();
  const wanted = new Set();
  for (const tv of targets) {
    const display = tv.enabled ? findDisplay(tv, displays, info) : null;
    if (!display) {
      continue;
    }
    wanted.add(tv.id);
    const displayId = String(display.id);
    const current = panelRunners.get(tv.id);
    const idle = resolveIdle(tv.idle, global);
    if (current?.displayId === displayId) {
      if (!sameBounds(current.bounds, display.bounds)) {
        current.surface.moveTo(display.bounds);
        current.bounds = display.bounds;
      }
      if (current.idleKey !== idleKey(idle)) {
        current.surface.setIdle(surfaceIdle(idle));
        current.idleKey = idleKey(idle);
      }
      continue;
    }
    stopRunner(tv.id);
    const surface = createMonitorSurface({ bounds: display.bounds, title: tv.name, idle: surfaceIdle(idle), sessionId: tv.id });
    const runner = createPanelRunner({ panels: tv.panels, display: tv.display, surface });
    panelRunners.set(tv.id, { runner, surface, displayId, bounds: display.bounds, idleKey: idleKey(idle) });
    if (tv.shownUrl) {
      await runner.show(tv.shownUrl); // o site avulso de antes do reinício volta
    }
  }
  [...panelRunners.keys()].filter((id) => !wanted.has(id)).forEach(stopRunner);
}

/** Uma sincronização por vez (evita abrir duas janelas no mesmo monitor). */
function syncMonitorPanels() {
  syncChain = syncChain.then(syncNow).catch((err) => console.error('Falha ao abrir os painéis dos monitores:', err));
  return syncChain;
}

function watchDisplays() {
  const onChange = () => {
    clearTimeout(displayChangeTimer);
    displayChangeTimer = setTimeout(syncMonitorPanels, DISPLAY_CHANGE_DEBOUNCE_MS);
  };
  screen.on('display-added', onChange);
  screen.on('display-removed', onChange);
  screen.on('display-metrics-changed', onChange);
}

/** Monitores para o formulário da aba TVs (com quem já usa cada um). */
async function listMonitors() {
  const { displays, info } = await monitorInfo({ fresh: true });
  const { tvs } = loadState();
  const appDisplayId = win ? screen.getDisplayMatching(win.getBounds()).id : null;
  return displays.map((display) => {
    const details = info.get(String(display.id));
    const here = { displayId: String(display.id), displayNumber: details?.number };
    const owner = tvs.find((tv) => isMonitorTarget(tv) && sameMonitor(tv, here));
    return {
      ...details,
      displayId: String(display.id),
      usedBy: owner ? { id: owner.id, name: owner.name } : null,
      hasThisApp: display.id === appDisplayId,
    };
  });
}

async function listSources() {
  const [sources, { info }] = await Promise.all([
    desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: THUMBNAIL_SIZE }),
    monitorInfo({ fresh: true }),
  ]);
  return sources.map((source) => ({
    id: source.id,
    name: source.name,
    isScreen: source.id.startsWith('screen:'),
    monitor: source.display_id ? info.get(String(source.display_id)) ?? null : null,
    thumbnail: source.thumbnail.toDataURL(),
  }));
}

/** Mostra, por alguns segundos, o número e os dados de cada monitor na própria tela. */
let identifyBusyUntil = 0;

async function identifyMonitors() {
  // Um pedido por vez: cliques repetidos (ou pela rede) não empilham janelas.
  if (Date.now() < identifyBusyUntil) {
    return [];
  }
  identifyBusyUntil = Date.now() + IDENTIFY_MS;
  const { displays, info } = await monitorInfo();
  for (const display of displays) {
    const details = info.get(String(display.id));
    const overlay = new BrowserWindow({
      ...display.bounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    overlay.setIgnoreMouseEvents(true);
    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.once('ready-to-show', () => overlay.showInactive());
    overlay.loadFile(path.join(__dirname, 'renderer', 'identify.html'), {
      query: {
        n: String(details?.number ?? ''),
        name: details?.name ?? '',
        conn: details?.connection ?? '',
        res: [details?.resolution, details?.hz ? `${details.hz} Hz` : null].filter(Boolean).join(' · '),
        place: details?.place ?? '',
        primary: details?.primary ? '1' : '',
      },
    });
    setTimeout(() => !overlay.isDestroyed() && overlay.close(), IDENTIFY_MS);
  }
  return [...info.values()];
}

// ---- Tela de descanso (imagem quando não há telas configuradas) ------------------------

/** Chave do que o destino mostra sem telas: sem imagem, o encaixe não importa. */
const idleKey = (idle) => (idle.image ? `${idle.image}|${idle.fit}` : 'none');

/** O que a janela do monitor precisa: caminho do arquivo e encaixe. */
const surfaceIdle = (idle) => ({ file: idle.image ? idleFiles.path(idle.image) : null, fit: idle.fit });

function idleDataUrl(name) {
  const bytes = name ? idleFiles.read(name) : null;
  return bytes ? `data:image/jpeg;base64,${bytes.toString('base64')}` : null;
}

/** Imagem geral + a do destino selecionado (com prévia) para a interface. */
function getIdle(ctx) {
  const global = systemStore.load().idle;
  const tv = selectedTv(ctx);
  return {
    global: { fit: global.fit, image: idleDataUrl(global.image) },
    target: tv
      ? {
        id: tv.id,
        name: tv.name,
        kind: tv.kind,
        mode: tv.idle.mode,
        fit: tv.idle.fit,
        image: idleDataUrl(tv.idle.image),
        showing: resolveIdle(tv.idle, global).source,
      }
      : null,
  };
}

/** Apaga da pasta as imagens que nenhum destino nem a geral usam mais. */
function pruneIdleImages() {
  const keep = new Set([systemStore.load().idle.image, ...loadState().tvs.map((tv) => tv.idle.image)].filter(Boolean));
  idleFiles.prune(keep);
}

function requireIdleScope(scope) {
  if (scope !== 'global' && scope !== 'target') {
    throw new IdleError('Escolha se a imagem é a geral ou a da TV selecionada.');
  }
  return scope;
}

function updateTargetIdle(ctx, changes) {
  const state = loadState();
  const tv = activeTv(ctx, state);
  store.save({ ...state, tvs: state.tvs.map((item) => (item.id === tv.id ? { ...item, idle: { ...item.idle, ...changes } } : item)) });
}

/** Fire TV → o que ela confirmou ter (id da imagem + encaixe), para só reenviar se mudou. */
const tvIdleKnown = new Map();
const tvIdlePushing = new Set();
/** Falhou ao enviar: a verificação em segundo plano espera antes de mandar a imagem de novo. */
const tvIdleFailedAt = new Map();
const IDLE_RETRY_MS = 60 * 1000;

/**
 * Envia à Fire TV a imagem que ela deve mostrar sem telas.
 * @returns {Promise<string|null>} aviso para a interface, ou null se deu certo / já estava certo
 */
async function pushIdleToTv(tv, global) {
  const idle = resolveIdle(tv.idle, global);
  const key = idleKey(idle);
  if (tvIdleKnown.get(tv.id) === key || tvIdlePushing.has(tv.id)) {
    return null;
  }
  tvIdlePushing.add(tv.id);
  try {
    const bytes = idle.image ? idleFiles.read(idle.image) : null;
    await createTvClient(tv).setIdle({
      id: bytes ? imageId(idle.image) : null,
      fit: idle.fit,
      data: bytes ? bytes.toString('base64') : null,
    });
    tvIdleKnown.set(tv.id, key);
    tvIdleFailedAt.delete(tv.id);
    return null;
  } catch (err) {
    tvIdleFailedAt.set(tv.id, Date.now());
    if (err.status === 404) {
      return `${tv.name}: o app desta TV é de uma versão sem tela de descanso. Atualize-o com scripts\\deploy-tv.ps1.`;
    }
    return `${tv.name} não recebeu agora (${err.message}). Ela recebe sozinha quando voltar a ficar online.`;
  } finally {
    tvIdlePushing.delete(tv.id);
  }
}

/** No status de cada TV: se ela mostra outra imagem que a configurada, reenvia (em segundo plano). */
function reconcileTvIdle(tv, status, global) {
  const reported = status?.idle;
  if (!reported || typeof reported !== 'object') {
    return; // app da TV antigo, sem tela de descanso
  }
  if (Date.now() - (tvIdleFailedAt.get(tv.id) ?? 0) < IDLE_RETRY_MS) {
    return;
  }
  tvIdleKnown.set(tv.id, reported.id ? `${reported.id}.jpg|${reported.fit}` : 'none');
  pushIdleToTv(tv, global).then((warning) => warning && console.warn(warning));
}

/** O que uma TV pelo navegador deve mostrar sem transmissão: id da imagem (ou null) e encaixe. */
function webTvIdle(tvId) {
  const tv = loadState().tvs.find((item) => item.id === tvId);
  const idle = tv ? resolveIdle(tv.idle, systemStore.load().idle) : { image: null, fit: 'cover' };
  return { id: idle.image ? imageId(idle.image) : null, fit: idle.fit };
}

/** Depois de mudar a geral ou a de um destino: monitores na hora, TVs pela rede. */
async function applyIdleChange(ctx) {
  pruneIdleImages();
  await syncMonitorPanels();
  const global = systemStore.load().idle;
  const all = loadState().tvs;
  webTvHub.refreshIdle(all.filter(isWebTarget).map((tv) => tv.id));
  const tvs = all.filter(isAppTarget);
  const warnings = (await Promise.all(tvs.map((tv) => pushIdleToTv(tv, global)))).filter(Boolean);
  return { ...getIdle(ctx), warnings };
}

/** Nova imagem (JPEG em base64, já reduzida pela interface) ou null para remover. */
async function setIdleImage(ctx, input) {
  const scope = requireIdleScope(input?.scope);
  const name = input?.data === null ? null : idleFiles.write(decodeIdleImage(input?.data));
  if (scope === 'global') {
    systemStore.updateIdle({ image: name });
  } else {
    // Enviar uma imagem própria já passa o destino a usá-la.
    updateTargetIdle(ctx, name ? { image: name, mode: 'custom' } : { image: null });
  }
  return applyIdleChange(ctx);
}

/** Encaixe (cover/contain) e, para o destino, qual imagem usar (global/custom/default). */
async function setIdleOptions(ctx, input) {
  const scope = requireIdleScope(input?.scope);
  const changes = validateIdleOptions(input, { allowMode: scope === 'target' });
  if (scope === 'global') {
    systemStore.updateIdle(changes);
  } else {
    updateTargetIdle(ctx, changes);
  }
  return applyIdleChange(ctx);
}

// ---- Sistema (acesso pela rede, iniciar com o Windows) -----------------------------

async function systemInfo(ctx) {
  return {
    remote: remoteAccess.info(),
    webTv: webTv.info(),
    autostart: await getAutostart(app),
    updates: appUpdater.info(),
    viewer: { remote: ctx.remote },
    settingsDir: path.join(app.getPath('appData'), SETTINGS_DIR),
  };
}

/** Ligar/desligar e trocar a porta só no PC (pela rede, quem muda perderia o acesso). */
async function setRemoteAccess(ctx, input) {
  if (ctx.remote) {
    throw new Error('Ligar/desligar o acesso e trocar a porta só no app do PC controlador.');
  }
  await remoteAccess.configure({ enabled: input?.enabled, port: input?.port });
  return systemInfo(ctx);
}

/** TV pelo navegador: ligar/desligar e porta (só no PC, como o acesso pela rede). */
async function setWebTv(ctx, input) {
  if (ctx.remote) {
    throw new Error('Ligar/desligar a TV pelo navegador e trocar a porta só no app do PC controlador.');
  }
  await webTv.configure({ enabled: input?.enabled, port: input?.port });
  return systemInfo(ctx);
}

async function setRemotePassword(ctx, input) {
  await remoteAccess.setPassword({ current: input?.current, next: input?.next }, { session: ctx.session });
  return systemInfo(ctx);
}

/** Nome DNS opcional da página (ex.: paineis.empresa.local); vazio remove. */
function setRemoteHost(ctx, value) {
  remoteAccess.setCustomHost(value);
  return systemInfo(ctx);
}

async function setStartWithWindows(ctx, enabled) {
  await setAutostart(app, Boolean(enabled));
  return systemInfo(ctx);
}

// ---- Atualização pelo GitHub Releases ------------------------------------------------

/** Token do GitHub guardado cifrado pelo Windows (DPAPI): o sistema.json só tem o cifrado. */
function sealedTokenStore() {
  return {
    get() {
      const sealed = systemStore.load().updates.token;
      if (!sealed) {
        return null;
      }
      try {
        return safeStorage.decryptString(Buffer.from(sealed, 'base64'));
      } catch (err) {
        console.warn('Não foi possível ler o token de atualização (cadastre de novo):', err.message);
        return null;
      }
    },
    set(token) {
      if (token && !safeStorage.isEncryptionAvailable()) {
        throw new Error('O Windows não liberou a proteção de dados para guardar o token.');
      }
      systemStore.updateUpdates({ token: token ? safeStorage.encryptString(token).toString('base64') : null });
    },
  };
}

/** Só o app instalado tem o app-update.yml (com o repositório); npm start e portátil não. */
function readUpdateFeed() {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) {
    return null;
  }
  try {
    return parseFeedConfig(fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8'));
  } catch (err) {
    console.warn('Sem configuração de atualização (app-update.yml):', err.message);
    return null;
  }
}

function createAppUpdater() {
  const feed = readUpdateFeed();
  return createUpdater({
    updater: feed ? require('electron-updater').autoUpdater : null,
    feed,
    currentVersion: app.getVersion(),
    tokenStore: sealedTokenStore(),
  });
}

function setUpdateToken(ctx, value) {
  appUpdater.setToken(value);
  return systemInfo(ctx);
}

async function checkUpdate(ctx) {
  await appUpdater.check();
  return systemInfo(ctx);
}

/** Em segundo plano: só avisa (bandeja) que há versão nova; instalar continua sendo um clique. */
let notifiedVersion = null;

async function autoCheckUpdate() {
  try {
    const info = await appUpdater.autoCheck();
    if (info.status === 'available' && info.latest && info.latest !== notifiedVersion) {
      notifiedVersion = info.latest;
      tray?.notifyUpdate(info.latest);
    }
  } catch (err) {
    console.warn('Falha ao procurar atualização em segundo plano:', err.message);
  }
}

function scheduleUpdateChecks() {
  setTimeout(autoCheckUpdate, UPDATE_FIRST_CHECK_MS);
  setInterval(autoCheckUpdate, UPDATE_CHECK_EVERY_MS);
}

// ---- API (app por IPC e página web pela rede) --------------------------------------

function requireInteger(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} inválido.`);
  }
  return value;
}

/** Repassa à TV só os campos conhecidos do comando (a TV valida os valores). */
function sanitizePaneInput(input) {
  if (!input || typeof input !== 'object') {
    throw new Error('Comando inválido.');
  }
  const clean = { pane: requireInteger(input.pane, 0, MAX_PANE_INDEX, 'Painel') };
  for (const field of PANE_INPUT_FIELDS) {
    if (input[field] !== undefined) {
      clean[field] = input[field];
    }
  }
  return clean;
}

// ---- Site avulso guardado (volta sozinho quando o app reinicia) ----------------------

/** Guarda (ou apaga, com null) o site avulso que o PC mostra num monitor/TV pelo navegador. */
function rememberShown(tvId, url) {
  const state = loadState();
  const tv = state.tvs.find((item) => item.id === tvId);
  // Fire TV guarda o próprio estado no aparelho: só monitor e TV pelo navegador dependem do PC.
  if (!tv || isAppTarget(tv) || (tv.shownUrl ?? null) === url) {
    return;
  }
  store.save({ ...state, tvs: state.tvs.map((item) => (item.id === tvId ? { ...item, shownUrl: url } : item)) });
}

async function showUrl(ctx, url) {
  const tv = activeTv(ctx);
  const clean = assertWebSafeUrl(ctx, validateUrl(url));
  const status = await clientFor(tv).show(clean);
  rememberShown(tv.id, clean);
  return status;
}

/** Sai do site avulso (rodízio no monitor, descanso na TV pelo navegador) e esquece o link. */
async function leaveUrl(ctx, action) {
  const tv = activeTv(ctx);
  const status = await action(clientFor(tv));
  rememberShown(tv.id, null);
  return status;
}

/** A página da TV pelo navegador abriu: reenvia o vídeo do site ou restaura o link guardado. */
function onWebTvPageReady(tvId) {
  const streamer = siteStreams.get(tvId);
  if (streamer) {
    streamer.start().catch((err) => console.warn('Site transmitido: a TV não recebeu de novo:', err.message));
    return;
  }
  const tv = loadState().tvs.find((item) => item.id === tvId && isWebTarget(item));
  if (!tv?.shownUrl) {
    return;
  }
  let current = null;
  try {
    current = webTvHub.status(tv);
  } catch {
    return; // a página já saiu de novo
  }
  if (current.urls.length === 0) {
    webTvClient(tv).show(tv.shownUrl)
      .catch((err) => console.warn(`Não foi possível reabrir o site em “${tv.name}”:`, err.message));
  }
}

/**
 * Tudo o que a interface pode pedir: nome → (contexto do cliente, ...argumentos).
 * Os nomes são os mesmos de window.tv (preload.js e web-api.js).
 */
const API = Object.freeze({
  getState: (ctx) => publicState(ctx),
  saveTv,
  removeTv,
  selectTv,
  setMonitorEnabled,
  listMonitors: () => listMonitors(),
  mirrorStart,
  setDisplay,
  statusAll: () => statusAll(),
  savePanels,
  status: (ctx) => tvClient(ctx).status(),
  show: showUrl,
  resume: (ctx) => leaveUrl(ctx, (client) => client.resume()),
  reload: (ctx) => tvClient(ctx).reload(),
  step: (ctx, delta) => leaveUrl(ctx, (client) => client.step(requireInteger(delta, -20, 20, 'Passo'))),
  pause: (ctx, paused) => tvClient(ctx).pause(Boolean(paused)),
  showScreen: (ctx, index) => leaveUrl(ctx, (client) => client.showScreen(requireInteger(index, 0, LIMITS.MAX_SCREENS - 1, 'Tela'))),
  paneFrame: (ctx, pane) => tvClient(ctx).paneFrame(requireInteger(pane, 0, MAX_PANE_INDEX, 'Painel')),
  paneInput: (ctx, input) => tvClient(ctx).paneInput(sanitizePaneInput(input)),
  paneCopy: (ctx, pane) => tvClient(ctx).paneCopy(requireInteger(pane, 0, MAX_PANE_INDEX, 'Painel')),
  castOffer,
  castStop,
  listSources: () => listSources(),
  identifyMonitors: () => identifyMonitors(),
  selectCapture: (_ctx, { sourceId, audio } = {}) => {
    pendingCapture = { sourceId: String(sourceId ?? ''), audio: Boolean(audio) };
    return true;
  },
  readClipboard: () => clipboard.readText().slice(0, MAX_CLIPBOARD_LENGTH),
  writeClipboard: (_ctx, text) => {
    if (typeof text !== 'string' || text.length > MAX_CLIPBOARD_LENGTH) {
      throw new Error('Texto inválido para copiar.');
    }
    clipboard.writeText(text);
    return true;
  },
  getSystem: (ctx) => systemInfo(ctx),
  setRemoteAccess,
  setRemotePassword,
  setRemoteHost,
  setWebTv,
  setAutostart: setStartWithWindows,
  // Leve, para a página acompanhar o download sem consultar o registro a cada segundo.
  getUpdate: () => appUpdater.info(),
  setUpdateToken,
  checkUpdate,
  installUpdate: () => appUpdater.install(),
  getIdle: (ctx) => getIdle(ctx),
  setIdleImage,
  setIdleOptions,
});

/**
 * Só fazem sentido no próprio PC (captura e área de transferência dele). castOffer vale
 * pela rede: a página em https:// captura a tela do computador de quem usa e envia direto à TV.
 */
const LOCAL_ONLY = new Set(['selectCapture', 'readClipboard', 'writeClipboard']);
/** Mudanças feitas pela rede que a janela do app precisa mostrar. */
const CHANGES_TARGETS = new Set(['saveTv', 'removeTv', 'setMonitorEnabled', 'savePanels', 'setIdleImage', 'setIdleOptions']);

const isWebAllowed = (method) => Object.hasOwn(API, method) && !LOCAL_ONLY.has(method);

async function callFromWeb(method, args, webSession) {
  const result = await API[method](webContext(webSession), ...args);
  if (CHANGES_TARGETS.has(method)) {
    win?.webContents.send('state:changed');
  }
  return result;
}

/** IPC com envelope {ok, data, error}: mensagens de erro do Electron chegam truncadas. */
function registerIpc() {
  ipcMain.handle('api', async (_event, method, ...args) => {
    try {
      if (typeof method !== 'string' || !Object.hasOwn(API, method)) {
        throw new Error('Função desconhecida.');
      }
      return { ok: true, data: await API[method](localContext, ...args) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

/** getDisplayMedia() no renderer entrega a fonte escolhida antes via 'capture:select'. */
function registerDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    const choice = pendingCapture;
    pendingCapture = null;
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const source = choice && sources.find((item) => item.id === choice.sourceId);
      if (!source) {
        callback({});
        return;
      }
      callback(choice.audio ? { video: source, audio: 'loopback' } : { video: source });
    } catch (err) {
      console.error('Falha ao preparar captura de tela:', err);
      callback({});
    }
  });
}

// ---- Janela e bandeja ----------------------------------------------------------------

function showWindow() {
  if (!win) {
    return;
  }
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
}

function createWindow({ hidden }) {
  win = new BrowserWindow({
    // Iniciado pelo Windows: fica só na bandeja (os painéis abrem nos monitores).
    show: !hidden,
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'TV Painel Controle',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#0a0d12',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // A transmissão continua com a janela escondida na bandeja.
      backgroundThrottling: false,
    },
  });
  win.removeMenu();
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('minimize', (event) => {
    event.preventDefault();
    win.hide();
    tray?.notifyMinimized();
  });
  win.on('closed', () => {
    win = null;
    // As janelas dos monitores não seguram o app aberto: fechar o controle encerra tudo.
    app.quit();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function createTray() {
  tray = createAppTray({
    onShow: showWindow,
    // A transmissão (WebRTC) vive no renderer: ele para e avisa a TV.
    onStopCast: () => win?.webContents.send('cast:stop-request'),
    onQuit: () => app.quit(),
  });
}

// ---- Ciclo de vida -------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  // Já existe um aberto (talvez na bandeja): ele aparece e este fecha.
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(() => {
    const settingsDir = path.join(app.getPath('appData'), SETTINGS_DIR);
    store = createStore(path.join(settingsDir, 'tv-painel.json'));
    systemStore = createSystemStore(path.join(settingsDir, 'sistema.json'));
    idleFiles = createIdleFiles(path.join(settingsDir, 'descanso'));
    appUpdater = createAppUpdater();
    remoteAccess = createRemoteAccess({
      systemStore,
      rendererDir: path.join(__dirname, 'renderer'),
      iconFile: path.join(__dirname, 'assets', 'icon.png'),
      isAllowed: isWebAllowed,
      call: callFromWeb,
      // https:// na mesma porta: o navegador só deixa transmitir a tela em conexão segura.
      tls: (names) => loadOrCreateCert(path.join(settingsDir, 'https'), names),
    });
    webTvHub = createWebTvHub({
      findTvByTokenHash: (hash) => loadState().tvs.find((tv) => isWebTarget(tv) && tv.tokenHash === hash) ?? null,
      idleFor: webTvIdle,
      onPageReady: onWebTvPageReady,
    });
    webTv = createWebTvService({
      systemStore,
      server: createWebTvServer({
        hub: webTvHub,
        receiverDir: path.join(__dirname, 'receiver'),
        iconFile: path.join(__dirname, 'assets', 'icon.png'),
        readIdleImage: (id) => idleFiles.read(`${id}.jpg`),
      }),
    });
    registerIpc();
    registerDisplayMediaHandler();
    createWindow({ hidden: startsInTray() });
    createTray();
    watchDisplays();
    // Uma vez: cada monitor/TV pelo navegador ganha o próprio login, copiado da sessão comum antiga.
    const loginTargets = loadState().tvs.filter((tv) => !isAppTarget(tv)).map((tv) => tv.id);
    migrateLegacyLogins(loginTargets, path.join(settingsDir, 'logins-separados.json'))
      .finally(() => syncMonitorPanels());
    remoteAccess.apply();
    webTv.apply();
    scheduleUpdateChecks();
  });

  // Se fechar o app no meio de uma transmissão, avisa a TV antes de sair
  // (o renderer não consegue concluir uma chamada assíncrona ao fechar a janela).
  app.on('before-quit', (event) => {
    remoteAccess?.stop();
    if (castTvId === null || quitting) {
      webTv?.stop();
      return;
    }
    event.preventDefault();
    quitting = true;
    castStop(localContext)
      .catch((err) => console.warn('Não foi possível avisar a TV ao sair:', err.message))
      .finally(() => app.quit());
  });

  app.on('window-all-closed', () => app.quit());
}
