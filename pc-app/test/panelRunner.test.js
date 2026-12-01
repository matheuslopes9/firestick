'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createPanelRunner, validatePaneInput } = require('../src/panelRunner');

const screen = (...urls) => ({
  layout: urls.length === 1 ? 'full' : 'cols-2',
  panes: urls.map((url) => ({ url, zoom: 0 })),
});

const PANELS = Object.freeze({
  screens: [screen('https://chamados/'), screen('https://maquinas/', 'https://grafana/')],
  rotateSec: 60,
  reloadMin: 0,
});

/** Relógio falso: os timers só disparam quando o teste manda. */
function fakeTimers() {
  let seq = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) { seq += 1; pending.set(seq, { fn, ms }); return seq; },
    clearTimeout(id) { pending.delete(id); },
    fire(ms) {
      for (const [id, timer] of [...pending]) {
        if (timer.ms === ms) {
          pending.delete(id);
          timer.fn();
        }
      }
    },
    delays: () => [...pending.values()].map((t) => t.ms),
  };
}

function fakeSurface() {
  const calls = [];
  const record = (name) => (...args) => { calls.push([name, ...args]); return { name }; };
  return {
    calls,
    rendered: () => calls.filter(([name]) => name === 'render').map(([, s]) => s),
    render: record('render'),
    reload: record('reload'),
    paneFrame: record('paneFrame'),
    paneInput: record('paneInput'),
    paneCopy: record('paneCopy'),
    mirror: record('mirror'),
    stopMirror: record('stopMirror'),
    setFit: record('setFit'),
    close: record('close'),
  };
}

function setup(panels = PANELS) {
  const timers = fakeTimers();
  const surface = fakeSurface();
  const runner = createPanelRunner({ panels, display: { horizontal: 100, vertical: 100 }, surface, timers });
  return { timers, surface, runner };
}

