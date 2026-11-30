package com.tvpainel.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.net.MalformedURLException;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * Configuração imutável: telas em rodízio, cada uma com um layout (tela cheia,
 * lado a lado, grade...) e um painel web por espaço do layout.
 */
public final class PanelConfig {

    public static final int MAX_SCREENS = 12;
    public static final int MAX_URL_LENGTH = 2048;
    public static final int MIN_ROTATE_SEC = 10;
    public static final int MAX_ROTATE_SEC = 3600;
    public static final int DEFAULT_ROTATE_SEC = 60;
    public static final int MAX_RELOAD_MIN = 1440;
    /** 0 = automático. 100% = a página se comporta como num monitor Full HD. */
    public static final int AUTO_ZOOM = 0;
    public static final int DEFAULT_ZOOM = 100;
    public static final int MIN_ZOOM = 25;
    public static final int MAX_ZOOM = 400;

    /** Um painel web dentro de uma tela. */
    public static final class Pane {
        private final String url;
        private final int zoom;

        Pane(String url, int zoom) {
            this.url = url;
            this.zoom = zoom;
        }

        public String getUrl() {
            return url;
        }

        public int getZoom() {
            return zoom;
        }

        public int effectiveZoom() {
            return zoom == AUTO_ZOOM ? DEFAULT_ZOOM : zoom;
        }

        JSONObject toJson() throws JSONException {
            return new JSONObject().put("url", url).put("zoom", zoom);
        }
    }

    /** Uma tela do rodízio: layout + painéis (na ordem do layout). */
    public static final class Screen {
        private final String layout;
        private final List<Pane> panes;

        Screen(String layout, List<Pane> panes) {
            this.layout = layout;
            this.panes = Collections.unmodifiableList(new ArrayList<>(panes));
        }

        /** Tela cheia com uma única página (usada para "mostrar URL agora"). */
        public static Screen single(String url) {
            return new Screen(Layouts.FULL, Collections.singletonList(new Pane(url, AUTO_ZOOM)));
        }

        public String getLayout() {
            return layout;
        }

        public List<Pane> getPanes() {
            return panes;
        }

        JSONObject toJson() throws JSONException {
            JSONArray rawPanes = new JSONArray();
            for (Pane pane : panes) {
                rawPanes.put(pane.toJson());
            }
            return new JSONObject().put("layout", layout).put("panes", rawPanes);
        }
    }

    private final List<Screen> screens;
    private final int rotateSec;
    private final int reloadMin;

    private PanelConfig(List<Screen> screens, int rotateSec, int reloadMin) {
        this.screens = Collections.unmodifiableList(new ArrayList<>(screens));
        this.rotateSec = rotateSec;
        this.reloadMin = reloadMin;
    }

    public static PanelConfig defaults() {
        return new PanelConfig(Collections.<Screen>emptyList(), DEFAULT_ROTATE_SEC, 0);
    }

    /**
     * Cria a configuração a partir do JSON recebido do PC. Aceita também o formato
     * antigo ({@code urls: [...]}), convertendo cada URL numa tela cheia.
     *
     * @throws IllegalArgumentException com mensagem amigável quando algum campo é inválido
     */
    public static PanelConfig fromJson(JSONObject json) {
        if (json == null) {
            throw new IllegalArgumentException("Configuração ausente.");
        }
        List<Screen> screens;
        JSONArray rawScreens = json.optJSONArray("screens");
        JSONArray legacyUrls = json.optJSONArray("urls");
        if (rawScreens != null) {
            screens = parseScreens(rawScreens);
        } else if (legacyUrls != null) {
            screens = parseLegacyUrls(legacyUrls);
        } else {
            throw new IllegalArgumentException("Campo 'screens' deve ser uma lista.");
        }
        int rotateSec = intInRange(json, "rotateSec", "Tempo de troca", DEFAULT_ROTATE_SEC,
                MIN_ROTATE_SEC, MAX_ROTATE_SEC);
        int reloadMin = intInRange(json, "reloadMin", "Recarregar a cada", 0, 0, MAX_RELOAD_MIN);
        return new PanelConfig(screens, rotateSec, reloadMin);
    }

    private static List<Screen> parseScreens(JSONArray rawScreens) {
        requireAtMostScreens(rawScreens.length());
        List<Screen> screens = new ArrayList<>();
        for (int i = 0; i < rawScreens.length(); i++) {
            JSONObject raw = rawScreens.optJSONObject(i);
            if (raw == null) {
                throw new IllegalArgumentException("Tela " + (i + 1) + " inválida.");
            }
            screens.add(parseScreen(raw, "Tela " + (i + 1)));
        }
        return screens;
    }

