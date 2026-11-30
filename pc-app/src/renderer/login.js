'use strict';

/** Login da página de configuração pela rede. */
(function login() {
  const form = document.getElementById('login-form');
  const password = document.getElementById('login-password');
  const submit = document.getElementById('login-submit');
  const message = document.getElementById('login-message');

  function say(text, kind = 'info') {
    message.textContent = text;
    message.dataset.kind = kind;
  }

  async function request(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { 'Content-Type': 'application/json', 'X-TV-Painel': '1' },
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  }

  async function checkSession() {
    try {
      const { body } = await request('/api/session', { method: 'GET' });
      if (body?.data?.authenticated) {
        window.location.replace('/');
        return;
      }
      if (body && !body.data.hasPassword) {
        say('Ainda não há senha. Crie uma no app do PC controlador, na aba Sistema.', 'error');
      }
    } catch {
      say('Sem conexão com o PC controlador.', 'error');
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    say('Entrando…');
    try {
      const { body } = await request('/api/login', {
        method: 'POST',
        body: JSON.stringify({ password: password.value }),
      });
      if (body?.ok) {
        window.location.replace('/');
        return;
      }
      say(body?.error ?? 'Não foi possível entrar.', 'error');
      password.select();
    } catch {
      say('Sem conexão com o PC controlador. Ele está ligado e com o TV Painel aberto?', 'error');
    } finally {
      submit.disabled = false;
    }
  });

  checkSession();
})();
