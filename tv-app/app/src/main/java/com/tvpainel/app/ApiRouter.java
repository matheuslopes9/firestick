package com.tvpainel.app;

import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Roteamento e autenticação da API da TV, sem dependência do servidor HTTP
 * (para poder ser testado na JVM). Respostas no formato {ok, data, error}.
 */
final class ApiRouter {

    interface Handler {
        JSONObject status() throws Exception;

        void applyConfig(PanelConfig config) throws Exception;

        void showUrl(String url) throws Exception;

        void resume() throws Exception;

        void reload() throws Exception;

        void step(int delta) throws Exception;

        void setPaused(boolean paused) throws Exception;

        void showScreen(int index) throws Exception;

        JSONObject paneFrame(int pane) throws Exception;

        void paneInput(PaneInput input) throws Exception;

        JSONObject paneCopy(int pane) throws Exception;

        String acceptCastOffer(String sdp) throws Exception;

        void stopCast() throws Exception;

        DisplayFit displayFit() throws Exception;

        /** Aplica e salva o ajuste; {@code showGuide} mostra a moldura de referência na TV. */
        void applyDisplayFit(DisplayFit fit, boolean showGuide) throws Exception;

        /**
         * Tela de descanso (mostrada quando não há telas): JPEG em base64 já validado no
         * formato, ou {@code id} e {@code base64} nulos para voltar à tela padrão.
         */
        void applyIdle(String id, String fit, String base64) throws Exception;
    }

    interface Clock {
        long nowMs();
    }

    static final class Result {
        final int status;
        final String body;

