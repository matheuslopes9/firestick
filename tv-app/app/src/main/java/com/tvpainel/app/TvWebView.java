package com.tvpainel.app;

import android.app.Activity;
import android.content.Context;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebView;

/**
 * WebView que recusa o teclado virtual da TV enquanto o PC está controlando:
 * o texto chega pelo JavaScript/eventos de tecla, e o teclado do Fire TV só
 * cobriria a tela. Quando alguém usa o controle físico, volta ao normal.
 */
final class TvWebView extends WebView {

    private boolean remoteControlled;

    TvWebView(Context context) {
        super(context);
    }

    void setRemoteControlled(boolean value) {
        if (remoteControlled == value) {
            return;
        }
        remoteControlled = value;
        setWindowBlocksKeyboard(value);
        InputMethodManager imm = inputMethodManager();
        if (imm != null) {
            imm.restartInput(this); // recria (ou derruba) a conexão com o teclado
        }
        if (value) {
            hideKeyboard();
        }
    }

    /**
     * O Chromium da TV pede o teclado explicitamente a cada tecla com um campo em foco;
     * recusar a conexão não basta. FLAG_ALT_FOCUSABLE_IM faz a janela inteira deixar
     * de interagir com o teclado virtual — o texto do PC chega por outro caminho.
     */
    private void setWindowBlocksKeyboard(boolean block) {
        if (!(getContext() instanceof Activity)) {
            return;
        }
        Window window = ((Activity) getContext()).getWindow();
        if (block) {
            window.addFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM);
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM);
        }
    }

    void hideKeyboard() {
        InputMethodManager imm = inputMethodManager();
        if (imm != null && getWindowToken() != null) {
            imm.hideSoftInputFromWindow(getWindowToken(), 0);
        }
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        return remoteControlled ? null : super.onCreateInputConnection(outAttrs);
    }

    @Override
    public boolean onCheckIsTextEditor() {
        return !remoteControlled && super.onCheckIsTextEditor();
    }

    private InputMethodManager inputMethodManager() {
        return (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
    }
}
