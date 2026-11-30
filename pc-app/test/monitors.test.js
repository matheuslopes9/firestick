'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  connectionLabel,
  parseMonitors,
  placeLabel,
  describeDisplays,
  createMonitorQuery,
} = require('../src/monitors');

// Saída real do script neste PC (dois LG ULTRAGEAR por HDMI), mais um VGA e um DVI.
const WINDOWS_OUTPUT = JSON.stringify([
  { device: '\\\\.\\DISPLAY1', x: 0, y: 0, width: 1920, height: 1080, hz: 100, primary: true, name: 'LG ULTRAGEAR', connection: 5 },
  { device: '\\\\.\\DISPLAY2', x: 1920, y: 0, width: 1920, height: 1080, hz: 120, primary: false, name: 'LG ULTRAGEAR', connection: 5 },
]);

describe('connectionLabel', () => {
  test('traduz os tipos de ligação do Windows', () => {
    assert.equal(connectionLabel(5), 'HDMI');
    assert.equal(connectionLabel(0), 'VGA');
    assert.equal(connectionLabel(4), 'DVI');
    assert.equal(connectionLabel(10), 'DisplayPort');
    assert.equal(connectionLabel(-2147483648), 'Tela do notebook');
    assert.equal(connectionLabel(99), 'Tipo 99');
    assert.equal(connectionLabel(null), null);
  });
});

describe('parseMonitors', () => {
  test('lê número do DISPLAYn, posição, nome e ligação', () => {
    const [first, second] = parseMonitors(WINDOWS_OUTPUT);

    assert.equal(first.number, 1);
    assert.equal(first.name, 'LG ULTRAGEAR');
    assert.equal(first.connection, 5);
    assert.equal(first.primary, true);
    assert.equal(second.number, 2);
    assert.equal(second.x, 1920);
  });

  test('aceita objeto único, campos faltando e lixo', () => {
    const [only] = parseMonitors(JSON.stringify({ device: '\\\\.\\DISPLAY3', name: '  ', connection: null }));
    assert.equal(only.number, 3);
    assert.equal(only.name, null);
    assert.equal(only.connection, null);
    assert.deepEqual(parseMonitors(''), []);
    assert.deepEqual(parseMonitors(JSON.stringify([{ nada: 1 }])), []);
  });
});

describe('placeLabel', () => {
  const at = (x, y) => ({ physicalX: x, physicalY: y });

  test('lado a lado: esquerda, meio e direita', () => {
    const displays = [at(0, 0), at(1920, 0), at(3840, 0)];
    assert.deepEqual(displays.map((d) => placeLabel(d, displays)), ['à esquerda', 'no meio', 'à direita']);
  });

  test('empilhados: em cima e embaixo; um só: sem posição', () => {
    const stacked = [at(0, 0), at(0, 1080)];
    assert.deepEqual(stacked.map((d) => placeLabel(d, stacked)), ['em cima', 'embaixo']);
    assert.equal(placeLabel(at(0, 0), [at(0, 0)]), null);
  });
});

describe('describeDisplays', () => {
  const displays = [
    { id: 2779098405, physicalX: 1920, physicalY: 0, width: 1920, height: 1080, primary: false },
    { id: 2528732444, physicalX: 0, physicalY: 0, width: 1920, height: 1080, primary: true },
  ];

  test('casa cada display com o monitor na mesma posição (mesmo modelo)', () => {
    const info = describeDisplays(displays, parseMonitors(WINDOWS_OUTPUT));

    const right = info.get('2779098405');
    assert.equal(right.number, 2);
    assert.equal(right.connection, 'HDMI');
    assert.equal(right.hz, 120);
    assert.equal(right.place, 'à direita');
    assert.equal(right.primary, false);
    const left = info.get('2528732444');
    assert.equal(left.number, 1);
    assert.equal(left.place, 'à esquerda');
    assert.equal(left.primary, true);
    assert.equal(left.resolution, '1920×1080');
  });

  test('sem dados do Windows ainda numera e posiciona', () => {
    const info = describeDisplays(displays, []);

    assert.equal(info.get('2779098405').number, 1);
    assert.equal(info.get('2779098405').connection, null);
    assert.equal(info.get('2528732444').primary, true);
  });

  test('VGA e DVI aparecem com o nome certo', () => {
    const output = JSON.stringify([
      { device: '\\\\.\\DISPLAY1', x: 0, y: 0, width: 1280, height: 1024, connection: 0, name: 'Samsung SyncMaster' },
      { device: '\\\\.\\DISPLAY2', x: 1280, y: 0, width: 1680, height: 1050, connection: 4, name: 'Dell P2210' },
    ]);
    const info = describeDisplays(
      [{ id: 1, physicalX: 0, physicalY: 0 }, { id: 2, physicalX: 1280, physicalY: 0 }],
      parseMonitors(output),
    );

    assert.equal(info.get('1').connection, 'VGA');
    assert.equal(info.get('2').connection, 'DVI');
    assert.equal(info.get('2').name, 'Dell P2210');
  });
});

describe('createMonitorQuery', () => {
  function fakeExec(output) {
    const calls = [];
    const exec = (file, args, options, callback) => {
      calls.push({ file, args, options });
      callback(null, `aviso qualquer\r\n${output}\r\n`);
    };
    return { exec, calls };
  }

  test('roda o PowerShell escondido e guarda em cache por 30 s', async () => {
    const { exec, calls } = fakeExec(WINDOWS_OUTPUT);
    let clock = 0;
    const query = createMonitorQuery({ exec, platform: 'win32', now: () => clock });

    const first = await query();
    await query();
    clock = 31000;
    await query();
    await query({ fresh: true });

    assert.equal(first.length, 2);
    assert.equal(calls.length, 3, '1ª chamada + expirou + fresh');
    assert.equal(calls[0].file, 'powershell.exe');
    assert.ok(calls[0].args.includes('-EncodedCommand'));
    assert.equal(calls[0].options.windowsHide, true);
  });

  test('fora do Windows devolve lista vazia sem rodar nada', async () => {
    const { exec, calls } = fakeExec(WINDOWS_OUTPUT);
    assert.deepEqual(await createMonitorQuery({ exec, platform: 'linux' })(), []);
    assert.equal(calls.length, 0);
  });

  test('erro do PowerShell é repassado para quem chamou decidir', async () => {
    const exec = (file, args, options, callback) => callback(new Error('timeout'));
    await assert.rejects(createMonitorQuery({ exec, platform: 'win32' })(), /timeout/);
  });
});
