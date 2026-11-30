'use strict';

/**
 * "Ajuste da tela" no painel Agora na TV: tamanho horizontal/vertical da imagem
 * (compensa TV que corta as bordas ou deixa sobra). Envia ao vivo enquanto arrasta.
 */
(function exposeFitControl() {
  const { toast } = window.TvUi;

  const SEND_DEBOUNCE_MS = 200;
  /** Depois de mexer, ignora o status por um tempo (o valor da TV chega atrasado). */
  const LOCAL_HOLD_MS = 3000;
  const DEFAULT_PERCENT = 100;

  function create() {
    const $ = (id) => document.getElementById(id);
    const el = {
      panel: $('fit-panel'),
      summary: $('fit-summary'),
      h: $('fit-h'),
      v: $('fit-v'),
      hOut: $('fit-h-out'),
      vOut: $('fit-v-out'),
      guide: $('fit-guide'),
      reset: $('fit-reset'),
    };
    let sendTimer = null;
    let touchedAt = 0;

    const values = () => ({ horizontal: Number(el.h.value), vertical: Number(el.v.value) });

    function renderLabels() {
      const { horizontal, vertical } = values();
      el.hOut.textContent = `${horizontal}%`;
      el.vOut.textContent = `${vertical}%`;
      el.summary.textContent = `${horizontal}% × ${vertical}%`;
    }

    async function send(guide = true) {
      clearTimeout(sendTimer);
      try {
        await window.tv.setDisplay({ ...values(), guide });
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    function onInput() {
      touchedAt = Date.now();
      renderLabels();
      clearTimeout(sendTimer);
      sendTimer = setTimeout(send, SEND_DEBOUNCE_MS);
    }

    function setValues(horizontal, vertical) {
      el.h.value = horizontal;
      el.v.value = vertical;
      renderLabels();
    }

    el.h.addEventListener('input', onInput);
    el.v.addEventListener('input', onInput);
    el.guide.addEventListener('click', () => send(true));
    el.reset.addEventListener('click', () => {
      setValues(DEFAULT_PERCENT, DEFAULT_PERCENT);
      onInput();
    });

    return Object.freeze({
      /** Valores atuais da TV (status.display); sem ele, o app da TV é antigo. */
      setFromStatus(display) {
        const supported = Boolean(display);
        [el.h, el.v, el.guide, el.reset].forEach((node) => { node.disabled = !supported; });
        el.panel.dataset.unsupported = String(!supported);
        el.panel.title = supported ? '' : 'Atualize o app da TV para usar o ajuste da tela.';
        if (supported && Date.now() - touchedAt > LOCAL_HOLD_MS) {
          setValues(display.horizontal, display.vertical);
        }
      },
      /** Trocou de TV: descarta o que estava sendo arrastado para a anterior. */
      reset() {
        clearTimeout(sendTimer);
        touchedAt = 0;
      },
    });
  }

  window.FitControl = Object.freeze({ create });
})();
