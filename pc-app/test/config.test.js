'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  LIMITS,
  LAYOUTS,
  DEFAULT_PANELS,
  ValidationError,
  validateUrl,
  validateSettings,
  validatePanels,
  validateTv,
  isMonitorTarget,
  isWebTarget,
  isAppTarget,
  validateDisplayFit,
  newTvId,
  createStore,
} = require('../src/config');

describe('validateUrl', () => {
  test('aceita http/https e normaliza', () => {
    assert.equal(validateUrl('  https://glpi.local/front  '), 'https://glpi.local/front');
    assert.equal(validateUrl('http://10.100.1.10:3000'), 'http://10.100.1.10:3000/');
    assert.equal(validateUrl('https://a.local/x y'), 'https://a.local/x%20y');
  });

  test('rejeita vazio, esquemas perigosos e lixo', () => {
    for (const bad of ['', '   ', null, 42, 'javascript:alert(1)', 'file:///c:/x', 'ftp://h/x', 'não-url']) {
      assert.throws(() => validateUrl(bad), ValidationError, String(bad));
    }
  });

  test('rejeita URL longa demais', () => {
    const long = `https://a.local/${'a'.repeat(LIMITS.MAX_URL_LENGTH)}`;
    assert.throws(() => validateUrl(long), /longa demais/);
  });
});

describe('validateSettings', () => {
  test('normaliza host, porta padrão e token em maiúsculas', () => {
    const settings = validateSettings({ host: ' 10.100.1.148 ', token: 'abcd2345' });
    assert.deepEqual({ ...settings }, { host: '10.100.1.148', port: 8765, token: 'ABCD2345' });
    assert.ok(Object.isFrozen(settings));
  });

  test('aceita porta em texto vinda do formulário', () => {
    assert.equal(validateSettings({ host: 'tv-sala', port: '9000', token: 'ABCD2345' }).port, 9000);
  });

  test('rejeita host, porta e token inválidos', () => {
    assert.throws(() => validateSettings({ host: '', token: 'ABCD2345' }), /IP ou nome/);
    assert.throws(() => validateSettings({ host: 'a b', token: 'ABCD2345' }), /IP ou nome/);
    assert.throws(() => validateSettings({ host: 'tv', port: 70000, token: 'ABCD2345' }), /Porta/);
    assert.throws(() => validateSettings({ host: 'tv', token: 'curto' }), /8 letras/);
    assert.throws(() => validateSettings(undefined), ValidationError);
  });
});

describe('validatePanels', () => {
  const pane = (url, zoom) => ({ url, zoom });

  test('aceita telas divididas com zoom por painel', () => {
    const panels = validatePanels({
      screens: [
        { layout: 'cols-2', panes: [pane('https://chamados.local', 125), pane('https://zabbix.local', 0)] },
        { layout: 'full', panes: [pane('https://portal.local')] },
      ],
      rotateSec: '30',
      reloadMin: '5',
    });

    assert.equal(panels.screens.length, 2);
    assert.equal(panels.screens[0].layout, 'cols-2');
    assert.equal(panels.screens[0].panes[0].url, 'https://chamados.local/');
    assert.equal(panels.screens[0].panes[0].zoom, 125);
    assert.equal(panels.screens[1].panes[0].zoom, LIMITS.AUTO_ZOOM);
    assert.equal(panels.rotateSec, 30);
    assert.equal(panels.reloadMin, 5);
    assert.ok(Object.isFrozen(panels.screens[0].panes));
  });

  test('converte o formato antigo (urls) em telas cheias', () => {
    const panels = validatePanels({ urls: ['https://a.local', '', '  '], rotateSec: '' });
    assert.equal(panels.screens.length, 1);
    assert.deepEqual({ ...panels.screens[0].panes[0] }, { url: 'https://a.local/', zoom: 0 });
    assert.equal(panels.rotateSec, LIMITS.DEFAULT_ROTATE_SEC);
  });

  test('todos os layouts têm a mesma quantidade de painéis que a TV espera', () => {
    assert.deepEqual({ ...LAYOUTS }, { full: 1, 'cols-2': 2, 'rows-2': 2, 'cols-3': 3, 'main-2': 3, 'grid-4': 4 });
  });

  test('aponta a tela e o painel com problema', () => {
    const screens = [
      { layout: 'full', panes: [pane('https://ok.local')] },
      { layout: 'cols-2', panes: [pane('https://ok.local'), pane('')] },
    ];
    assert.throws(() => validatePanels({ screens }), /Tela 2, painel B: Informe uma URL/);
    assert.throws(() => validatePanels({ screens: [{ layout: 'full', panes: [pane('https://a.local', 10)] }] }),
      /Tela 1, painel A: zoom deve estar entre 25/);
  });

  test('rejeita layout desconhecido, número errado de painéis e limites', () => {
    assert.throws(() => validatePanels({}), /Lista de telas/);
    assert.throws(() => validatePanels({ screens: [{ layout: 'diagonal', panes: [] }] }), /layout desconhecido/);
    assert.throws(() => validatePanels({ screens: [{ layout: 'grid-4', panes: [pane('https://a.local')] }] }),
      /precisa de 4/);
    assert.throws(() => validatePanels({ screens: [], rotateSec: 5 }), /Tempo de troca/);
    assert.throws(() => validatePanels({ screens: [], rotateSec: 12.5 }), /Tempo de troca/);
    const tooMany = Array.from({ length: LIMITS.MAX_SCREENS + 1 },
      (_, i) => ({ layout: 'full', panes: [pane(`https://a.local/${i}`)] }));
    assert.throws(() => validatePanels({ screens: tooMany }), /No máximo/);
  });
});

