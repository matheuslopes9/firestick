package com.tvpainel.app;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Ajuste da imagem na TV (horizontal e vertical, em % da tela): compensa TVs que
 * cortam as bordas (overscan) ou que deixam sobra. 100% = tela inteira. Vale para
 * os painéis e para a transmissão. Imutável e sem Android, para testar na JVM.
 */
final class DisplayFit {

    static final int MIN_PERCENT = 80;
    static final int MAX_PERCENT = 110;
    static final int DEFAULT_PERCENT = 100;
    static final DisplayFit DEFAULT = new DisplayFit(DEFAULT_PERCENT, DEFAULT_PERCENT);

    final int horizontal;
    final int vertical;

    private DisplayFit(int horizontal, int vertical) {
        this.horizontal = horizontal;
        this.vertical = vertical;
    }

    /** @throws IllegalArgumentException com mensagem amigável quando fora da faixa */
    static DisplayFit of(int horizontal, int vertical) {
        return new DisplayFit(check("horizontal", horizontal), check("vertical", vertical));
    }

    private static int check(String label, long value) {
        if (value < MIN_PERCENT || value > MAX_PERCENT) {
            throw new IllegalArgumentException(
                    "Ajuste " + label + " deve estar entre " + MIN_PERCENT + "% e " + MAX_PERCENT + "%.");
        }
        return (int) value;
    }

    /** Lê {"horizontal": n, "vertical": n}; campo ausente mantém o valor atual. */
    static DisplayFit fromJson(JSONObject json, DisplayFit current) {
        return new DisplayFit(
                percent(json, "horizontal", current.horizontal),
                percent(json, "vertical", current.vertical));
    }

    private static int percent(JSONObject json, String key, int fallback) {
        if (!json.has(key) || json.isNull(key)) {
            return fallback;
        }
        Object raw = json.opt(key);
        if (!(raw instanceof Integer || raw instanceof Long)) {
            throw new IllegalArgumentException("Ajuste " + key + " deve ser um número inteiro.");
        }
        return check(key, ((Number) raw).longValue());
    }

    /** Tamanho do conteúdo em pixels para uma tela de {@code screenPx}. */
    static int scaled(int screenPx, int percent) {
        return Math.round(screenPx * percent / 100f);
    }

    JSONObject toJson() {
        try {
            return new JSONObject().put("horizontal", horizontal).put("vertical", vertical);
        } catch (JSONException e) {
            throw new IllegalStateException("Falha ao serializar ajuste da tela", e);
        }
    }
}
