'use strict';

/**
 * Atualização do app pelo GitHub Releases.
 * As versões ficam nas Releases do repositório público, então nenhum PC precisa
 * de token. Se o build apontar para um repositório
 * privado (private: true no app-update.yml), o token volta a ser exigido.
 * Fluxo: "Procurar" consulta a última versão publicada; "Atualizar" baixa o
 * instalador (o electron-updater confere o sha512 do latest.yml) e reinstala em
 * silêncio. A instalação é por usuário, então não aparece o UAC.
 * O repositório vem do app-update.yml que o electron-builder grava no build; quem
 * mexe pela página web nunca troca o endereço de onde baixar.
 */

const TOKEN_LIMITS = Object.freeze({ MIN: 20, MAX: 255 });
/** Tokens do GitHub: ghp_…, github_pat_…, gho_… (letras, números e _). */
const TOKEN_PATTERN = /^[A-Za-z0-9_]+$/;
/** Dá tempo da resposta chegar à página antes de o app fechar para instalar. */
const RESTART_DELAY_MS = 1500;
/** Se o app ainda está vivo depois disso, o instalador não rodou (antivírus, arquivo travado…). */
const INSTALL_WATCHDOG_MS = 90_000;
const MAX_NOTES_LENGTH = 2000;
/** Mesmo nome de nsis.artifactName no package.json: o link "latest" sempre baixa a última versão. */
const INSTALLER_NAME = 'TV-Painel-Controle-Setup.exe';

const STATUS = Object.freeze({
  IDLE: 'idle',
  CHECKING: 'checking',
  AVAILABLE: 'available',
  CURRENT: 'current',
  DOWNLOADING: 'downloading',
  INSTALLING: 'installing',
  ERROR: 'error',
});
const BUSY = new Set([STATUS.CHECKING, STATUS.DOWNLOADING, STATUS.INSTALLING]);
const INITIAL_STATE = Object.freeze({ status: STATUS.IDLE, latest: null, notes: null, percent: null, error: null });

class UpdateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UpdateError';
  }
}

/** Vazio = remover o token. */
function validateUpdateToken(value) {
  const token = String(value ?? '').trim();
  if (!token) {
    return null;
  }
  if (token.length < TOKEN_LIMITS.MIN || token.length > TOKEN_LIMITS.MAX || !TOKEN_PATTERN.test(token)) {
    throw new UpdateError('Token inválido. Cole o token do GitHub inteiro (começa com github_pat_ ou ghp_).');
  }
  return token;
}

/**
 * Lê owner/repo do app-update.yml (formato simples "chave: valor", uma por linha).
 * Sem o arquivo (app rodando pelo npm start) ou sem GitHub, não há de onde atualizar.
 */
function parseFeedConfig(text) {
  const fields = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = /^([A-Za-z]+):\s*['"]?([^'"#]*?)['"]?\s*$/.exec(line);
    if (match) {
      fields[match[1]] = match[2];
    }
  }
  const valid = /^[A-Za-z0-9_.-]+$/;
  if (fields.provider !== 'github' || !valid.test(fields.owner ?? '') || !valid.test(fields.repo ?? '')) {
    return null;
  }
  return Object.freeze({ owner: fields.owner, repo: fields.repo, private: fields.private === 'true' });
}

/** Traduz as falhas mais comuns do electron-updater/GitHub para algo acionável. */
function friendlyError(err, feed) {
  const text = `${err?.code ?? ''} ${err?.message ?? ''}`;
  const repo = feed ? `${feed.owner}/${feed.repo}` : 'o repositório';
  if (/rate limit/i.test(text)) {
    return 'O GitHub limitou as consultas por enquanto. Tente de novo daqui a alguns minutos.';
  }
  if (/\b(401|403)\b|Bad credentials/i.test(text)) {
    return feed?.private
      ? `O GitHub recusou o token. Confira se ele não expirou e se tem acesso de leitura a ${repo}.`
      : `O GitHub recusou o acesso a ${repo}. Confira se o repositório de versões é público.`;
  }
  if (/ERR_UPDATER_LATEST_VERSION_NOT_FOUND|ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|\b404\b/.test(text)) {
    return feed?.private
      ? `Nenhuma versão publicada em ${repo} (ou o token não enxerga esse repositório).`
      : `Nenhuma versão publicada em ${repo} ainda.`;
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|net::ERR_/i.test(text)) {
    return 'Sem acesso ao GitHub (api.github.com). Confira a internet deste PC.';
  }
  if (/sha512 checksum mismatch/i.test(text)) {
    return 'O arquivo baixado veio diferente do publicado. Tente de novo.';
  }
  return `Falha na atualização: ${err?.message ?? err}`;
}

/** As notas da release podem vir como texto/HTML ou lista; a página mostra texto puro. */
function releaseNotesText(notes) {
  const text = Array.isArray(notes) ? notes.map((item) => item?.note ?? '').join('\n') : String(notes ?? '');
  return text.replace(/<[^>]*>/g, '').trim().slice(0, MAX_NOTES_LENGTH) || null;
}

/**
 * @param {object} deps
 * @param {object|null} deps.updater  autoUpdater do electron-updater (null quando não dá para atualizar)
 * @param {{owner: string, repo: string}|null} deps.feed
 * @param {string} deps.currentVersion
 * @param {{get: () => string|null, set: (token: string|null) => void}} deps.tokenStore
 */
