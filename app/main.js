'use strict';

const { app, BrowserWindow, Menu, ipcMain, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const readline = require('readline');
const { lookupCover } = require('./lib/cover-lookup');

const APP_NAME = 'Lumen';
const APP_ID = 'com.lumen.nowplaying';
const BRIDGE_SCRIPT = path.join(__dirname, 'media', 'media-bridge.ps1');
const CONTROL_SCRIPT = path.join(__dirname, 'media', 'media-control.ps1');
const IS_DEV = Boolean(process.env.LUMEN_DEV);
const MOCK_MODE = process.env.LUMEN_MOCK || '';
const COVER_RETRY_MS = 20000;
const COVER_ATTEMPTS = 3;
const MAX_COVER_ENTRIES = 40;

process.on('uncaughtException', (error) => {
  try {
    log('uncaughtException: ' + (error && error.stack ? error.stack : String(error)));
  } catch (ignored) {
    /* logging itself must never crash the app */
  }
});
process.on('unhandledRejection', (error) => {
  try {
    log('unhandledRejection: ' + (error && error.stack ? error.stack : String(error)));
  } catch (ignored) {
    /* logging itself must never crash the app */
  }
});

let mainWindow = null;
let bridgeProcess = null;
let bridgeRestartTimer = null;
let bridgeStopped = false;
let hasBridgeState = false;
let bridgeFailures = 0;
let bridgeStderrAt = 0;
let latestState = makeIdleState();
let coverCache = new Map();
let commandQueue = Promise.resolve();
const controlProcesses = new Set();
let saveCoverTimer = null;
let logFile = null;
let sleepBlockerId = null;
let mockTimers = [];

if (process.env.LUMEN_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.LUMEN_USER_DATA));
  } catch (error) {
    /* development override only */
  }
}

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir;
  if (root) {
    const candidate = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'powershell.exe';
}

function timestamp() {
  return new Date().toISOString();
}

function initLogging() {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, 'main.log');
    try {
      const stat = fs.statSync(logFile);
      if (stat.size > 2 * 1024 * 1024) {
        fs.renameSync(logFile, path.join(dir, 'main.old.log'));
      }
    } catch (error) {
      /* file does not exist yet */
    }
    fs.appendFileSync(logFile, '\n===== Lumen ' + timestamp() + ' =====\n');
  } catch (error) {
    logFile = null;
  }
}

function log() {
  const message = Array.from(arguments)
    .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
    .join(' ');
  const line = '[' + timestamp() + '] ' + message;
  try {
    if (logFile) fs.appendFileSync(logFile, line + '\n');
  } catch (error) {
    /* logging must never break playback */
  }
  if (IS_DEV) console.log(line);
}

function makeIdleState() {
  return {
    source: 'none',
    appId: '',
    app: '',
    title: '',
    artist: '',
    album: '',
    playing: false,
    status: 'None',
    positionMs: 0,
    durationMs: 0,
    positionAt: Date.now(),
    canPlayPause: false,
    canNext: false,
    canPrev: false,
    canSeek: false,
    key: null,
    coverKey: null,
  };
}

