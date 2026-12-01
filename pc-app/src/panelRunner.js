'use strict';

/**
 * Rodízio de telas de um monitor do PC (HDMI, VGA, DVI...): mesma lógica e mesmo
 * formato de /api/status do app da TV (PanelController.java), para que as abas
 * Telas e "Agora na TV" funcionem igual para TVs e monitores. Sem Electron:
 * quem desenha é a "surface" recebida (ver monitorSurface.js).
 *
 * surface: {
 *   render(screen | null), reload(), paneFrame(i), paneInput(i, cmd), paneCopy(i),
 *   mirror(sourceId), stopMirror(), setFit(display, showGuide), close()
 * }
 */

const MAX_PANE_INDEX = 3;
const MAX_TEXT_LENGTH = 500;
const MAX_NOTCHES = 20;
const KEYS = Object.freeze(['enter', 'tab', 'backspace', 'delete', 'escape', 'up', 'down', 'left', 'right', 'selectall']);
const AUTO_ZOOM = 0;

class PanelError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PanelError';
  }
}

function fraction(input, key) {
  const value = input[key];
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0 || value > 1) {
    throw new PanelError(`Posição '${key}' deve estar entre 0 e 1.`);
  }
  return value;
}

/** Valida o comando do controle remoto (as mesmas regras de PaneInput.java). */
function validatePaneInput(input) {
  if (!input || typeof input !== 'object') {
    throw new PanelError('Comando inválido.');
  }
  const { pane, action } = input;
  if (!Number.isInteger(pane) || pane < 0 || pane > MAX_PANE_INDEX) {
    throw new PanelError('Painel inválido.');
  }
  switch (action) {
    case 'tap':
      return Object.freeze({ pane, action, x: fraction(input, 'x'), y: fraction(input, 'y') });
    case 'scroll': {
      const notches = input.notches;
      if (typeof notches !== 'number' || !Number.isFinite(notches) || Math.abs(notches) > MAX_NOTCHES) {
        throw new PanelError(`Rolagem deve estar entre -${MAX_NOTCHES} e ${MAX_NOTCHES}.`);
      }
      return Object.freeze({ pane, action, x: fraction(input, 'x'), y: fraction(input, 'y'), notches });
    }
    case 'text': {
      if (typeof input.text !== 'string' || input.text.length === 0) {
        throw new PanelError('Texto vazio.');
      }
      if (input.text.length > MAX_TEXT_LENGTH) {
        throw new PanelError(`Texto longo demais (máx. ${MAX_TEXT_LENGTH}).`);
      }
      return Object.freeze({ pane, action, text: input.text });
    }
    case 'key':
      if (!KEYS.includes(input.key)) {
        throw new PanelError('Tecla desconhecida.');
      }
      return Object.freeze({ pane, action, key: input.key });
    case 'back':
    case 'reload':
      return Object.freeze({ pane, action });
    default:
      throw new PanelError('Ação de controle desconhecida.');
  }
}

/**
 * @param {{ panels: object, surface: object, timers?: { setTimeout: Function, clearTimeout: Function } }} options
 */
