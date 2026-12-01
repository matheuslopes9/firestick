'use strict';

/** Aba "Sistema": página de configuração pela rede (senha, porta) e iniciar com o Windows. */
(function exposeSystemPanel() {
  const { h, run, toast } = window.TvUi;

  function create() {
    const $ = (id) => document.getElementById(id);
    const el = {
      webTvBadge: $('webtv-badge'),
      webTvLead: $('webtv-lead'),
      webTvUrls: $('webtv-urls'),
      webTvError: $('webtv-error'),
      webTvEnabled: $('webtv-enabled'),
      webTvPortForm: $('webtv-port-form'),
      webTvPort: $('webtv-port'),
      remoteBadge: $('remote-badge'),
      remoteLead: $('remote-lead'),
      urls: $('remote-urls'),
      secureLead: $('remote-secure-lead'),
      secureUrls: $('remote-secure-urls'),
      remoteError: $('remote-error'),
      remoteEnabled: $('remote-enabled'),
      portForm: $('remote-port-form'),
      port: $('remote-port'),
      hostForm: $('remote-host-form'),
      host: $('remote-host'),
      hostClear: $('remote-host-clear'),
      hostIp: $('remote-host-ip'),
      passwordForm: $('remote-password-form'),
      passwordTitle: $('password-title'),
      currentField: $('password-current-field'),
      current: $('password-current'),
      next: $('password-next'),
      confirm: $('password-confirm'),
      startupBadge: $('startup-badge'),
      startupEnabled: $('startup-enabled'),
      startupWarn: $('startup-warn'),
      settingsDir: $('settings-dir'),
      logout: $('web-logout'),
      updateBadge: $('update-badge'),
      updateVersion: $('update-version'),
      updateRepoLine: $('update-repo-line'),
      updateRepo: $('update-repo'),
      updateStatus: $('update-status'),
      updateProgress: $('update-progress'),
      updateNotes: $('update-notes'),
      updateWarn: $('update-warn'),
      updateCheck: $('update-check'),
      updateInstall: $('update-install'),
      tokenForm: $('update-token-form'),
      token: $('update-token'),
      tokenTag: $('update-token-tag'),
      tokenClear: $('update-token-clear'),
      download: $('update-download'),
      downloadList: $('update-download-list'),
    };
    const UPDATE_POLL_MS = 1000;
    const RESTART_POLL_MS = 3000;
    let updatePoll = null;
    const viewingRemotely = window.tv.isRemote === true;

    function setBadge(node, kind, text) {
      node.dataset.kind = kind;
      node.textContent = text;
    }

    function setWarning(node, text) {
      node.textContent = text ?? '';
      node.hidden = !text;
    }

    function urlItem(url) {
      return h('li', { class: 'url-item' },
        h('code', {}, url),
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          onclick: () => run(() => window.tv.writeClipboard(url), 'Endereço copiado.'),
        }, 'Copiar'));
    }

    function renderRemote(remote) {
      if (remote.running) {
        setBadge(el.remoteBadge, remote.hasPassword ? 'ok' : 'paused', remote.hasPassword ? 'LIGADA' : 'SEM SENHA');
      } else {
        setBadge(el.remoteBadge, remote.error ? 'live' : 'idle', remote.error ? 'ERRO' : 'DESLIGADA');
      }
      el.remoteLead.textContent = remote.hasPassword
        ? 'Abra um destes endereços no navegador de qualquer computador da rede e entre com a senha:'
        : 'Crie uma senha abaixo para liberar o acesso. Depois abra um destes endereços em outro computador da rede:';
      el.remoteLead.hidden = !remote.running;
      el.urls.replaceChildren(...remote.urls.map(urlItem));
      el.urls.hidden = remote.urls.length === 0;
      const secureUrls = remote.secureUrls ?? [];
      el.secureUrls.replaceChildren(...secureUrls.map(urlItem));
      el.secureUrls.hidden = secureUrls.length === 0;
      el.secureLead.hidden = secureUrls.length === 0;
      setWarning(el.remoteError, remote.error ?? (!remote.enabled ? 'A página pela rede está desligada.' : null));
      el.remoteEnabled.checked = remote.enabled;
      if (document.activeElement !== el.port) {
        el.port.value = remote.port;
      }
      if (document.activeElement !== el.host) {
        el.host.value = remote.customHost ?? '';
      }
      el.hostClear.hidden = !remote.customHost;
      el.hostIp.textContent = remote.ips?.length ? remote.ips.join(' ou ') : 'o IP deste PC';
      el.passwordTitle.textContent = remote.hasPassword ? 'Trocar a senha' : 'Criar a senha de acesso';
      el.currentField.hidden = !(viewingRemotely && remote.hasPassword);
      el.current.required = !el.currentField.hidden;
    }

    function renderWebTv(webTv) {
      if (webTv.running) {
        setBadge(el.webTvBadge, 'ok', 'LIGADA');
      } else {
        setBadge(el.webTvBadge, webTv.error ? 'live' : 'idle', webTv.error ? 'ERRO' : 'DESLIGADA');
      }
      el.webTvLead.hidden = !webTv.running;
      el.webTvUrls.replaceChildren(...webTv.urls.map(urlItem));
      el.webTvUrls.hidden = webTv.urls.length === 0;
      setWarning(el.webTvError, webTv.error ?? (!webTv.enabled ? 'Desligada: as TVs pelo navegador não recebem nada.' : null));
      el.webTvEnabled.checked = webTv.enabled;
      if (document.activeElement !== el.webTvPort) {
        el.webTvPort.value = webTv.port;
      }
    }

    function renderStartup(autostart) {
      el.startupEnabled.disabled = !autostart.available;
      el.startupEnabled.checked = autostart.enabled;
      if (!autostart.available) {
        setBadge(el.startupBadge, 'idle', 'INDISPONÍVEL');
        setWarning(el.startupWarn, 'Só funciona no app instalado (não no modo de desenvolvimento).');
        return;
      }
      if (autostart.blocked) {
        setBadge(el.startupBadge, 'paused', 'BLOQUEADO');
        setWarning(el.startupWarn, 'Está desativado no Gerenciador de Tarefas → Aplicativos de inicialização. Ative o “TV Painel Controle” por lá.');
        return;
      }
      setBadge(el.startupBadge, autostart.enabled ? 'ok' : 'idle', autostart.enabled ? 'LIGADO' : 'DESLIGADO');
      setWarning(el.startupWarn, autostart.stale
        ? 'A inicialização aponta para outra cópia do app (instalação antiga). Desligue e ligue de novo para corrigir.'
        : null);
    }

    /** status do src/updater.js → [tipo do selo, texto do selo, frase]. */
    function updateSummary(updates) {
      switch (updates.status) {
        case 'checking': return ['paused', 'PROCURANDO', 'Consultando o GitHub…'];
        case 'available': return ['ok', `NOVA ${updates.latest}`, `A versão ${updates.latest} está disponível.`];
        case 'current': return ['ok', 'EM DIA', `Você já está na versão mais recente${updates.latest ? ` (${updates.latest})` : ''}.`];
        case 'downloading': return ['paused', 'BAIXANDO', `Baixando a versão ${updates.latest}… ${updates.percent ?? 0}%`];
        case 'installing': return ['paused', 'INSTALANDO', 'Instalando. O app fecha e abre de novo sozinho em instantes…'];
        case 'error': return ['live', 'ERRO', null];
        default: return ['idle', updates.needsToken && !updates.hasToken ? 'SEM TOKEN' : 'NÃO VERIFICADO', null];
      }
    }

    function renderUpdates(updates) {
      el.updateVersion.textContent = updates.version;
      el.updateRepoLine.hidden = !updates.repo;
      el.updateRepo.textContent = updates.repo ?? '';
      // Repositório de versões público: nenhum token. O formulário só aparece se for privado.
      el.tokenForm.hidden = !updates.needsToken;
      el.download.hidden = !updates.installerUrl;
      if (updates.installerUrl && el.downloadList.dataset.url !== updates.installerUrl) {
        el.downloadList.dataset.url = updates.installerUrl;
        el.downloadList.replaceChildren(urlItem(updates.installerUrl));
      }
      el.tokenTag.textContent = updates.hasToken ? 'cadastrado' : 'não cadastrado';
      el.tokenClear.hidden = !updates.hasToken;
      el.token.placeholder = updates.hasToken ? 'cole outro para trocar' : 'github_pat_…';

      if (!updates.available) {
        setBadge(el.updateBadge, 'idle', 'INDISPONÍVEL');
        setWarning(el.updateWarn, 'Só funciona no app instalado pelo instalador (não no modo de desenvolvimento nem no portátil).');
        el.updateCheck.disabled = true;
        el.updateInstall.hidden = true;
        el.updateStatus.hidden = true;
        el.updateProgress.hidden = true;
        el.updateNotes.hidden = true;
        return;
      }
      const [kind, badge, sentence] = updateSummary(updates);
      const busy = ['checking', 'downloading', 'installing'].includes(updates.status);
      setBadge(el.updateBadge, kind, badge);
      el.updateStatus.textContent = sentence ?? '';
      el.updateStatus.hidden = !sentence;
      setWarning(el.updateWarn, updates.error);
      el.updateProgress.hidden = !['downloading', 'installing'].includes(updates.status);
      el.updateProgress.value = updates.percent ?? 0;
      el.updateNotes.textContent = updates.notes ?? '';
      el.updateNotes.hidden = !(updates.status === 'available' && updates.notes);
      el.updateCheck.disabled = busy || (updates.needsToken && !updates.hasToken);
      el.updateInstall.hidden = updates.status !== 'available';
      el.updateInstall.disabled = busy;
      if (busy) {
        startUpdatePoll(updates.status);
      }
    }

    /** Durante o download a página consulta o andamento; na instalação, espera o app voltar. */
    function startUpdatePoll(status) {
      if (updatePoll) {
        return;
      }
      if (status === 'installing') {
        // No próprio PC o app simplesmente fecha e reabre; pela rede a página espera ele voltar.
        if (viewingRemotely) {
          waitForRestart();
        }
        return;
      }
      updatePoll = setInterval(async () => {
        try {
          const updates = await window.tv.getUpdate();
          if (!['checking', 'downloading'].includes(updates.status)) {
            clearInterval(updatePoll);
            updatePoll = null;
          }
          renderUpdates(updates);
        } catch {
          // o app fechou para instalar: a página espera ele voltar
          clearInterval(updatePoll);
          updatePoll = null;
          if (viewingRemotely) {
            waitForRestart();
          }
        }
      }, UPDATE_POLL_MS);
    }

    /** Pela rede: o app reabre com a versão nova e as sessões zeradas, então recarrega (vai ao login). */
    function waitForRestart() {
      setBadge(el.updateBadge, 'paused', 'REINICIANDO');
      el.updateStatus.hidden = false;
      el.updateStatus.textContent = 'Instalando a versão nova. Esta página recarrega sozinha quando o app voltar (cerca de 1 minuto).';
      let wentDown = false;
      updatePoll = setInterval(async () => {
        try {
          const res = await fetch('/api/session', { cache: 'no-store' });
          if (res.ok && wentDown) {
            clearInterval(updatePoll);
            window.location.reload();
            return;
          }
          if (res.ok) {
            // Ainda no ar: se o instalador falhou, o app sai de "instalando" e a tela mostra o erro.
            const updates = await window.tv.getUpdate();
            if (updates.status !== 'installing') {
              clearInterval(updatePoll);
              updatePoll = null;
              renderUpdates(updates);
            }
          }
        } catch {
          wentDown = true;
        }
      }, RESTART_POLL_MS);
    }

    function render(info) {
      renderRemote(info.remote);
      renderWebTv(info.webTv);
      renderStartup(info.autostart);
      renderUpdates(info.updates);
      el.settingsDir.textContent = info.settingsDir;
    }

    async function refresh() {
      const info = await run(() => window.tv.getSystem());
      if (info) {
        render(info);
      }
    }

    async function apply(action, message) {
      const info = await run(action, message);
      if (info) {
        render(info);
      }
      return info;
    }

    el.remoteEnabled.addEventListener('change', () => {
      const enabled = el.remoteEnabled.checked;
      apply(() => window.tv.setRemoteAccess({ enabled }), enabled ? 'Página pela rede ligada.' : 'Página pela rede desligada.')
        .then((info) => { if (!info) refresh(); });
    });

    el.webTvEnabled.addEventListener('change', () => {
      const enabled = el.webTvEnabled.checked;
      apply(() => window.tv.setWebTv({ enabled }), enabled ? 'TV pelo navegador ligada.' : 'TV pelo navegador desligada.')
        .then((info) => { if (!info) refresh(); });
    });

    el.webTvPortForm.addEventListener('submit', (event) => {
      event.preventDefault();
      apply(() => window.tv.setWebTv({ port: Number(el.webTvPort.value) }),
        `Agora na porta ${el.webTvPort.value}. Abra o endereço novo nas TVs.`);
    });

    el.portForm.addEventListener('submit', (event) => {
      event.preventDefault();
      apply(() => window.tv.setRemoteAccess({ port: Number(el.port.value) }), `Página agora na porta ${el.port.value}.`);
    });

    async function saveHost(value) {
      const info = await apply(() => window.tv.setRemoteHost(value), value
        ? 'Endereço salvo. Ele funciona assim que o DNS apontar para este PC.'
        : 'Endereço personalizado removido.');
      if (info) {
        el.host.value = info.remote.customHost ?? '';
      }
    }

    el.hostForm.addEventListener('submit', (event) => {
      event.preventDefault();
      saveHost(el.host.value.trim());
    });
    el.hostClear.addEventListener('click', () => saveHost(''));

    el.passwordForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (el.next.value !== el.confirm.value) {
        toast('As duas senhas novas não são iguais.', 'error');
        return;
      }
      const info = await apply(
        () => window.tv.setRemotePassword({ current: el.current.value, next: el.next.value }),
        'Senha salva. Quem estava conectado pela rede vai precisar entrar de novo.',
      );
      if (info) {
        el.passwordForm.reset();
      }
    });

    el.startupEnabled.addEventListener('change', () => {
      const enabled = el.startupEnabled.checked;
      apply(() => window.tv.setAutostart(enabled), enabled ? 'O TV Painel vai abrir junto com o Windows.' : 'Não abre mais com o Windows.')
        .then((info) => { if (!info) refresh(); });
    });

    el.logout.addEventListener('click', () => window.tv.logout?.());

    async function saveToken(value) {
      const info = await apply(() => window.tv.setUpdateToken(value), value
        ? 'Token salvo. Agora é só procurar a atualização.'
        : 'Token removido.');
      if (info) {
        el.token.value = '';
      }
    }

    el.tokenForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = el.token.value.trim();
      if (!value) {
        toast('Cole o token do GitHub no campo.', 'error');
        return;
      }
      saveToken(value);
    });
    el.tokenClear.addEventListener('click', () => saveToken(''));

    el.updateCheck.addEventListener('click', () => {
      setBadge(el.updateBadge, 'paused', 'PROCURANDO');
      el.updateCheck.disabled = true;
      apply(() => window.tv.checkUpdate()).then((info) => { if (!info) refresh(); });
    });

    el.updateInstall.addEventListener('click', () => {
      const ok = window.confirm('Atualizar agora? O app fecha por cerca de 1 minuto: a transmissão e os painéis dos monitores param e voltam sozinhos.');
      if (!ok) {
        return;
      }
      el.updateInstall.disabled = true;
      apply(() => window.tv.installUpdate().then(() => window.tv.getSystem()), 'Baixando a atualização…');
    });

    return Object.freeze({ refresh });
  }

  window.SystemPanel = Object.freeze({ create });
})();
