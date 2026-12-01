'use strict';

/** Liga as abas, a TV selecionada, o painel "Agora na TV" e o salvamento das telas. */
(function main() {
  const { h, run, toast, hostLabel, paneLabel, fillDiagram, LAYOUT_LABELS } = window.TvUi;
  const STATUS_POLL_MS = 4000;
  const TAB_KEY = 'tvpainel.tab';
  const DEFAULT_PANELS = Object.freeze({ screens: [], rotateSec: 60, reloadMin: 0 });

  const $ = (id) => document.getElementById(id);
  const el = {
    tabs: [...document.querySelectorAll('.tab')],
    pill: $('tv-pill'),
    pillText: $('tv-pill-text'),
    addTv: $('tv-add'),
    screensTvName: $('screens-tv-name'),
    castTvName: $('cast-tv-name'),
    rotateSec: $('rotate-sec'),
    reloadMin: $('reload-min'),
    saveBar: $('save-bar'),
    saveText: $('save-text'),
    save: $('screens-save'),
    tv: $('tv'),
    tvScreen: $('tv-screen'),
    badge: $('monitor-badge'),
    title: $('monitor-title'),
    sub: $('monitor-sub'),
    prev: $('tv-prev'),
    pause: $('tv-pause'),
    next: $('tv-next'),
    reload: $('tv-reload'),
    resume: $('tv-resume'),
    control: $('tv-control'),
    stopCast: $('monitor-stop-cast'),
    quickForm: $('quick-form'),
    quickUrl: $('quick-url'),
  };

  let tvs = [];
  let activeTvId = null;
  let lastStatus = null;
  let lastStatusKey = '';
  let dirty = false;
  let editor = null;
  let castPanel = null;
  let remote = null;
  let tvManager = null;
  let fitControl = null;
  let systemPanel = null;
  let idleTarget = null;
  let idleGlobal = null;

  const activeTv = () => tvs.find((tv) => tv.id === activeTvId) ?? null;

  // ---- Abas -------------------------------------------------------------------------

  function selectTab(name) {
    // A aba Sistema é do PC controlador, não de uma TV: esconde a faixa "Controlando" e "Agora na TV".
    document.body.dataset.tab = name;
    for (const tab of el.tabs) {
      const active = tab.dataset.tab === name;
      tab.setAttribute('aria-selected', String(active));
      $(tab.getAttribute('aria-controls')).hidden = !active;
    }
    try {
      localStorage.setItem(TAB_KEY, name);
    } catch {
      // Preferência opcional; sem storage a aba padrão é usada.
    }
    if (name === 'cast') {
      castPanel.refresh();
    }
    if (name === 'system') {
      systemPanel.refresh();
      idleGlobal.refresh();
    }
    if (name === 'screens') {
      idleTarget.refresh();
    }
  }

  function initialTab() {
    try {
      return localStorage.getItem(TAB_KEY) ?? 'screens';
    } catch {
      return 'screens';
    }
  }

  // ---- TVs ---------------------------------------------------------------------------

  /** Aplica o estado vindo do processo principal; recarrega as telas se a TV mudou. */
  function applyState(state, { reloadScreens }) {
    tvs = state.tvs;
    activeTvId = state.activeTvId;
    tvManager.setData(state);
    const tv = activeTv();
    // TV pelo navegador: sem rodízio nem ajuste de imagem (o CSS esconde essas partes).
    document.body.dataset.kind = tv?.kind ?? 'none';
    el.screensTvName.textContent = tv?.name ?? '';
    el.castTvName.textContent = tv ? `→ ${tv.name}` : '';
    castPanel.setTarget(tv);
    if (reloadScreens) {
      const panels = tv?.panels ?? DEFAULT_PANELS;
      editor.load(panels);
      renderTiming(panels);
      setDirty(false);
      lastStatus = null;
      lastStatusKey = '';
      fitControl.reset();
    }
    idleTarget?.refresh();
  }

  async function selectTv(id) {
    if (id === activeTvId) {
      return;
    }
    if (dirty && !window.confirm('As telas desta TV têm alterações não enviadas. Trocar de TV e descartar?')) {
      return;
    }
    const state = await run(() => window.tv.selectTv(id));
    if (state) {
      applyState(state, { reloadScreens: true });
      toast(`Controlando: ${activeTv()?.name}`);
      refreshStatus();
    }
  }

  function onTvsChanged(state) {
    const switched = state.activeTvId !== activeTvId;
    applyState(state, { reloadScreens: switched });
    refreshStatus();
  }

  /** Alguém mudou TVs/telas pela página web: mostra o novo (sem perder edição em andamento). */
  async function onExternalChange() {
    const state = await window.tv.getState().catch(() => null);
    if (!state) {
      return;
    }
    applyState(state, { reloadScreens: !dirty });
    if (dirty) {
      toast('As telas foram alteradas pela página web. Você tem edições não enviadas aqui.', 'error');
    }
    refreshStatus();
  }

  // ---- Salvamento --------------------------------------------------------------------

  function setDirty(value) {
    dirty = value;
    el.saveBar.dataset.dirty = String(value);
    el.saveText.textContent = value ? 'Alterações ainda não enviadas para a TV' : 'Tudo salvo na TV';
  }

  function panelsFromForm() {
    return { screens: editor.collect(), rotateSec: el.rotateSec.value, reloadMin: el.reloadMin.value };
  }

  function renderTiming(panels) {
    el.rotateSec.value = panels.rotateSec;
    el.reloadMin.value = panels.reloadMin || '';
  }

  async function saveScreens() {
    const tv = activeTv();
    if (!tv) {
      toast('Cadastre uma TV na aba TVs primeiro.', 'error');
      return false;
    }
    const saved = await run(() => window.tv.savePanels(panelsFromForm()), `Telas enviadas para “${tv.name}”.`);
    if (saved) {
      tvs = tvs.map((item) => (item.id === tv.id ? { ...item, panels: saved } : item));
      editor.load(saved);
      renderTiming(saved);
      setDirty(false);
      refreshStatus();
    }
    return Boolean(saved);
  }

  async function showScreen(index) {
    if (dirty && !(await saveScreens())) {
      return;
    }
    await run(() => window.tv.showScreen(index), `Tela ${index + 1} na TV.`);
    refreshStatus();
  }

  /** Abre o controle remoto nas páginas que estão na TV agora. */
  function openRemote(paneIndex = 0) {
    if (!lastStatus || lastStatus.casting) {
      toast(lastStatus?.casting ? 'Pare a transmissão para controlar as páginas.' : 'TV offline.', 'error');
      return;
    }
    remote.openFor({ urls: lastStatus.urls ?? [], paneIndex });
  }

  async function controlScreen(index) {
    if (dirty && !(await saveScreens())) {
      return;
    }
    const shown = await run(() => window.tv.showScreen(index));
    if (shown === undefined) {
      return; // run() já mostrou o erro
    }
    await refreshStatus();
    remote.openFor({ urls: editor.urlsOf(index), paneIndex: 0 });
  }

  // ---- Agora na TV -------------------------------------------------------------------

  function setPill(state, text) {
    el.pill.dataset.state = state;
    el.pillText.textContent = text;
  }

  function setBadge(kind, text) {
    el.badge.dataset.kind = kind;
    el.badge.textContent = text;
  }

  function setTransport({ enabled, paused, canStep }) {
    el.prev.disabled = !enabled || !canStep;
    el.next.disabled = !enabled || !canStep;
    el.pause.disabled = !enabled || !canStep;
    el.reload.disabled = !enabled;
    el.control.disabled = !enabled || !(lastStatus?.urls?.length);
    el.pause.dataset.paused = String(paused);
    const label = paused ? 'Retomar rodízio' : 'Pausar rodízio';
    el.pause.title = label;
    el.pause.setAttribute('aria-label', label);
  }

  function renderOffline(title, message) {
    el.tv.dataset.state = 'offline';
    fillDiagram(el.tvScreen, 'full', [h('span', { class: 'tv-message' }, 'TV OFFLINE')]);
    setBadge('idle', 'OFFLINE');
    el.title.textContent = title;
    el.sub.textContent = message;
    el.resume.hidden = true;
    el.stopCast.hidden = true;
    setTransport({ enabled: false, paused: false, canStep: false });
    setPill('offline', activeTv() ? `${activeTv().name} · offline` : 'Nenhuma TV');
    editor.setLive(-1);
  }

  function renderCasting(status) {
    el.tv.dataset.state = 'live';
    fillDiagram(el.tvScreen, 'full', [h('span', { class: 'tv-message live' }, h('span', { class: 'rec-dot' }), 'SUA TELA')]);
    setBadge('live', 'AO VIVO');
    el.title.textContent = 'Transmitindo a tela do PC';
    el.sub.textContent = 'O rodízio volta sozinho quando a transmissão parar.';
    el.resume.hidden = true;
    el.stopCast.hidden = false;
    setTransport({ enabled: false, paused: status.paused, canStep: false });
    setPill('live', `${activeTv()?.name} · AO VIVO`);
    editor.setLive(-1);
  }

  /** TV pelo navegador sem transmissão: o site avulso aberto ou a tela de descanso. */
  function renderWebIdle(status) {
    const url = status.mode === 'url' ? status.urls?.[0] : null;
    el.tv.dataset.state = 'online';
    fillDiagram(el.tvScreen, 'full', [url ? paneLabel(0, url) : h('span', { class: 'tv-message' }, 'DESCANSO')]);
    setBadge('ok', url ? 'AVULSA' : 'NO AR');
    el.title.textContent = url ? 'Site aberto na TV' : 'Tela de descanso';
    el.sub.textContent = url
      ? `${hostLabel(url)}${status.streamed ? ' · aberto no PC e transmitido' : ''}`
      : 'TV pelo navegador · abra um link abaixo ou transmita';
    el.resume.hidden = !url;
    el.resume.textContent = 'Voltar ao descanso';
    el.stopCast.hidden = true;
    setTransport({ enabled: false, paused: false, canStep: false });
    // Site aberto pelo PC (não abre direto na TV): dá para clicar, digitar e fazer login nele.
    document.body.dataset.webStreamed = String(Boolean(url && status.streamed));
    el.control.disabled = !(url && status.streamed);
    setPill('online', `${activeTv()?.name} · conectada`);
    editor.setLive(-1);
  }

  function renderPanels(status) {
    if (status.kind === 'web') {
      renderWebIdle(status);
      return;
    }
    el.resume.textContent = 'Voltar ao rodízio';
    const layout = status.layout ?? 'full';
    const urls = status.urls ?? [];
    el.tv.dataset.state = 'online';
    fillDiagram(el.tvScreen, layout, urls.length ? urls.map((url, i) => paneLabel(i, url)) : [h('span', { class: 'tv-message' }, 'SEM TELAS')]);
    el.stopCast.hidden = true;
    const canStep = status.screenCount > 1 || (status.mode === 'url' && status.screenCount > 0);
    setTransport({ enabled: true, paused: status.paused, canStep });
    el.resume.hidden = status.mode !== 'url';

    if (status.mode === 'url') {
      setBadge('ok', 'AVULSA');
      el.title.textContent = 'Página avulsa';
      el.sub.textContent = hostLabel(urls[0]);
      editor.setLive(-1);
    } else if (status.screenCount === 0) {
      setBadge('idle', 'VAZIA');
      el.title.textContent = 'Nenhuma tela configurada';
      el.sub.textContent = 'Crie uma tela e envie para a TV.';
      editor.setLive(-1);
    } else {
      setBadge(status.paused ? 'paused' : 'ok', status.paused ? 'PAUSADO' : 'NO AR');
      el.title.textContent = `Tela ${status.index + 1} de ${status.screenCount} · ${LAYOUT_LABELS[layout] ?? layout}`;
      const rotateSec = status.config?.rotateSec;
      el.sub.textContent = status.paused
        ? 'Rodízio pausado — use ▶ para retomar.'
        : (status.screenCount > 1 ? `Troca de tela a cada ${rotateSec} s` : 'Tela fixa');
      editor.setLive(status.index);
    }
    setPill('online', `${activeTv()?.name} · conectada`);
  }

  /** Consulta todas as TVs de uma vez: alimenta a faixa do topo e o painel da TV selecionada. */
  async function refreshStatus() {
    let all = {};
    try {
      all = await window.tv.statusAll();
    } catch (err) {
      toast(err.message, 'error');
    }
    tvManager.setStatuses(all);
    if (!activeTvId) {
      lastStatus = null;
      renderOffline('Nenhuma TV cadastrada', 'Cadastre uma TV na aba TVs.');
      return;
    }
    const entry = all[activeTvId];
    fitControl.setFromStatus(entry?.ok ? entry.status.display : null);
    if (!entry?.ok) {
      lastStatus = null;
      lastStatusKey = '';
      castPanel.setTvStats(null);
      renderOffline('Sem conexão com a TV', entry?.error ?? 'Verificando…');
      return;
    }
    const status = entry.status;
    lastStatus = status;
    castPanel.setTvStats(status.castStats);
    const key = JSON.stringify(status);
    if (key === lastStatusKey) {
      return;
    }
    lastStatusKey = key;
    if (status.casting) {
      renderCasting(status);
    } else {
      renderPanels(status);
    }
  }

  async function tvAction(action, message) {
    await run(action, message);
    refreshStatus();
  }

  async function stopCast() {
    if (castPanel.isActive()) {
      await castPanel.stop();
    } else {
      await run(() => window.tv.castStop());
    }
    refreshStatus();
  }

  // ---- Inicialização -----------------------------------------------------------------

  function bindEvents() {
    el.tabs.forEach((tab) => tab.addEventListener('click', () => selectTab(tab.dataset.tab)));
    el.addTv.addEventListener('click', () => {
      selectTab('connection');
      tvManager.startAdd();
    });
    el.rotateSec.addEventListener('input', () => setDirty(true));
    el.reloadMin.addEventListener('input', () => setDirty(true));
    el.save.addEventListener('click', saveScreens);

    el.prev.addEventListener('click', () => tvAction(() => window.tv.step(-1)));
    el.next.addEventListener('click', () => tvAction(() => window.tv.step(1)));
    el.pause.addEventListener('click', () => {
      const pause = !(lastStatus?.paused ?? false);
      tvAction(() => window.tv.pause(pause), pause ? 'Rodízio pausado.' : 'Rodízio retomado.');
    });
    el.reload.addEventListener('click', () => tvAction(() => window.tv.reload(), 'Páginas recarregadas.'));
    el.control.addEventListener('click', () => openRemote(0));
    el.tvScreen.addEventListener('click', (event) => {
      const pane = event.target.closest('.diagram-pane');
      if (pane && el.tv.dataset.state === 'online') {
        openRemote([...el.tvScreen.children].indexOf(pane));
      }
    });
    el.resume.addEventListener('click', () => tvAction(() => window.tv.resume(),
      activeTv()?.kind === 'web' ? 'De volta à tela de descanso.' : 'De volta ao rodízio.'));
    el.stopCast.addEventListener('click', stopCast);
    // "Parar transmissão" no menu da bandeja.
    window.tv.onStopCastRequest(stopCast);
    window.tv.onStateChanged(onExternalChange);

    el.quickForm.addEventListener('submit', (event) => {
      event.preventDefault();
      tvAction(() => window.tv.show(el.quickUrl.value), activeTv()?.kind === 'web'
        ? 'Abrindo na TV. Use “Voltar ao descanso” depois.'
        : 'Mostrando na TV. Use “Voltar ao rodízio” depois.');
    });
  }

  async function init() {
    const state = await run(() => window.tv.getState());
    if (!state) {
      return;
    }
    editor = window.ScreensEditor.create({
      list: $('screen-list'),
      addButton: $('screen-add'),
      layouts: state.layouts,
      maxScreens: state.limits.MAX_SCREENS,
      onChange: () => setDirty(true),
      onShowScreen: showScreen,
      onControlScreen: controlScreen,
    });
    castPanel = window.CastPanel.create({ onStateChange: () => refreshStatus() });
    remote = window.RemoteControl.create();
    tvManager = window.TvManager.create({ onSelect: selectTv, onChanged: onTvsChanged });
    fitControl = window.FitControl.create();
    systemPanel = window.SystemPanel.create();
    idleTarget = window.IdlePanel.create({ scope: 'target', root: $('idle-target') });
    idleGlobal = window.IdlePanel.create({ scope: 'global', root: $('idle-global'), onChanged: () => idleTarget.refresh() });

    bindEvents();
    applyState(state, { reloadScreens: true });
    const hasTv = state.tvs.length > 0;
    selectTab(hasTv ? initialTab() : 'connection');
    if (!hasTv) {
      toast('Cadastre a primeira TV para começar.');
    }
    await refreshStatus();
    setInterval(refreshStatus, STATUS_POLL_MS);
  }

  init();
})();
