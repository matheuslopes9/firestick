'use strict';

/**
 * Descobre os monitores físicos do Windows: modelo (EDID), tipo de ligação
 * (HDMI, VGA, DVI, DisplayPort...) e posição na área de trabalho — para dizer,
 * na aba Transmitir, qual "Tela 1/2" é qual monitor. Sem dependências: um script
 * PowerShell consulta a API de vídeo (EnumDisplayDevices/EnumDisplaySettings) e o WMI.
 * Não usa o Electron, para poder ser testado no Node puro.
 */
const { execFile } = require('node:child_process');

const QUERY_TIMEOUT_MS = 15000;
const CACHE_MS = 30000;

/** VideoOutputTechnology (D3DKMDT_VIDEO_OUTPUT_TECHNOLOGY) → nome curto. */
const CONNECTION_LABELS = Object.freeze({
  [-1]: 'Outro',
  0: 'VGA',
  1: 'S-Video',
  2: 'Vídeo composto',
  3: 'Vídeo componente',
  4: 'DVI',
  5: 'HDMI',
  6: 'Interno (LVDS)',
  8: 'D-Jpn',
  9: 'SDI',
  10: 'DisplayPort',
  11: 'Interno (eDP)',
  12: 'UDI',
  13: 'Interno (UDI)',
  14: 'SDTV',
  15: 'Miracast (sem fio)',
  16: 'USB / dock',
  17: 'Virtual',
  [-2147483648]: 'Tela do notebook',
});

function connectionLabel(code) {
  if (code === null || code === undefined) {
    return null;
  }
  return CONNECTION_LABELS[code] ?? `Tipo ${code}`;
}

/*
 * Script PowerShell: lista os monitores ligados à área de trabalho com posição,
 * resolução, nome do EDID e tipo de conexão, juntando API de vídeo + WMI pelo
 * caminho do dispositivo (DISPLAY\<fabricante+modelo>\<instância>).
 */
