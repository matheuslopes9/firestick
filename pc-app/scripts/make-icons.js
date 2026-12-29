'use strict';

/**
 * Gera os PNGs da marca a partir de src/renderer/logo.svg:
 * - src/assets/icon.png (256 px: .exe, janela e favicon) e tray.png (32 px, desenho simplificado);
 * - banner da tela inicial da Fire TV / Android TV (640×360).
 * Uso: npm run icons (roda no Electron, que desenha o SVG).
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const TV_RES = path.join(ROOT, '..', 'tv-app', 'app', 'src', 'main', 'res');
const LOGO = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'logo.svg'), 'utf8');
const LOGO_SHAPES = LOGO.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const BACKGROUND = '#0b0f1a';

const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="none" `
  + `stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const ICON = svg('19 0 560 560', `<rect x="19" width="560" height="560" rx="105" fill="${BACKGROUND}"/>${LOGO_SHAPES}`);

/** Em 16–32 px os detalhes viram borrão: só o monitor e os blocos de cor. */
const TRAY = svg('59 40 480 480', `<rect x="59" y="40" width="480" height="480" rx="90" fill="${BACKGROUND}"/>
  <rect x="99" y="104" width="400" height="290" rx="34" stroke="#fff" stroke-width="32"/>
  <path d="M299 400v50M214 456h170" stroke="#fff" stroke-width="32"/>
  <rect x="139" y="144" width="190" height="90" rx="14" fill="#fff"/>
  <rect x="353" y="144" width="106" height="90" rx="14" fill="#fff"/>
  <rect x="139" y="258" width="106" height="96" rx="14" fill="#1a7cf0"/>
  <rect x="269" y="258" width="190" height="96" rx="14" fill="#2bc48a"/>`);

const BANNER = svg('0 0 640 360', `<rect width="640" height="360" fill="${BACKGROUND}"/>
  <svg x="50" y="92" width="213" height="176" viewBox="84 102 430 356">${LOGO_SHAPES}</svg>
  <text x="292" y="190" fill="#fff" font-family="Segoe UI" font-weight="700" font-size="66" letter-spacing="-2">TV Painel</text>
  <text x="295" y="234" fill="#8b97a8" font-family="Segoe UI" font-weight="500" font-size="27" letter-spacing="4.6">sala de controle</text>`);

const OUTPUTS = [
  [path.join(ROOT, 'src', 'assets', 'icon.png'), ICON, 256, 256],
  [path.join(ROOT, 'src', 'assets', 'tray.png'), TRAY, 32, 32],
  [path.join(TV_RES, 'drawable-xxxhdpi', 'banner.png'), BANNER, 640, 360],
];

/** Roda na página: desenha o SVG no tamanho exato, sem depender da escala do monitor. */
async function draw(source, width, height) {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source.replace('<svg ', `<svg width="${width}" height="${height}" `))}`;
  await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  canvas.getContext('2d').drawImage(image, 0, 0, width, height);
  return canvas.toDataURL('image/png').split(',')[1];
}

async function main() {
  await app.whenReady();
  const window = new BrowserWindow({ show: false });
  await window.loadURL('about:blank');
  for (const [file, source, width, height] of OUTPUTS) {
    const base64 = await window.webContents.executeJavaScript(`(${draw})(${JSON.stringify(source)}, ${width}, ${height})`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(base64, 'base64'));
    console.log(`gerado ${path.relative(ROOT, file)} (${width}×${height})`);
  }
}

main().then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