function asString(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

function asFiniteNumber(value, fallback) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function makeTrackKey(state) {
  if (!state.title || state.source === 'none') return null;
  return crypto
    .createHash('sha1')
    .update([state.title, state.artist, state.album].join('\u001f'), 'utf8')
    .digest('hex');
}

function enrichState(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const state = {
    source: input.source === 'smtc' || input.source === 'window' ? input.source : 'none',
    appId: asString(input.appId),
    app: asString(input.app),
    title: asString(input.title),
    artist: asString(input.artist),
    album: asString(input.album),
    playing: false,
    status: asString(input.status) || 'None',
    positionMs: 0,
    durationMs: 0,
    positionAt: Date.now(),
    canPlayPause: false,
    canNext: false,
    canPrev: false,
    canSeek: false,
    key: null,
    coverKey: null,
  };

  if (state.source !== 'none' && !state.title) state.source = 'none';
  if (state.source === 'none') {
    state.status = 'None';
    return state;
  }

  state.playing = Boolean(input.playing);
  state.durationMs = Math.max(0, Math.round(asFiniteNumber(input.durationMs, 0)));
  state.positionMs = Math.max(0, Math.round(asFiniteNumber(input.positionMs, 0)));
  if (state.durationMs > 0 && state.positionMs > state.durationMs) state.positionMs = state.durationMs;
  state.positionAt = asFiniteNumber(input.positionAt, Date.now());
  state.canPlayPause = input.canPlayPause !== false;
  state.canNext = input.canNext !== false;
  state.canPrev = input.canPrev !== false;
  state.canSeek = Boolean(input.canSeek);
  if (!state.app) state.app = '媒体会话';

  const key = makeTrackKey(state);
  state.key = key;
  state.coverKey = key;
  return state;
}

function updatePowerSave(playing) {
  try {
    if (playing && sleepBlockerId === null) {
      sleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      log('powerSaveBlocker started');
    } else if (!playing && sleepBlockerId !== null) {
      if (powerSaveBlocker.isStarted(sleepBlockerId)) powerSaveBlocker.stop(sleepBlockerId);
      sleepBlockerId = null;
      log('powerSaveBlocker stopped');
    }
  } catch (error) {
    log('powerSaveBlocker error: ' + error.message);
  }
}

/* ------------------------------------------------------------------ */
/* Cover art                                                           */
/* ------------------------------------------------------------------ */

function coverPath() {
  return path.join(app.getPath('userData'), 'cover-cache.json');
}

function loadCoverCache() {
  try {
    const raw = fs.readFileSync(coverPath(), 'utf8');
    const json = JSON.parse(raw);
    for (const [key, entry] of Object.entries(json || {})) {
      if (
        entry &&
        typeof entry.dataUrl === 'string' &&
        entry.dataUrl.startsWith('data:image/') &&
        coverCache.size < MAX_COVER_ENTRIES
      ) {
        coverCache.set(key, {
          status: 'ok',
          dataUrl: entry.dataUrl,
          provider: entry.provider || '',
          updatedAt: entry.updatedAt || Date.now(),
        });
      }
    }
    if (coverCache.size) log('cover cache loaded: ' + coverCache.size);
  } catch (error) {
    /* no cache yet */
  }
}

function scheduleCoverSave() {
  if (saveCoverTimer) clearTimeout(saveCoverTimer);
  saveCoverTimer = setTimeout(() => {
    saveCoverTimer = null;
    try {
      const output = {};
      let count = 0;
      for (const [key, entry] of coverCache) {
        if (entry.status === 'ok' && entry.dataUrl) {
          output[key] = { dataUrl: entry.dataUrl, provider: entry.provider, updatedAt: entry.updatedAt };
          count += 1;
          if (count >= MAX_COVER_ENTRIES) break;
        }
      }
      const file = coverPath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(output), 'utf8');
      fs.renameSync(file + '.tmp', file);
    } catch (error) {
      log('cover cache save error: ' + error.message);
    }
  }, 900);
}

function sendCoverIfCurrent(key) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!latestState.key || latestState.key !== key) return;
  const entry = coverCache.get(key);
  if (!entry || entry.status !== 'ok') return;
  mainWindow.webContents.send('lumen:cover', { key: key, dataUrl: entry.dataUrl, provider: entry.provider });
}

async function fetchCover(state, key, entry) {
  try {
    const result = await lookupCover(
      { title: state.title, artist: state.artist, album: state.album },
      (message) => log(message)
    );
    if (coverCache.get(key) !== entry) return;
    if (result) {
      entry.status = 'ok';
      entry.dataUrl = result.dataUrl;
      entry.provider = result.provider;
      entry.updatedAt = Date.now();
      log('cover ready for "' + state.title + '" via ' + result.provider);
      sendCoverIfCurrent(key);
      scheduleCoverSave();
    } else {
      entry.status = 'failed';
      entry.failedAt = Date.now();
      log('cover unavailable for "' + state.title + '"');
    }
  } catch (error) {
    if (coverCache.get(key) !== entry) return;
    entry.status = 'failed';
    entry.failedAt = Date.now();
    log('cover lookup error for "' + state.title + '": ' + error.message);
  }
}

