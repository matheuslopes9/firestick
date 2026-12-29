package com.tvpainel.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.InputDevice;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.Locale;

/**
 * Um painel web do layout. O Fire TV informa às páginas uma tela de só 960px
 * (1920px ÷ densidade 2), o que deixa tudo gigante e cortado. Aqui cada página
 * recebe uma "resolução virtual" de monitor (ex.: 1920px na tela cheia a 100%).
 * Só usar na thread de UI.
 */
final class PaneView {

    private static final String TAG = "PaneView";
    private static final long RETRY_AFTER_ERROR_MS = 30_000L;
    private static final int MIN_VIEWPORT_WIDTH = 320;
    private static final String BLANK = "about:blank";
    /** Clique por JavaScript: foco no campo sob o ponto + eventos de mouse/clique. Retorna "ok". */
    private static final String JS_TAP_SCRIPT = "(function(fx,fy){"
            + "var x=fx*window.innerWidth,y=fy*window.innerHeight;"
            + "var el=document.elementFromPoint(x,y);if(!el){return 'nada';}"
            + "while(el.shadowRoot){var inner=el.shadowRoot.elementFromPoint(x,y);if(!inner||inner===el){break;}el=inner;}"
            + "var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,view:window,button:0};"
            + "el.dispatchEvent(new MouseEvent('mousedown',o));"
            + "var f=el.closest('input,textarea,select,button,a,[contenteditable],[tabindex]');"
            + "if(f&&f.focus){f.focus();}"
            + "el.dispatchEvent(new MouseEvent('mouseup',o));"
            + "el.dispatchEvent(new MouseEvent('click',o));"
            + "return 'ok';})";
    private static final long[] KEYBOARD_HIDE_DELAYS_MS = {150L, 600L, 1500L};
    private static final int MAX_COPY_LENGTH = 10_000;
    /** Seleção do campo em foco (exceto senha) ou da página. */
    private static final String SELECTION_SCRIPT = "(function(){"
            + "var el=document.activeElement;"
            + "while(el&&el.shadowRoot&&el.shadowRoot.activeElement){el=el.shadowRoot.activeElement;}"
            + "if(el&&typeof el.selectionStart==='number'){"
            + "if(el.type==='password'){return '';}"
            + "return el.value.substring(el.selectionStart,el.selectionEnd);}"
            + "var s=window.getSelection();return s?String(s):'';})()";
    /** Insere texto no elemento em foco (inclusive dentro de shadow DOM). Retorna "ok" se conseguiu. */
    private static final String INSERT_TEXT_SCRIPT = "(function(t){"
            + "var el=document.activeElement;"
            + "while(el&&el.shadowRoot&&el.shadowRoot.activeElement){el=el.shadowRoot.activeElement;}"
            + "if(!el||el===document.body||el.tagName==='IFRAME'){return 'sem-foco';}"
            + "if(document.execCommand&&document.execCommand('insertText',false,t)){return 'ok';}"
            + "if('value' in el){var s=el.selectionStart,e=el.selectionEnd,v=el.value||'';"
            + "el.value=(typeof s==='number')?v.slice(0,s)+t+v.slice(e):v+t;"
            + "el.dispatchEvent(new Event('input',{bubbles:true}));return 'ok';}"
            + "return 'sem-campo';})";

    /** Espaço do painel: a WebView e, por cima, a página em tela cheia (só dentro do painel). */
    private final FrameLayout container;
    private final TvWebView webView;
    private final String fullscreenScript;
    private final float density;
    private final boolean documentStartSupported;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable retryTask = this::reload;

    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private String contentKey;
    private int zoom;
    private int widthPx;
    private String viewportScript = "";
    private ScriptHandler scriptHandler;

