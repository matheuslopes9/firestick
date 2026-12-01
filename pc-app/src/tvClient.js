'use strict';

const DEFAULT_TIMEOUT_MS = 5000;
const CAST_TIMEOUT_MS = 20000;
const FRAME_TIMEOUT_MS = 10000;
/** A imagem de descanso tem até alguns MB: o Firestick leva um tempo para receber e gravar. */
const IDLE_TIMEOUT_MS = 30000;

class TvError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'TvError';
    this.status = status;
  }
}

function describeNetworkError(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return 'tempo esgotado';
  }
  return err?.cause?.code ?? err?.message ?? 'erro de rede';
}

/** Cliente da API HTTP do app da TV (envelope {ok, data, error}). */
function createTvClient({ host, port, token }, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const baseUrl = `http://${host}:${port}`;

  async function request(method, path, body, timeout = timeoutMs) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-TV-Token': token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      throw new TvError(`Não foi possível falar com a TV em ${host}:${port} (${describeNetworkError(err)}).`, 0);
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new TvError(`Resposta inesperada da TV (HTTP ${response.status}).`, response.status);
    }

    if (response.status === 401) {
      throw new TvError('Código da TV incorreto. Aperte ☰ no controle para ver o código.', 401);
    }
    if (!response.ok || !payload?.ok) {
      throw new TvError(payload?.error ?? `Erro HTTP ${response.status}.`, response.status);
    }
    return payload.data;
  }

  return Object.freeze({
    ping: () => request('GET', '/api/ping'),
    status: () => request('GET', '/api/status'),
    setPanels: (panels) => request('POST', '/api/panels', panels),
    show: (url) => request('POST', '/api/show', { url }),
    resume: () => request('POST', '/api/resume', {}),
    reload: () => request('POST', '/api/reload', {}),
    step: (delta) => request('POST', '/api/step', { delta }),
    pause: (paused) => request('POST', '/api/pause', { paused }),
    showScreen: (index) => request('POST', '/api/screen', { index }),
    paneFrame: (pane) => request('POST', '/api/pane/frame', { pane }, FRAME_TIMEOUT_MS),
    paneInput: (input) => request('POST', '/api/pane/input', input),
    paneCopy: (pane) => request('POST', '/api/pane/copy', { pane }),
    castOffer: (sdp) => request('POST', '/api/cast/offer', { sdp }, CAST_TIMEOUT_MS),
    castStop: () => request('POST', '/api/cast/stop', {}),
    /** Ajuste horizontal/vertical da imagem; guide mostra a moldura de referência na TV. */
    setDisplay: ({ horizontal, vertical, guide = true }) => request('POST', '/api/display', { horizontal, vertical, guide }),
    /** Tela de descanso: id + JPEG em base64 (ou id/data null para voltar à tela padrão). */
    setIdle: ({ id, fit, data }) => request('POST', '/api/idle', { id, fit, data }, IDLE_TIMEOUT_MS),
  });
}

module.exports = { createTvClient, TvError };
