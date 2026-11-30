'use strict';

/** Editor das telas em rodízio: layout de cada tela, URL e zoom de cada painel. */
(function exposeScreensEditor() {
  const { h, letter, paneLabel, diagram, LAYOUT_LABELS } = window.TvUi;

  const ZOOM = Object.freeze({ min: 50, max: 200, step: 5, auto: 100 });

  const normalizePane = (pane) => ({ url: pane?.url ?? '', zoom: pane?.zoom ? pane.zoom : ZOOM.auto });
  const resizePanes = (panes, count) => Array.from({ length: count }, (_, i) => normalizePane(panes[i]));

  /**
   * @param {{ list: HTMLElement, addButton: HTMLButtonElement, layouts: Record<string, number>,
   *           maxScreens: number, onChange: () => void, onShowScreen: (index: number) => void,
   *           onControlScreen: (index: number) => void }} options
   */
  function create({ list, addButton, layouts, maxScreens, onChange, onShowScreen, onControlScreen }) {
    let screens = [];
    let liveIndex = -1;

    function changed({ rerender }) {
      if (rerender) {
        render();
      }
      onChange();
    }

    function updateScreen(index, transform, options = { rerender: false }) {
      screens = screens.map((screen, i) => (i === index ? transform(screen) : screen));
      changed(options);
    }

    function updatePane(index, paneIndex, patch) {
      updateScreen(index, (screen) => ({
        ...screen,
        panes: screen.panes.map((pane, j) => (j === paneIndex ? { ...pane, ...patch } : pane)),
      }));
    }

    function setLayout(index, layout) {
      updateScreen(index, (screen) => ({ layout, panes: resizePanes(screen.panes, layouts[layout]) }), { rerender: true });
    }

    function move(index, delta) {
      const target = index + delta;
      const next = [...screens];
      [next[index], next[target]] = [next[target], next[index]];
      screens = next;
      changed({ rerender: true });
    }

    function remove(index) {
      screens = screens.filter((_, i) => i !== index);
      changed({ rerender: true });
    }

    function add() {
      if (screens.length >= maxScreens) {
        return;
      }
      screens = [...screens, { layout: 'full', panes: [normalizePane()] }];
      changed({ rerender: true });
      list.lastElementChild?.querySelector('input[type="url"]')?.focus();
    }

    function renderPaneField(index, pane, paneIndex, preview) {
      const output = h('output', {}, `${pane.zoom}%`);
      const refreshPreview = (url) => {
        preview.children[paneIndex]?.replaceChildren(paneLabel(paneIndex, url));
      };
      return h('div', { class: 'pane-field' },
        h('span', { class: 'pane-letter', 'aria-hidden': 'true' }, letter(paneIndex)),
        h('input', {
          class: 'input',
          type: 'url',
          placeholder: 'https://…',
          value: pane.url,
          spellcheck: 'false',
          'aria-label': `Tela ${index + 1}, painel ${letter(paneIndex)}: endereço`,
          oninput: (event) => {
            updatePane(index, paneIndex, { url: event.target.value });
            refreshPreview(event.target.value.trim());
          },
        }),
        h('label', { class: 'zoom', title: 'Zoom da página — 100% = como num monitor Full HD' },
          h('span', { class: 'zoom-icon', 'aria-hidden': 'true' }, 'A±'),
          h('input', {
            type: 'range',
            min: ZOOM.min,
            max: ZOOM.max,
            step: ZOOM.step,
            value: pane.zoom,
            'aria-label': `Tela ${index + 1}, painel ${letter(paneIndex)}: zoom`,
            oninput: (event) => {
              const zoom = Number(event.target.value);
              output.textContent = `${zoom}%`;
              updatePane(index, paneIndex, { zoom });
            },
          }),
          output));
    }

    function renderCard(screen, index) {
      const preview = diagram(screen.layout, screen.panes.map((pane, j) => paneLabel(j, pane.url.trim())));
      const picker = h('div', { class: 'layout-picker', role: 'radiogroup', 'aria-label': 'Layout da tela' },
        Object.keys(layouts).map((name) => h('button', {
          type: 'button',
          class: 'layout-option',
          role: 'radio',
          'aria-checked': String(name === screen.layout),
          title: LAYOUT_LABELS[name] ?? name,
          'aria-label': LAYOUT_LABELS[name] ?? name,
          onclick: () => setLayout(index, name),
        }, diagram(name, Array.from({ length: layouts[name] }, () => null), 'mini'))));

      return h('article', { class: 'screen-card', 'data-live': String(index === liveIndex) },
        h('header', { class: 'screen-card-head' },
          h('div', { class: 'screen-title' },
            h('span', { class: 'screen-num' }, String(index + 1).padStart(2, '0')),
            h('span', { class: 'screen-layout-name' }, LAYOUT_LABELS[screen.layout] ?? screen.layout),
            h('span', { class: 'live-tag' }, 'NA TV')),
          picker,
          h('div', { class: 'screen-tools' },
            h('button', { type: 'button', class: 'btn ghost sm', onclick: () => onShowScreen(index) }, 'Mostrar agora'),
            h('button', {
              type: 'button',
              class: 'btn ghost sm',
              title: 'Mostrar esta tela e controlar as páginas pelo PC (para fazer login, por exemplo)',
              onclick: () => onControlScreen(index),
            }, 'Controlar'),
            h('button', { type: 'button', class: 'icon-btn', title: 'Subir', 'aria-label': 'Subir tela', disabled: index === 0, onclick: () => move(index, -1) }, '↑'),
            h('button', { type: 'button', class: 'icon-btn', title: 'Descer', 'aria-label': 'Descer tela', disabled: index === screens.length - 1, onclick: () => move(index, 1) }, '↓'),
            h('button', { type: 'button', class: 'icon-btn danger', title: 'Remover tela', 'aria-label': 'Remover tela', onclick: () => remove(index) }, '✕'))),
        h('div', { class: 'screen-card-body' },
          preview,
          h('div', { class: 'pane-fields' }, screen.panes.map((pane, j) => renderPaneField(index, pane, j, preview)))));
    }

    function render() {
      if (screens.length === 0) {
        list.replaceChildren(h('p', { class: 'screens-empty' }, 'Nenhuma tela ainda. Crie a primeira com “Nova tela”.'));
      } else {
        list.replaceChildren(...screens.map(renderCard));
      }
      addButton.disabled = screens.length >= maxScreens;
    }

    function load(panels) {
      screens = panels.screens.map((screen) => ({ layout: screen.layout, panes: screen.panes.map(normalizePane) }));
      render();
    }

    /** Formato aceito por validatePanels (zoom 100% vai como 0 = automático). */
    function collect() {
      return screens.map((screen) => ({
        layout: screen.layout,
        panes: screen.panes.map((pane) => ({ url: pane.url.trim(), zoom: pane.zoom === ZOOM.auto ? 0 : pane.zoom })),
      }));
    }

    function setLive(index) {
      if (index === liveIndex) {
        return;
      }
      liveIndex = index;
      [...list.querySelectorAll('.screen-card')].forEach((card, i) => {
        card.dataset.live = String(i === index);
      });
    }

    addButton.addEventListener('click', add);
    return Object.freeze({ load, collect, setLive, count: () => screens.length, urlsOf: (index) => screens[index]?.panes.map((pane) => pane.url.trim()) ?? [] });
  }

  window.ScreensEditor = Object.freeze({ create });
})();