function maybeFetchCover(state) {
  const key = state.key;
  if (!key) return;
  const now = Date.now();
  let entry = coverCache.get(key);

  if (entry) {
    if (entry.status === 'loading' || entry.status === 'ok') return;
    if (entry.status === 'failed') {
      if (entry.attempts >= COVER_ATTEMPTS) return;
      if (now - (entry.failedAt || 0) < COVER_RETRY_MS) return;
    }
  }

  entry = {
    status: 'loading',
    attempts: entry ? entry.attempts + 1 : 1,
    startedAt: now,
  };
  coverCache.set(key, entry);
  evictOldCovers(key);
  fetchCover(state, key, entry);
}

function evictOldCovers(keepKey) {
  if (coverCache.size <= MAX_COVER_ENTRIES) return;
  for (const key of coverCache.keys()) {
    if (coverCache.size <= MAX_COVER_ENTRIES) break;
    if (key !== keepKey) coverCache.delete(key);
  }
}

/* ------------------------------------------------------------------ */
/* State + windows                                                     */
/* ------------------------------------------------------------------ */

function sendState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('lumen:state', latestState);
  }
}

function sendSnapshot() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (hasBridgeState) {
    mainWindow.webContents.send('lumen:state', latestState);
    if (latestState.key) sendCoverIfCurrent(latestState.key);
  }
  mainWindow.webContents.send('lumen:fullscreen', mainWindow.isFullScreen());
}

function applyState(state) {
  const previousKey = latestState.key;
  latestState = state;
  updatePowerSave(state.playing);
  if (state.key && state.key !== previousKey) {
    log('track: ' + [state.title, state.artist, state.album].filter(Boolean).join(' — ') + ' [' + state.app + ']');
  }
  sendState();
  if (state.key) {
    if (state.key !== previousKey) sendCoverIfCurrent(state.key);
    maybeFetchCover(state);
  }
}

function handleBridgeLine(line) {
  if (!line || !line.trim()) return;
  let raw;
  try {
    raw = JSON.parse(line);
  } catch (error) {
    log('bridge: invalid JSON line');
    return;
  }
  const state = enrichState(raw);
  if (state.status === 'Error') {
    bridgeFailures += 1;
    if (IS_DEV) log('bridge reported an error state');
    return;
  }
  bridgeFailures = 0;
  hasBridgeState = true;
  applyState(state);
}

function startBridge() {
  if (bridgeStopped) return;
  const ps = powershellPath();
  log('starting media bridge');
  let child;
  try {
    child = spawn(
      ps,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', BRIDGE_SCRIPT, '-IntervalMs', '700'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch (error) {
    log('bridge spawn failed: ' + error.message);
    scheduleBridgeRestart();
    return;
  }
  bridgeProcess = child;

  const stdout = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  stdout.on('line', handleBridgeLine);

  child.stderr.on('data', (chunk) => {
    const now = Date.now();
    if (now - bridgeStderrAt < 8000) return;
    bridgeStderrAt = now;
    const text = chunk.toString('utf8').trim();
    if (text) log('bridge stderr: ' + text.slice(0, 500));
  });

  child.on('error', (error) => {
    log('bridge process error: ' + error.message);
  });

  child.on('exit', (code, signal) => {
    if (bridgeProcess === child) bridgeProcess = null;
    if (bridgeStopped) return;
    log('bridge exited (' + code + '/' + signal + ')');
    scheduleBridgeRestart();
  });
}

function scheduleBridgeRestart() {
  if (bridgeStopped || bridgeRestartTimer) return;
  const delay = Math.min(5000, 700 * Math.max(1, bridgeFailures + 1));
  bridgeRestartTimer = setTimeout(() => {
    bridgeRestartTimer = null;
    startBridge();
  }, delay);
}

function stopBridge() {
  bridgeStopped = true;
  if (bridgeRestartTimer) {
    clearTimeout(bridgeRestartTimer);
    bridgeRestartTimer = null;
  }
  if (bridgeProcess) {
    try {
      bridgeProcess.kill();
    } catch (error) {
      /* ignore */
    }
    bridgeProcess = null;
  }
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

function runControl(action, positionMs) {
  return new Promise((resolve) => {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CONTROL_SCRIPT, '-Action', action];
    if (action === 'seek') args.push('-PositionMs', String(Math.round(positionMs)));

    let child;
    try {
      child = spawn(powershellPath(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ ok: false, error: '无法启动播放控制' });
      return;
    }
    controlProcesses.add(child);
    const stdoutChunks = [];
    const stderrChunks = [];
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (error) {
        /* ignore */
      }
    }, 9000);

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      controlProcesses.delete(child);
      log('control spawn error: ' + error.message);
      resolve({ ok: false, error: '无法启动播放控制' });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      controlProcesses.delete(child);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (stderr) log('control stderr: ' + stderr.slice(0, 300));
      const lines = stdout.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
      let result = null;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          result = JSON.parse(lines[i]);
          break;
        } catch (error) {
          /* try previous line */
        }
      }
      if (!result) {
        log('control failed: ' + action + ' (exit ' + code + ')');
        resolve({ ok: false, error: '播放器没有响应' });
        return;
      }
      if (!result.ok) log('control rejected: ' + action + ' — ' + (result.error || 'unknown'));
      resolve({
        ok: Boolean(result.ok),
        via: result.via || '',
        action: result.action || action,
        error: result.error || '',
      });
    });
  });
}