describe('createStore', () => {
  function tempFile() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvpainel-'));
    return path.join(dir, 'sub', 'state.json');
  }

  const EMPTY = { tvs: [], activeTvId: null };
  const recepcao = {
    id: 'tv-1',
    name: 'Recepção',
    host: '10.100.1.148',
    port: 8765,
    token: 'ABCD2345',
    panels: { screens: [{ layout: 'full', panes: [{ url: 'https://a.local/', zoom: 0 }] }], rotateSec: 30, reloadMin: 0 },
  };
  const salaTecnica = { id: 'tv-2', name: 'Sala técnica', host: '10.100.1.150', port: 8765, token: 'WXYZ2345' };

  test('sem arquivo devolve estado vazio', () => {
    const store = createStore(tempFile());
    assert.deepEqual(store.load(), EMPTY);
  });

  test('salva e carrega várias TVs de volta (criando a pasta)', () => {
    const file = tempFile();
    const store = createStore(file);

    store.save({ tvs: [recepcao, salaTecnica], activeTvId: 'tv-2' });

    const loaded = store.load();
    assert.equal(loaded.tvs.length, 2);
    assert.equal(loaded.activeTvId, 'tv-2');
    assert.equal(loaded.tvs[0].name, 'Recepção');
    assert.equal(loaded.tvs[0].panels.screens[0].panes[0].url, 'https://a.local/');
    assert.deepEqual({ ...loaded.tvs[1].panels }, { ...DEFAULT_PANELS }, 'TV sem telas recebe o padrão');
    assert.equal(fs.existsSync(`${file}.tmp`), false);
  });

  test('converte o formato antigo (uma TV) em "TV 1"', () => {
    const file = tempFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      settings: { host: '10.100.1.148', port: 8765, token: 'TESTE234' },
      panels: { urls: ['https://a.local'], rotateSec: 60 },
    }));

    const loaded = createStore(file).load();

    assert.equal(loaded.tvs.length, 1);
    assert.equal(loaded.tvs[0].id, 'tv-1');
    assert.equal(loaded.tvs[0].name, 'TV 1');
    assert.equal(loaded.tvs[0].token, 'TESTE234');
    assert.equal(loaded.tvs[0].panels.screens[0].layout, 'full');
    assert.equal(loaded.activeTvId, 'tv-1');
  });

  test('descarta TVs inválidas ou repetidas e corrige a TV ativa', () => {
    const file = tempFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      tvs: [recepcao, { ...recepcao, name: 'Duplicada' }, { ...salaTecnica, host: '' }, { ...salaTecnica, id: 'nada' }],
      activeTvId: 'tv-inexistente',
    }));

    const loaded = createStore(file).load();

    assert.deepEqual(loaded.tvs.map((tv) => tv.name), ['Recepção']);
    assert.equal(loaded.activeTvId, 'tv-1');
  });

  test('arquivo corrompido cai no padrão e avisa', () => {
    const file = tempFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const warnings = [];
    const store = createStore(file, { warn: (msg) => warnings.push(msg) });

    fs.writeFileSync(file, '{ quebrado');
    assert.deepEqual(store.load(), EMPTY);
    assert.equal(warnings.length, 1);

    fs.writeFileSync(file, JSON.stringify({ settings: { host: '' }, panels: { urls: 'x' } }));
    assert.deepEqual(store.load(), EMPTY);
  });
});

describe('validateTv / newTvId', () => {
  test('exige nome e normaliza a conexão', () => {
    const tv = validateTv({ id: 'tv-3', name: '  Sala técnica ', host: '10.0.0.9', token: 'wxyz2345' });
    assert.equal(tv.name, 'Sala técnica');
    assert.equal(tv.port, 8765);
    assert.equal(tv.token, 'WXYZ2345');
    assert.throws(() => validateTv({ id: 'tv-3', name: '', host: '10.0.0.9', token: 'WXYZ2345' }), /nome/);
    assert.throws(() => validateTv({ id: 'x', name: 'A', host: '10.0.0.9', token: 'WXYZ2345' }), /Identificador/);
  });

  test('gera identificadores sem colisão', () => {
    assert.equal(newTvId([]), 'tv-1');
    assert.equal(newTvId([{ id: 'tv-1' }, { id: 'tv-2' }]), 'tv-3');
    assert.equal(newTvId([{ id: 'tv-2' }]), 'tv-3');
  });
});

