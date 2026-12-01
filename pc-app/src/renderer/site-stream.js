'use strict';

/**
 * Janela escondida do PC controlador: captura a janela (também escondida) com o site
 * que não abre em iframe e envia para a TV pelo navegador por WebRTC. O processo
 * principal chama siteStream.start(id) → oferta, e siteStream.answer(sdp).
 */
(function exposeSiteStream() {
  const { preferH264InSdp, applyBitrateFloor } = window.ScreenSender;
  const ICE_GATHER_TIMEOUT_MS = 3000;
  /** Painéis têm muito texto: prioriza nitidez; 30 fps sobra para dashboards. */
  const PROFILE = Object.freeze({ maxBitrate: 8_000_000, minKbps: 2500, startKbps: 5000, maxFramerate: 30 });
  let pc = null;
  let stream = null;
  let videoSender = null;

  function close() {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    pc?.close();
    pc = null;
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

  async function start(sourceId) {
    close();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: sourceId,
          maxWidth: 1920,
          maxHeight: 1080,
          maxFrameRate: PROFILE.maxFramerate,
        },
      },
    });
    const [track] = stream.getVideoTracks();
    track.contentHint = 'detail';
    const conn = new RTCPeerConnection({ iceServers: [] });
    pc = conn;
    conn.oniceconnectionstatechange = () => {
      if (conn === pc && (conn.iceConnectionState === 'failed' || conn.iceConnectionState === 'closed')) {
        document.title = `ended-${Date.now()}`;
      }
    };
    videoSender = conn.addTransceiver(track, { direction: 'sendonly', streams: [stream] }).sender;
    await conn.setLocalDescription(await conn.createOffer());
    await waitIceGathering(conn);
    return preferH264InSdp(conn.localDescription.sdp);
  }

  async function answer(sdp) {
    if (!pc) {
      throw new Error('transmissão do site já encerrada');
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: applyBitrateFloor(sdp, PROFILE) });
    const params = videoSender.getParameters();
    const encodings = params.encodings?.length ? params.encodings : [{}];
    await videoSender.setParameters({
      ...params,
      encodings: encodings.map((encoding) => ({ ...encoding, maxBitrate: PROFILE.maxBitrate, maxFramerate: PROFILE.maxFramerate })),
      degradationPreference: 'maintain-resolution',
    }).catch(() => { /* ajuste opcional */ });
    return true;
  }

  window.siteStream = Object.freeze({ start, answer, stop: close });
})();
