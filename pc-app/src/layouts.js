'use strict';

/**
 * Retângulos dos layouts de tela dividida, em frações da tela {x, y, w, h}.
 * Porte de Layouts.java (app da TV), para o painel nos monitores do PC.
 */
const THIRD = 1 / 3;

const LAYOUT_RECTS = Object.freeze({
  full: [[0, 0, 1, 1]],
  'cols-2': [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]],
  'rows-2': [[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]],
  'cols-3': [[0, 0, THIRD, 1], [THIRD, 0, THIRD, 1], [2 * THIRD, 0, THIRD, 1]],
  'main-2': [[0, 0, 2 * THIRD, 1], [2 * THIRD, 0, THIRD, 0.5], [2 * THIRD, 0.5, THIRD, 0.5]],
  'grid-4': [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
});

/**
 * Posição do painel em pixels, com um respiro de gapPx entre painéis vizinhos
 * (nunca nas bordas da tela).
 *
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
function paneBounds(layout, index, width, height, gapPx = 0) {
  const rect = LAYOUT_RECTS[layout]?.[index];
  if (!rect) {
    throw new Error(`Painel ${index} não existe no layout ${layout}.`);
  }
  const half = Math.floor(gapPx / 2);
  let left = Math.round(rect[0] * width);
  let top = Math.round(rect[1] * height);
  let right = Math.round((rect[0] + rect[2]) * width);
  let bottom = Math.round((rect[1] + rect[3]) * height);
  if (left > 0) left += half;
  if (top > 0) top += half;
  if (right < width) right -= half;
  if (bottom < height) bottom -= half;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

module.exports = { LAYOUT_RECTS, paneBounds };
