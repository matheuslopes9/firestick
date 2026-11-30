'use strict';

/**
 * "Iniciar com o Windows": valor em HKCU\...\Run com o mesmo nome e comando que o
 * instalador grava (build/installer.nsh): "C:\...\TV Painel Controle.exe" --autostart.
 * Gravado aqui via reg.exe (e não app.setLoginItemSettings, que grava o caminho sem
 * aspas e não reconhece o valor do instalador). Ao iniciar assim o app vai direto
 * para a bandeja e liga os painéis, sem abrir a janela.
 */
const { execFile } = require('node:child_process');

const LOGIN_ITEM_NAME = 'TV Painel Controle';
const AUTOSTART_ARG = '--autostart';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** Onde o Gerenciador de Tarefas guarda "Desabilitado" (1º byte ímpar = desativado). */
const APPROVED_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const REG_TIMEOUT_MS = 5000;
const REG_LINE = /^\s*(.+?)\s{4}(REG_\w+)\s{4}(.*)$/;

const autostartCommand = (exe) => `"${exe}" ${AUTOSTART_ARG}`;

/** Executável a registrar: o .exe instalado ou o portátil (não a cópia temporária dele). */
function launchTarget(app, env = process.env) {
  if (!app.isPackaged) {
    return null;
  }
  return env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function runReg(args) {
  return new Promise((resolve, reject) => {
    execFile('reg', args, { windowsHide: true, timeout: REG_TIMEOUT_MS, encoding: 'utf8' }, (err, stdout) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(stdout);
    });
  });
}

/** Lê um valor do registro; null se não existir. */
async function readValue(key, name, reg) {
  let output;
  try {
    output = await reg(['query', key, '/v', name]);
  } catch {
    return null;
  }
  for (const line of output.split(/\r?\n/)) {
    const match = REG_LINE.exec(line);
    if (match && match[1] === name) {
      return { type: match[2], data: match[3].trim() };
    }
  }
  return null;
}

/** StartupApproved: 02/06 = ativado, 03/07 = desativado pelo Gerenciador de Tarefas. */
function isDisabledByUser(approved) {
  if (!approved || approved.type !== 'REG_BINARY') {
    return false;
  }
  const firstByte = Number.parseInt(approved.data.slice(0, 2), 16);
  return Number.isInteger(firstByte) && firstByte % 2 === 1;
}

const UNAVAILABLE = Object.freeze({ available: false, enabled: false, blocked: false, stale: false });

/**
 * @param {Electron.App} app
 * @param {{ reg?: (args: string[]) => Promise<string>, platform?: string, env?: object }} [deps]
 */
async function getAutostart(app, { reg = runReg, platform = process.platform, env = process.env } = {}) {
  const exe = launchTarget(app, env);
  if (!exe || platform !== 'win32') {
    return UNAVAILABLE;
  }
  const [value, approved] = await Promise.all([
    readValue(RUN_KEY, LOGIN_ITEM_NAME, reg),
    readValue(APPROVED_KEY, LOGIN_ITEM_NAME, reg),
  ]);
  const enabled = value !== null;
  return Object.freeze({
    available: true,
    enabled,
    blocked: enabled && isDisabledByUser(approved),
    // Valor de uma instalação antiga/em outra pasta: ligar de novo corrige.
    stale: enabled && !value.data.toLowerCase().includes(exe.toLowerCase()),
  });
}

async function setAutostart(app, enabled, deps = {}) {
  const { reg = runReg, platform = process.platform, env = process.env } = deps;
  const exe = launchTarget(app, env);
  if (!exe || platform !== 'win32') {
    throw new Error('Iniciar com o Windows só funciona no app instalado no Windows (não no modo de desenvolvimento).');
  }
  if (enabled) {
    await reg(['add', RUN_KEY, '/v', LOGIN_ITEM_NAME, '/t', 'REG_SZ', '/d', autostartCommand(exe), '/f']);
    // Ligar aqui vale mais que um "Desabilitado" antigo do Gerenciador de Tarefas.
    await reg(['delete', APPROVED_KEY, '/v', LOGIN_ITEM_NAME, '/f']).catch(() => {});
  } else {
    await reg(['delete', RUN_KEY, '/v', LOGIN_ITEM_NAME, '/f']).catch(() => {});
  }
  return getAutostart(app, deps);
}

const startedByWindows = (argv = process.argv) => argv.includes(AUTOSTART_ARG);

/** O instalador reabre o app com --updated depois de uma atualização. */
const UPDATED_ARG = '--updated';

/**
 * Abre só na bandeja: quando o Windows liga ou depois de atualizar sozinho
 * (o PC controlador normalmente não tem ninguém olhando a tela).
 */
const startsInTray = (argv = process.argv) => startedByWindows(argv) || argv.includes(UPDATED_ARG);

module.exports = {
  getAutostart,
  setAutostart,
  startedByWindows,
  startsInTray,
  autostartCommand,
  isDisabledByUser,
  LOGIN_ITEM_NAME,
  AUTOSTART_ARG,
  RUN_KEY,
  APPROVED_KEY,
};
