'use strict';

/**
 * Controle remoto de um painel da TV: imagem ao vivo + clique = toque,
 * teclado = digitação, roda do mouse = rolagem. Pausa o rodízio ao abrir.
 */
(function exposeRemoteControl() {
  const { h, toast, hostLabel, letter } = window.TvUi;

  const FRAME_INTERVAL_MS = 700;
  const QUICK_REFRESH_MS = 300;
  const TYPE_FLUSH_MS = 150;
  const WHEEL_FLUSH_MS = 120;
  const WHEEL_UNIT = 100;
  const MAX_NOTCHES = 20;
  const MAX_TEXT_CHUNK = 500;
  const KEY_MAP = Object.freeze({
    Enter: 'enter', Tab: 'tab', Backspace: 'backspace', Delete: 'delete', Escape: 'escape',
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  });

  function create() {
    const $ = (id) => document.getElementById(id);
    const el = {
      dialog: $('remote'),
      title: $('remote-title'),
      panes: $('remote-panes'),
      close: $('remote-close'),
      frame: $('remote-frame'),
      img: $('remote-img'),
      ripple: $('remote-ripple'),
      loading: $('remote-loading'),
      textForm: $('remote-text-form'),
      text: $('remote-text'),
      secret: $('remote-secret'),
      resume: $('remote-resume'),
    };

    let open = false;
    let pane = 0;
    let urls = [];
    let frameTimer = null;
    let inFlight = false;
    let typed = '';
    let typeTimer = null;
    let wheelNotches = 0;
    let wheelPoint = { x: 0.5, y: 0.5 };
    let wheelTimer = null;

    // ---- Imagem ao vivo ------------------------------------------------------------

    async function refreshFrame() {
      if (!open || inFlight) {
        return;
      }
      inFlight = true;
      try {
        const frame = await window.tv.paneFrame(pane);
        if (open) {
          el.img.src = `data:${frame.mime};base64,${frame.data}`;
          el.loading.hidden = true;
        }
      } catch (err) {
        el.loading.hidden = false;
        el.loading.textContent = err.message;
      } finally {
        inFlight = false;
      }
    }

    function loop() {
      clearTimeout(frameTimer);
      if (!open) {
        return;
      }
      refreshFrame().finally(() => {
        frameTimer = setTimeout(loop, FRAME_INTERVAL_MS);
      });
    }

    function refreshSoon() {
      setTimeout(refreshFrame, QUICK_REFRESH_MS);
    }

    // ---- Envio de comandos -----------------------------------------------------------

    async function send(input) {
      try {
        await window.tv.paneInput({ pane, ...input });
        refreshSoon();
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    function flushTyped() {
      clearTimeout(typeTimer);
      if (!typed) {
        return Promise.resolve();
      }
      const text = typed;
      typed = '';
      return send({ action: 'text', text });
    }

    function pointFromEvent(event) {
      const rect = el.img.getBoundingClientRect();
      const frameRect = el.frame.getBoundingClientRect();
      const clamp = (v) => Math.min(1, Math.max(0, v));
      return {
        x: clamp((event.clientX - rect.left) / rect.width),
        y: clamp((event.clientY - rect.top) / rect.height),
        px: event.clientX - frameRect.left,
        py: event.clientY - frameRect.top,
      };
    }

    function showRipple(px, py) {
      el.ripple.hidden = false;
      el.ripple.style.left = `${px}px`;
      el.ripple.style.top = `${py}px`;
      el.ripple.classList.remove('go');
      void el.ripple.offsetWidth; // reinicia a animação
      el.ripple.classList.add('go');
    }

    async function onImageClick(event) {
      if (!el.img.src) {
        return;
      }
      const point = pointFromEvent(event);
      showRipple(point.px, point.py);
      el.frame.focus();
      await flushTyped();
      send({ action: 'tap', x: point.x, y: point.y });
    }

    function onWheel(event) {
      event.preventDefault();
      const point = pointFromEvent(event);
      wheelPoint = { x: point.x, y: point.y };
      wheelNotches += event.deltaY / WHEEL_UNIT;
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        const notches = Math.max(-MAX_NOTCHES, Math.min(MAX_NOTCHES, Math.round(wheelNotches * 10) / 10));
        wheelNotches = 0;
        if (notches !== 0) {
          send({ action: 'scroll', x: wheelPoint.x, y: wheelPoint.y, notches });
        }
      }, WHEEL_FLUSH_MS);
    }

    /** Cola texto do PC: quebras de linha viram Enter, tabulação vira Tab. */
    async function pasteText(raw) {
      const text = raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
      if (!text) {
        toast('A área de transferência está vazia.', 'error');
        return;
      }
      await flushTyped();
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const cells = lines[i].split('\t');
        for (let j = 0; j < cells.length; j++) {
          const clean = cells[j].replace(/[\u0000-\u001f\u007f]/g, '');
          for (let start = 0; start < clean.length; start += MAX_TEXT_CHUNK) {
            await send({ action: 'text', text: clean.slice(start, start + MAX_TEXT_CHUNK) });
          }
          if (j < cells.length - 1) {
            await send({ action: 'key', key: 'tab' });
          }
        }
        if (i < lines.length - 1) {
          await send({ action: 'key', key: 'enter' });
        }
      }
    }

    async function pasteFromPc() {
      try {
        await pasteText(await window.tv.readClipboard());
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    /** Copia a seleção da TV para a área de transferência do PC (nunca de campo de senha). */
    async function copyFromTv({ cut = false } = {}) {
      try {
        await flushTyped();
        const { text } = await window.tv.paneCopy(pane);
        if (!text) {
          toast('Nada selecionado na TV (use Ctrl+A antes). Campos de senha não são copiados.', 'error');
          return;
        }
        await window.tv.writeClipboard(text);
        toast(`Copiado da TV: ${text.length > 40 ? `${text.slice(0, 40)}…` : text}`);
        if (cut) {
          await send({ action: 'key', key: 'backspace' });
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    function onShortcut(event) {
      const key = event.key.toLowerCase();
      const actions = {
        v: pasteFromPc,
        c: () => copyFromTv(),
        x: () => copyFromTv({ cut: true }),
        a: () => flushTyped().then(() => send({ action: 'key', key: 'selectall' })),
      };
      if (!actions[key] || event.altKey) {
        return false;
      }
      if (key === 'v' && window.tv.canReadClipboard === false) {
        return false; // pela página web o texto chega no evento "paste" (listener no frame)
      }
      event.preventDefault();
      actions[key]();
      return true;
    }

    function onFrameKey(event) {
      if (event.ctrlKey || event.metaKey) {
        onShortcut(event);
        return;
      }
      if (event.altKey) {
        return;
      }
      const special = KEY_MAP[event.key];
      if (special) {
        event.preventDefault();
        flushTyped().then(() => send({ action: 'key', key: special }));
        return;
      }
      if (event.key.length === 1) {
        event.preventDefault();
        typed += event.key;
        clearTimeout(typeTimer);
        typeTimer = setTimeout(flushTyped, TYPE_FLUSH_MS);
      }
    }

    // ---- Abrir / fechar -------------------------------------------------------------

    function renderPaneTabs() {
      el.panes.replaceChildren(...urls.map((url, index) => h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(index === pane),
        title: url,
        onclick: () => selectPane(index),
      }, `Painel ${letter(index)}`, h('small', {}, hostLabel(url)))));
      el.panes.hidden = urls.length < 2;
    }

    function selectPane(index) {
      pane = index;
      renderPaneTabs();
      el.title.textContent = `Painel ${letter(index)} · ${hostLabel(urls[index])}`;
      el.img.removeAttribute('src');
      el.loading.hidden = false;
      el.loading.textContent = 'Carregando imagem da TV…';
      refreshFrame();
      el.frame.focus();
    }

    /** @param {{ urls: string[], paneIndex?: number }} target */
    async function openFor({ urls: paneUrls, paneIndex = 0 }) {
      if (!paneUrls?.length) {
        toast('Não há páginas na tela da TV para controlar.', 'error');
        return;
      }
      urls = paneUrls;
      open = true;
      el.dialog.showModal();
      selectPane(Math.min(paneIndex, urls.length - 1));
      window.tv.pause(true).catch(() => { /* a TV também pausa ao receber o primeiro comando */ });
      loop();
    }

    el.img.addEventListener('click', onImageClick);
    el.frame.addEventListener('wheel', onWheel, { passive: false });
    el.frame.addEventListener('keydown', onFrameKey);
    // No documento: o navegador nem sempre entrega o "paste" a um elemento que não é campo.
    document.addEventListener('paste', (event) => {
      if (!open || document.activeElement !== el.frame) {
        return;
      }
      event.preventDefault();
      pasteText(event.clipboardData?.getData('text/plain') ?? '').catch((err) => toast(err.message, 'error'));
    });
    el.textForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!el.text.value) {
        return;
      }
      await send({ action: 'text', text: el.text.value });
      el.text.value = '';
    });
    el.secret.addEventListener('change', () => {
      el.text.type = el.secret.checked ? 'password' : 'text';
    });
    el.dialog.querySelectorAll('[data-key]').forEach((button) => {
      button.addEventListener('click', () => flushTyped().then(() => send({ action: 'key', key: button.dataset.key })));
    });
    el.dialog.querySelectorAll('[data-scroll]').forEach((button) => {
      button.addEventListener('click', () => send({ action: 'scroll', x: 0.5, y: 0.5, notches: Number(button.dataset.scroll) }));
    });
    el.dialog.querySelectorAll('[data-action]').forEach((button) => {
      button.addEventListener('click', () => send({ action: button.dataset.action }));
    });
    el.dialog.querySelector('[data-clip="paste"]').addEventListener('click', pasteFromPc);
    el.dialog.querySelector('[data-clip="copy"]').addEventListener('click', () => copyFromTv());
    // Ctrl+V dentro do campo "Ou envie um texto" continua colando ali (comportamento normal).
    // Depois de usar um botão, o teclado volta a ir para a TV.
    el.dialog.querySelectorAll('.key').forEach((button) => {
      button.addEventListener('click', () => el.frame.focus());
    });
    el.resume.addEventListener('click', async () => {
      try {
        await window.tv.pause(false);
        toast('Rodízio retomado.');
        el.dialog.close();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    el.close.addEventListener('click', () => el.dialog.close());
    el.dialog.addEventListener('close', () => {
      open = false;
      clearTimeout(frameTimer);
      typed = '';
      el.text.value = '';
    });

    return Object.freeze({ openFor, isOpen: () => open });
  }

  window.RemoteControl = Object.freeze({ create });
})();