function createUpdater({ updater, feed, currentVersion, tokenStore, logger = console, delay = setTimeout }) {
  let state = INITIAL_STATE;
  // Guardado à parte: info() roda a cada segundo durante o download e não precisa decifrar o token.
  let hasToken = Boolean(tokenStore.get());
  const available = Boolean(updater && feed);
  /** Repositório de versões privado: precisa do token do GitHub. Público: não. */
  const needsToken = Boolean(feed?.private);

  const setState = (changes) => {
    state = Object.freeze({ ...state, ...changes });
  };

  /** Falha do electron-updater durante download/instalação: sai do "ocupado" e mostra o motivo. */
  function fail(err, what) {
    logger.warn(`Falha ao ${what} a atualização:`, err?.message ?? err);
    setState({ status: STATUS.ERROR, error: friendlyError(err, feed), percent: null });
  }

  if (available) {
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowDowngrade = false;
    updater.on('download-progress', (progress) => setState({ percent: Math.round(progress?.percent ?? 0) }));
    updater.on('error', (err) => {
      if (state.status === STATUS.DOWNLOADING || state.status === STATUS.INSTALLING) {
        fail(err, 'instalar');
      }
    });
  }

  function info() {
    return {
      available,
      version: currentVersion,
      repo: feed ? `${feed.owner}/${feed.repo}` : null,
      releasesUrl: feed && !needsToken ? `https://github.com/${feed.owner}/${feed.repo}/releases/latest` : null,
      installerUrl: feed && !needsToken
        ? `https://github.com/${feed.owner}/${feed.repo}/releases/latest/download/${INSTALLER_NAME}`
        : null,
      needsToken,
      hasToken,
      ...state,
    };
  }

  function runInstaller() {
    try {
      updater.quitAndInstall(true, true);
    } catch (err) {
      fail(err, 'instalar');
      return;
    }
    // Normalmente o app fecha antes disso; se não fechou, libera a tela para tentar de novo.
    delay(() => {
      if (state.status === STATUS.INSTALLING) {
        fail(new Error('o instalador não conseguiu fechar o app. Tente de novo ou reinicie o app.'), 'instalar');
      }
    }, INSTALL_WATCHDOG_MS);
  }

  function assertReady() {
    if (!available) {
      throw new UpdateError('A atualização só funciona no app instalado pelo instalador (não no npm start nem no portátil).');
    }
    if (BUSY.has(state.status)) {
      throw new UpdateError('Já tem uma atualização em andamento. Aguarde.');
    }
    const token = needsToken ? tokenStore.get() : null;
    if (needsToken && !token) {
      throw new UpdateError('Cadastre antes o token do GitHub.');
    }
    return token;
  }

  function setToken(value) {
    if (BUSY.has(state.status)) {
      throw new UpdateError('Aguarde a atualização em andamento terminar.');
    }
    const token = validateUpdateToken(value);
    tokenStore.set(token);
    hasToken = Boolean(token);
    state = INITIAL_STATE;
    return info();
  }

  async function check() {
    const token = assertReady();
    setState({ status: STATUS.CHECKING, error: null, percent: null });
    let found = null;
    const onAvailable = (updateInfo) => { found = updateInfo; };
    try {
      updater.setFeedURL(needsToken
        ? { provider: 'github', owner: feed.owner, repo: feed.repo, private: true, token }
        : { provider: 'github', owner: feed.owner, repo: feed.repo });
      updater.once('update-available', onAvailable);
      const result = await updater.checkForUpdates();
      setState(found
        ? { status: STATUS.AVAILABLE, latest: found.version, notes: releaseNotesText(found.releaseNotes) }
        : { status: STATUS.CURRENT, latest: result?.updateInfo?.version ?? null, notes: null });
    } catch (err) {
      logger.warn('Falha ao procurar atualização:', err?.message ?? err);
      setState({ status: STATUS.ERROR, error: friendlyError(err, feed) });
    } finally {
      updater.removeListener('update-available', onAvailable);
    }
    return info();
  }

  /**
   * Baixa e instala. Responde logo (o download leva um tempo): a página acompanha
   * por info().percent e, ao terminar, o app fecha, instala e abre de novo sozinho.
   */
  function install() {
    assertReady();
    if (state.status !== STATUS.AVAILABLE) {
      throw new UpdateError('Procure a atualização primeiro.');
    }
    setState({ status: STATUS.DOWNLOADING, percent: 0, error: null });
    Promise.resolve()
      .then(() => updater.downloadUpdate())
      .then(() => {
        setState({ status: STATUS.INSTALLING, percent: 100 });
        delay(runInstaller, RESTART_DELAY_MS);
      })
      .catch((err) => fail(err, 'baixar'));
    return info();
  }

  /**
   * Verificação em segundo plano (ao abrir o app e de tempos em tempos): só procura,
   * nunca instala sozinho. Não faz nada se não dá para atualizar, se já está ocupado
   * ou se já achou uma versão nova.
   */
  async function autoCheck() {
    const blocked = !available || BUSY.has(state.status) || state.status === STATUS.AVAILABLE
      || (needsToken && !tokenStore.get());
    return blocked ? info() : check();
  }

  return Object.freeze({ info, setToken, check, install, autoCheck });
}

module.exports = {
  STATUS,
  TOKEN_LIMITS,
  UpdateError,
  createUpdater,
  friendlyError,
  parseFeedConfig,
  releaseNotesText,
  validateUpdateToken,
};
