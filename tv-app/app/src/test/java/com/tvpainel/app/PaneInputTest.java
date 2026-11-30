package com.tvpainel.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.view.KeyEvent;

import org.json.JSONObject;
import org.junit.Test;

public class PaneInputTest {

    private static PaneInput parse(String json) throws Exception {
        return PaneInput.fromJson(new JSONObject(json));
    }

    private static void assertRejected(String json, String fragment) throws Exception {
        try {
            parse(json);
            fail("Deveria rejeitar: " + json);
        } catch (IllegalArgumentException e) {
            assertTrue(e.getMessage(), e.getMessage().contains(fragment));
        }
    }

    @Test
    public void tap_keepsPaneAndFractions() throws Exception {
        PaneInput input = parse("{\"pane\":1,\"action\":\"tap\",\"x\":0.25,\"y\":0.75}");

        assertEquals(1, input.pane);
        assertEquals(PaneInput.TAP, input.action);
        assertEquals(0.25f, input.x, 0.0001f);
        assertEquals(0.75f, input.y, 0.0001f);
    }

    @Test
    public void text_acceptsAccentsAndRejectsControlChars() throws Exception {
        assertEquals("joão@uc.com.br", parse("{\"pane\":0,\"action\":\"text\",\"text\":\"joão@uc.com.br\"}").text);
        assertRejected("{\"pane\":0,\"action\":\"text\",\"text\":\"a\\nb\"}", "Enter/Tab");
        assertRejected("{\"pane\":0,\"action\":\"text\",\"text\":\"\"}", "vazio");
    }

    @Test
    public void key_mapsNamesToAndroidKeyCodes() throws Exception {
        assertEquals(KeyEvent.KEYCODE_ENTER, parse("{\"pane\":0,\"action\":\"key\",\"key\":\"enter\"}").keyCode);
        assertEquals(KeyEvent.KEYCODE_DEL, parse("{\"pane\":0,\"action\":\"key\",\"key\":\"backspace\"}").keyCode);
        assertRejected("{\"pane\":0,\"action\":\"key\",\"key\":\"power\"}", "Tecla");
    }

    @Test
    public void selectAll_isCtrlA() throws Exception {
        PaneInput input = parse("{\"pane\":0,\"action\":\"key\",\"key\":\"selectall\"}");

        assertEquals(KeyEvent.KEYCODE_A, input.keyCode);
        assertTrue((input.metaState & KeyEvent.META_CTRL_ON) != 0);
        assertEquals(0, parse("{\"pane\":0,\"action\":\"key\",\"key\":\"enter\"}").metaState);
    }

    @Test
    public void scroll_requiresPositionAndBoundedNotches() throws Exception {
        assertEquals(-3f, parse("{\"pane\":0,\"action\":\"scroll\",\"x\":0.5,\"y\":0.5,\"notches\":-3}").notches, 0f);
        assertRejected("{\"pane\":0,\"action\":\"scroll\",\"x\":0.5,\"y\":0.5,\"notches\":0}", "Rolagem");
        assertRejected("{\"pane\":0,\"action\":\"scroll\",\"x\":0.5,\"y\":0.5,\"notches\":99}", "Rolagem");
    }

    @Test
    public void rejectsBadPaneActionAndPositions() throws Exception {
        assertRejected("{\"pane\":4,\"action\":\"back\"}", "Painel");
        assertRejected("{\"pane\":\"0\",\"action\":\"back\"}", "Painel");
        assertRejected("{\"pane\":0,\"action\":\"format\"}", "desconhecida");
        assertRejected("{\"pane\":0,\"action\":\"tap\",\"x\":1.5,\"y\":0}", "entre 0 e 1");
        assertRejected("{\"pane\":0,\"action\":\"tap\",\"y\":0}", "ausente");
    }

    @Test
    public void backAndReload_needOnlyPane() throws Exception {
        assertEquals(PaneInput.BACK, parse("{\"pane\":2,\"action\":\"back\"}").action);
        assertEquals(PaneInput.RELOAD, parse("{\"pane\":0,\"action\":\"reload\"}").action);
    }
}
