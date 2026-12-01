'use strict';

const params = new URLSearchParams(location.search);
const name = params.get('name');
if (name) {
  document.getElementById('name').textContent = name;
}

// Tela de descanso: a imagem escolhida no app (só arquivos locais, da pasta "descanso").
const img = params.get('img');
if (img && img.startsWith('file:')) {
  const image = document.getElementById('idle-image');
  image.classList.toggle('contain', params.get('fit') === 'contain');
  image.addEventListener('load', () => {
    image.hidden = false;
    document.getElementById('idle').hidden = true;
  });
  // Se a imagem sumiu da pasta, fica a tela padrão com o nome do painel.
  image.src = img;
}
