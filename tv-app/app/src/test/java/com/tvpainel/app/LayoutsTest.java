package com.tvpainel.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class LayoutsTest {

    private static final int W = 1920;
    private static final int H = 1080;
    private static final int GAP = 6;

    @Test
    public void paneCounts_matchLayoutNames() {
        assertEquals(1, Layouts.paneCount("full"));
        assertEquals(2, Layouts.paneCount("cols-2"));
        assertEquals(2, Layouts.paneCount("rows-2"));
        assertEquals(3, Layouts.paneCount("cols-3"));
        assertEquals(3, Layouts.paneCount("main-2"));
        assertEquals(4, Layouts.paneCount("grid-4"));
        assertFalse(Layouts.isValid("diagonal"));
        assertFalse(Layouts.isValid(null));
        assertTrue(Layouts.isValid(Layouts.FULL));
    }

    @Test
    public void full_fillsWholeScreenWithoutGap() {
        assertArrayEquals(new int[]{0, 0, W, H}, Layouts.bounds("full", 0, W, H, GAP));
    }

    @Test
    public void cols2_splitsInHalfWithGapOnlyInTheMiddle() {
        assertArrayEquals(new int[]{0, 0, 957, H}, Layouts.bounds("cols-2", 0, W, H, GAP));
        assertArrayEquals(new int[]{963, 0, 957, H}, Layouts.bounds("cols-2", 1, W, H, GAP));
    }

    @Test
    public void main2_hasLargeLeftAndTwoStackedRight() {
        int[] main = Layouts.bounds("main-2", 0, W, H, GAP);
        int[] top = Layouts.bounds("main-2", 1, W, H, GAP);
        int[] bottom = Layouts.bounds("main-2", 2, W, H, GAP);

        assertEquals(0, main[0]);
        assertEquals(H, main[3]);
        assertEquals(W, top[0] + top[2]);
        assertEquals(0, top[1]);
        assertEquals(H, bottom[1] + bottom[3]);
        assertTrue("painel principal maior", main[2] > top[2] * 1.9);
    }

    @Test
    public void grid4_quadrantsCoverScreenEdges() {
        int[] last = Layouts.bounds("grid-4", 3, W, H, GAP);

        assertEquals(W, last[0] + last[2]);
        assertEquals(H, last[1] + last[3]);
    }

    @Test
    public void viewport_fullScreenAt100PercentActsLikeFullHdMonitor() {
        assertEquals(1920, PaneView.viewportWidth(1920, 100));
        assertEquals(0.5f, PaneView.viewportScale(2f, 100), 0.0001f);
    }

    @Test
    public void viewport_zoomEnlargesPageAndHalfPaneShrinksIt() {
        assertEquals(1280, PaneView.viewportWidth(1920, 150));
        assertEquals(957, PaneView.viewportWidth(957, 100));
        assertEquals(320, PaneView.viewportWidth(100, 400)); // nunca menor que 320
    }

    @Test
    public void viewportScript_containsFixedWidthAndScale() {
        String script = PaneView.buildViewportScript(1920, 0.5f);

        assertTrue(script.contains("width=1920, initial-scale=0.5000"));
        assertTrue(script.contains("maximum-scale=0.5000"));
    }
}
