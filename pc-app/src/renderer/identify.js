'use strict';

/** Preenche a sobreposição com os dados do monitor recebidos na URL. */
(function fillIdentify() {
  const params = new URLSearchParams(window.location.search);
  const text = (key) => (params.get(key) ?? '').trim();

  document.getElementById('number').textContent = text('n') || '?';
  document.getElementById('name').textContent = text('name') || 'Monitor';

  const tags = [
    { label: text('conn'), cls: 'conn' },
    { label: text('res') },
    { label: text('place') },
    { label: text('primary') ? 'principal' : '', cls: 'primary' },
  ].filter((tag) => tag.label);

  document.getElementById('tags').replaceChildren(...tags.map((tag) => {
    const item = document.createElement('li');
    item.textContent = tag.label;
    if (tag.cls) {
      item.className = tag.cls;
    }
    return item;
  }));
})();
