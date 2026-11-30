'use strict';

/** Utilitários de interface compartilhados pelos scripts do renderer. */
(function exposeUi() {
  const TOAST_MS = 4500;
  let toastTimer = null;

  /** Cria um elemento: h('button', { class: 'btn', onclick }, 'Texto'). Nunca usa innerHTML. */
  function h(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) {
        continue;
      }
      if (key === 'class') {
        node.className = value;
      } else if (key === 'value') {
        node.value = value;
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2), value);
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  }

  function toast(message, kind = 'info') {
    const box = document.getElementById('toast');
    box.textContent = message;
    box.dataset.kind = kind;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, TOAST_MS);
  }

  /** Executa uma ação mostrando sucesso/erro sem deixar exceção escapar. */
  async function run(action, successMessage) {
    try {
      const result = await action();
      if (successMessage) {
        toast(successMessage);
      }
      return result;
    } catch (err) {
      toast(err.message, 'error');
      return undefined;
    }
  }

  function hostLabel(url) {
    try {
      const parsed = new URL(url);
      const path = parsed.pathname.length > 1 ? parsed.pathname : '';
      return parsed.hostname.replace(/^www\./, '') + path;
    } catch {
      return url || '';
    }
  }

  const letter = (index) => String.fromCharCode(65 + index);

  function paneLabel(index, url) {
    return h('span', { class: url ? 'pane-label' : 'pane-label empty' },
      h('b', {}, letter(index)),
      h('small', {}, url ? hostLabel(url) : 'sem página'));
  }

  /** Desenho do layout: um span .diagram-pane por painel, com o conteúdo dado. */
  function fillDiagram(node, layout, contents) {
    node.dataset.layout = layout;
    node.replaceChildren(...contents.map((content) => h('span', { class: 'diagram-pane' }, content)));
    return node;
  }

  function diagram(layout, contents, extraClass = '') {
    return fillDiagram(h('div', { class: `diagram ${extraClass}`.trim() }), layout, contents);
  }

  const LAYOUT_LABELS = Object.freeze({
    full: 'Tela cheia',
    'cols-2': 'Lado a lado',
    'rows-2': 'Em cima e embaixo',
    'cols-3': 'Três colunas',
    'main-2': 'Destaque + 2',
    'grid-4': 'Grade 2×2',
  });

  /** Classe de cor da etiqueta pelo tipo de ligação (HDMI, VGA, DVI, DisplayPort...). */
  function connectionClass(label) {
    const key = (label ?? '').toLowerCase();
    if (key.startsWith('hdmi')) return 'hdmi';
    if (key.startsWith('vga')) return 'vga';
    if (key.startsWith('dvi')) return 'dvi';
    if (key.startsWith('displayport')) return 'dp';
    return 'other';
  }

  window.TvUi = Object.freeze({
    h, toast, run, hostLabel, letter, paneLabel, diagram, fillDiagram, connectionClass, LAYOUT_LABELS,
  });
})();
