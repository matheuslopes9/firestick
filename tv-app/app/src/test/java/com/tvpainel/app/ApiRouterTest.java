package com.tvpainel.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;

public class ApiRouterTest {

    private static final String TOKEN = "ABCD2345";
    private static final String SDP = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n";

    private FakeHandler handler;
    private long now;
    private ApiRouter router;

    @Before
    public void setUp() {
        handler = new FakeHandler();
        now = 1_000_000L;
        router = new ApiRouter(TOKEN, handler, "1.0.0", () -> now);
    }

    private static final String PC_IP = "10.100.3.215";

    private ApiRouter.Result call(String method, String path, String token, String body) {
        return router.route(method, path, token, body, PC_IP);
    }

    private static JSONObject json(ApiRouter.Result result) throws Exception {
        return new JSONObject(result.body);
    }

    @Test
    public void ping_doesNotRequireToken() throws Exception {
        ApiRouter.Result result = call("GET", "/api/ping", null, "");

        assertEquals(200, result.status);
        assertEquals("tvpainel", json(result).getJSONObject("data").getString("app"));
    }

    @Test
    public void protectedRoute_withoutOrWrongToken_returns401() throws Exception {
        assertEquals(401, call("GET", "/api/status", null, "").status);
        ApiRouter.Result wrong = call("GET", "/api/status", "ZZZZ9999", "");

        assertEquals(401, wrong.status);
        assertFalse(json(wrong).getBoolean("ok"));
    }

    @Test
    public void token_isCaseAndWhitespaceInsensitive() {
        assertEquals(200, call("GET", "/api/status", "  abcd2345 ", "").status);
    }

    @Test
    public void repeatedFailures_lockOutUntilWindowPasses() {
        for (int i = 0; i < ApiRouter.MAX_AUTH_FAILURES; i++) {
            call("GET", "/api/status", "ERRADO00", "");
        }

        assertEquals(429, call("GET", "/api/status", TOKEN, "").status);

        now += ApiRouter.LOCKOUT_WINDOW_MS;
        assertEquals(200, call("GET", "/api/status", TOKEN, "").status);
    }

    @Test
    public void lockout_isPerClientIp() {
        for (int i = 0; i < ApiRouter.MAX_AUTH_FAILURES; i++) {
            router.route("GET", "/api/status", "ERRADO00", "", "10.100.9.9");
        }

        assertEquals(429, router.route("GET", "/api/status", TOKEN, "", "10.100.9.9").status);
        assertEquals(200, call("GET", "/api/status", TOKEN, "").status);
    }

    @Test
    public void unknownRouteAndWrongMethod_areRejected() {
        assertEquals(404, call("GET", "/api/nada", TOKEN, "").status);
        assertEquals(405, call("GET", "/api/show", TOKEN, "").status);
        assertEquals(400, call(null, "/api/show", TOKEN, "").status);
    }

    @Test
    public void panels_validConfig_isAppliedAndEchoed() throws Exception {
        String body = "{\"urls\":[\"https://glpi.local\"],\"rotateSec\":20}";

        ApiRouter.Result result = call("POST", "/api/panels", TOKEN, body);

        assertEquals(200, result.status);
        assertEquals(20, handler.applied.getRotateSec());
        assertEquals(20, json(result).getJSONObject("data").getInt("rotateSec"));
    }

    @Test
    public void panels_invalidBody_returns400WithMessage() throws Exception {
        assertEquals(400, call("POST", "/api/panels", TOKEN, "").status);
        assertEquals(400, call("POST", "/api/panels", TOKEN, "{nao json").status);
        ApiRouter.Result bad = call("POST", "/api/panels", TOKEN, "{\"urls\":[\"ftp://x\"]}");

        assertEquals(400, bad.status);
        assertTrue(json(bad).getString("error").contains("URL inválida"));
        assertNull(handler.applied);
    }

    @Test
    public void show_validatesUrlBeforeCallingHandler() {
        assertEquals(400, call("POST", "/api/show", TOKEN, "{\"url\":\"javascript:x\"}").status);
        assertTrue(handler.calls.isEmpty());

        assertEquals(200, call("POST", "/api/show", TOKEN, "{\"url\":\"https://zabbix.local\"}").status);
        assertEquals("show:https://zabbix.local", handler.calls.get(0));
    }

    @Test
    public void display_appliesPartialFitAndShowsGuideByDefault() throws Exception {
        ApiRouter.Result result = call("POST", "/api/display", TOKEN, "{\"horizontal\":95}");

        assertEquals(200, result.status);
        assertEquals("fit:95x100:true", handler.calls.get(0));
        JSONObject data = new JSONObject(result.body).getJSONObject("data");
        assertEquals(95, data.getInt("horizontal"));
        assertEquals(100, data.getInt("vertical"));

        call("POST", "/api/display", TOKEN, "{\"vertical\":92,\"guide\":false}");
        assertEquals("fit:95x92:false", handler.calls.get(1));
    }