function enqueueControl(task) {
  const run = commandQueue.then(task, task);
  commandQueue = run.catch(() => undefined);
  return run;
}

function isTrustedSender(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
}

function registerIpc() {
  ipcMain.handle('lumen:command', (event, action, payload) => {
    if (!isTrustedSender(event)) return { ok: false, error: '未授权的请求' };
    if (!['playpause', 'next', 'prev', 'seek'].includes(action)) return { ok: false, error: '未知的控制指令' };

    if (action === 'seek') {
      const ms = Number(payload && payload.positionMs);
      if (!Number.isFinite(ms) || ms < 0) return { ok: false, error: '无效的播放位置' };
      return enqueueControl(() => runControl('seek', ms));
    }
    return enqueueControl(() => runControl(action));
  });

  ipcMain.handle('lumen:toggle-fullscreen', (event) => {
    if (!isTrustedSender(event) || !mainWindow) return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
  });

  ipcMain.handle('lumen:exit-fullscreen', (event) => {
    if (!isTrustedSender(event) || !mainWindow) return false;
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    return true;
  });

  ipcMain.handle('lumen:quit', (event) => {
    if (!isTrustedSender(event)) return false;
    setImmediate(() => app.quit());
    return true;
  });

  ipcMain.handle('lumen:get-state', (event) => {
    if (!isTrustedSender(event)) return null;
    return hasBridgeState ? latestState : null;
  });
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildContextMenu(window) {
  const template = [
    {
      label: window.isFullScreen() ? '退出全屏' : '进入全屏',
      click: () => window.setFullScreen(!window.isFullScreen()),
    },
    { type: 'separator' },
    { label: '重新载入界面', click: () => window.webContents.reloadIgnoringCache() },
    { type: 'separator' },
    { label: '退出 Lumen', click: () => app.quit() },
  ];
  if (IS_DEV) {
    template.push({ type: 'separator' }, { label: '检查元素', click: () => window.webContents.inspectElement(0, 0) });
  }
  Menu.buildFromTemplate(template).popup({ window: window });
}

function createWindow() {
  const iconPath = path.join(__dirname, 'assets', 'icons', 'lumen.ico');
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 920,
    minHeight: 560,
    fullscreen: false,
    frame: false,
    show: false,
    backgroundColor: '#050507',
    title: 'Lumen',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: IS_DEV,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  if (process.platform === 'win32') {
    try {
      mainWindow.setThumbarButtons([]);
    } catch (error) {
      /* thumbar is optional */
    }
  }

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    // Electron on Windows ignores `fullscreen: true` for hidden windows, so enter
    // fullscreen explicitly after the window is shown.
    if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
    mainWindow.focus();
    sendSnapshot();
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
        mainWindow.webContents.send('lumen:fullscreen', mainWindow.isFullScreen());
      }
    }, 350);
  });

  mainWindow.on('enter-full-screen', () => {
    if (mainWindow) mainWindow.webContents.send('lumen:fullscreen', true);
  });
  mainWindow.on('leave-full-screen', () => {
    if (mainWindow) mainWindow.webContents.send('lumen:fullscreen', false);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    sendSnapshot();
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    log('did-fail-load: ' + errorCode + ' ' + errorDescription);
  });

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if (level >= 2) log('renderer[' + level + '] ' + message + ' @ ' + sourceId + ':' + line);
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    log('renderer gone: ' + details.reason);
    if (details.reason !== 'clean-exit' && mainWindow) {
      setTimeout(() => {
        if (mainWindow) mainWindow.reload();
      }, 800);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (IS_DEV && input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
      mainWindow.webContents.toggleDevTools();
    }
  });

  mainWindow.webContents.on('context-menu', () => buildContextMenu(mainWindow));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.on('unresponsive', () => log('window became unresponsive'));
  mainWindow.on('responsive', () => log('window responsive again'));
}

