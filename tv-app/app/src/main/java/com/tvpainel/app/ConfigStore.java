package com.tvpainel.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.security.SecureRandom;

/** Persiste a configuração dos painéis e o código de pareamento da TV. */
final class ConfigStore {

    static final String PREFS_NAME = "tvpainel";
    private static final String KEY_CONFIG = "config";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_FIT = "display_fit";
    private static final String KEY_IDLE_ID = "idle_id";
    private static final String KEY_IDLE_FIT = "idle_fit";
    private static final String KEY_AUTOSTART_DECLINED = "autostart_declined";
    private static final String TAG = "ConfigStore";

    /** Sem caracteres ambíguos (0/O, 1/I/L) para facilitar digitar o que aparece na TV. */
    private static final String TOKEN_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    static final int TOKEN_LENGTH = 8;

    private final SharedPreferences prefs;

    ConfigStore(Context context) {
        this.prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    PanelConfig loadConfig() {
        String raw = prefs.getString(KEY_CONFIG, null);
        if (raw == null) {
            return PanelConfig.defaults();
        }
        try {
            return PanelConfig.fromJson(new JSONObject(raw));
        } catch (JSONException | IllegalArgumentException e) {
            Log.w(TAG, "Configuração salva inválida; usando padrão", e);
            return PanelConfig.defaults();
        }
    }

    void saveConfig(PanelConfig config) {
        prefs.edit().putString(KEY_CONFIG, config.toJson().toString()).apply();
    }

    DisplayFit loadFit() {
        String raw = prefs.getString(KEY_FIT, null);
        if (raw == null) {
            return DisplayFit.DEFAULT;
        }
        try {
            return DisplayFit.fromJson(new JSONObject(raw), DisplayFit.DEFAULT);
        } catch (JSONException | IllegalArgumentException e) {
            Log.w(TAG, "Ajuste da tela salvo inválido; usando 100%", e);
            return DisplayFit.DEFAULT;
        }
    }

    void saveFit(DisplayFit fit) {
        prefs.edit().putString(KEY_FIT, fit.toJson().toString()).apply();
    }

    /** Id da imagem de descanso salva (o arquivo fica em getFilesDir()); null = tela padrão. */
    String loadIdleId() {
        return prefs.getString(KEY_IDLE_ID, null);
    }

    String loadIdleFit() {
        return prefs.getString(KEY_IDLE_FIT, ApiRouter.IDLE_COVER);
    }

    void saveIdle(String id, String fit) {
        prefs.edit().putString(KEY_IDLE_ID, id).putString(KEY_IDLE_FIT, fit).apply();
    }

    /** O usuário escolheu "Agora não" para a abertura automática: não perguntar a cada abertura. */
    boolean isAutoStartDeclined() {
        return prefs.getBoolean(KEY_AUTOSTART_DECLINED, false);
    }

    void saveAutoStartDeclined(boolean declined) {
        prefs.edit().putBoolean(KEY_AUTOSTART_DECLINED, declined).apply();
    }

    String getOrCreateToken() {
        String existing = prefs.getString(KEY_TOKEN, null);
        if (existing != null && existing.length() == TOKEN_LENGTH) {
            return existing;
        }
        String created = generateToken(new SecureRandom());
        prefs.edit().putString(KEY_TOKEN, created).apply();
        return created;
    }

    static String generateToken(SecureRandom random) {
        StringBuilder sb = new StringBuilder(TOKEN_LENGTH);
        for (int i = 0; i < TOKEN_LENGTH; i++) {
            sb.append(TOKEN_ALPHABET.charAt(random.nextInt(TOKEN_ALPHABET.length())));
        }
        return sb.toString();
    }
}
