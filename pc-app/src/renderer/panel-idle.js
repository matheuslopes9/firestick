'use strict';

const name = new URLSearchParams(location.search).get('name');
if (name) {
  document.getElementById('name').textContent = name;
}
