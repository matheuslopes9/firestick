'use strict';

/**
 * Monitor do PC recebendo a tela de outro computador (página web em https → WebRTC).
 * O processo principal chama window.acceptOffer(sdp) e recebe a resposta; quando a
 * conexão termina, o título vira "ended" e o monitor volta ao rodízio.
 */
(function exposeReceiver() {
  const ICE_GATHER_TIMEOUT_MS = 3000;
  const DISCONNECT_GRACE_MS = 5000;
  const video = document.getElementById('video');
  let pc = null;
  let graceTimer = null;

  function end() {
    clearTimeout(graceTimer);
    pc?.close();
    pc = null;
    document.title = 'ended';
  }

  function waitIceGathering(conn) {
    return new Promise((resolve) => {
      if (conn.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS);
      conn.addEventListener('icegatheringstatechange', () => {
        if (conn.iceGatheringState === 'complete') {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  window.acceptOffer = async (sdp) => {
    const conn = new RTCPeerConnection({ iceServers: [] });
    pc = conn;
    conn.ontrack = (event) => {
      video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      video.play().catch(() => {
        video.muted = true;
        video.play();
      });
    };
    conn.oniceconnectionstatechange = () => {
      const state = conn.iceConnectionState;
      if (state === 'connected' || state === 'completed') {
        clearTimeout(graceTimer);
      } else if (state === 'failed' || state === 'closed') {
        end();
      } else if (state === 'disconnected') {
        clearTimeout(graceTimer);
        graceTimer = setTimeout(end, DISCONNECT_GRACE_MS);
      }
    };
    await conn.setRemoteDescription({ type: 'offer', sdp });
    await conn.setLocalDescription(await conn.createAnswer());
    await waitIceGathering(conn);
    return conn.localDescription.sdp;
  };
})();
