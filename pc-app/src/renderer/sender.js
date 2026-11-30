'use strict';

/**
 * Envia a tela/janela escolhida para a TV via WebRTC.
 * A sinalização usa a API da TV (oferta → resposta SDP), sem servidor intermediário.
 */
(function exposeScreenSender() {
  const ICE_GATHER_TIMEOUT_MS = 3000;
  const DISCONNECT_GRACE_MS = 4000;
  const MAX_FRAME_RATE = 30;
  /**
   * Nítido: prioriza texto, mas em 'balanced' (antes 'maintain-resolution' derrubava
   * o fps quando o codificador não dava conta, o que parecia "câmera lenta").
   * Fluido: menos pixels, mantém os 30 fps.
   */
  /*
   * minKbps/startKbps: piso e ponto de partida da estimativa de banda. Sem eles o
   * WebRTC começa em ~300 kbps e, com a oscilação de atraso típica de Wi-Fi, conclui
   * que há congestionamento e nunca sobe — resultado medido: 0,3 Mbps e 3–7 fps.
   */
  const QUALITY = Object.freeze({
    1080: { height: 1080, maxBitrate: 10_000_000, minKbps: 4000, startKbps: 6000, contentHint: 'detail', degradation: 'balanced' },
    720: { height: 720, maxBitrate: 6_000_000, minKbps: 2500, startKbps: 4000, contentHint: 'motion', degradation: 'maintain-framerate' },
  });

  const VIDEO_CODEC_RTPMAP = /^a=rtpmap:(\d+) (H264|VP8|VP9|AV1)\/90000/i;

  /**
   * Acrescenta x-google-{min,start,max}-bitrate aos codecs de vídeo da resposta da TV.
   * O Chromium que envia respeita esses parâmetros da descrição remota.
   */
  function applyBitrateFloor(sdp, { minKbps, startKbps, maxBitrate }) {
    const params = `x-google-min-bitrate=${minKbps};x-google-start-bitrate=${startKbps};x-google-max-bitrate=${Math.round(maxBitrate / 1000)}`;
    const lines = sdp.split('\r\n');
    const payloads = new Set(lines.map((line) => VIDEO_CODEC_RTPMAP.exec(line)?.[1]).filter(Boolean));
    if (payloads.size === 0) {
      return sdp;
    }
    const withFmtp = new Set();
    const updated = lines.map((line) => {
      const fmtp = /^a=fmtp:(\d+) (.*)$/.exec(line);
      if (fmtp && payloads.has(fmtp[1])) {
        withFmtp.add(fmtp[1]);
        return `a=fmtp:${fmtp[1]} ${fmtp[2]};${params}`;
      }
      return line;
    });
    return updated.flatMap((line) => {
      const pt = VIDEO_CODEC_RTPMAP.exec(line)?.[1];
      return pt && !withFmtp.has(pt) ? [line, `a=fmtp:${pt} ${params}`] : [line];
    }).join('\r\n');
  }

  /**
   * O Firestick decodifica H.264 em hardware; VP8/VP9 ficam como reserva.
   * setCodecPreferences() não serve aqui: o Electron só aceita codecs que ele
   * também sabe *receber*, e ele não decodifica H.264. Então reordenamos o H.264
   * para o topo da linha m=video só na oferta enviada à TV — a TV responde com
   * ele em primeiro e o envio passa a usá-lo.
   */
  function preferH264InSdp(sdp) {
    const lines = sdp.split('\r\n');
    const h264Payloads = new Set(lines
      .map((line) => /^a=rtpmap:(\d+) H264\/90000/i.exec(line))
      .filter(Boolean)
      .map((match) => match[1]));
    if (h264Payloads.size === 0) {
      return sdp;
    }
    return lines.map((line) => {
      if (!line.startsWith('m=video ')) {
        return line;
      }
      const parts = line.split(' ');
      const header = parts.slice(0, 3);
      const payloads = parts.slice(3);
      const preferred = payloads.filter((pt) => h264Payloads.has(pt));
      const others = payloads.filter((pt) => !h264Payloads.has(pt));
      return [...header, ...preferred, ...others].join(' ');
    }).join('\r\n');
  }

  function waitIceGathering(pc) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS);
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  async function tuneSender(sender, profile) {
    const params = sender.getParameters();
    const encodings = params.encodings?.length ? params.encodings : [{}];
    await sender.setParameters({
      ...params,
      encodings: encodings.map((encoding) => ({ ...encoding, maxBitrate: profile.maxBitrate, maxFramerate: MAX_FRAME_RATE })),
      degradationPreference: profile.degradation,
    });
  }

  /** Resumo do vídeo enviado: resolução, fps, codec, codificador e o que limita a qualidade. */
  function summarizeOutbound(report, previous) {
    let outbound = null;
    let remoteInbound = null;
    let pair = null;
    const codecs = {};
    report.forEach((stat) => {
      if (stat.type === 'outbound-rtp' && stat.kind === 'video') {
        outbound = stat;
      } else if (stat.type === 'remote-inbound-rtp' && stat.kind === 'video') {
        remoteInbound = stat;
      } else if (stat.type === 'candidate-pair' && stat.nominated && stat.state === 'succeeded') {
        pair = stat;
      } else if (stat.type === 'codec') {
        codecs[stat.id] = stat;
      }
    });
    if (!outbound) {
      return null;
    }
    const elapsed = previous ? outbound.timestamp - previous.timestamp : 0;
    return {
      width: outbound.frameWidth ?? 0,
      height: outbound.frameHeight ?? 0,
      fps: Math.round(outbound.framesPerSecond ?? 0),
      codec: codecs[outbound.codecId]?.mimeType?.replace('video/', '') ?? '?',
      encoder: outbound.encoderImplementation ?? '?',
      hardware: outbound.powerEfficientEncoder === true,
      limitation: outbound.qualityLimitationReason ?? 'none',
      kbps: elapsed > 0 ? Math.round(((outbound.bytesSent - previous.bytesSent) * 8) / elapsed) : 0,
      estimateKbps: pair?.availableOutgoingBitrate ? Math.round(pair.availableOutgoingBitrate / 1000) : null,
      rttMs: pair?.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
      lossPct: remoteInbound?.fractionLost != null ? Math.round(remoteInbound.fractionLost * 1000) / 10 : null,
      nacks: outbound.nackCount ?? 0,
      keyframeRequests: (outbound.pliCount ?? 0) + (outbound.firCount ?? 0),
      timestamp: outbound.timestamp,
      bytesSent: outbound.bytesSent,
    };
  }

  /**
   * @param {{ onState: (state: 'idle'|'connecting'|'live'|'error', detail?: string) => void }} options
   */
  function createSender({ onState }) {
    let pc = null;
    let stream = null;

    function release() {
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      if (pc) {
        pc.oniceconnectionstatechange = null;
        pc.close();
        pc = null;
      }
    }

    async function stop() {
      const wasActive = pc !== null;
      release();
      onState('idle');
      if (wasActive) {
        await window.tv.castStop().catch(() => {
          // A TV encerra sozinha quando a conexão cai; não há o que fazer aqui.
        });
      }
    }

    function watch(conn) {
      let graceTimer = null;
      const clearGrace = () => {
        clearTimeout(graceTimer);
        graceTimer = null;
      };
      conn.oniceconnectionstatechange = () => {
        const state = conn.iceConnectionState;
        if (state === 'connected' || state === 'completed') {
          clearGrace();
          onState('live');
        } else if (state === 'failed') {
          clearGrace();
          release();
          onState('error', 'A conexão com a TV caiu. Verifique se PC e TV estão na mesma rede.');
        } else if (state === 'closed') {
          clearGrace();
          release();
          onState('idle');
        } else if (state === 'disconnected' && !graceTimer) {
          // A TV encerrou (botão voltar) ou a rede oscilou: espera um pouco antes de desistir.
          graceTimer = setTimeout(() => {
            if (pc === conn && conn.iceConnectionState === 'disconnected') {
              release();
              onState('idle');
            }
          }, DISCONNECT_GRACE_MS);
        }
      };
    }

    async function start({ sourceId, audio, quality }) {
      release();
      onState('connecting');
      const profile = QUALITY[quality] ?? QUALITY[1080];
      try {
        await window.tv.selectCapture({ sourceId, audio });
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { max: MAX_FRAME_RATE }, height: { max: profile.height } },
          audio,
        });
        const [videoTrack] = stream.getVideoTracks();
        videoTrack.contentHint = profile.contentHint;
        videoTrack.addEventListener('ended', () => stop());
        await videoTrack.applyConstraints({ height: { max: profile.height }, frameRate: { max: MAX_FRAME_RATE } })
          .catch(() => { /* nem toda fonte aceita restrição; segue com o tamanho original */ });

        pc = new RTCPeerConnection({ iceServers: [] });
        watch(pc);
        const videoTransceiver = pc.addTransceiver(videoTrack, { direction: 'sendonly', streams: [stream] });
        stream.getAudioTracks().forEach((track) => pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] }));

        await pc.setLocalDescription(await pc.createOffer());
        await waitIceGathering(pc);
        const answer = await window.tv.castOffer(preferH264InSdp(pc.localDescription.sdp));
        await pc.setRemoteDescription({ type: 'answer', sdp: applyBitrateFloor(answer.sdp, profile) });
        await tuneSender(videoTransceiver.sender, profile).catch(() => {
          // Ajuste de bitrate é opcional; o padrão do WebRTC também funciona.
        });
      } catch (err) {
        release();
        onState('error', err?.message ?? String(err));
      }
    }

    let previousStats = null;

    async function stats() {
      if (!pc) {
        previousStats = null;
        return null;
      }
      const summary = summarizeOutbound(await pc.getStats(), previousStats);
      previousStats = summary;
      return summary;
    }

    return Object.freeze({ start, stop, stats, isActive: () => pc !== null });
  }

  window.ScreenSender = Object.freeze({ createSender, preferH264InSdp, applyBitrateFloor, summarizeOutbound });
})();
