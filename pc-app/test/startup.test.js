'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  APPROVED_KEY, RUN_KEY, autostartCommand, getAutostart, isDisabledByUser, setAutostart, startedByWindows, startsInTray,
} = require('../src/startup');

const EXE = 'C:\\Program Files\\TV Painel Controle\\TV Painel Controle.exe';
const packaged = { isPackaged: true };
const deps = (reg) => ({ reg, platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: EXE } });

/** reg.exe de mentira: guarda os valores num Map por "chave|nome". */
function fakeReg(initial = {}) {
  const values = new Map(Object.entries(initial));
  const calls = [];
  async function reg(args) {
    calls.push(args);
    const [op, key, , name] = args;
    const id = `${key}|${name}`;
    if (op === 'query') {
      if (!values.has(id)) {
        throw new Error('não encontrado');
      }
      const { type, data } = values.get(id);
      return `\r\n${key}\r\n    ${name}    ${type}    ${data}\r\n\r\n`;
    }
    if (op === 'add') {
      values.set(id, { type: args[5], data: args[7] });
      return 'ok';
    }
    if (op === 'delete') {
      if (!values.delete(id)) {
        throw new Error('não encontrado');
      }
      return 'ok';
    }
    throw new Error(`op ${op}`);
  }
  return { reg, values, calls };
}

test('autostartCommand quotes the path like the installer', () => {
  assert.equal(autostartCommand(EXE), `"${EXE}" --autostart`);
});

test('isDisabledByUser reads the StartupApproved first byte', () => {
  assert.equal(isDisabledByUser({ type: 'REG_BINARY', data: '030000000000000000000000' }), true);
  assert.equal(isDisabledByUser({ type: 'REG_BINARY', data: '020000000000000000000000' }), false);
  assert.equal(isDisabledByUser(null), false);
});

test('unavailable when running unpackaged (npm start) or off Windows', async () => {
  assert.equal((await getAutostart({ isPackaged: false }, deps(fakeReg().reg))).available, false);
  assert.equal((await getAutostart(packaged, { ...deps(fakeReg().reg), platform: 'linux' })).available, false);
  await assert.rejects(setAutostart({ isPackaged: false }, true, deps(fakeReg().reg)), /só funciona no app instalado/);
});

test('recognizes the value written by the installer', async () => {
  const fake = fakeReg({ [`${RUN_KEY}|TV Painel Controle`]: { type: 'REG_SZ', data: `"${EXE}" --autostart` } });
  assert.deepEqual({ ...(await getAutostart(packaged, deps(fake.reg))) },
    { available: true, enabled: true, blocked: false, stale: false });
});

test('enable writes the quoted command and clears a Task Manager block; disable removes it', async () => {
  const fake = fakeReg({ [`${APPROVED_KEY}|TV Painel Controle`]: { type: 'REG_BINARY', data: '0300000000' } });
  const on = await setAutostart(packaged, true, deps(fake.reg));
  assert.equal(on.enabled, true);
  assert.equal(on.blocked, false);
  assert.deepEqual(fake.values.get(`${RUN_KEY}|TV Painel Controle`), { type: 'REG_SZ', data: `"${EXE}" --autostart` });

  const off = await setAutostart(packaged, false, deps(fake.reg));
  assert.equal(off.enabled, false);
  assert.equal(fake.values.has(`${RUN_KEY}|TV Painel Controle`), false);
});

test('reports blocked and stale entries', async () => {
  const fake = fakeReg({
    [`${RUN_KEY}|TV Painel Controle`]: { type: 'REG_SZ', data: '"D:\\velho\\TV Painel Controle.exe" --autostart' },
    [`${APPROVED_KEY}|TV Painel Controle`]: { type: 'REG_BINARY', data: '0300000000' },
  });
  const state = await getAutostart(packaged, deps(fake.reg));
  assert.equal(state.blocked, true);
  assert.equal(state.stale, true);
});

test('startedByWindows looks for the autostart flag', () => {
  assert.equal(startedByWindows(['app.exe', '--autostart']), true);
  assert.equal(startedByWindows(['app.exe']), false);
});

test('startsInTray: Windows startup and silent update relaunch both stay hidden', () => {
  assert.equal(startsInTray(['app.exe', '--autostart']), true);
  assert.equal(startsInTray(['app.exe', '--updated']), true);
  assert.equal(startsInTray(['app.exe']), false);
});
