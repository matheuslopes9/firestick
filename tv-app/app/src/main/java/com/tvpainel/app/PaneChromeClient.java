package com.tvpainel.app;

import android.view.View;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

/**
 * Libera a tela cheia pedida pela página (requestFullscreen: "modo TV" de dashboards, vídeos).
 * Sem um cliente que trate onShowCustomView, a WebView recusa o pedido em silêncio.
 * As caixas de diálogo continuam suprimidas: numa TV sem ninguém por perto, um alert()
 * deixaria o painel travado.
 */
final class PaneChromeClient extends WebChromeClient {

    interface Fullscreen {
        void enter(View view, CustomViewCallback callback);

        void exit();
    }

    private final Fullscreen fullscreen;

    PaneChromeClient(Fullscreen fullscreen) {
        this.fullscreen = fullscreen;
    }

    @Override
    public void onShowCustomView(View view, CustomViewCallback callback) {
        fullscreen.enter(view, callback);
    }

    @Override
    public void onHideCustomView() {
        fullscreen.exit();
    }

    @Override
    public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
        result.cancel();
        return true;
    }

    @Override
    public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
        result.cancel();
        return true;
    }

    @Override
    public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
        result.cancel();
        return true;
    }

    /** "Deseja sair da página?": sempre sai, para o rodízio não parar. */
    @Override
    public boolean onJsBeforeUnload(WebView view, String url, String message, JsResult result) {
        result.confirm();
        return true;
    }
}
