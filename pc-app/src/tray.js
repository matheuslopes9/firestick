'use strict';

const path = require('node:path');
const { Menu, Tray, nativeImage } = require('electron');

/**
 * Ícone na bandeja do Windows (ao lado do relógio). Ao minimizar, o app vai para lá
 * em vez de ocupar a barra de tarefas.
 *
 * @param {{ onShow: () => void, onStopCast: () => void, onQuit: () => void }} actions
 */
function createAppTray({ onShow, onStopCast, onQuit }) {
  const tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  let casting = false;
  let tipShown = false;

  function refresh() {
    tray.setToolTip(casting ? 'TV Painel Controle — transmitindo' : 'TV Painel Controle');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Abrir TV Painel', click: onShow },
      { label: 'Parar transmissão', enabled: casting, click: onStopCast },
      { type: 'separator' },
      { label: 'Sair', click: onQuit },
    ]));
  }

  tray.on('click', onShow);
  tray.on('double-click', onShow);
  tray.on('balloon-click', onShow);
  refresh();

  return Object.freeze({
    setCasting(value) {
      casting = Boolean(value);
      refresh();
    },
    /** Avisa (uma vez por sessão) que o app continua rodando na bandeja. */
    notifyMinimized() {
      if (tipShown) {
        return;
      }
      tipShown = true;
      tray.displayBalloon({
        title: 'TV Painel continua aberto',
        content: 'Ele está aqui na bandeja. Clique no ícone para abrir de novo.',
        iconType: 'info',
      });
    },
    /** Versão nova encontrada pela verificação automática. */
    notifyUpdate(version) {
      tray.displayBalloon({
        title: `TV Painel ${version} disponível`,
        content: 'Abra o app em Sistema → Atualizações e clique em "Atualizar agora".',
        iconType: 'info',
      });
    },
    destroy: () => tray.destroy(),
  });
}

module.exports = { createAppTray };