/* ------------------------------------------------------------------ */
/* Development mock states (LUMEN_MOCK=idle|track|long)                */
/* ------------------------------------------------------------------ */

function startMockMode() {
  const send = (delay, raw) => {
    const timer = setTimeout(() => {
      const state = enrichState(raw);
      hasBridgeState = true;
      applyState(state);
    }, delay);
    mockTimers.push(timer);
  };

  if (MOCK_MODE === 'idle') {
    send(400, { source: 'none' });
    return;
  }

  if (MOCK_MODE === 'track' || MOCK_MODE === 'long') {
    const long = MOCK_MODE === 'long';
    const positionAt = Date.now();
    send(400, {
      source: 'smtc',
      appId: 'Spotify.exe',
      app: 'Spotify',
      title: long ? '在银河尽头等一场无声的雨（现场版）' : '晴天',
      artist: long ? '林深见鹿 & The Midnight Ensemble' : '周杰伦',
      album: long ? '夜航星图 · 2026 巡演实录' : '叶惠美',
      playing: true,
      status: 'Playing',
      positionMs: long ? 68000 : 42000,
      durationMs: long ? 254000 : 269000,
      positionAt: positionAt,
      canPlayPause: true,
      canNext: true,
      canPrev: true,
      canSeek: true,
    });
    return;
  }
}

/* ------------------------------------------------------------------ */
/* App lifecycle                                                       */
/* ------------------------------------------------------------------ */

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      showWindow();
    }
  });

  app.whenReady().then(() => {
    initLogging();
    log('Lumen starting (electron ' + process.versions.electron + ')' + (MOCK_MODE ? ' [mock=' + MOCK_MODE + ']' : ''));
    loadCoverCache();
    registerIpc();
    Menu.setApplicationMenu(null);
    createWindow();

    if (MOCK_MODE === 'idle' || MOCK_MODE === 'track' || MOCK_MODE === 'long') {
      startMockMode();
    } else {
      startBridge();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    log('Lumen quitting');
    if (saveCoverTimer) {
      clearTimeout(saveCoverTimer);
      saveCoverTimer = null;
      try {
        const output = {};
        let count = 0;
        for (const [key, entry] of coverCache) {
          if (entry.status === 'ok' && entry.dataUrl) {
            output[key] = { dataUrl: entry.dataUrl, provider: entry.provider, updatedAt: entry.updatedAt };
            count += 1;
            if (count >= MAX_COVER_ENTRIES) break;
          }
        }
        const file = coverPath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(output), 'utf8');
      } catch (error) {
        /* ignore */
      }
    }
    for (const timer of mockTimers) clearTimeout(timer);
    mockTimers = [];
    stopBridge();
    for (const child of controlProcesses) {
      try {
        child.kill();
      } catch (error) {
        /* ignore */
      }
    }
    controlProcesses.clear();
    if (sleepBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(sleepBlockerId)) powerSaveBlocker.stop(sleepBlockerId);
      } catch (error) {
        /* ignore */
      }
      sleepBlockerId = null;
    }
  });
}