describe('validateTv com monitor do PC', () => {
  const monitor = {
    id: 'tv-4', name: 'Painel NOC', kind: 'monitor',
    displayId: '2779098405', displayNumber: 2, monitorLabel: 'Monitor 2 · LG ULTRAGEAR', connection: 'HDMI',
  };

  test('aceita monitor sem IP/código e liga o painel por padrão', () => {
    const tv = validateTv(monitor);
    assert.equal(tv.kind, 'monitor');
    assert.equal(tv.displayId, '2779098405');
    assert.equal(tv.displayNumber, 2);
    assert.equal(tv.connection, 'HDMI');
    assert.equal(tv.enabled, true);
    assert.equal(tv.host, undefined);
    assert.equal(isMonitorTarget(tv), true);
    assert.equal(validateTv({ ...monitor, enabled: false }).enabled, false);
  });

  test('exige o monitor escolhido e rejeita tipo desconhecido', () => {
    assert.throws(() => validateTv({ ...monitor, displayId: '' }), /Escolha o monitor/);
    assert.throws(() => validateTv({ ...monitor, displayId: '12; rm' }), /Escolha o monitor/);
    assert.throws(() => validateTv({ ...monitor, kind: 'projetor' }), /Tipo de destino/);
  });

  test('TV antiga (sem kind) continua sendo Fire TV', () => {
    const tv = validateTv({ id: 'tv-1', name: 'Sala', host: '10.0.0.9', token: 'WXYZ2345' });
    assert.equal(tv.kind, 'tv');
    assert.equal(isMonitorTarget(tv), false);
    assert.equal(isAppTarget(tv), true);
  });
});

describe('validateTv com TV pelo navegador', () => {
  const web = { id: 'tv-5', name: 'Sala de Reunião', kind: 'web', tokenHash: 'ab'.repeat(32) };

  test('guarda só o hash do token (sem IP nem código)', () => {
    const tv = validateTv({ ...web, host: '10.0.0.9', token: 'WXYZ2345', code: 'ABC234' });
    assert.equal(tv.kind, 'web');
    assert.equal(tv.tokenHash, 'ab'.repeat(32));
    assert.equal(tv.host, undefined);
    assert.equal(tv.code, undefined);
    assert.equal(isWebTarget(tv), true);
    assert.equal(isAppTarget(tv), false);
  });

  test('guarda o site avulso mostrado agora; endereço estragado vira null', () => {
    assert.equal(validateTv({ ...web, shownUrl: 'https://painel.empresa/hd/1' }).shownUrl, 'https://painel.empresa/hd/1');
    assert.equal(validateTv({ ...web, shownUrl: 'javascript:alert(1)' }).shownUrl, null);
    assert.equal(validateTv(web).shownUrl, null);
  });

  test('sem pareamento (hash ausente ou estranho) é recusada', () => {
    assert.throws(() => validateTv({ ...web, tokenHash: undefined }), /código que aparece no navegador/);
    assert.throws(() => validateTv({ ...web, tokenHash: 'XYZ' }), /código que aparece no navegador/);
  });
});

describe('validateDisplayFit', () => {
  test('aceita ajuste parcial e completa com o valor atual', () => {
    assert.deepEqual(validateDisplayFit({ horizontal: 95 }), { horizontal: 95, vertical: 100 });
    assert.deepEqual(validateDisplayFit({ vertical: 90 }, { horizontal: 97, vertical: 100 }), { horizontal: 97, vertical: 90 });
    assert.deepEqual(validateDisplayFit(undefined), { horizontal: 100, vertical: 100 });
  });

  test('recusa fora de 80–110% e não inteiro', () => {
    assert.throws(() => validateDisplayFit({ horizontal: 79 }), /horizontal/);
    assert.throws(() => validateDisplayFit({ vertical: 111 }), /vertical/);
    assert.throws(() => validateDisplayFit({ vertical: 95.5 }), /vertical/);
  });

  test('monitor guarda o ajuste; valor inválido salvo volta a 100%', () => {
    const base = { id: 'tv-5', name: 'Mon', kind: 'monitor', displayId: '1', displayNumber: 1 };
    assert.deepEqual(validateTv({ ...base, display: { horizontal: 96, vertical: 94 } }).display, { horizontal: 96, vertical: 94 });
    assert.deepEqual(validateTv({ ...base, display: { horizontal: 5 } }).display, { horizontal: 100, vertical: 100 });
  });
});