describe('createPanelRunner', () => {
  test('mostra a primeira tela e troca sozinho no tempo configurado', async () => {
    const { timers, surface, runner } = setup();
    assert.equal(surface.rendered()[0].panes[0].url, 'https://chamados/');

    timers.fire(60000);
    const status = await runner.status();
    assert.equal(status.index, 1);
    assert.deepEqual(status.urls, ['https://maquinas/', 'https://grafana/']);
    assert.equal(status.layout, 'cols-2');
    assert.equal(status.screenCount, 2);
    assert.equal(status.casting, false);
  });

  test('pausar para o rodízio; controlar uma página também pausa', async () => {
    const { timers, runner } = setup();
    await runner.pause(true);
    assert.deepEqual(timers.delays(), []);
    await runner.pause(false);
    assert.deepEqual(timers.delays(), [60000]);

    await runner.paneInput({ pane: 0, action: 'tap', x: 0.5, y: 0.5 });
    assert.equal((await runner.status()).paused, true);
    assert.deepEqual(timers.delays(), []);
  });

  test('URL avulsa em tela cheia e volta ao rodízio', async () => {
    const { surface, runner } = setup();
    const shown = await runner.show('https://avulsa/');
    assert.equal(shown.mode, 'url');
    assert.deepEqual(shown.urls, ['https://avulsa/']);
    assert.equal(surface.rendered().at(-1).layout, 'full');

    const back = await runner.resume();
    assert.equal(back.mode, 'panels');
    assert.equal(back.urls[0], 'https://chamados/');
  });

  test('passo para trás dá a volta; tela inexistente gera erro', async () => {
    const { runner } = setup();
    assert.equal((await runner.step(-1)).index, 1);
    assert.equal((await runner.showScreen(0)).index, 0);
    await assert.rejects(runner.showScreen(5), /não existe/);
  });

  test('painel que não está na tela não pode ser controlado', async () => {
    const { runner } = setup();
    await assert.rejects(runner.paneFrame(1), /painel B não está na tela/);
    await runner.showScreen(1);
    assert.deepEqual(await runner.paneFrame(1), { name: 'paneFrame' });
  });

  test('recarrega as páginas a cada N minutos', () => {
    const { timers, surface } = setup({ ...PANELS, reloadMin: 5 });
    timers.fire(300000);
    assert.equal(surface.calls.filter(([name]) => name === 'reload').length, 1);
    assert.ok(timers.delays().includes(300000), 'agenda o próximo recarregamento');
  });

  test('novas telas: mantém a posição quando possível', async () => {
    const { runner } = setup();
    await runner.showScreen(1);
    const status = await runner.setPanels({ ...PANELS, screens: [screen('https://so-uma/')] });
    assert.equal(status.index, 0);
    assert.equal(status.urls[0], 'https://so-uma/');
  });

  test('espelho: para o rodízio, bloqueia o controle e volta ao parar', async () => {
    const { timers, surface, runner } = setup();
    const live = await runner.mirror('screen:1:0');
    assert.equal(live.casting, true);
    assert.deepEqual(timers.delays(), []);
    await assert.rejects(runner.paneFrame(0), /espelhando/);

    const rendersBefore = surface.rendered().length;
    const back = await runner.stopMirror();
    assert.equal(back.casting, false);
    assert.equal(surface.rendered().length, rendersBefore + 1);
    assert.deepEqual(timers.delays(), [60000]);
  });

  test('recebe a tela de quem usa a página web e volta ao rodízio quando a conexão termina', async () => {
    const { timers, surface, runner } = setup();
    let ended = null;
    surface.receive = async (sdp, onEnded) => {
      ended = onEnded;
      return { sdp: `resposta para ${sdp}` };
    };
    let notified = 0;
    assert.deepEqual(await runner.castOffer('v=0', () => { notified += 1; }), { sdp: 'resposta para v=0' });
    assert.equal((await runner.status()).casting, true);
    assert.deepEqual(timers.delays(), []);
    ended();
    ended(); // repetido não faz nada
    assert.equal((await runner.status()).casting, false);
    assert.equal(notified, 1);
    assert.deepEqual(timers.delays(), [60000]);

    surface.receive = async () => { throw new Error('sem WebRTC'); };
    await assert.rejects(runner.castOffer('v=0'), /não conseguiu receber o vídeo: sem WebRTC/);
    assert.equal((await runner.status()).casting, false);
  });

  test('ajuste da tela vai para a janela e aparece no status', async () => {
    const { surface, runner } = setup();
    assert.deepEqual(surface.calls[0], ['setFit', { horizontal: 100, vertical: 100 }, false]);
    const status = await runner.setDisplay({ horizontal: 95, vertical: 90 });
    assert.deepEqual(status.display, { horizontal: 95, vertical: 90 });
    assert.deepEqual(surface.calls.at(-1), ['setFit', { horizontal: 95, vertical: 90 }, true]);
  });

  test('sem telas mostra a página de espera', () => {
    const { surface } = setup({ screens: [], rotateSec: 60, reloadMin: 0 });
    assert.equal(surface.rendered()[0], null);
  });

  test('parar fecha a janela e cancela os timers', () => {
    const { timers, surface, runner } = setup();
    runner.stop();
    assert.deepEqual(timers.delays(), []);
    assert.equal(surface.calls.at(-1)[0], 'close');
  });
});

describe('validatePaneInput', () => {
  test('aceita os comandos do controle remoto', () => {
    assert.deepEqual(validatePaneInput({ pane: 1, action: 'tap', x: 0, y: 1 }), { pane: 1, action: 'tap', x: 0, y: 1 });
    assert.equal(validatePaneInput({ pane: 0, action: 'key', key: 'selectall' }).key, 'selectall');
    assert.equal(validatePaneInput({ pane: 0, action: 'scroll', x: 0.5, y: 0.5, notches: -3 }).notches, -3);
    assert.equal(validatePaneInput({ pane: 0, action: 'back' }).action, 'back');
  });

  test('rejeita entradas inválidas', () => {
    assert.throws(() => validatePaneInput(null), /inválido/);
    assert.throws(() => validatePaneInput({ pane: 4, action: 'back' }), /Painel/);
    assert.throws(() => validatePaneInput({ pane: 0, action: 'tap', x: 2, y: 0 }), /entre 0 e 1/);
    assert.throws(() => validatePaneInput({ pane: 0, action: 'text', text: '' }), /vazio/);
    assert.throws(() => validatePaneInput({ pane: 0, action: 'text', text: 'x'.repeat(501) }), /longo/);
    assert.throws(() => validatePaneInput({ pane: 0, action: 'key', key: 'f5' }), /Tecla/);
    assert.throws(() => validatePaneInput({ pane: 0, action: 'scroll', x: 0, y: 0, notches: 99 }), /Rolagem/);
    assert.throws(() => validatePaneInput({ pane: 0, action: 'run' }), /desconhecida/);
  });
});