function createPanelRunner({ panels, display, surface, timers = { setTimeout, clearTimeout } }) {
  let config = panels;
  let fit = display;
  let index = 0;
  let paused = false;
  let override = null;
  let mirroring = false;
  let rotateTimer = null;
  let reloadTimer = null;
  let stopped = false;

  const screens = () => config.screens ?? [];

  /** Tela mostrada agora: a URL avulsa (tela cheia) ou a tela do rodízio. */
  function currentScreen() {
    if (override) {
      return { layout: 'full', panes: [{ url: override, zoom: AUTO_ZOOM }] };
    }
    return screens()[index] ?? null;
  }

  function clearTimers() {
    timers.clearTimeout(rotateTimer);
    timers.clearTimeout(reloadTimer);
    rotateTimer = null;
    reloadTimer = null;
  }

  function schedule() {
    clearTimers();
    if (stopped || mirroring) {
      return;
    }
    if (!paused && !override && screens().length > 1) {
      rotateTimer = timers.setTimeout(() => {
        index = (index + 1) % screens().length;
        render();
      }, config.rotateSec * 1000);
    }
    if (config.reloadMin > 0) {
      reloadTimer = timers.setTimeout(() => {
        surface.reload();
        schedule();
      }, config.reloadMin * 60 * 1000);
    }
  }

  function render() {
    if (stopped) {
      return;
    }
    if (!mirroring) {
      surface.render(currentScreen());
    }
    schedule();
  }

  function visiblePane(paneIndex) {
    if (mirroring) {
      throw new PanelError('O monitor está espelhando a tela do PC. Pare a transmissão para controlar as páginas.');
    }
    const count = currentScreen()?.panes.length ?? 0;
    if (paneIndex >= count) {
      throw new PanelError(`O painel ${String.fromCharCode(65 + paneIndex)} não está na tela agora.`);
    }
    return paneIndex;
  }

  function status() {
    const screen = currentScreen();
    return {
      mode: override ? 'url' : 'panels',
      paused,
      index,
      screenCount: screens().length,
      layout: screen?.layout ?? null,
      urls: screen ? screen.panes.map((pane) => pane.url) : [],
      config,
      casting: mirroring,
      castStats: null,
      display: fit,
    };
  }

  function requireIndex(value, max, label) {
    if (!Number.isInteger(value) || value < 0 || value >= max) {
      throw new PanelError(`${label} não existe.`);
    }
    return value;
  }

  surface.setFit(fit, false);
  render();

  return Object.freeze({
    status: async () => status(),
    async setPanels(next) {
      config = next;
      index = Math.min(index, Math.max(0, screens().length - 1));
      override = null;
      render();
      return status();
    },
    async show(url) {
      override = url;
      render();
      return status();
    },
    async resume() {
      override = null;
      render();
      return status();
    },
    async reload() {
      surface.reload();
      return status();
    },
    async step(delta) {
      const count = screens().length;
      override = null;
      if (count > 0) {
        index = (((index + delta) % count) + count) % count;
      }
      render();
      return status();
    },
    async pause(value) {
      paused = Boolean(value);
      schedule();
      return status();
    },
    async showScreen(target) {
      index = requireIndex(target, screens().length, `A tela ${target + 1}`);
      override = null;
      render();
      return status();
    },
    paneFrame: async (pane) => surface.paneFrame(visiblePane(pane)),
    async paneInput(raw) {
      const input = validatePaneInput(raw);
      visiblePane(input.pane);
      // Controlar uma página pausa o rodízio (igual na TV), para dar tempo de fazer login.
      if (!paused) {
        paused = true;
        schedule();
      }
      await surface.paneInput(input.pane, input);
      return status();
    },
    paneCopy: async (pane) => surface.paneCopy(visiblePane(pane)),
    /** Espelha uma tela/janela do PC neste monitor (aba Transmitir). */
    async mirror(sourceId) {
      mirroring = true;
      clearTimers();
      await surface.mirror(sourceId);
      return status();
    },
    /**
     * Recebe por WebRTC a tela de quem usa a página web (o monitor vira receptor).
     * onEnded: a conexão caiu ou quem enviou parou.
     */
    async castOffer(sdp, onEnded = () => {}) {
      mirroring = true;
      clearTimers();
      try {
        return await surface.receive(sdp, () => {
          if (mirroring) {
            mirroring = false;
            surface.stopMirror();
            render();
            onEnded();
          }
        });
      } catch (err) {
        mirroring = false;
        surface.stopMirror();
        render();
        throw new PanelError(`O monitor não conseguiu receber o vídeo: ${err.message}`);
      }
    },
    async stopMirror() {
      if (mirroring) {
        mirroring = false;
        surface.stopMirror();
        render();
      }
      return status();
    },
    /** Ajuste horizontal/vertical (já validado por quem chama). */
    async setDisplay(next, showGuide = true) {
      fit = next;
      surface.setFit(fit, showGuide);
      return status();
    },
    isMirroring: () => mirroring,
    stop() {
      stopped = true;
      clearTimers();
      surface.close();
    },
  });
}

module.exports = { createPanelRunner, validatePaneInput, PanelError, KEYS };