    private static Screen parseScreen(JSONObject raw, String label) {
        String layout = raw.optString("layout", "");
        if (!Layouts.isValid(layout)) {
            throw new IllegalArgumentException(label + ": layout desconhecido.");
        }
        int expected = Layouts.paneCount(layout);
        JSONArray rawPanes = raw.optJSONArray("panes");
        if (rawPanes == null || rawPanes.length() != expected) {
            throw new IllegalArgumentException(label + ": este layout precisa de " + expected + " painel(is).");
        }
        List<Pane> panes = new ArrayList<>();
        for (int j = 0; j < rawPanes.length(); j++) {
            String paneLabel = label + ", painel " + (char) ('A' + j);
            JSONObject rawPane = rawPanes.optJSONObject(j);
            if (rawPane == null) {
                throw new IllegalArgumentException(paneLabel + ": inválido.");
            }
            String url = rawPane.optString("url", "").trim();
            if (!isValidUrl(url)) {
                throw new IllegalArgumentException(paneLabel + ": URL inválida.");
            }
            panes.add(new Pane(url, parseZoom(rawPane, paneLabel)));
        }
        return new Screen(layout, panes);
    }

    private static List<Screen> parseLegacyUrls(JSONArray rawUrls) {
        requireAtMostScreens(rawUrls.length());
        List<Screen> screens = new ArrayList<>();
        for (int i = 0; i < rawUrls.length(); i++) {
            String url = rawUrls.optString(i, "").trim();
            if (!isValidUrl(url)) {
                throw new IllegalArgumentException("URL inválida na posição " + (i + 1) + ".");
            }
            screens.add(Screen.single(url));
        }
        return screens;
    }

    private static void requireAtMostScreens(int count) {
        if (count > MAX_SCREENS) {
            throw new IllegalArgumentException("No máximo " + MAX_SCREENS + " telas.");
        }
    }

    private static int parseZoom(JSONObject rawPane, String label) {
        int zoom = intInRange(rawPane, "zoom", label + ": zoom", AUTO_ZOOM, AUTO_ZOOM, MAX_ZOOM);
        if (zoom != AUTO_ZOOM && zoom < MIN_ZOOM) {
            throw new IllegalArgumentException(
                    label + ": zoom deve estar entre " + MIN_ZOOM + " e " + MAX_ZOOM + "%.");
        }
        return zoom;
    }

    /**
     * Aceita apenas http/https com host, para não abrir file://, javascript: etc.
     * Usa java.net.URL (tolerante como o navegador) em vez de URI, que recusaria
     * URLs válidas com "|", "{" ou "_" no host (comuns em Grafana/Zabbix).
     */
    public static boolean isValidUrl(String url) {
        if (url == null || url.isEmpty() || url.length() > MAX_URL_LENGTH) {
            return false;
        }
        if (containsWhitespace(url)) {
            return false;
        }
        try {
            URL parsed = new URL(url);
            String protocol = parsed.getProtocol().toLowerCase(Locale.ROOT);
            boolean httpScheme = protocol.equals("http") || protocol.equals("https");
            return httpScheme && !parsed.getHost().isEmpty();
        } catch (MalformedURLException e) {
            return false;
        }
    }

    private static boolean containsWhitespace(String text) {
        for (int i = 0; i < text.length(); i++) {
            if (Character.isWhitespace(text.charAt(i))) {
                return true;
            }
        }
        return false;
    }

    private static int intInRange(JSONObject json, String key, String label, int fallback, int min, int max) {
        if (!json.has(key) || json.isNull(key)) {
            return fallback;
        }
        Object raw = json.opt(key);
        if (!(raw instanceof Number)) {
            throw new IllegalArgumentException(label + " deve ser numérico.");
        }
        int value = ((Number) raw).intValue();
        if (value < min || value > max) {
            throw new IllegalArgumentException(label + " deve estar entre " + min + " e " + max + ".");
        }
        return value;
    }

    public JSONObject toJson() {
        try {
            JSONArray rawScreens = new JSONArray();
            for (Screen screen : screens) {
                rawScreens.put(screen.toJson());
            }
            return new JSONObject()
                    .put("screens", rawScreens)
                    .put("rotateSec", rotateSec)
                    .put("reloadMin", reloadMin);
        } catch (JSONException e) {
            throw new IllegalStateException("Falha ao serializar configuração", e);
        }
    }

    public List<Screen> getScreens() {
        return screens;
    }

    public int getRotateSec() {
        return rotateSec;
    }

    public int getReloadMin() {
        return reloadMin;
    }
}
