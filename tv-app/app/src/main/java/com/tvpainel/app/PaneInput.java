package com.tvpainel.app;

import android.view.KeyEvent;

import org.json.JSONObject;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * Comando de controle remoto vindo do PC para um painel (toque, texto, tecla,
 * rolagem...). Validado aqui, antes de chegar à WebView.
 */
final class PaneInput {

    static final String TAP = "tap";
    static final String TEXT = "text";
    static final String KEY = "key";
    static final String SCROLL = "scroll";
    static final String BACK = "back";
    static final String RELOAD = "reload";

    static final int MAX_PANE_INDEX = 3;
    static final int MAX_TEXT_LENGTH = 500;
    static final double MAX_NOTCHES = 20;

    private static final int CTRL = KeyEvent.META_CTRL_ON | KeyEvent.META_CTRL_LEFT_ON;
    /** Nome → {keyCode, metaState}. */
    private static final Map<String, int[]> KEYS = buildKeys();

    final int pane;
    final String action;
    final float x;
    final float y;
    final String text;
    final int keyCode;
    final int metaState;
    final float notches;

    private PaneInput(int pane, String action, float x, float y, String text, int[] key, float notches) {
        this.pane = pane;
        this.action = action;
        this.x = x;
        this.y = y;
        this.text = text;
        this.keyCode = key[0];
        this.metaState = key[1];
        this.notches = notches;
    }

    private static Map<String, int[]> buildKeys() {
        Map<String, int[]> keys = new HashMap<>();
        keys.put("enter", new int[]{KeyEvent.KEYCODE_ENTER, 0});
        keys.put("tab", new int[]{KeyEvent.KEYCODE_TAB, 0});
        keys.put("backspace", new int[]{KeyEvent.KEYCODE_DEL, 0});
        keys.put("delete", new int[]{KeyEvent.KEYCODE_FORWARD_DEL, 0});
        keys.put("escape", new int[]{KeyEvent.KEYCODE_ESCAPE, 0});
        keys.put("up", new int[]{KeyEvent.KEYCODE_DPAD_UP, 0});
        keys.put("down", new int[]{KeyEvent.KEYCODE_DPAD_DOWN, 0});
        keys.put("left", new int[]{KeyEvent.KEYCODE_DPAD_LEFT, 0});
        keys.put("right", new int[]{KeyEvent.KEYCODE_DPAD_RIGHT, 0});
        keys.put("selectall", new int[]{KeyEvent.KEYCODE_A, CTRL});
        return Collections.unmodifiableMap(keys);
    }

    private static final int[] NO_KEY = {0, 0};

    /** @throws IllegalArgumentException com mensagem amigável quando o comando é inválido */
    static PaneInput fromJson(JSONObject json) {
        int pane = paneIndex(json);
        String action = json.optString("action", "");
        switch (action) {
            case TAP:
                return new PaneInput(pane, action, fraction(json, "x"), fraction(json, "y"), null, NO_KEY, 0f);
            case TEXT:
                return new PaneInput(pane, action, 0f, 0f, text(json), NO_KEY, 0f);
            case KEY:
                return new PaneInput(pane, action, 0f, 0f, null, key(json), 0f);
            case SCROLL:
                return new PaneInput(pane, action, fraction(json, "x"), fraction(json, "y"), null, NO_KEY, notches(json));
            case BACK:
            case RELOAD:
                return new PaneInput(pane, action, 0f, 0f, null, NO_KEY, 0f);
            default:
                throw new IllegalArgumentException("Ação de controle desconhecida.");
        }
    }

    private static int paneIndex(JSONObject json) {
        Object raw = json.opt("pane");
        boolean integral = raw instanceof Integer || raw instanceof Long;
        if (!integral || ((Number) raw).intValue() < 0 || ((Number) raw).intValue() > MAX_PANE_INDEX) {
            throw new IllegalArgumentException("Painel inválido.");
        }
        return ((Number) raw).intValue();
    }

    private static float fraction(JSONObject json, String key) {
        Object raw = json.opt(key);
        if (!(raw instanceof Number)) {
            throw new IllegalArgumentException("Posição '" + key + "' ausente.");
        }
        double value = ((Number) raw).doubleValue();
        if (Double.isNaN(value) || value < 0 || value > 1) {
            throw new IllegalArgumentException("Posição '" + key + "' deve estar entre 0 e 1.");
        }
        return (float) value;
    }

    private static String text(JSONObject json) {
        Object raw = json.opt("text");
        if (!(raw instanceof String) || ((String) raw).isEmpty()) {
            throw new IllegalArgumentException("Texto vazio.");
        }
        String value = (String) raw;
        if (value.length() > MAX_TEXT_LENGTH) {
            throw new IllegalArgumentException("Texto longo demais (máx. " + MAX_TEXT_LENGTH + ").");
        }
        for (int i = 0; i < value.length(); i++) {
            if (Character.isISOControl(value.charAt(i))) {
                throw new IllegalArgumentException("Use as teclas Enter/Tab em vez de caracteres de controle.");
            }
        }
        return value;
    }

    private static int[] key(JSONObject json) {
        int[] key = KEYS.get(json.optString("key", ""));
        if (key == null) {
            throw new IllegalArgumentException("Tecla não suportada.");
        }
        return key;
    }

    private static float notches(JSONObject json) {
        Object raw = json.opt("notches");
        if (!(raw instanceof Number)) {
            throw new IllegalArgumentException("Rolagem ausente.");
        }
        double value = ((Number) raw).doubleValue();
        if (Double.isNaN(value) || value == 0 || Math.abs(value) > MAX_NOTCHES) {
            throw new IllegalArgumentException("Rolagem deve estar entre -" + (int) MAX_NOTCHES + " e " + (int) MAX_NOTCHES + ".");
        }
        return (float) value;
    }
}
