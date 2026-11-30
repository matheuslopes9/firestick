'use strict';

const params = new URLSearchParams(location.search);
document.getElementById('values').textContent =
  `Horizontal ${params.get('h') ?? '100'}%  •  Vertical ${params.get('v') ?? '100'}%`;
