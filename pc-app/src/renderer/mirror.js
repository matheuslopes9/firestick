'use strict';

/** Mostra ao vivo a tela/janela do PC escolhida na aba Transmitir (sem rede: é o mesmo PC). */
(async function startMirror() {
  const sourceId = new URLSearchParams(location.search).get('source') ?? '';
  const message = document.getElementById('message');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: 3840,
          maxHeight: 2160,
          maxFrameRate: 60,
        },
      },
    });
    document.getElementById('video').srcObject = stream;
  } catch (err) {
    message.hidden = false;
    message.textContent = `Não foi possível espelhar: ${err.message}`;
  }
})();