    @Test
    public void display_rejectsOutOfRangeBeforeHandler() {
        assertEquals(400, call("POST", "/api/display", TOKEN, "{\"horizontal\":79}").status);
        assertEquals(400, call("POST", "/api/display", TOKEN, "{\"vertical\":111}").status);
        assertEquals(400, call("POST", "/api/display", TOKEN, "{\"vertical\":\"90\"}").status);
        assertTrue(handler.calls.isEmpty());
    }

    private static final String IDLE_ID = "0123456789abcdef0123456789abcdef";

    @Test
    public void idle_acceptsImageAndRemoval() throws Exception {
        ApiRouter.Result result = call("POST", "/api/idle", TOKEN,
                "{\"id\":\"" + IDLE_ID + "\",\"fit\":\"contain\",\"data\":\"/9j/4AAQ+w==\"}");

        assertEquals(200, result.status);
        assertEquals("idle:" + IDLE_ID + ":contain:12", handler.calls.get(0));
        JSONObject data = new JSONObject(result.body).getJSONObject("data");
        assertEquals(IDLE_ID, data.getString("id"));
        assertEquals("contain", data.getString("fit"));

        assertEquals(200, call("POST", "/api/idle", TOKEN, "{\"id\":null,\"data\":null}").status);
        assertEquals("idle:null:cover:null", handler.calls.get(1));
    }

    @Test
    public void idle_rejectsBadInputBeforeHandler() {
        String img = "\"data\":\"/9j/4AAQ\"";
        assertEquals(400, call("POST", "/api/idle", TOKEN, "{\"id\":\"" + IDLE_ID + "\"}").status);
        assertEquals(400, call("POST", "/api/idle", TOKEN, "{" + img + "}").status);
        assertEquals(400, call("POST", "/api/idle", TOKEN, "{\"id\":\"../x\"," + img + "}").status);
        assertEquals(400, call("POST", "/api/idle", TOKEN,
                "{\"id\":\"" + IDLE_ID + "\",\"fit\":\"stretch\"," + img + "}").status);
        assertEquals(400, call("POST", "/api/idle", TOKEN,
                "{\"id\":\"" + IDLE_ID + "\",\"data\":\"abc'><script>\"}").status);
        assertEquals(400, call("POST", "/api/idle", TOKEN, "{\"id\":5,\"data\":5}").status);
        assertTrue(handler.calls.isEmpty());
    }

    @Test
    public void simpleCommands_reachHandler() {
        call("POST", "/api/resume", TOKEN, "");
        call("POST", "/api/reload", TOKEN, "");
        call("POST", "/api/cast/stop", TOKEN, "");

        assertEquals(List.of("resume", "reload", "stopCast"), handler.calls);
    }

    @Test
    public void remoteControlRoutes_validateAndReachHandler() {
        assertEquals(200, call("POST", "/api/step", TOKEN, "{\"delta\":-1}").status);
        assertEquals(200, call("POST", "/api/pause", TOKEN, "{\"paused\":true}").status);
        assertEquals(200, call("POST", "/api/screen", TOKEN, "{\"index\":2}").status);

        assertEquals(List.of("step:-1", "paused:true", "screen:2"), handler.calls);
    }

    @Test
    public void remoteControlRoutes_rejectBadValues() {
        assertEquals(400, call("POST", "/api/step", TOKEN, "{\"delta\":1.5}").status);
        assertEquals(400, call("POST", "/api/step", TOKEN, "{\"delta\":999}").status);
        assertEquals(400, call("POST", "/api/pause", TOKEN, "{\"paused\":\"sim\"}").status);
        assertEquals(400, call("POST", "/api/screen", TOKEN, "{\"index\":-1}").status);
        assertTrue(handler.calls.isEmpty());
    }

    @Test
    public void paneRoutes_returnFrameAndForwardValidatedInput() throws Exception {
        ApiRouter.Result frame = call("POST", "/api/pane/frame", TOKEN, "{\"pane\":1}");
        ApiRouter.Result tap = call("POST", "/api/pane/input", TOKEN,
                "{\"pane\":0,\"action\":\"tap\",\"x\":0.5,\"y\":0.5}");

        assertEquals(200, frame.status);
        assertEquals("image/jpeg", json(frame).getJSONObject("data").getString("mime"));
        assertEquals(200, tap.status);
        assertEquals(List.of("frame:1", "input:0:tap"), handler.calls);
    }