        Result(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    static final int MAX_AUTH_FAILURES = 10;
    static final long LOCKOUT_WINDOW_MS = 60_000L;
    static final int MAX_SDP_LENGTH = 100_000;
    static final int MAX_STEP = 20;
    /** JPEG de até 3 MB em base64 (o app do PC envia ~0,5 MB, reduzido para 1920×1080). */
    static final int MAX_IDLE_BASE64 = 4 * 1024 * 1024;
    static final String IDLE_COVER = "cover";
    static final String IDLE_CONTAIN = "contain";
    private static final java.util.regex.Pattern IDLE_ID = java.util.regex.Pattern.compile("[a-f0-9]{32}");
    private static final int MAX_TRACKED_CLIENTS = 256;

    private static final String TAG = "ApiRouter";
    private static final String GET = "GET";
    private static final String POST = "POST";
    private static final Map<String, String> ROUTES = buildRoutes();

    private final byte[] token;
    private final Handler handler;
    private final String version;
    private final Clock clock;

    /** Falhas de código por IP: um aparelho errando não bloqueia o PC legítimo. */
    private final Map<String, FailureWindow> failuresByClient = new HashMap<>();

    private static final class FailureWindow {
        final long startMs;
        int count;

        FailureWindow(long startMs) {
            this.startMs = startMs;
        }
    }

    ApiRouter(String token, Handler handler, String version, Clock clock) {
        this.token = token.getBytes(StandardCharsets.UTF_8);
        this.handler = handler;
        this.version = version;
        this.clock = clock;
    }

    private static Map<String, String> buildRoutes() {
        Map<String, String> routes = new HashMap<>();
        routes.put("/api/status", GET);
        routes.put("/api/panels", POST);
        routes.put("/api/show", POST);
        routes.put("/api/resume", POST);
        routes.put("/api/reload", POST);
        routes.put("/api/step", POST);
        routes.put("/api/pause", POST);
        routes.put("/api/screen", POST);
        routes.put("/api/pane/frame", POST);
        routes.put("/api/pane/input", POST);
        routes.put("/api/pane/copy", POST);
        routes.put("/api/cast/offer", POST);
        routes.put("/api/cast/stop", POST);
        routes.put("/api/display", POST);
        routes.put("/api/idle", POST);
        return Collections.unmodifiableMap(routes);
    }

    Result route(String method, String path, String tokenHeader, String body, String clientIp) {
        if (method == null || path == null) {
            return error(400, "Requisição inválida.");
        }
        if (GET.equals(method) && "/api/ping".equals(path)) {
            return ok(pingData());
        }
        String client = clientIp == null ? "?" : clientIp;
        if (isLockedOut(client)) {
            return error(429, "Muitas tentativas com código errado. Aguarde 1 minuto.");
        }
        if (!tokenMatches(tokenHeader)) {
            registerFailure(client);
            return error(401, "Código da TV inválido.");
        }
        String expectedMethod = ROUTES.get(path);
        if (expectedMethod == null) {
            return error(404, "Rota não encontrada.");
        }
        if (!expectedMethod.equals(method)) {
            return error(405, "Método não permitido.");
        }
        try {
            return ok(dispatch(path, body));
        } catch (IllegalArgumentException e) {
            return error(400, e.getMessage());
        } catch (TvException e) {
            return error(503, e.getMessage());
        } catch (Exception e) {
            Log.e(TAG, "Falha ao processar " + method + " " + path, e);
            return error(500, "Erro interno na TV.");
        }
    }

    private Object dispatch(String path, String body) throws Exception {
        switch (path) {
            case "/api/status":
                return handler.status();
            case "/api/panels": {
                PanelConfig config = PanelConfig.fromJson(parse(body));
                handler.applyConfig(config);
                return config.toJson();
            }
            case "/api/show": {
                String url = parse(body).optString("url", "").trim();
                if (!PanelConfig.isValidUrl(url)) {
                    throw new IllegalArgumentException("URL inválida (use http:// ou https://).");
                }
                handler.showUrl(url);
                return null;
            }
            case "/api/resume":
                handler.resume();
                return null;
            case "/api/reload":
                handler.reload();
                return null;
            case "/api/step": {
                int delta = requireInt(parse(body), "delta", -MAX_STEP, MAX_STEP);
                handler.step(delta);
                return null;
            }
            case "/api/pause": {
                Object paused = parse(body).opt("paused");
                if (!(paused instanceof Boolean)) {
                    throw new IllegalArgumentException("Campo 'paused' deve ser true ou false.");
                }
                handler.setPaused((Boolean) paused);
                return null;
            }
            case "/api/screen": {
                int index = requireInt(parse(body), "index", 0, PanelConfig.MAX_SCREENS - 1);
                handler.showScreen(index);
                return null;
            }
            case "/api/pane/frame":
                return handler.paneFrame(requireInt(parse(body), "pane", 0, PaneInput.MAX_PANE_INDEX));
            case "/api/pane/input":
                handler.paneInput(PaneInput.fromJson(parse(body)));
                return null;
            case "/api/pane/copy":
                return handler.paneCopy(requireInt(parse(body), "pane", 0, PaneInput.MAX_PANE_INDEX));
            case "/api/cast/offer": {
                String sdp = parse(body).optString("sdp", "");
                validateSdp(sdp);
                return new JSONObject().put("sdp", handler.acceptCastOffer(sdp));
            }
            case "/api/cast/stop":
                handler.stopCast();
                return null;
            case "/api/display": {
                JSONObject json = parse(body);
                DisplayFit fit = DisplayFit.fromJson(json, handler.displayFit());
                Object guide = json.opt("guide");
                handler.applyDisplayFit(fit, !(guide instanceof Boolean) || (Boolean) guide);
                return fit.toJson();
            }
            case "/api/idle": {
                JSONObject json = parse(body);
                String id = optionalString(json, "id");
                String data = optionalString(json, "data");
                String fit = json.optString("fit", IDLE_COVER);
                validateIdle(id, fit, data);
                handler.applyIdle(id, fit, data);
                return new JSONObject().put("id", id == null ? JSONObject.NULL : id).put("fit", fit);
            }
            default:
                throw new IllegalStateException("Rota sem implementação: " + path);
        }
    }

    /** null/ausente vira null; outro tipo que não texto é erro. */
    private static String optionalString(JSONObject json, String key) {
        Object raw = json.opt(key);
        if (raw == null || raw == JSONObject.NULL) {
            return null;
        }
        if (!(raw instanceof String)) {
            throw new IllegalArgumentException("Campo '" + key + "' deve ser texto.");
        }
        return (String) raw;
    }

    /** id e imagem andam juntos; a imagem só pode ter caracteres de base64 (vai para um data: URL). */
    static void validateIdle(String id, String fit, String data) {
        if (!IDLE_COVER.equals(fit) && !IDLE_CONTAIN.equals(fit)) {
            throw new IllegalArgumentException("Encaixe da imagem inválido (use cover ou contain).");
        }
        if ((id == null) != (data == null)) {
            throw new IllegalArgumentException("Envie o id junto com a imagem (ou os dois nulos para remover).");
        }
        if (id == null) {
            return;
        }
        if (!IDLE_ID.matcher(id).matches()) {
            throw new IllegalArgumentException("Identificador da imagem inválido.");
        }
        if (data.isEmpty() || data.length() > MAX_IDLE_BASE64) {
            throw new IllegalArgumentException("Imagem vazia ou grande demais.");
        }
        for (int i = 0; i < data.length(); i++) {
            char c = data.charAt(i);
            boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                    || c == '+' || c == '/' || c == '=';
            if (!ok) {
                throw new IllegalArgumentException("Imagem em base64 inválida.");
            }
        }
    }

    /** SDP é texto ASCII; recusar o resto evita injetar algo no JavaScript do receptor. */
    static void validateSdp(String sdp) {
        if (sdp.isEmpty() || sdp.length() > MAX_SDP_LENGTH || !sdp.startsWith("v=0")) {
            throw new IllegalArgumentException("Oferta de vídeo (SDP) inválida.");
        }
        for (int i = 0; i < sdp.length(); i++) {
            char c = sdp.charAt(i);
            boolean printable = c >= 0x20 && c <= 0x7E;
            if (!printable && c != '\r' && c != '\n' && c != '\t') {
                throw new IllegalArgumentException("Oferta de vídeo (SDP) com caracteres inválidos.");
            }
        }
    }

    private static int requireInt(JSONObject json, String key, int min, int max) {
        Object raw = json.opt(key);
        boolean integral = raw instanceof Integer || raw instanceof Long;
        if (!integral || ((Number) raw).longValue() < min || ((Number) raw).longValue() > max) {
            throw new IllegalArgumentException(
                    "Campo '" + key + "' deve ser um inteiro entre " + min + " e " + max + ".");
        }
        return ((Number) raw).intValue();
    }

    private static JSONObject parse(String body) {
        if (body == null || body.isEmpty()) {
            throw new IllegalArgumentException("Corpo JSON ausente.");
        }
        try {
            return new JSONObject(body);
        } catch (JSONException e) {
            throw new IllegalArgumentException("JSON inválido.");
        }
    }

    private JSONObject pingData() {
        try {
            return new JSONObject().put("app", "tvpainel").put("version", version);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private boolean tokenMatches(String header) {
        if (header == null) {
            return false;
        }
        byte[] given = header.trim().toUpperCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(token, given);
    }

    private synchronized boolean isLockedOut(String client) {
        FailureWindow window = failuresByClient.get(client);
        if (window == null) {
            return false;
        }
        if (clock.nowMs() - window.startMs >= LOCKOUT_WINDOW_MS) {
            failuresByClient.remove(client);
            return false;
        }
        return window.count >= MAX_AUTH_FAILURES;
    }

    private synchronized void registerFailure(String client) {
        FailureWindow window = failuresByClient.get(client);
        if (window == null) {
            if (failuresByClient.size() >= MAX_TRACKED_CLIENTS) {
                failuresByClient.clear(); // limita memória; não deve acontecer numa LAN normal
            }
            window = new FailureWindow(clock.nowMs());
            failuresByClient.put(client, window);
        }
        window.count++;
    }

    static Result ok(Object data) {
        try {
            JSONObject json = new JSONObject();
            json.put("ok", true);
            json.put("data", data == null ? JSONObject.NULL : data);
            return new Result(200, json.toString());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    static Result error(int status, String message) {
        try {
            JSONObject json = new JSONObject();
            json.put("ok", false);
            json.put("error", message);
            return new Result(status, json.toString());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }
}
