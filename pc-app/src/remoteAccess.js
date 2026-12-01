'use strict';

/**
 * Liga/desliga a página de configuração pela rede conforme o sistema.json e cuida
 * da senha. Sem Electron aqui: dá para testar com node:test.
 */
const os = require('node:os');
const { createWebServer } = require('./webServer');
const {
  SettingsError, hashPassword, validateCustomHost, validatePort, verifyPasswordAsync,
} = require('./systemSettings');

const LISTEN_HOST = '0.0.0.0';
/** Erros da senha atual (ao trocar pela rede) até a sessão cair. */
const MAX_CURRENT_PASSWORD_FAILURES = 3;

/** Adaptadores virtuais (WSL, Hyper-V, VPN de VM): outro computador da rede não alcança. */
const VIRTUAL_ADAPTER = /vEthernet|Hyper-V|VirtualBox|VMware|WSL|Loopback/i;

/** Endereços IPv4 deste PC na rede (os que outro computador consegue abrir). */
function lanAddresses(interfaces = os.networkInterfaces()) {
  const ipv4 = (entries) => entries
    .flat()
    .filter((item) => item && (item.family === 'IPv4' || item.family === 4) && !item.internal)
    .map((item) => item.address);
  const physical = ipv4(Object.entries(interfaces).filter(([name]) => !VIRTUAL_ADAPTER.test(name)).map(([, list]) => list));
  return physical.length ? physical : ipv4(Object.values(interfaces));
}

function listenError(err, port) {
  if (err.code === 'EADDRINUSE') {
    return `A porta ${port} já está em uso por outro programa. Escolha outra.`;
  }
  if (err.code === 'EACCES') {
    return `O Windows não deixou abrir a porta ${port}. Escolha outra.`;
  }
  return `Não foi possível abrir a porta ${port}: ${err.message}`;
}

/**
 * @param {{
 *   systemStore: ReturnType<import('./systemSettings').createSystemStore>,
 *   rendererDir: string,
 *   iconFile?: string,
 *   isAllowed: (method: string) => boolean,
 *   call: (method: string, args: unknown[], session: object) => Promise<unknown>,
 *   interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>,
 *   hostname?: () => string,
 *   tls?: (names: string[]) => ({ key: string, cert: string } | null),
 *   logger?: Pick<Console, 'warn' | 'error'>,
 * }} options
 */
function createRemoteAccess({
  systemStore, rendererDir, iconFile, isAllowed, call,
  interfaces = os.networkInterfaces, hostname = os.hostname, tls = () => null, logger = console,
}) {
  const storedPassword = () => systemStore.load().remote.password;
  const server = createWebServer({
    rendererDir,
    iconFile,
    hasPassword: () => storedPassword() !== null,
    checkPassword: (password) => verifyPasswordAsync(password, storedPassword()),
    ownHostnames: () => [hostname(), systemStore.load().remote.customHost],
    isAllowed,
    call,
    logger,
  });
  let running = false;
  let secure = false;
  let error = null;
  let chain = Promise.resolve();

  /** IPs, nome do PC e DNS personalizado: o que o certificado HTTPS precisa cobrir. */
  function hostNames() {
    const { remote } = systemStore.load();
    return [remote.customHost, ...lanAddresses(interfaces()), hostname()].filter(Boolean);
  }

  function loadTls() {
    try {
      return tls(hostNames());
    } catch (err) {
      logger.warn('Sem HTTPS na página pela rede (certificado):', err.message);
      return null;
    }
  }

  async function applyNow() {
    await server.close();
    running = false;
    secure = false;
    error = null;
    const { remote } = systemStore.load();
    if (!remote.enabled) {
      return;
    }
    try {
      const certificate = loadTls();
      await server.listen(remote.port, LISTEN_HOST, certificate);
      running = true;
      secure = certificate !== null;
    } catch (err) {
      error = listenError(err, remote.port);
      logger.warn(error);
    }
  }

  /** Reaplica o sistema.json (uma vez por vez). */
  function apply() {
    chain = chain.then(applyNow).catch((err) => logger.error('Falha ao abrir a página pela rede:', err));
    return chain;
  }

  function info() {
    const { remote } = systemStore.load();
    // O DNS personalizado vem primeiro: é o endereço que a equipe vai usar.
    const ips = lanAddresses(interfaces());
    const hosts = [remote.customHost, ...ips, hostname()].filter(Boolean);
    const urls = running ? hosts.map((host) => `http://${host}:${remote.port}/`) : [];
    // Mesma porta em https://: só por ele o navegador deixa transmitir a tela do computador.
    const secureUrls = running && secure ? hosts.map((host) => `https://${host}:${remote.port}/`) : [];
    return Object.freeze({
      enabled: remote.enabled,
      port: remote.port,
      customHost: remote.customHost,
      ips,
      hasPassword: remote.password !== null,
      running,
      error,
      urls,
      secureUrls,
    });
  }

  async function configure({ enabled, port } = {}) {
    const changes = {};
    if (enabled !== undefined) {
      changes.enabled = Boolean(enabled);
    }
    if (port !== undefined) {
      changes.port = validatePort(port);
    }
    systemStore.updateRemote(changes);
    await apply();
    return info();
  }

  /** Endereço personalizado (DNS): vazio remove. Vale na hora, sem reiniciar o servidor. */
  function setCustomHost(value) {
    systemStore.updateRemote({ customHost: validateCustomHost(value) });
    return info();
  }

  /** Senha atual errada ao trocar pela rede: depois de 3, a sessão cai (cookie roubado não adivinha). */
  function failCurrentPassword(session) {
    session.data.passwordFailures = (session.data.passwordFailures ?? 0) + 1;
    if (session.data.passwordFailures >= MAX_CURRENT_PASSWORD_FAILURES) {
      server.endSession(session.id);
      throw new SettingsError('Senha atual incorreta 3 vezes: entre de novo.');
    }
    throw new SettingsError('A senha atual está incorreta.');
  }

  /**
   * Troca a senha. Pela rede (session) é preciso informar a atual; as outras sessões
   * caem (quem estava logado com a senha antiga entra de novo).
   */
  async function setPassword({ current, next } = {}, { session = null } = {}) {
    const stored = storedPassword();
    const password = hashPassword(next); // valida a nova antes de qualquer coisa
    if (session && stored && !(await verifyPasswordAsync(String(current ?? ''), stored))) {
      failCurrentPassword(session);
    }
    systemStore.updateRemote({ password });
    server.endSessions(session?.id ?? null);
    return info();
  }

  return Object.freeze({ apply, info, configure, setPassword, setCustomHost, stop: () => server.close() });
}

module.exports = { createRemoteAccess, lanAddresses };
