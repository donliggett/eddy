// The desktop sensor: app category in focus, idle time and typing pace.
//
// Off unless the user turns it on. It runs a small helper (windows.ps1) that reports
// the foreground process name, the idle time and an input count. The process name is
// turned into a category on the next line of code and then forgotten: only the
// category leaves this file. Nothing here can see a window title or a key.
//
// Windows only for now. `available()` is the seam for other platforms: a helper that
// prints the same JSON lines is all that is needed.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const CATEGORIES = {
  editor: ['code', 'code - insiders', 'cursor', 'windsurf', 'devenv', 'idea64', 'pycharm64', 'webstorm64', 'rider64', 'clion64', 'goland64',
    'rustrover64', 'phpstorm64', 'datagrip64', 'studio64', 'sublime_text', 'notepad++', 'zed', 'atom', 'nvim', 'nvim-qt', 'gvim', 'vim', 'emacs', 'fleet'],
  terminal: ['windowsterminal', 'wt', 'powershell', 'powershell_ise', 'pwsh', 'cmd', 'conhost', 'openconsole', 'alacritty', 'wezterm-gui', 'mintty',
    'hyper', 'kitty', 'tabby', 'warp', 'bash', 'wsl', 'ubuntu'],
  docs: ['winword', 'wordpad', 'soffice', 'swriter', 'scrivener', 'typora', 'iawriter', 'focuswriter', 'marktext', 'acrord32', 'acrobat'],
  notes: ['obsidian', 'notion', 'onenote', 'logseq', 'evernote', 'notepad', 'joplin', 'anytype', 'craft'],
  browser: ['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'zen', 'librewolf'],
  comms: ['slack', 'discord', 'outlook', 'olk', 'thunderbird', 'telegram', 'whatsapp', 'signal', 'hxoutlook', 'mailspring'],
  call: ['zoom', 'teams', 'ms-teams', 'webex', 'webexmta', 'skype', 'cpthost', 'facetime', 'lync'],
  media: ['vlc', 'spotify', 'wmplayer', 'mpv', 'mpc-hc64', 'mpc-be64', 'itunes', 'applemusic', 'foobar2000', 'plex', 'tidal', 'musicbee', 'video.ui', 'microsoft.media.player'],
  design: ['figma', 'photoshop', 'illustrator', 'indesign', 'blender', 'afterfx', 'adobe premiere pro', 'resolve', 'gimp-2.10', 'gimp', 'inkscape',
    'krita', 'affinity designer 2', 'affinity photo 2', 'ableton live 12 suite', 'reaper', 'fl64'],
};

const CATEGORY_OF = new Map();
for (const [category, names] of Object.entries(CATEGORIES)) for (const name of names) CATEGORY_OF.set(name, category);

/** The category for a process name. The name is not kept. */
export function categorise(processName) {
  const name = String(processName || '').toLowerCase().replace(/\.exe$/, '').trim();
  if (!name) return null;
  return CATEGORY_OF.get(name) || 'other';
}

/** Turn one helper line into signals. */
export function readSample(line) {
  let sample;
  try {
    sample = JSON.parse(line);
  } catch {
    return null;
  }
  const signals = {};
  const category = categorise(sample.app);
  if (category) signals.app = category;
  if (Number.isFinite(sample.idle)) signals.idle_seconds = Math.max(0, Math.round(sample.idle));
  if (Number.isFinite(sample.keys) && sample.span > 0) signals.typing_cpm = Math.min(1500, Math.round((sample.keys * 60) / sample.span));
  return signals;
}

export class DesktopSensor {
  constructor(report, log = () => {}) {
    this.report = report;
    this.log = log;
    this.child = null;
    this.error = null;
  }

  static available() {
    return process.platform === 'win32';
  }

  get running() {
    return Boolean(this.child);
  }

  start() {
    if (this.child) return;
    if (!DesktopSensor.available()) {
      this.error = 'The desktop sensor is only built for Windows so far.';
      return;
    }
    this.error = null;
    const script = fileURLToPath(new URL('./windows.ps1', import.meta.url));
    // ExecutionPolicy applies to this one process only; nothing on the machine is changed.
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (line) => {
      const signals = readSample(line);
      if (signals && Object.keys(signals).length) this.report(signals);
    });
    let complaint = '';
    child.stderr.on('data', (chunk) => {
      complaint = (complaint + chunk).slice(-400);
    });
    child.on('error', (error) => {
      this.error = error.message;
      if (this.child === child) this.child = null;
    });
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      if (code) {
        this.error = `the sensor stopped (${complaint.trim().split('\n')[0] || `exit ${code}`})`;
        this.log('desktop sensor:', this.error);
      }
    });
    this.log('desktop sensor on (app category, idle time, typing pace)');
  }

  stop() {
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    child.kill();
    this.report({ app: null, idle_seconds: null, typing_cpm: null, typing: null });
  }
}