    @Test
    public void paneCopy_returnsSelectedText() throws Exception {
        ApiRouter.Result result = call("POST", "/api/pane/copy", TOKEN, "{\"pane\":0}");

        assertEquals(200, result.status);
        assertEquals("copiado", json(result).getJSONObject("data").getString("text"));
        assertEquals(400, call("POST", "/api/pane/copy", TOKEN, "{\"pane\":7}").status);
    }

    @Test
    public void paneRoutes_rejectInvalidInputBeforeHandler() {
        assertEquals(400, call("POST", "/api/pane/frame", TOKEN, "{\"pane\":9}").status);
        assertEquals(400, call("POST", "/api/pane/input", TOKEN, "{\"pane\":0,\"action\":\"rm\"}").status);
        assertTrue(handler.calls.isEmpty());
    }

    @Test
    public void castOffer_returnsAnswerSdp() throws Exception {
        String body = new JSONObject().put("sdp", SDP).toString();

        ApiRouter.Result result = call("POST", "/api/cast/offer", TOKEN, body);

        assertEquals(200, result.status);
        assertEquals("v=0 answer", json(result).getJSONObject("data").getString("sdp"));
    }

    @Test
    public void castOffer_rejectsMalformedSdp() throws Exception {
        String notSdp = new JSONObject().put("sdp", "olá").toString();
        String withScript = new JSONObject().put("sdp", "v=0\r\n alert(1)").toString();

        assertEquals(400, call("POST", "/api/cast/offer", TOKEN, notSdp).status);
        assertEquals(400, call("POST", "/api/cast/offer", TOKEN, withScript).status);
    }

    @Test
    public void handlerErrors_areMappedToSafeMessages() throws Exception {
        handler.failWith = new TvException("TV ocupada");
        ApiRouter.Result expected = call("POST", "/api/reload", TOKEN, "");
        assertEquals(503, expected.status);
        assertEquals("TV ocupada", json(expected).getString("error"));

        handler.failWith = new IllegalStateException("detalhe interno");
        ApiRouter.Result unexpected = call("POST", "/api/reload", TOKEN, "");
        assertEquals(500, unexpected.status);
        assertEquals("Erro interno na TV.", json(unexpected).getString("error"));
    }

    @Test
    public void generateToken_usesUnambiguousAlphabet() {
        String token = ConfigStore.generateToken(new SecureRandom());

        assertEquals(ConfigStore.TOKEN_LENGTH, token.length());
        assertTrue(token.matches("[A-HJKMNP-Z2-9]+"));
    }

    private static final class FakeHandler implements ApiRouter.Handler {
        final List<String> calls = new ArrayList<>();
        PanelConfig applied;
        RuntimeException failWith;

        private void maybeFail() {
            if (failWith != null) {
                throw failWith;
            }
        }

        @Override
        public JSONObject status() throws Exception {
            return new JSONObject().put("mode", "panels");
        }

        @Override
        public void applyConfig(PanelConfig config) {
            applied = config;
        }

        @Override
        public void showUrl(String url) {
            calls.add("show:" + url);
        }

        @Override
        public void resume() {
            calls.add("resume");
        }

        @Override
        public void reload() {
            maybeFail();
            calls.add("reload");
        }

        @Override
        public void step(int delta) {
            calls.add("step:" + delta);
        }

        @Override
        public void setPaused(boolean paused) {
            calls.add("paused:" + paused);
        }

        @Override
        public void showScreen(int index) {
            calls.add("screen:" + index);
        }

        @Override
        public JSONObject paneFrame(int pane) throws Exception {
            calls.add("frame:" + pane);
            return new JSONObject().put("mime", "image/jpeg").put("data", "AAAA");
        }

        @Override
        public void paneInput(PaneInput input) {
            calls.add("input:" + input.pane + ":" + input.action);
        }

        @Override
        public JSONObject paneCopy(int pane) throws Exception {
            calls.add("copy:" + pane);
            return new JSONObject().put("text", "copiado");
        }

        @Override
        public String acceptCastOffer(String sdp) {
            return "v=0 answer";
        }

        @Override
        public void stopCast() {
            calls.add("stopCast");
        }

        DisplayFit fit = DisplayFit.DEFAULT;

        @Override
        public DisplayFit displayFit() {
            return fit;
        }

        @Override
        public void applyDisplayFit(DisplayFit next, boolean showGuide) {
            fit = next;
            calls.add("fit:" + next.horizontal + "x" + next.vertical + ":" + showGuide);
        }

        @Override
        public void applyIdle(String id, String fitMode, String base64) {
            calls.add("idle:" + id + ":" + fitMode + ":" + (base64 == null ? "null" : base64.length()));
        }
    }
}
