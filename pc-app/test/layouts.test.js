'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { LAYOUT_RECTS, paneBounds } = require('../src/layouts');
const { LAYOUTS } = require('../src/config');

describe('paneBounds', () => {
  test('tem a mesma quantidade de painéis que config.LAYOUTS', () => {
    for (const [layout, count] of Object.entries(LAYOUTS)) {
      assert.equal(LAYOUT_RECTS[layout].length, count, layout);
    }
  });

  test('tela cheia ocupa tudo, sem respiro nas bordas', () => {
    assert.deepEqual(paneBounds('full', 0, 1920, 1080, 4), { x: 0, y: 0, width: 1920, height: 1080 });
  });

  test('lado a lado: respiro só entre os painéis', () => {
    assert.deepEqual(paneBounds('cols-2', 0, 1920, 1080, 4), { x: 0, y: 0, width: 958, height: 1080 });
    assert.deepEqual(paneBounds('cols-2', 1, 1920, 1080, 4), { x: 962, y: 0, width: 958, height: 1080 });
  });

  test('destaque + 2: coluna da direita dividida ao meio', () => {
    const bottomRight = paneBounds('main-2', 2, 1920, 1080, 0);
    assert.deepEqual(bottomRight, { x: 1280, y: 540, width: 640, height: 540 });
  });

  test('painel inexistente gera erro', () => {
    assert.throws(() => paneBounds('cols-2', 2, 100, 100), /não existe/);
    assert.throws(() => paneBounds('nada', 0, 100, 100), /não existe/);
  });
});
