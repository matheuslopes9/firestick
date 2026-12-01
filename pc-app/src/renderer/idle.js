'use strict';

/**
 * Tela de descanso: a imagem que a TV/monitor mostra quando não tem nenhuma tela.
 * Dois cartões usam o mesmo código: o da TV selecionada (aba Telas: usar a geral,
 * imagem própria ou a tela padrão) e o da imagem geral (aba Sistema).
 * A imagem é reduzida aqui (JPEG até 1920×1080) antes de ir para o PC controlador:
 * fica leve para a Fire TV e funciona igual pela página web.
 */
(function exposeIdlePanel() {
  const { run, toast } = window.TvUi;

  const MAX_WIDTH = 1920;
  const MAX_HEIGHT = 1080;
  const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
  /** Abaixo do teto do PC (3 MB); se passar, tenta qualidades menores. */
  const TARGET_BYTES = 2.5 * 1024 * 1024;
  const QUALITIES = [0.88, 0.8, 0.7, 0.6, 0.5];
  const BACKGROUND = '#000000';

  /** Lê a imagem escolhida e devolve um JPEG (data URL) do tamanho de uma TV Full HD. */
  async function toJpeg(file) {
    if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
      throw new Error('Escolha uma imagem (JPG, PNG, WebP, GIF ou BMP).');
    }
    if (file.size > MAX_SOURCE_BYTES) {
      throw new Error('Imagem grande demais (máx. 40 MB).');
    }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('Não foi possível abrir essa imagem. Tente salvá-la como JPG ou PNG.');
    }
    const scale = Math.min(1, MAX_WIDTH / bitmap.width, MAX_HEIGHT / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    // PNG com transparência: o fundo vira preto (igual ao da TV), não branco.
    context.fillStyle = BACKGROUND;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    let dataUrl = '';
    for (const quality of QUALITIES) {
      dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length * 0.75 <= TARGET_BYTES) {
        return dataUrl;
      }
    }
    throw new Error('Mesmo reduzida, a imagem ficou grande demais. Use uma imagem mais simples.');
  }

  function setChecked(group, attr, value) {
    for (const button of group.querySelectorAll(`[${attr}]`)) {
      button.setAttribute('aria-checked', String(button.getAttribute(attr) === value));
    }
  }

  /** Os avisos das Fire TVs que não receberam (offline, app antigo) aparecem juntos. */
  function showWarnings(result) {
    if (result?.warnings?.length) {
      toast(result.warnings.join(' · '), 'error');
    }
  }

  function setPreview(box, image, fit, emptyText) {
    const img = box.querySelector('img');
    const empty = box.querySelector('.idle-empty');
    img.hidden = !image;
    if (image) {
      img.src = image;
    } else {
      img.removeAttribute('src');
    }
    img.dataset.fit = fit;
    empty.textContent = emptyText;
    empty.hidden = Boolean(image);
  }

  /**
   * @param {{ scope: 'global'|'target', root: HTMLElement, onChanged?: (idle: object) => void }} options
   */
  function create({ scope, root, onChanged }) {
    const q = (selector) => root.querySelector(selector);
    const el = {
      preview: q('.idle-preview'),
      file: q('input[type="file"]'),
      pick: q('[data-idle="pick"]'),
      remove: q('[data-idle="remove"]'),
      fit: q('[data-idle="fit"]'),
      mode: q('[data-idle="mode"]'),
      status: q('[data-idle="status"]'),
      name: q('[data-idle="name"]'),
      body: q('[data-idle="body"]'),
    };
    let data = null;
    let busy = false;

    function render() {
      const target = data?.target;
      if (scope === 'target') {
        root.hidden = false;
        el.body.hidden = !target;
        el.name.textContent = target ? `de “${target.name}”` : '';
        if (!target) {
          el.status.textContent = 'Cadastre uma TV ou monitor na aba TVs para escolher a tela de descanso.';
          return;
        }
        setChecked(el.mode, 'data-mode', target.mode);
        const custom = target.mode === 'custom';
        el.pick.hidden = !custom;
        el.remove.hidden = !custom || !target.image;
        el.fit.hidden = !custom;
        if (target.mode === 'global') {
          setPreview(el.preview, data.global.image, data.global.fit,
            'Ainda não há imagem geral. Escolha uma em Sistema → Tela de descanso geral (enquanto isso, fica a tela padrão).');
        } else if (custom) {
          setPreview(el.preview, target.image, target.fit, 'Escolha uma imagem para esta tela.');
          setChecked(el.fit, 'data-fit', target.fit);
        } else {
          setPreview(el.preview, null, 'cover', {
            monitor: 'Tela padrão: o nome do monitor e “Nenhuma tela configurada”.',
            web: 'Tela padrão do navegador: o nome da TV e “Aguardando transmissão”.',
          }[target.kind] ?? 'Tela padrão da Fire TV: IP, porta e código de pareamento.');
        }
        el.status.textContent = target.kind === 'web'
          ? 'Aparece no navegador da TV sempre que não há transmissão. Vale na hora.'
          : 'Aparece quando esta TV não tem nenhuma tela no rodízio. Vale na hora, sem precisar salvar as telas.';
        return;
      }
      const global = data?.global ?? { image: null, fit: 'cover' };
      setPreview(el.preview, global.image, global.fit, 'Nenhuma imagem geral: as TVs mostram a tela padrão do app.');
      setChecked(el.fit, 'data-fit', global.fit);
      el.remove.hidden = !global.image;
    }

    async function refresh() {
      const result = await run(() => window.tv.getIdle());
      if (result) {
        data = result;
        render();
      }
    }

    async function apply(action, message) {
      if (busy) {
        return;
      }
      busy = true;
      root.dataset.busy = 'true';
      try {
        const result = await run(action, message);
        if (result) {
          data = result;
          render();
          showWarnings(result);
          onChanged?.(result);
        }
      } finally {
        busy = false;
        root.dataset.busy = 'false';
      }
    }

    el.pick.addEventListener('click', () => el.file.click());
    el.file.addEventListener('change', () => {
      const file = el.file.files?.[0];
      el.file.value = '';
      if (!file) {
        return;
      }
      apply(async () => {
        const image = await toJpeg(file);
        return window.tv.setIdleImage({ scope, data: image });
      }, 'Imagem de descanso salva.');
    });
    el.remove.addEventListener('click', () => {
      apply(() => window.tv.setIdleImage({ scope, data: null }), 'Imagem removida.');
    });
    el.fit.addEventListener('click', (event) => {
      const fit = event.target.closest('[data-fit]')?.dataset.fit;
      if (fit) {
        apply(() => window.tv.setIdleOptions({ scope, fit }));
      }
    });
    el.mode?.addEventListener('click', (event) => {
      const mode = event.target.closest('[data-mode]')?.dataset.mode;
      if (mode && mode !== data?.target?.mode) {
        apply(() => window.tv.setIdleOptions({ scope, mode }));
      }
    });

    return Object.freeze({ refresh });
  }

  window.IdlePanel = Object.freeze({ create, toJpeg });
})();
