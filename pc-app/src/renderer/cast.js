'use strict';

/** Aba "Transmitir": escolha da fonte, opções e o botão de transmitir. */
(function exposeCastPanel() {
  const { h, run, toast, connectionClass } = window.TvUi;

  const CAST_UI = Object.freeze({
    idle: { label: 'Transmitir', status: 'Pronto. Escolha a tela e clique em Transmitir.' },
    connecting: { label: 'Conectando…', status: 'Negociando o vídeo com a TV…' },
    live: { label: 'Parar transmissão', status: 'AO VIVO — sua tela está na TV.' },
    error: { label: 'Transmitir', status: '' },
  });
  /** Monitor do PC: sem rede nem codificação, a imagem vai direto para o monitor. */
  const MIRROR_UI = Object.freeze({
    idle: { label: 'Espelhar no monitor', status: 'Escolha a tela ou janela que vai aparecer no monitor.' },
    connecting: { label: 'Abrindo…', status: 'Abrindo o espelho no monitor…' },
    live: { label: 'Parar espelho', status: 'AO VIVO — a tela escolhida está no monitor.' },
    error: { label: 'Espelhar no monitor', status: '' },
  });
  const BROWSER_CAST_UI = Object.freeze({
    idle: { label: 'Transmitir', status: 'Clique em Transmitir e escolha no navegador a tela, janela ou aba.' },
    connecting: { label: 'Conectando…', status: 'Negociando o vídeo com a TV…' },
    live: { label: 'Parar transmissão', status: 'AO VIVO — a tela deste computador está na TV.' },
    error: { label: 'Transmitir', status: '' },
  });
  const INSECURE_NOTE = 'Para transmitir a tela deste computador, abra a página pelo endereço https:// mostrado acima.';

  /**
   * @param {{ onStateChange: (state: string) => void }} options
   */
  function create({ onStateChange }) {
    const el = {
      screens: document.getElementById('sources-screens'),
      windows: document.getElementById('sources-windows'),
      refresh: document.getElementById('sources-refresh'),
      identify: document.getElementById('monitors-identify'),
      audio: document.getElementById('cast-audio'),
      quality: [...document.querySelectorAll('.segmented [data-quality]')],
      button: document.getElementById('cast-button'),
      buttonText: document.getElementById('cast-button-text'),
      status: document.getElementById('cast-status'),
      // Som e qualidade (barra de baixo): só para transmissão pela rede; o espelho local não usa.
      networkOptions: [document.querySelector('#tab-cast .cast-bar .switch'), document.querySelector('#tab-cast .cast-bar .segmented')],
      browser: document.getElementById('cast-browser'),
      secure: document.getElementById('cast-secure'),
      secureLink: document.getElementById('cast-secure-link'),
      origin: document.getElementById('cast-origin'),
      origins: [...document.querySelectorAll('#cast-origin [data-origin]')],
    };
    /** Pela página web, para uma TV pela rede: transmite a tela do computador de quem usa. */
    const isRemote = window.tv.isRemote === true;
    const canCastFromBrowser = window.tv.canCastFromBrowser === true;

    let selectedId = null;
    let quality = '720';
    let state = 'idle';
    let tvStats = null;
    /** Destino é um monitor do PC controlador. */
    let mirrorMode = false;
    let mirroring = false;
    /** Pela página web, para um monitor: a tela de quem usa ('browser') ou espelhar uma do PC controlador. */
    let origin = 'browser';
    let statsTimer = null;
    const STATS_INTERVAL_MS = 2000;
    const LIMITATION_LABELS = Object.freeze({ cpu: 'CPU do PC', bandwidth: 'rede', other: 'outro motivo' });
    el.stats = document.getElementById('cast-stats');

    const mbps = (kbps) => `${(kbps / 1000).toFixed(1).replace('.', ',')} Mbps`;

    function statsLine(label, parts) {
      return h('span', {}, h('b', {}, label), ' ', parts.filter(Boolean).join(' · '));
    }

    async function renderStats() {
      const pcStats = await sender.stats().catch(() => null);
      const lines = [];
      if (pcStats) {
        lines.push(statsLine('PC →', [
          `${pcStats.width}×${pcStats.height}`,
          `${pcStats.fps} fps`,
          `${pcStats.codec} (${pcStats.hardware ? 'hardware' : pcStats.encoder})`,
          pcStats.kbps ? mbps(pcStats.kbps) : null,
        ]));
        lines.push(statsLine('Rede', [
          pcStats.estimateKbps ? `banda estimada ${mbps(pcStats.estimateKbps)}` : null,
          pcStats.rttMs != null ? `RTT ${pcStats.rttMs} ms` : null,
          pcStats.lossPct != null ? `perda ${String(pcStats.lossPct).replace('.', ',')}%` : null,
          pcStats.keyframeRequests ? `${pcStats.keyframeRequests} pedidos de quadro-chave` : null,
        ]));
        if (pcStats.limitation !== 'none') {
          lines.push(h('span', { class: 'warn' }, `⚠ qualidade limitada por: ${LIMITATION_LABELS[pcStats.limitation] ?? pcStats.limitation}`));
        }
      }
      if (tvStats) {
        lines.push(statsLine('TV ←', [
          `${tvStats.width}×${tvStats.height}`,
          `${tvStats.fps} fps`,
          tvStats.kbps ? mbps(tvStats.kbps) : null,
          `decodificador ${tvStats.hardware ? 'hardware' : tvStats.decoder}`,
          tvStats.decodeMs != null ? `decodifica em ${tvStats.decodeMs} ms` : null,
          tvStats.bufferMs != null ? `buffer ${tvStats.bufferMs} ms` : null,
          tvStats.framesDropped ? `${tvStats.framesDropped} quadros perdidos` : null,
        ]));
      }
      el.stats.replaceChildren(...lines.flatMap((line, i) => (i ? [h('br'), line] : [line])));
      el.stats.hidden = lines.length === 0;
    }

    function watchStats(active) {
      clearInterval(statsTimer);
      statsTimer = null;
      if (active) {
        statsTimer = setInterval(renderStats, STATS_INTERVAL_MS);
      } else {
        tvStats = null;
        el.stats.hidden = true;
      }
    }

    const browserMode = () => isRemote && (!mirrorMode || origin === 'browser');
    /** Espelho local: uma tela/janela do próprio PC controlador vai direto para o monitor. */
    const mirrorActive = () => mirrorMode && !browserMode();

    function setUi(next, detail) {
      state = next;
      const table = mirrorActive() ? MIRROR_UI : (browserMode() ? BROWSER_CAST_UI : CAST_UI);
      const ui = table[next];
      el.button.dataset.state = next;
      el.button.disabled = next === 'connecting';
      el.buttonText.textContent = ui.label;
      el.status.textContent = detail ? `Erro: ${detail}` : ui.status;
      el.status.dataset.kind = next === 'error' ? 'error' : 'info';
      if (next === 'error') {
        toast(detail, 'error');
      }
      watchStats(next === 'live' && !mirroring);
      applyRemoteLimit();
      onStateChange(next);
    }

    /** Pela página web, a TV recebe a tela do computador de quem usa — só em https://. */
    function applyRemoteLimit() {
      const browser = browserMode();
      document.body.dataset.browserCast = String(browser);
      el.browser.hidden = !browser;
      el.origin.hidden = !(isRemote && mirrorMode);
      el.networkOptions.forEach((node) => { if (node) node.hidden = mirrorActive(); });
      el.secure.hidden = !browser || canCastFromBrowser;
      if (browser && !canCastFromBrowser) {
        const url = `https://${window.location.host}/`;
        el.secureLink.href = url;
        el.secureLink.textContent = url;
      }
      if (!browser || state === 'live' || state === 'connecting') {
        return;
      }
      el.button.disabled = !canCastFromBrowser;
      if (state === 'idle') {
        el.status.textContent = canCastFromBrowser ? BROWSER_CAST_UI.idle.status : INSECURE_NOTE;
        el.status.dataset.kind = 'info';
      }
    }

    const sender = window.ScreenSender.createSender({ onState: setUi });

    async function startMirror() {
      setUi('connecting');
      try {
        await window.tv.mirrorStart(selectedId);
        mirroring = true;
        setUi('live');
      } catch (err) {
        setUi('error', err.message);
      }
    }

    async function stopMirror() {
      mirroring = false;
      try {
        await window.tv.castStop();
      } catch (err) {
        toast(err.message, 'error');
      }
      setUi('idle');
    }

    function select(id) {
      selectedId = id;
      document.querySelectorAll('.source').forEach((node) => {
        node.setAttribute('aria-checked', String(node.dataset.id === id));
      });
    }

    function monitorTitle(monitor, fallback) {
      if (!monitor) {
        return fallback;
      }
      return monitor.name ? `Monitor ${monitor.number} · ${monitor.name}` : `Monitor ${monitor.number}`;
    }

    function monitorTags(monitor) {
      if (!monitor) {
        return null;
      }
      const tags = [
        monitor.connection ? h('span', { class: `conn-tag ${connectionClass(monitor.connection)}` }, monitor.connection) : null,
        monitor.resolution ? h('span', { class: 'info-tag' }, [monitor.resolution, monitor.hz ? `${monitor.hz} Hz` : null].filter(Boolean).join(' · ')) : null,
        monitor.place ? h('span', { class: 'info-tag' }, monitor.place) : null,
        monitor.primary ? h('span', { class: 'info-tag primary' }, 'principal') : null,
      ].filter(Boolean);
      return tags.length ? h('span', { class: 'source-tags' }, tags) : null;
    }

    function sourceCard(source) {
      const title = monitorTitle(source.monitor, source.name);
      return h('button', {
        type: 'button',
        class: 'source',
        role: 'radio',
        'aria-checked': String(source.id === selectedId),
        'data-id': source.id,
        title,
        onclick: () => select(source.id),
      }, h('img', { src: source.thumbnail, alt: '' }), h('span', { class: 'source-name' }, title), monitorTags(source.monitor));
    }

    async function identifyMonitors() {
      el.identify.disabled = true;
      await run(() => window.tv.identifyMonitors());
      setTimeout(() => { el.identify.disabled = false; }, 4000);
    }

    function fillGrid(grid, sources, emptyText) {
      if (sources.length === 0) {
        grid.replaceChildren(h('p', { class: 'sources-empty' }, emptyText));
        return;
      }
      grid.replaceChildren(...sources.map(sourceCard));
    }

    async function refresh() {
      if (browserMode()) {
        return; // a fonte é escolhida no seletor do navegador
      }
      el.screens.replaceChildren(h('p', { class: 'sources-empty' }, 'Procurando telas…'));
      el.windows.replaceChildren(h('p', { class: 'sources-empty' }, 'Procurando janelas…'));
      const sources = await run(() => window.tv.listSources());
      if (!sources) {
        el.screens.replaceChildren(h('p', { class: 'sources-empty' }, 'Não foi possível listar. Clique em “Atualizar lista”.'));
        el.windows.replaceChildren();
        return;
      }
      if (!sources.some((source) => source.id === selectedId)) {
        selectedId = (sources.find((source) => source.isScreen) ?? sources[0])?.id ?? null;
      }
      fillGrid(el.screens, sources.filter((source) => source.isScreen), 'Nenhuma tela encontrada.');
      fillGrid(el.windows, sources.filter((source) => !source.isScreen), 'Nenhuma janela aberta.');
    }

    async function stop() {
      if (mirroring) {
        await stopMirror();
      } else {
        await sender.stop();
      }
    }

    async function toggle() {
      if (state === 'live') {
        await stop();
        return;
      }
      if (browserMode()) {
        // O navegador mostra o seletor de tela/janela/aba dele.
        await sender.start({ sourceId: null, audio: el.audio.checked, quality });
        return;
      }
      if (!selectedId) {
        toast('Escolha uma tela ou janela primeiro.', 'error');
        return;
      }
      if (mirrorActive()) {
        await startMirror();
      } else {
        await sender.start({ sourceId: selectedId, audio: el.audio.checked, quality });
      }
    }

    /** Destino escolhido no topo: Fire TV (transmite pela rede) ou monitor do PC (espelha). */
    function setTarget(tv) {
      const nextMode = tv?.kind === 'monitor';
      if (nextMode === mirrorMode) {
        applyRemoteLimit();
        return;
      }
      mirrorMode = nextMode;
      if (state !== 'live' && state !== 'connecting') {
        setUi('idle');
      } else {
        applyRemoteLimit();
      }
      if (mirrorActive() && isRemote) {
        refresh(); // na página web a lista do PC controlador só é carregada para espelhar
      }
    }

    function setOrigin(next) {
      if (state === 'live' || state === 'connecting') {
        toast('Pare a transmissão antes de trocar.', 'error');
        return;
      }
      origin = next;
      el.origins.forEach((button) => button.setAttribute('aria-checked', String(button.dataset.origin === next)));
      setUi('idle');
      if (mirrorActive()) {
        refresh();
      }
    }

    el.quality.forEach((button) => button.addEventListener('click', () => {
      quality = button.dataset.quality;
      el.quality.forEach((other) => other.setAttribute('aria-checked', String(other === button)));
    }));
    el.button.addEventListener('click', toggle);
    el.origins.forEach((button) => button.addEventListener('click', () => setOrigin(button.dataset.origin)));
    el.refresh.addEventListener('click', refresh);
    el.identify.addEventListener('click', identifyMonitors);

    return Object.freeze({
      refresh,
      stop,
      setTarget,
      isActive: () => mirroring || sender.isActive(),
      /** Estatísticas que a TV reporta em /api/status (castStats). */
      setTvStats: (stats) => { tvStats = stats ?? null; },
    });
  }

  window.CastPanel = Object.freeze({ create });
})();