const POWERSHELL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class TvPainelDisplays {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DISPLAY_DEVICE {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
    public int dmFields, dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels;
    public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency,
      dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern bool EnumDisplayDevices(string device, uint index, ref DISPLAY_DEVICE info, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE info);
  // O PowerShell converte $null em "" ao chamar a API; aqui o nulo é de verdade.
  public static bool Adapter(uint index, ref DISPLAY_DEVICE info) { return EnumDisplayDevices(null, index, ref info, 0); }
}
'@
function Read-Text($codes) { if (-not $codes) { return $null }; (-join ($codes | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ })).Trim() }
function Get-InstanceKey($path) {
  if (-not $path) { return $null }
  $p = $path -replace '^\\\\\?\\', '' -replace '#\{[^}]+\}$', '' -replace '_\d+$', ''
  ($p -replace '#', '\').ToUpperInvariant()
}
$names = @{}; $connections = @{}
try { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorID | ForEach-Object { $names[(Get-InstanceKey $_.InstanceName)] = Read-Text $_.UserFriendlyName } } catch {}
try { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorConnectionParams | ForEach-Object { $connections[(Get-InstanceKey $_.InstanceName)] = [int]$_.VideoOutputTechnology } } catch {}
$result = @()
for ($i = 0; $i -lt 32; $i++) {
  $adapter = New-Object TvPainelDisplays+DISPLAY_DEVICE; $adapter.cb = [Runtime.InteropServices.Marshal]::SizeOf($adapter)
  if (-not [TvPainelDisplays]::Adapter($i, [ref]$adapter)) { break }
  if (($adapter.StateFlags -band 1) -eq 0) { continue }
  $mode = New-Object TvPainelDisplays+DEVMODE; $mode.dmSize = [Runtime.InteropServices.Marshal]::SizeOf($mode)
  if (-not [TvPainelDisplays]::EnumDisplaySettings($adapter.DeviceName, -1, [ref]$mode)) { continue }
  $monitor = New-Object TvPainelDisplays+DISPLAY_DEVICE; $monitor.cb = [Runtime.InteropServices.Marshal]::SizeOf($monitor)
  $key = $null; $fallbackName = $null
  if ([TvPainelDisplays]::EnumDisplayDevices($adapter.DeviceName, 0, [ref]$monitor, 1)) { $key = Get-InstanceKey $monitor.DeviceID; $fallbackName = $monitor.DeviceString }
  $result += [pscustomobject]@{
    device = $adapter.DeviceName; adapter = $adapter.DeviceString
    x = $mode.dmPositionX; y = $mode.dmPositionY; width = $mode.dmPelsWidth; height = $mode.dmPelsHeight; hz = $mode.dmDisplayFrequency
    primary = (($adapter.StateFlags -band 4) -ne 0)
    name = $(if ($key -and $names[$key]) { $names[$key] } else { $fallbackName })
    connection = $(if ($key -and $connections.ContainsKey($key)) { $connections[$key] } else { $null })
  }
}
ConvertTo-Json -InputObject @($result) -Compress
`;

/** Normaliza a saída do PowerShell (tolerante a campos faltando). */
function parseMonitors(json) {
  const raw = JSON.parse(json || '[]');
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .filter((item) => item && typeof item.device === 'string')
    .map((item) => {
      const number = Number(/DISPLAY(\d+)$/i.exec(item.device)?.[1] ?? 0) || null;
      return Object.freeze({
        device: item.device,
        number,
        x: Number(item.x) || 0,
        y: Number(item.y) || 0,
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        hz: Number(item.hz) || null,
        primary: Boolean(item.primary),
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : null,
        connection: Number.isInteger(item.connection) ? item.connection : null,
      });
    });
}

/**
 * Liga cada display do Electron (com origem física em pixels) ao monitor do Windows
 * na mesma posição. Retorna Map<displayId, descrição pronta para a interface>.
 *
 * @param {{ id: number|string, physicalX: number, physicalY: number, width: number, height: number, primary: boolean }[]} displays
 * @param {ReturnType<typeof parseMonitors>} monitors
 */
/**
 * Posição relativa do monitor ("à esquerda", "à direita", "em cima"...): essencial
 * quando há dois monitores do mesmo modelo.
 */
function placeLabel(display, displays) {
  if (displays.length < 2) {
    return null;
  }
  const xs = displays.map((d) => d.physicalX);
  const ys = displays.map((d) => d.physicalY);
  const spreadX = Math.max(...xs) - Math.min(...xs);
  const spreadY = Math.max(...ys) - Math.min(...ys);
  if (spreadX >= spreadY) {
    if (display.physicalX === Math.min(...xs)) return 'à esquerda';
    if (display.physicalX === Math.max(...xs)) return 'à direita';
    return 'no meio';
  }
  if (display.physicalY === Math.min(...ys)) return 'em cima';
  if (display.physicalY === Math.max(...ys)) return 'embaixo';
  return 'no meio';
}

function describeDisplays(displays, monitors) {
  const byId = new Map();
  displays.forEach((display, index) => {
    const monitor = monitors.find((m) => m.x === display.physicalX && m.y === display.physicalY)
      ?? (monitors.length === displays.length ? monitors[index] : null);
    const number = monitor?.number ?? index + 1;
    const width = monitor?.width || display.width;
    const height = monitor?.height || display.height;
    byId.set(String(display.id), Object.freeze({
      number,
      name: monitor?.name ?? null,
      connection: connectionLabel(monitor?.connection),
      resolution: width && height ? `${width}×${height}` : null,
      hz: monitor?.hz ?? null,
      primary: monitor ? monitor.primary : Boolean(display.primary),
      place: placeLabel(display, displays),
    }));
  });
  return byId;
}

/** Consulta o Windows (com cache curto). Em outro sistema, ou se falhar, devolve []. */
function createMonitorQuery({ exec = execFile, platform = process.platform, now = Date.now } = {}) {
  let cache = null;
  let cachedAt = 0;

  function run() {
    const encoded = Buffer.from(POWERSHELL_SCRIPT, 'utf16le').toString('base64');
    return new Promise((resolve, reject) => {
      exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { timeout: QUERY_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout) => (err ? reject(err) : resolve(stdout)));
    });
  }

  return async function queryMonitors({ fresh = false } = {}) {
    if (platform !== 'win32') {
      return [];
    }
    if (!fresh && cache && now() - cachedAt < CACHE_MS) {
      return cache;
    }
    const output = await run();
    cache = parseMonitors(output.trim().split(/\r?\n/).pop());
    cachedAt = now();
    return cache;
  };
}

module.exports = {
  CONNECTION_LABELS,
  connectionLabel,
  parseMonitors,
  placeLabel,
  describeDisplays,
  createMonitorQuery,
  POWERSHELL_SCRIPT,
};
