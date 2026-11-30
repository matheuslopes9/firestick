package com.tvpainel.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Color;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Recebe a tela do PC via WebRTC numa WebView dedicada (assets/receiver.html).
 * A sinalização é feita pela API HTTP: o PC manda a oferta SDP e recebe a resposta.
 */
final class CastController {

    interface Listener {
        /** Chamado na thread de UI quando a transmissão começa ou termina. */
        void onCastActive(boolean active);
    }

    static final String RECEIVER_URL = "https://appassets.androidplatform.net/assets/receiver.html";
    private static final long ANSWER_TIMEOUT_MS = 15_000L;

    private final WebView webView;
    private final Listener listener;
    private static final int MAX_STATS_LENGTH = 4096;

    private final Map<String, PendingAnswer> pending = new ConcurrentHashMap<>();
    private volatile boolean pageReady;
    private volatile String statsJson;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    CastController(Context context, Listener listener) {
        this.listener = listener;
        this.webView = new WebView(context);

        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(context))
                .build();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);

        webView.setBackgroundColor(Color.BLACK);
        webView.setFocusable(false);
        webView.addJavascriptInterface(new Bridge(), "TvBridge");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return true; // o receptor nunca navega para outro lugar
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = RECEIVER_URL.equals(url);
            }
        });
        webView.loadUrl(RECEIVER_URL);
    }

    View view() {
        return webView;
    }

    /** Bloqueia a thread chamadora (servidor HTTP) até o receptor gerar a resposta SDP. */
    String acceptOffer(String sdp) throws InterruptedException {
        if (!pageReady) {
            throw new TvException("Receptor de vídeo ainda carregando; tente de novo em instantes.");
        }
        String id = UUID.randomUUID().toString();
        PendingAnswer answer = new PendingAnswer();
        pending.put(id, answer);
        String script = "window.tvReceiver.acceptOffer(" + JSONObject.quote(id) + ","
                + JSONObject.quote(sdp) + ")";
        try {
            MainThread.post(() -> webView.evaluateJavascript(script, null));
            if (!answer.done.await(ANSWER_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                throw new TvException("A TV não respondeu à transmissão a tempo.");
            }
        } finally {
            pending.remove(id);
        }
        if (answer.error != null) {
            throw new TvException("A TV recusou a transmissão: " + answer.error);
        }
        return answer.sdp;
    }

    void stop() {
        MainThread.post(() -> webView.evaluateJavascript(
                "window.tvReceiver && window.tvReceiver.stop()", null));
    }

    void destroy() {
        webView.destroy();
    }

    /** Últimas estatísticas do vídeo recebido (fps, codec, decodificador...), ou null. */
    JSONObject latestStats() {
        String raw = statsJson;
        if (raw == null) {
            return null;
        }
        try {
            return new JSONObject(raw);
        } catch (org.json.JSONException e) {
            return null;
        }
    }

    private static final class PendingAnswer {
        final CountDownLatch done = new CountDownLatch(1);
        volatile String sdp;
        volatile String error;
    }

    /** Ponte chamada pelo JavaScript do receptor (roda numa thread do WebView). */
    private final class Bridge {
        @JavascriptInterface
        public void onAnswer(String id, String sdp) {
            PendingAnswer answer = pending.get(id);
            if (answer != null) {
                answer.sdp = sdp;
                answer.done.countDown();
            }
        }

        @JavascriptInterface
        public void onError(String id, String message) {
            PendingAnswer answer = pending.get(id);
            if (answer != null) {
                answer.error = message;
                answer.done.countDown();
            }
        }

        @JavascriptInterface
        public void onStats(String json) {
            if (json != null && json.length() <= MAX_STATS_LENGTH) {
                statsJson = json;
            }
        }

        @JavascriptInterface
        public void onState(String state) {
            boolean active = "active".equals(state);
            if (!active) {
                statsJson = null;
            }
            MainThread.post(() -> listener.onCastActive(active));
        }
    }
}
