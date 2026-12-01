'use strict';

/**
 * TVs e monitores cadastrados: faixa de seleção no topo, cartões da aba TVs e o
 * formulário (Fire TV pela rede ou monitor do PC por HDMI, VGA, DVI...).
 */
(function exposeTvManager() {
  const { h, run, connectionClass } = window.TvUi;

  const STATE_LABELS = Object.freeze({
    online: 'conectada',
    live: 'transmitindo',
    offline: 'offline',
    disabled: 'desligado',
    unknown: 'verificando…',
  });
  const KIND_TV = 'tv';
  const KIND_MONITOR = 'monitor';
  const KIND_WEB = 'web';
  const DEFAULT_PORT = 8765;

  const isMonitor = (tv) => tv.kind === KIND_MONITOR;
  const isWeb = (tv) => tv.kind === KIND_WEB;

  /**
   * @param {{ onSelect: (id: string) => void, onChanged: (state: object) => void }} options
   */
  function create({ onSelect, onChanged }) {
    const $ = (id) => document.getElementById(id);
    const el = {
      switcher: $('tv-switcher'),
      list: $('tv-list'),
      form: $('settings-form'),
      formTitle: $('tv-form-title'),
      submit: $('tv-form-submit'),
      cancel: $('tv-form-cancel'),
      kinds: [...document.querySelectorAll('#tv-kind [data-kind]')],
      tvFields: $('tv-fields'),
      monitorFields: $('monitor-fields'),
      webFields: $('web-fields'),
      webCode: $('web-code'),
      webCodeLabel: $('web-code-label'),
      webLead: $('web-pair-lead'),
      webUrls: $('web-pair-urls'),
      webWarn: $('web-pair-warn'),
      picker: $('monitor-picker'),
      pickRefresh: $('monitor-pick-refresh'),
      pickIdentify: $('monitor-pick-identify'),
      id: $('tv-id'),
      name: $('tv-name'),
      host: $('tv-host'),
      port: $('tv-port'),
      token: $('tv-token'),
    };

    let tvs = [];
    let activeId = null;
    let statuses = {};
    let kind = KIND_TV;
    let monitors = [];
    let pickedMonitor = null;

    function stateOf(tv) {
      if (isMonitor(tv) && !tv.enabled) {
        return 'disabled';
      }
      const entry = statuses[tv.id];
      if (!entry) {
        return 'unknown';
      }
      if (!entry.ok) {
        return 'offline';
      }
      return entry.status.casting ? 'live' : 'online';
    }

    function connTag(label, extraClass = 'kind-tag') {
      return label ? h('span', { class: `${extraClass} conn-tag ${connectionClass(label)}` }, label) : null;
    }

    function chipTitle(tv) {
      const where = isMonitor(tv) ? (tv.monitorLabel || 'monitor do PC') : (isWeb(tv) ? 'navegador' : tv.host);
      return `${tv.name} · ${where} · ${STATE_LABELS[stateOf(tv)]}`;
    }

    function renderSwitcher() {
      el.switcher.replaceChildren(...tvs.map((tv) => h('button', {
        type: 'button',
        class: 'tv-chip',
        role: 'radio',
        'aria-checked': String(tv.id === activeId),
        'data-state': stateOf(tv),
        title: chipTitle(tv),
        onclick: () => onSelect(tv.id),
      }, h('span', { class: 'dot', 'aria-hidden': 'true' }), tv.name, isMonitor(tv) ? connTag(tv.connection || 'PC') : null)));
    }

    function screensSummary(tv) {
      const count = tv.panels?.screens?.length ?? 0;
      return count === 1 ? '1 tela' : `${count} telas`;
    }

    function cardMeta(tv) {
      if (isMonitor(tv)) {
        const offline = stateOf(tv) === 'offline' ? ' · desconectado' : '';
        return [`${tv.monitorLabel || 'Monitor do PC'}${offline}`, h('br'), screensSummary(tv)];
      }
      if (isWeb(tv)) {
        return stateOf(tv) === 'offline'
          ? ['Pareada por código', h('br'), 'Navegador fechado ou TV desligada']
          : ['Pareada por código', h('br'), 'Descanso + transmissão'];
      }
      return [`${tv.host}:${tv.port} · código ${tv.token}`, h('br'), screensSummary(tv)];
    }

    function cardActions(tv, active) {
      const buttons = [
        active
          ? h('span', { class: 'badge', 'data-kind': 'ok' }, 'SELECIONADA')
          : h('button', { type: 'button', class: 'btn primary sm', onclick: () => onSelect(tv.id) }, 'Controlar'),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: () => startEdit(tv) }, 'Editar'),
      ];
      if (isMonitor(tv)) {
        buttons.push(h('button', {
          type: 'button',
          class: 'btn ghost sm',
          title: tv.enabled ? 'Fecha o painel e libera o monitor (o cadastro continua)' : 'Abre o painel em tela cheia no monitor',
          onclick: () => toggleMonitor(tv),
        }, tv.enabled ? 'Desligar painel' : 'Ligar painel'));
      }
      buttons.push(h('button', { type: 'button', class: 'btn ghost sm', onclick: () => removeTv(tv) }, 'Remover'));
      return buttons;
    }

    function kindTags(tv) {
      if (isMonitor(tv)) {
        return [h('span', { class: 'info-tag' }, 'Monitor do PC'), connTag(tv.connection, 'conn-tag')];
      }
      return h('span', { class: 'info-tag' }, isWeb(tv) ? 'Navegador · sem app' : 'Fire TV · rede');
    }

    function renderList() {
      if (tvs.length === 0) {
        el.list.replaceChildren(h('p', { class: 'tv-empty' }, 'Nada cadastrado ainda. Use o formulário abaixo para uma Fire TV ou um monitor do PC.'));
        return;
      }
      el.list.replaceChildren(...tvs.map((tv) => {
        const state = stateOf(tv);
        const active = tv.id === activeId;
        return h('article', { class: 'tv-card', 'data-active': String(active) },
          h('div', { class: 'tv-card-head' },
            h('span', { class: 'tv-chip', 'data-state': state, 'aria-hidden': 'true' }, h('span', { class: 'dot' }), STATE_LABELS[state]),
            h('strong', { title: tv.name }, tv.name)),
          h('div', { class: 'tv-card-tags' },
            kindTags(tv)),
          h('p', { class: 'tv-card-meta' }, ...cardMeta(tv)),
          h('div', { class: 'tv-card-actions' }, ...cardActions(tv, active)));
      }));
    }

    function render() {
      renderSwitcher();
      renderList();
    }

    // ---- Formulário ------------------------------------------------------------------

    function setKind(next) {
      kind = next;
      el.kinds.forEach((button) => button.setAttribute('aria-checked', String(button.dataset.kind === next)));
      const monitor = next === KIND_MONITOR;
      const web = next === KIND_WEB;
      // fieldset desabilitado: os campos escondidos não travam o envio com "required".
      el.tvFields.hidden = monitor || web;
      el.tvFields.disabled = monitor || web;
      el.monitorFields.hidden = !monitor;
      el.monitorFields.disabled = !monitor;
      el.webFields.hidden = !web;
      el.webFields.disabled = !web;
      el.name.placeholder = monitor ? 'Painel da parede, Monitor do NOC…' : 'Recepção, Sala técnica…';
      if (monitor) {
        loadMonitors();
      }
      if (web) {
        loadWebUrls();
      }
    }

    function monitorTitle(monitor) {
      return monitor.name ? `Monitor ${monitor.number} · ${monitor.name}` : `Monitor ${monitor.number}`;
    }

    function monitorNote(monitor, editingId) {
      if (monitor.usedBy && monitor.usedBy.id !== editingId) {
        return h('span', { class: 'note' }, `Já cadastrado como “${monitor.usedBy.name}”`);
      }
      if (monitor.hasThisApp) {
        return h('span', { class: 'note warn' }, 'Este app está aberto nele: o painel vai cobrir a tela inteira.');
      }
      return null;
    }

    function renderPicker() {
      if (monitors.length === 0) {
        el.picker.replaceChildren(h('p', { class: 'sources-empty' }, 'Nenhum monitor encontrado.'));
        return;
      }
      const editingId = el.id.value;
      el.picker.replaceChildren(...monitors.map((monitor) => h('button', {
        type: 'button',
        class: 'monitor-option',
        role: 'radio',
        'aria-checked': String(monitor.displayId === pickedMonitor?.displayId),
        disabled: Boolean(monitor.usedBy && monitor.usedBy.id !== editingId),
        onclick: () => pickMonitor(monitor),
      },
      h('strong', {}, monitorTitle(monitor)),
      h('span', { class: 'source-tags' },
        connTag(monitor.connection, 'conn-tag'),
        monitor.resolution ? h('span', { class: 'info-tag' }, [monitor.resolution, monitor.hz ? `${monitor.hz} Hz` : null].filter(Boolean).join(' · ')) : null,
        monitor.place ? h('span', { class: 'info-tag' }, monitor.place) : null,
        monitor.primary ? h('span', { class: 'info-tag primary' }, 'principal') : null),
      monitorNote(monitor, editingId))));
    }

    function pickMonitor(monitor) {
      pickedMonitor = monitor;
      if (!el.name.value.trim()) {
        el.name.value = `Monitor ${monitor.number}${monitor.connection ? ` (${monitor.connection})` : ''}`;
      }
      renderPicker();
    }

    async function loadMonitors() {
      el.picker.replaceChildren(h('p', { class: 'sources-empty' }, 'Procurando monitores…'));
      monitors = (await run(() => window.tv.listMonitors())) ?? [];
      if (pickedMonitor) {
        pickedMonitor = monitors.find((m) => m.displayId === pickedMonitor.displayId) ?? pickedMonitor;
      }
      renderPicker();
    }

    /** Endereços que a TV abre no navegador (servidor da TV pelo navegador, aba Sistema). */
    async function loadWebUrls() {
      const info = await window.tv.getSystem().catch(() => null);
      const webTv = info?.webTv;
      const urls = webTv?.urls ?? [];
      el.webUrls.replaceChildren(...urls.map((url) => h('li', { class: 'url-item' },
        h('code', {}, url),
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          onclick: () => run(() => window.tv.writeClipboard(url), 'Endereço copiado.'),
        }, 'Copiar'))));
      el.webUrls.hidden = urls.length === 0;
      el.webLead.hidden = urls.length === 0;
      let warning = null;
      if (webTv && !webTv.running) {
        warning = webTv.error ?? 'A TV pelo navegador está desligada. Ligue em Sistema → TV pelo navegador.';
      }
      el.webWarn.textContent = warning ?? '';
      el.webWarn.hidden = !warning;
    }

    function resetForm() {
      el.form.reset();
      el.id.value = '';
      el.port.value = DEFAULT_PORT;
      pickedMonitor = null;
      el.formTitle.textContent = 'Cadastrar TV ou monitor';
      el.submit.textContent = 'Cadastrar';
      el.cancel.hidden = true;
      el.kinds.forEach((button) => { button.disabled = false; });
      el.webCode.required = true;
      el.webCode.placeholder = 'ABC 234';
      el.webCodeLabel.textContent = 'Código que aparece na TV';
      setKind(KIND_TV);
    }

    function startEdit(tv) {
      el.id.value = tv.id;
      el.name.value = tv.name;
      if (isMonitor(tv)) {
        pickedMonitor = { displayId: tv.displayId, number: tv.displayNumber };
      } else if (isWeb(tv)) {
        // Na edição o código é opcional: só para parear de novo (navegador da TV limpo ou trocado).
        el.webCode.value = '';
        el.webCode.required = false;
        el.webCode.placeholder = 'só para parear de novo';
        el.webCodeLabel.textContent = 'Código novo (opcional)';
      } else {
        el.host.value = tv.host;
        el.port.value = tv.port;
        el.token.value = tv.token;
      }
      setKind(tv.kind ?? KIND_TV);
      // O tipo não muda na edição: para trocar, cadastre outro.
      el.kinds.forEach((button) => { button.disabled = button.dataset.kind !== tv.kind; });
      el.formTitle.textContent = `Editar “${tv.name}”`;
      el.submit.textContent = 'Salvar alterações';
      el.cancel.hidden = false;
      el.form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.name.focus();
    }

    function formPayload() {
      const base = { id: el.id.value || undefined, name: el.name.value, kind };
      if (kind === KIND_TV) {
        return { ...base, host: el.host.value, port: el.port.value, token: el.token.value };
      }
      if (kind === KIND_WEB) {
        return { ...base, code: el.webCode.value };
      }
      const monitor = pickedMonitor ?? {};
      return {
        ...base,
        displayId: monitor.displayId,
        displayNumber: monitor.number,
        monitorLabel: monitor.name ? monitorTitle(monitor) : (monitor.number ? `Monitor ${monitor.number}` : ''),
        connection: monitor.connection ?? '',
      };
    }

    async function removeTv(tv) {
      // Confirmação nativa: remover apaga também as telas guardadas desta TV no PC.
      if (!window.confirm(`Remover “${tv.name}” do app? As telas dela guardadas no PC também serão apagadas.`)) {
        return;
      }
      const state = await run(() => window.tv.removeTv(tv.id), `“${tv.name}” removida.`);
      if (state) {
        onChanged(state);
      }
    }

    async function toggleMonitor(tv) {
      const enable = !tv.enabled;
      const state = await run(() => window.tv.setMonitorEnabled(tv.id, enable),
        enable ? `Painel “${tv.name}” ligado no monitor.` : `Painel “${tv.name}” desligado: monitor liberado.`);
      if (state) {
        onChanged(state);
      }
    }

    el.form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (kind === KIND_MONITOR && !pickedMonitor) {
        window.TvUi.toast('Escolha o monitor na lista.', 'error');
        return;
      }
      const editing = Boolean(el.id.value);
      const state = await run(() => window.tv.saveTv(formPayload()),
        editing ? 'Alterações salvas.' : ({
          [KIND_MONITOR]: 'Monitor cadastrado: monte as telas dele na aba Telas.',
          [KIND_WEB]: 'TV pareada: ela já mostra a tela de descanso. Transmita pela aba Transmitir.',
        }[kind] ?? 'TV cadastrada e selecionada.'));
      if (state) {
        resetForm();
        onChanged(state);
      }
    });
    el.kinds.forEach((button) => button.addEventListener('click', () => setKind(button.dataset.kind)));
    el.pickRefresh.addEventListener('click', loadMonitors);
    el.pickIdentify.addEventListener('click', () => run(() => window.tv.identifyMonitors()));
    el.cancel.addEventListener('click', resetForm);
    resetForm();

    return Object.freeze({
      setData({ tvs: nextTvs, activeTvId }) {
        tvs = nextTvs;
        activeId = activeTvId;
        render();
      },
      setStatuses(map) {
        statuses = map ?? {};
        render();
      },
      startAdd() {
        resetForm();
        el.name.focus();
      },
    });
  }

  window.TvManager = Object.freeze({ create });
})();