    @SuppressLint("SetJavaScriptEnabled")
    PaneView(Context context) {
        this.density = context.getResources().getDisplayMetrics().density;
        this.fullscreenScript = readAsset(context, "fullscreen.js");
        this.webView = new TvWebView(context);
        this.container = new FrameLayout(context);
        container.addView(webView, matchParent());
        this.documentStartSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setAllowFileAccess(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setBackgroundColor(Color.BLACK);
        webView.setWebChromeClient(new PaneChromeClient(new PaneChromeClient.Fullscreen() {
            @Override
            public void enter(View view, WebChromeClient.CustomViewCallback callback) {
                enterFullscreen(view, callback);
            }

            @Override
            public void exit() {
                exitFullscreen();
            }
        }));
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                // Reforço para WebViews sem DOCUMENT_START_SCRIPT (o script é idempotente).
                if (!viewportScript.isEmpty()) {
                    view.evaluateJavascript(viewportScript, null);
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int code, String description, String failingUrl) {
                Log.w(TAG, "Falha ao carregar " + failingUrl + ": " + description);
                handler.removeCallbacks(retryTask);
                handler.postDelayed(retryTask, RETRY_AFTER_ERROR_MS);
            }
        });
    }

    View view() {
        return container;
    }

    boolean isFullscreen() {
        return fullscreenView != null;
    }

    private void enterFullscreen(View view, WebChromeClient.CustomViewCallback callback) {
        if (fullscreenView != null) {
            callback.onCustomViewHidden();
            return;
        }
        fullscreenView = view;
        fullscreenCallback = callback;
        view.setBackgroundColor(Color.BLACK);
        container.addView(view, matchParent());
        view.requestFocus();
    }

    /** Sai da tela cheia, a pedido da página ou do app (e então avisa a página). */
    void exitFullscreen() {
        if (fullscreenView == null) {
            return;
        }
        View view = fullscreenView;
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenView = null; // antes do callback, que pode chamar este método de novo
        fullscreenCallback = null;
        boolean hadFocus = view.hasFocus();
        container.removeView(view);
        callback.onCustomViewHidden();
        if (hadFocus) {
            webView.requestFocus();
        }
    }

    /** Quem recebe teclas e rolagem: em tela cheia, a WebView de baixo ignora os eventos. */
    private View inputView() {
        return fullscreenView != null ? fullscreenView : webView;
    }

    private static FrameLayout.LayoutParams matchParent() {
        return new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
    }

    /** Mostra a URL com a resolução virtual calculada a partir da largura do painel. */
    void show(String url, int newZoom, int newWidthPx) {
        boolean viewportChanged = newZoom != zoom || newWidthPx != widthPx;
        if (viewportChanged) {
            zoom = newZoom;
            widthPx = newWidthPx;
            installViewport(buildViewportScript(viewportWidth(newWidthPx, newZoom), viewportScale(density, newZoom))
                    + "\n" + fullscreenScript);
        }
        if (viewportChanged || !url.equals(contentKey)) {
            exitFullscreen();
            contentKey = url;
            handler.removeCallbacks(retryTask);
            webView.loadUrl(url);
        }
    }

    /** HTML local (tela de boas-vindas), sem resolução virtual. */
    void showHtml(String html) {
        exitFullscreen();
        zoom = 0;
        widthPx = 0;
        installViewport("");
        contentKey = "html:" + html.hashCode();
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    /** Libera a página de um painel que saiu do layout. */
    void clear() {
        if (contentKey == null) {
            return;
        }
        exitFullscreen();
        contentKey = null;
        handler.removeCallbacks(retryTask);
        webView.loadUrl(BLANK);
    }

    void reload() {
        if (contentKey != null) {
            webView.reload();
        }
    }

    boolean goBack() {
        if (isFullscreen()) {
            exitFullscreen();
            return true;
        }
        if (webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return false;
    }

    boolean hasFocus() {
        return container.hasFocus();
    }

    // ---- Controle remoto (comandos do PC) ----------------------------------------------

    /**
     * Prepara um toque na posição (frações 0..1 do painel) e devolve as coordenadas
     * de tela para o {@link TouchInjector}. Chamar na thread de UI.
     */
    float[] prepareTap(float fx, float fy) {
        enterRemoteMode();
        inputView().requestFocus();
        int[] location = new int[2];
        container.getLocationOnScreen(location);
        return new float[]{location[0] + fx * container.getWidth(), location[1] + fy * container.getHeight()};
    }

    /**
     * Plano B do toque (se o sistema recusar a injeção): acha o elemento na posição,
     * dá foco a ele e dispara os eventos de clique pelo JavaScript.
     */
    void jsTap(float fx, float fy) {
        enterRemoteMode();
        inputView().requestFocus();
        String args = String.format(Locale.US, "(%.5f,%.5f)", fx, fy);
        webView.evaluateJavascript(JS_TAP_SCRIPT + args, null);
    }

    /**
     * PC assumiu o controle: a TV não abre o teclado virtual dela. Qualquer ação
     * (toque, texto, tecla) pode fazer o Chromium pedir o teclado logo depois,
     * então também o fecha em alguns instantes, por garantia.
     */
    private void enterRemoteMode() {
        webView.setRemoteControlled(true);
        for (long delay : KEYBOARD_HIDE_DELAYS_MS) {
            handler.postDelayed(webView::hideKeyboard, delay);
        }
    }

    /** Alguém usou o controle físico da TV: o teclado virtual volta a funcionar. */
    void releaseRemoteMode() {
        webView.setRemoteControlled(false);
    }

    /** Texto selecionado no painel (nunca de campo de senha), para o Ctrl+C do PC. */
    void selectedText(ValueCallback<String> callback) {
        webView.evaluateJavascript(SELECTION_SCRIPT, raw -> callback.onReceiveValue(decodeJsString(raw)));
    }

    private static String decodeJsString(String raw) {
        try {
            Object value = new JSONTokener(raw == null ? "null" : raw).nextValue();
            if (!(value instanceof String)) {
                return "";
            }
            String text = (String) value;
            return text.length() > MAX_COPY_LENGTH ? text.substring(0, MAX_COPY_LENGTH) : text;
        } catch (JSONException e) {
            return "";
        }
    }

    /**
     * Digita no campo em foco. Primeiro via JavaScript (aceita acentos e dispara os
     * eventos que React/Vue esperam); se o foco estiver num iframe de outro domínio,
     * cai para eventos de teclado.
     */
    void typeText(String text) {
        enterRemoteMode();
        inputView().requestFocus();
        webView.evaluateJavascript(INSERT_TEXT_SCRIPT + "(" + JSONObject.quote(text) + ")", result -> {
            if (!"\"ok\"".equals(result)) {
                dispatchCharacters(text);
            }
        });
    }

    void pressKey(int keyCode, int metaState) {
        enterRemoteMode();
        if (keyCode == KeyEvent.KEYCODE_ESCAPE && isFullscreen()) {
            exitFullscreen(); // como o Esc do navegador
            return;
        }
        View target = inputView();
        target.requestFocus();
        long now = SystemClock.uptimeMillis();
        target.dispatchKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0, metaState));
        target.dispatchKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0, metaState));
    }

    /** Rolagem de roda do mouse no ponto indicado (rola o elemento debaixo dele). */
    void wheel(float fx, float fy, float notches) {
        MotionEvent.PointerProperties[] properties = {new MotionEvent.PointerProperties()};
        properties[0].id = 0;
        properties[0].toolType = MotionEvent.TOOL_TYPE_MOUSE;
        MotionEvent.PointerCoords[] coords = {new MotionEvent.PointerCoords()};
        coords[0].x = fx * container.getWidth();
        coords[0].y = fy * container.getHeight();
        coords[0].setAxisValue(MotionEvent.AXIS_VSCROLL, -notches);
        long now = SystemClock.uptimeMillis();
        MotionEvent event = MotionEvent.obtain(now, now, MotionEvent.ACTION_SCROLL, 1, properties, coords,
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_MOUSE, 0);
        inputView().dispatchGenericMotionEvent(event);
        event.recycle();
    }

    /** Enquanto a tela do PC é exibida, o painel para de rodar JavaScript/animações. */
    void pause() {
        webView.onPause();
    }

    void resume() {
        webView.onResume();
    }

    private void dispatchCharacters(String text) {
        KeyCharacterMap map = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD);
        for (char c : text.toCharArray()) {
            KeyEvent[] events = map.getEvents(new char[]{c});
            if (events == null) {
                Log.w(TAG, "Caractere sem tecla equivalente ignorado");
                continue;
            }
            for (KeyEvent event : events) {
                inputView().dispatchKeyEvent(event);
            }
        }
    }

    String currentUrl() {
        return webView.getUrl();
    }

    void destroy() {
        handler.removeCallbacksAndMessages(null);
        webView.destroy();
    }

    private void installViewport(String script) {
        viewportScript = script;
        if (!documentStartSupported) {
            return;
        }
        if (scriptHandler != null) {
            scriptHandler.remove();
            scriptHandler = null;
        }
        if (script.isEmpty()) {
            return;
        }
        try {
            scriptHandler = WebViewCompat.addDocumentStartJavaScript(webView, script, Collections.singleton("*"));
        } catch (RuntimeException e) {
            Log.w(TAG, "Script de viewport no início do documento indisponível; usando só onPageFinished", e);
        }
    }

    private static String readAsset(Context context, String name) {
        try (InputStream input = context.getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            for (int read = input.read(buffer); read != -1; read = input.read(buffer)) {
                out.write(buffer, 0, read);
            }
            return out.toString("UTF-8");
        } catch (IOException e) {
            Log.e(TAG, "Arquivo do app ilegível: " + name, e);
            return "";
        }
    }

    /** Largura em px CSS que a página enxerga: 100% numa TV Full HD inteira = 1920. */
    static int viewportWidth(int paneWidthPx, int zoomPercent) {
        return Math.max(MIN_VIEWPORT_WIDTH, Math.round(paneWidthPx * 100f / zoomPercent));
    }

    /** Escala que faz essa largura caber exatamente no painel. */
    static float viewportScale(float density, int zoomPercent) {
        return zoomPercent / (100f * density);
    }

    /** Força a meta viewport (cria ou sobrescreve a do site) antes do primeiro layout. */
    static String buildViewportScript(int width, float scale) {
        String s = String.format(Locale.US, "%.4f", scale);
        String content = "width=" + width + ", initial-scale=" + s + ", minimum-scale=" + s
                + ", maximum-scale=" + s + ", user-scalable=no";
        return "(function(){var C=" + JSONObject.quote(content) + ";"
                + "function apply(){var head=document.head||document.documentElement;if(!head){return;}"
                + "var metas=document.querySelectorAll('meta[name=\"viewport\"]');"
                + "if(metas.length===0){var m=document.createElement('meta');m.name='viewport';"
                + "m.content=C;head.appendChild(m);return;}"
                + "for(var i=0;i<metas.length;i++){if(metas[i].getAttribute('content')!==C){"
                + "metas[i].setAttribute('content',C);}}}"
                + "apply();"
                + "if(document.readyState==='loading'){var o=new MutationObserver(apply);"
                + "o.observe(document,{childList:true,subtree:true});"
                + "document.addEventListener('DOMContentLoaded',function(){apply();o.disconnect();});}"
                + "})();";
    }
}
