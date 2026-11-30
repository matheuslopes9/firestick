package com.tvpainel.app;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Layouts de tela dividida. Cada painel é um retângulo em frações da tela:
 * {x, y, largura, altura}. Mesmos nomes usados pelo app do PC (config.js).
 */
final class Layouts {

    static final String FULL = "full";

    private static final float THIRD = 1f / 3f;
    private static final Map<String, float[][]> RECTS = buildRects();

    private Layouts() {
    }

    private static Map<String, float[][]> buildRects() {
        Map<String, float[][]> rects = new LinkedHashMap<>();
        rects.put(FULL, new float[][]{{0f, 0f, 1f, 1f}});
        rects.put("cols-2", new float[][]{{0f, 0f, .5f, 1f}, {.5f, 0f, .5f, 1f}});
        rects.put("rows-2", new float[][]{{0f, 0f, 1f, .5f}, {0f, .5f, 1f, .5f}});
        rects.put("cols-3", new float[][]{
                {0f, 0f, THIRD, 1f}, {THIRD, 0f, THIRD, 1f}, {2 * THIRD, 0f, THIRD, 1f}});
        rects.put("main-2", new float[][]{
                {0f, 0f, 2 * THIRD, 1f}, {2 * THIRD, 0f, THIRD, .5f}, {2 * THIRD, .5f, THIRD, .5f}});
        rects.put("grid-4", new float[][]{
                {0f, 0f, .5f, .5f}, {.5f, 0f, .5f, .5f}, {0f, .5f, .5f, .5f}, {.5f, .5f, .5f, .5f}});
        return Collections.unmodifiableMap(rects);
    }

    static boolean isValid(String layout) {
        return layout != null && RECTS.containsKey(layout);
    }

    static int paneCount(String layout) {
        float[][] rects = RECTS.get(layout);
        if (rects == null) {
            throw new IllegalArgumentException("Layout desconhecido: " + layout);
        }
        return rects.length;
    }

    /**
     * Posição do painel em pixels: {left, top, width, height}, com um respiro de
     * {@code gapPx} entre painéis vizinhos (nunca nas bordas da TV).
     */
    static int[] bounds(String layout, int index, int width, int height, int gapPx) {
        float[] rect = RECTS.get(layout)[index];
        int left = Math.round(rect[0] * width);
        int top = Math.round(rect[1] * height);
        int right = Math.round((rect[0] + rect[2]) * width);
        int bottom = Math.round((rect[1] + rect[3]) * height);
        int half = gapPx / 2;
        if (left > 0) {
            left += half;
        }
        if (top > 0) {
            top += half;
        }
        if (right < width) {
            right -= half;
        }
        if (bottom < height) {
            bottom -= half;
        }
        return new int[]{left, top, right - left, bottom - top};
    }
}
