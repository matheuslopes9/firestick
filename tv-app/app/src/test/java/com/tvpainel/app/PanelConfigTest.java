package com.tvpainel.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.Arrays;

public class PanelConfigTest {

    private static JSONObject pane(String url, Integer zoom) throws Exception {
        JSONObject json = new JSONObject().put("url", url);
        return zoom == null ? json : json.put("zoom", zoom);
    }

    private static JSONObject screen(String layout, JSONObject... panes) throws Exception {
        return new JSONObject().put("layout", layout).put("panes", new JSONArray(Arrays.asList(panes)));
    }

    private static JSONObject config(JSONObject... screens) throws Exception {
        return new JSONObject().put("screens", new JSONArray(Arrays.asList(screens)));
    }

    private static void assertRejected(JSONObject json, String expectedFragment) {
        try {
            PanelConfig.fromJson(json);
            fail("Deveria ter rejeitado: " + json);
        } catch (IllegalArgumentException e) {
            assertTrue(e.getMessage(), e.getMessage().contains(expectedFragment));
        }
    }

    @Test
    public void fromJson_splitScreen_keepsLayoutPanesAndZoom() throws Exception {
        JSONObject json = config(
                screen("cols-2", pane("https://chamados.local", 125), pane("https://zabbix.local", null)),
                screen("full", pane("https://portal.local", 0)))
                .put("rotateSec", 30);

        PanelConfig parsed = PanelConfig.fromJson(json);

        assertEquals(2, parsed.getScreens().size());
        PanelConfig.Screen first = parsed.getScreens().get(0);
        assertEquals("cols-2", first.getLayout());
        assertEquals(125, first.getPanes().get(0).getZoom());
        assertEquals(PanelConfig.DEFAULT_ZOOM, first.getPanes().get(1).effectiveZoom());
        assertEquals(30, parsed.getRotateSec());
        assertEquals(0, parsed.getReloadMin());
    }

    @Test
    public void toJson_roundTripsThroughFromJson() throws Exception {
        PanelConfig original = PanelConfig.fromJson(config(
                screen("grid-4", pane("https://a.local", 80), pane("https://b.local", 100),
                        pane("https://c.local", 150), pane("https://d.local", 0)))
                .put("rotateSec", 45).put("reloadMin", 5));

        PanelConfig copy = PanelConfig.fromJson(original.toJson());

        PanelConfig.Screen screen = copy.getScreens().get(0);
        assertEquals("grid-4", screen.getLayout());
        assertEquals("https://c.local", screen.getPanes().get(2).getUrl());
        assertEquals(150, screen.getPanes().get(2).getZoom());
        assertEquals(45, copy.getRotateSec());
        assertEquals(5, copy.getReloadMin());
    }

    @Test
    public void fromJson_legacyUrls_becomeFullScreens() throws Exception {
        JSONObject legacy = new JSONObject()
                .put("urls", new JSONArray(Arrays.asList("https://a.local", "https://b.local")))
                .put("zoom", 150);

        PanelConfig parsed = PanelConfig.fromJson(legacy);

        assertEquals(2, parsed.getScreens().size());
        assertEquals("full", parsed.getScreens().get(1).getLayout());
        assertEquals("https://b.local", parsed.getScreens().get(1).getPanes().get(0).getUrl());
    }

    @Test
    public void fromJson_rejectsBadLayoutsAndPaneCounts() throws Exception {
        assertRejected(config(screen("diagonal", pane("https://a.local", null))), "Tela 1: layout");
        assertRejected(config(screen("cols-2", pane("https://a.local", null))), "precisa de 2");
        assertRejected(new JSONObject(), "screens");
    }

    @Test
    public void fromJson_rejectsBadUrlsWithPosition() throws Exception {
        assertRejected(config(
                screen("full", pane("https://ok.local", null)),
                screen("cols-2", pane("https://ok.local", null), pane("javascript:alert(1)", null))),
                "Tela 2, painel B: URL inválida");
        assertRejected(new JSONObject().put("urls", new JSONArray(Arrays.asList("file:///x"))), "posição 1");
    }

    @Test
    public void fromJson_rejectsOutOfRangeNumbers() throws Exception {
        assertRejected(config(screen("full", pane("https://a.local", 10))), "zoom deve estar entre 25");
        assertRejected(config(screen("full", pane("https://a.local", 999))), "zoom");
        assertRejected(config().put("rotateSec", 5), "Tempo de troca");
        assertRejected(config().put("reloadMin", "x"), "Recarregar");
    }

    @Test
    public void fromJson_rejectsTooManyScreens() throws Exception {
        JSONObject[] many = new JSONObject[PanelConfig.MAX_SCREENS + 1];
        for (int i = 0; i < many.length; i++) {
            many[i] = screen("full", pane("https://a.local/" + i, null));
        }
        assertRejected(config(many), "No máximo");
    }

    @Test
    public void lists_areUnmodifiable() throws Exception {
        PanelConfig parsed = PanelConfig.fromJson(config(screen("full", pane("https://a.local", null))));
        try {
            parsed.getScreens().clear();
            fail("Lista deveria ser imutável");
        } catch (UnsupportedOperationException expected) {
            // ok
        }
    }

    @Test
    public void single_isFullScreenWithAutoZoom() {
        PanelConfig.Screen screen = PanelConfig.Screen.single("https://a.local");

        assertEquals("full", screen.getLayout());
        assertEquals(PanelConfig.DEFAULT_ZOOM, screen.getPanes().get(0).effectiveZoom());
    }

    @Test
    public void isValidUrl_checksSchemeHostAndLength() {
        assertTrue(PanelConfig.isValidUrl("https://glpi.empresa.local/front/central.php"));
        assertTrue(PanelConfig.isValidUrl("HTTP://10.100.1.10:3000"));
        assertTrue(PanelConfig.isValidUrl("https://grafana.local/d/x?var-host=a|b&from={now}"));
        assertTrue(PanelConfig.isValidUrl("http://zabbix_srv.local/zabbix.php?action=dashboard.view"));
        assertFalse(PanelConfig.isValidUrl(null));
        assertFalse(PanelConfig.isValidUrl(""));
        assertFalse(PanelConfig.isValidUrl("ftp://host/x"));
        assertFalse(PanelConfig.isValidUrl("https://"));
        assertFalse(PanelConfig.isValidUrl("não é url"));
        char[] longPath = new char[PanelConfig.MAX_URL_LENGTH];
        Arrays.fill(longPath, 'a');
        assertFalse(PanelConfig.isValidUrl("https://a.local/" + new String(longPath)));
    }
}
