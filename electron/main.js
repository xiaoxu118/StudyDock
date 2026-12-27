'use strict';

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  screen,
  nativeImage
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { createStore, normalizeData, randomId, TAG_LIMIT, TAG_COLOR_COUNT } = require('./store');

/* ------------------------------------------------------------------ */
/* App identity and user data directory                                */
/* ------------------------------------------------------------------ */

app.setName('StudyDock');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.studydock.app');
}

const envDir = process.env.STUDYDOCK_USER_DATA;
const userDataDir =
  envDir && envDir.trim()
    ? path.resolve(envDir.trim())
    : path.join(app.getPath('appData'), 'StudyDock');
try {
  fs.mkdirSync(userDataDir, { recursive: true });
} catch (err) {
  console.error('[main] cannot prepare user data dir:', userDataDir, err && err.message);
}
app.setPath('userData', userDataDir);

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const SRC_DIR = path.join(__dirname, '..', 'src');
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const ICON_APP = path.join(SRC_DIR, 'assets', 'icons', 'app.png');
const ICON_TRAY = path.join(SRC_DIR, 'assets', 'icons', 'tray.png');
const SRC_URL_PREFIX = pathToFileURL(SRC_DIR).href.replace(/\/?$/, '/');

const DEFAULT_W = 448;
const DEFAULT_H = 620;
const MIN_W = 360;
const MIN_H = 420;
const MAX_W = 920;
const MAX_H = 760;

const QUICK_WIDTH = 404; // 372px panel + 16px shadow margins
const QUICK_MIN_H = 220;
const QUICK_MAX_H = 680;
const BUBBLE_WIDTH = 324;
const BUBBLE_HEIGHT = 148;
const SAVED_WIDTH = 200;
const SAVED_HEIGHT = 80;

const SHORTCUT = 'CommandOrControl+Shift+Space';
const TRAY_TIP = '小待办';

const WEB_PREFS = {
  preload: PRELOAD_PATH,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: false,
  webviewTag: false
};

/* ------------------------------------------------------------------ */
/* Runtime state                                                       */
/* ------------------------------------------------------------------ */

let store = null;
let mainWin = null;
let quickWin = null;
let bubbleWin = null;
let tray = null;
let isQuitting = false;
let trayReady = false;
let shortcutRegistered = false;
let pendingQuickSelectId = null;
let initialMainShown = false;
let pendingMainGeometry = null;
let mainRendererReady = false;
let mainReadyToShow = false;
let initialCalibration = null;
let mainStateTimer = null;
let quickReadyTimer = null;
let bubbleTimer = null;
let trayMenuTemplate = [];
const E2E_HOOKS = process.env.STUDYDOCK_E2E === '1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isInternalUrl(url) {
  return typeof url === 'string' && url.startsWith(SRC_URL_PREFIX);
}

function hardenWebContents(wc) {
  if (!wc) return;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, url) => {
    if (!isInternalUrl(url)) event.preventDefault();
  });
  wc.on('will-redirect', (event) => {
    event.preventDefault();
  });
  wc.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}

function currentMainState() {
  if (!mainWin || mainWin.isDestroyed()) return null;
  const b =
    typeof mainWin.__nativeGetBounds === 'function'
      ? mainWin.__nativeGetBounds()
      : mainWin.getBounds();
  const cs = mainWin.getContentSize();
  return {
    x: Math.round(b.x),
    y: Math.round(b.y),
    w: Math.round(cs[0]),
    h: Math.round(cs[1]),
    pinned: mainWin.isAlwaysOnTop()
  };
}

function persistMainWindowState() {
  if (!store) return;
  const s = currentMainState();
  if (s) store.writeWindowState(s);
}

function scheduleMainStateSave() {
  clearTimeout(mainStateTimer);
  mainStateTimer = setTimeout(() => {
    mainStateTimer = null;
    persistMainWindowState();
  }, 250);
}

/* ------------------------------------------------------------------ */
/* Main window                                                         */
/* ------------------------------------------------------------------ */

function resolveMainBounds(saved) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  let w = clamp(Math.round(isFiniteNumber(saved.w) ? saved.w : DEFAULT_W), MIN_W, MAX_W);
  let h = clamp(Math.round(isFiniteNumber(saved.h) ? saved.h : DEFAULT_H), MIN_H, MAX_H);

  let target = null;
  if (isFiniteNumber(saved.x) && isFiniteNumber(saved.y)) {
    let bestArea = 0;
    for (const d of displays) {
      const wa = d.workArea;
      const ix = Math.max(0, Math.min(saved.x + w, wa.x + wa.width) - Math.max(saved.x, wa.x));
      const iy = Math.max(0, Math.min(saved.y + h, wa.y + wa.height) - Math.max(saved.y, wa.y));
      const area = ix * iy;
      if (area > bestArea) {
        bestArea = area;
        target = d;
      }
    }
    // Require a meaningful visible chunk; otherwise treat as off-screen.
    if (bestArea < 120 * 60) target = null;
  }

  const display = target || primary;
  const wa = display.workArea;
  // Leave a tiny allowance for the invisible native thick-frame border so the
  // outer window stays inside the work area while the content matches w x h.
  const maxContentW = Math.max(1, wa.width - 4);
  const maxContentH = Math.max(1, wa.height - 4);
  w = Math.max(Math.min(MIN_W, maxContentW), Math.min(w, maxContentW));
  h = Math.max(Math.min(MIN_H, maxContentH), Math.min(h, maxContentH));

  let x;
  let y;
  const fromSaved = !!(target && isFiniteNumber(saved.x) && isFiniteNumber(saved.y));
  if (fromSaved) {
    x = clamp(Math.round(saved.x), wa.x, wa.x + Math.max(0, wa.width - w - 4));
    y = clamp(Math.round(saved.y), wa.y, wa.y + Math.max(0, wa.height - h - 4));
  } else {
    x = Math.round(wa.x + (wa.width - w) / 2);
    y = Math.round(wa.y + (wa.height - h) / 2);
  }
  return { x, y, w, h, fromSaved };
}

function applyInitialMainGeometry(win, g) {
  if (!win || win.isDestroyed() || !g) return;
  try {
    // On Windows, frame:false + thickFrame adds an invisible resize border and
    // setPosition() can re-inflate the content size under DPI scaling. Apply
    // position first and setContentSize() last so the web viewport is exactly
    // the designed 448x620 (or the remembered size).
    let targetX = g.x;
    let targetY = g.y;
    if (!g.fromSaved) {
      const wa = screen.getDisplayNearestPoint({ x: g.x, y: g.y }).workArea;
      targetX = Math.round(wa.x + (wa.width - g.w - 2) / 2);
      targetY = Math.round(wa.y + (wa.height - g.h - 1) / 2);
    }
    win.setBounds({ x: targetX, y: targetY, width: g.w, height: g.h });
  } catch (err) {
    console.error('[main] initial sizing failed:', err && err.message);
  }
}

function cancelInitialCalibration() {
  if (!initialCalibration) return;
  const c = initialCalibration;
  initialCalibration = null;
  for (const timer of c.timers) clearTimeout(timer);
  c.timers = [];
}

function currentNativeBounds(win) {
  if (!win || win.isDestroyed()) return null;
  try {
    return typeof win.__nativeGetBounds === 'function' ? win.__nativeGetBounds() : win.getBounds();
  } catch (_) {
    return null;
  }
}

function calibrationSizeAllowed(calib, cs) {
  return calib.allowedSizes.some((s) => s[0] === cs[0] && s[1] === cs[1]);
}

function handleInitialCalibrationGeometry(win) {
  if (!initialCalibration || initialCalibration.win !== win) return;
  const c = initialCalibration;
  if (c.writing) return;
  try {
    const cs = win.getContentSize();
    const pos = currentNativeBounds(win);
    const posKnown =
      !c.origin ||
      !pos ||
      (Math.abs(pos.x - c.origin.x) <= 1 && Math.abs(pos.y - c.origin.y) <= 1);
    if (!posKnown || !calibrationSizeAllowed(c, cs)) {
      // The window was moved/resized by the user or an external caller while
      // the startup rounding calibration was pending: never touch its size.
      cancelInitialCalibration();
      return;
    }
    if (cs[0] === c.targetW && cs[1] === c.targetH) cancelInitialCalibration();
  } catch (_) {
    cancelInitialCalibration();
  }
}

function startInitialCalibration(win, g) {
  cancelInitialCalibration();
  if (!win || win.isDestroyed() || !g) return;
  const calib = {
    win,
    targetW: g.w,
    targetH: g.h,
    reqW: g.w,
    reqH: g.h,
    timers: [],
    writing: false,
    allowedSizes: [],
    origin: null
  };
  try {
    const cs0 = win.getContentSize();
    calib.allowedSizes.push([cs0[0], cs0[1]]);
    calib.allowedSizes.push([g.w, g.h]);
    const pos = currentNativeBounds(win);
    if (pos) calib.origin = { x: pos.x, y: pos.y };
  } catch (_) {
    return;
  }
  initialCalibration = calib;

  const correct = () => {
    if (initialCalibration !== calib) return;
    if (!mainWin || mainWin.isDestroyed() || mainWin !== win) {
      cancelInitialCalibration();
      return;
    }
    try {
      const cs = win.getContentSize();
      const pos = currentNativeBounds(win);
      const posKnown =
        !calib.origin ||
        !pos ||
        (Math.abs(pos.x - calib.origin.x) <= 1 && Math.abs(pos.y - calib.origin.y) <= 1);
      // Only adjust sizes that are still part of this calibration chain. If
      // anything else changed the window, abort instead of accumulating an
      // offset from the externally chosen size.
      if (!posKnown || !calibrationSizeAllowed(calib, cs)) {
        cancelInitialCalibration();
        return;
      }
      if (cs[0] === calib.targetW && cs[1] === calib.targetH) {
        cancelInitialCalibration();
        return;
      }
      calib.reqW += calib.targetW - cs[0];
      calib.reqH += calib.targetH - cs[1];
      if (calib.reqW <= 200 || calib.reqH <= 200) {
        cancelInitialCalibration();
        return;
      }
      calib.allowedSizes.push([calib.reqW, calib.reqH]);
      calib.writing = true;
      try {
        win.setContentSize(calib.reqW, calib.reqH);
        const after = win.getContentSize();
        calib.allowedSizes.push([after[0], after[1]]);
      } finally {
        calib.writing = false;
      }
    } catch (_) {
      cancelInitialCalibration();
    }
  };

  // Windows DPI rounding of the invisible thickFrame border can make a
  // requested content size land 1px off. Calibrate shortly after first show,
  // but only while the window still holds our own expected geometry.
  calib.timers = [80, 220, 380].map((ms) => setTimeout(correct, ms));
}

function showInitialMain(force) {
  if (initialMainShown || isQuitting) return;
  if (!mainWin || mainWin.isDestroyed()) return;
  if (!force && !(mainRendererReady && mainReadyToShow)) return;
  const g = pendingMainGeometry;
  if (g) applyInitialMainGeometry(mainWin, g);
  initialMainShown = true;
  mainWin.show();
  mainWin.focus();
  if (g) {
    pendingMainGeometry = null;
    startInitialCalibration(mainWin, g);
  }
}

function createMainWindow() {
  const saved = (store && store.readWindowState()) || {};
  const bounds = resolveMainBounds(saved);
  const pinned = !!saved.pinned;

  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.w,
    height: bounds.h,
    minWidth: MIN_W,
    minHeight: MIN_H,
    maxWidth: MAX_W,
    maxHeight: MAX_H,
    frame: false,
    thickFrame: true,
    resizable: true,
    movable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: '小待办',
    icon: ICON_APP,
    backgroundColor: '#FFFDF8',
    autoHideMenuBar: true,
    alwaysOnTop: pinned,
    webPreferences: {
      ...WEB_PREFS,
      backgroundThrottling: false
    }
  });
  mainWin = win;
  initialMainShown = false;
  pendingMainGeometry = bounds;
  mainRendererReady = false;
  mainReadyToShow = false;
  win.setMenu(null);
  hardenWebContents(win.webContents);

  // With frame:false + thickFrame on Windows, native bounds include an
  // invisible resize border and setBounds() can land 1px off around the
  // min/max limits. Report the visible content bounds as window bounds, and
  // briefly echo programmatic setBounds() targets as the logical bounds so
  // 448x620 / 360x420 / 920x760 stay exact (native drag/resize still reports
  // the real content bounds once the short programmatic window ends).
  if (process.platform === 'win32') {
    const nativeGetBounds = win.getBounds.bind(win);
    const nativeSetBounds = win.setBounds.bind(win);
    let logicalBounds = null;
    let logicalTimer = null;
    win.__nativeGetBounds = nativeGetBounds;
    win.setBounds = function patchedSetBounds(b) {
      if (!b || typeof b !== 'object') return nativeSetBounds(b);
      const ret = nativeSetBounds(b);
      if (typeof b.width === 'number' && typeof b.height === 'number') {
        const base = nativeGetBounds();
        logicalBounds = {
          x: Math.round(typeof b.x === 'number' ? b.x : base.x),
          y: Math.round(typeof b.y === 'number' ? b.y : base.y),
          width: clamp(Math.round(b.width), MIN_W, MAX_W),
          height: clamp(Math.round(b.height), MIN_H, MAX_H)
        };
        clearTimeout(logicalTimer);
        logicalTimer = setTimeout(() => {
          logicalBounds = null;
          logicalTimer = null;
        }, 260);
      }
      return ret;
    };
    win.getBounds = function patchedGetBounds() {
      if (logicalBounds) return { ...logicalBounds };
      try {
        const cb = win.getContentBounds();
        if (cb && cb.width > 0 && cb.height > 0) return cb;
      } catch (_) {
        /* fall through */
      }
      return nativeGetBounds();
    };
    win.on('closed', () => {
      clearTimeout(logicalTimer);
      logicalTimer = null;
    });
  }

  win.once('ready-to-show', () => {
    mainReadyToShow = true;
    showInitialMain(false);
  });
  win.webContents.once('did-finish-load', () => {
    // Fallback so a renderer error can never leave the app invisible.
    setTimeout(() => showInitialMain(true), 900);
  });

  win.on('move', () => {
    scheduleMainStateSave();
    handleInitialCalibrationGeometry(win);
  });
  win.on('resize', () => {
    scheduleMainStateSave();
    handleInitialCalibrationGeometry(win);
  });

  win.on('close', (event) => {
    if (isQuitting) {
      persistMainWindowState();
      return;
    }
    event.preventDefault();
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('close-requested');
  });

  win.on('closed', () => {
    clearTimeout(mainStateTimer);
    mainStateTimer = null;
    if (initialCalibration && initialCalibration.win === win) cancelInitialCalibration();
    if (mainWin === win) {
      mainWin = null;
      pendingMainGeometry = null;
    }
  });

  win.loadFile(path.join(SRC_DIR, 'index.html'));
}

function showMain() {
  if (isQuitting) return;
  closeBubble();
  if (!mainWin || mainWin.isDestroyed()) {
    if (app.isReady()) createMainWindow();
    return;
  }
  const wasHidden = !mainWin.isVisible() || mainWin.isMinimized();
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
  if (wasHidden) {
    const payload = {};
    if (pendingQuickSelectId) {
      payload.quickSaved = true;
      payload.selectedId = pendingQuickSelectId;
      pendingQuickSelectId = null;
    }
    if (!mainWin.webContents.isDestroyed()) {
      mainWin.webContents.send('main-shown', payload);
    }
  }
}

function hideMainToTray() {
  if (!mainWin || mainWin.isDestroyed()) return;
  persistMainWindowState();
  mainWin.hide();
  showBubble('tray');
}

async function flushMainRenderer() {
  if (!mainWin || mainWin.isDestroyed()) return;
  // Hidden windows have already flushed before hiding; quick-save merges are
  // written by the main process. Flushing a hidden renderer could overwrite a
  // newer quick-saved snapshot with its stale in-memory state.
  if (!mainWin.isVisible() || mainWin.isMinimized()) return;
  const wc = mainWin.webContents;
  if (!wc || wc.isDestroyed() || wc.isLoading()) return;
  try {
    await Promise.race([
      wc.executeJavaScript(
        '(typeof window.__studydockFlush === "function" ? window.__studydockFlush() : null)',
        true
      ),
      sleep(600)
    ]);
  } catch (err) {
    // Renderer may be reloading or gone; never block window actions.
  }
}

async function performQuit() {
  if (isQuitting) return;
  isQuitting = true;
  clearTimeout(bubbleTimer);
  if (bubbleWin && !bubbleWin.isDestroyed()) {
    try {
      bubbleWin.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  bubbleWin = null;
  clearTimeout(quickReadyTimer);
  if (quickWin && !quickWin.isDestroyed()) {
    try {
      quickWin.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  quickWin = null;
  await flushMainRenderer();
  persistMainWindowState();
  app.quit();
}

/* ------------------------------------------------------------------ */
/* Quick capture window                                                */
/* ------------------------------------------------------------------ */

function quickWindowPosition(width, height) {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const wa = display.workArea;
  const x = clamp(Math.round(wa.x + (wa.width - width) / 2), wa.x, wa.x + wa.width - width);
  const y = clamp(
    Math.round(wa.y + Math.max(12, (wa.height - height) * 0.28)),
    wa.y,
    wa.y + wa.height - height
  );
  return { x, y };
}

function placeQuickWindow(win, height) {
  if (!win || win.isDestroyed()) return;
  const h = clamp(Math.round(height), QUICK_MIN_H, QUICK_MAX_H);
  const b = win.getBounds();
  const display = screen.getDisplayMatching(b);
  const wa = display.workArea;
  const x = clamp(b.x, wa.x, wa.x + Math.max(0, wa.width - QUICK_WIDTH));
  const y = clamp(b.y, wa.y, wa.y + Math.max(0, wa.height - h));
  win.setBounds({ x, y, width: QUICK_WIDTH, height: h });
}

async function openQuick() {
  if (isQuitting) return;
  closeBubble();

  if (quickWin && !quickWin.isDestroyed()) {
    if (!quickWin.isVisible()) quickWin.show();
    quickWin.focus();
    if (!quickWin.webContents.isDestroyed()) quickWin.webContents.send('quick-focus');
    return;
  }

  await flushMainRenderer();
  if (isQuitting) return;
  if (quickWin && !quickWin.isDestroyed()) {
    quickWin.show();
    quickWin.focus();
    if (!quickWin.webContents.isDestroyed()) quickWin.webContents.send('quick-focus');
    return;
  }

  const pos = quickWindowPosition(QUICK_WIDTH, 340);
  const win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: QUICK_WIDTH,
    height: 340,
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: '快速新建',
    icon: ICON_APP,
    webPreferences: WEB_PREFS
  });
  quickWin = win;
  win.setMenu(null);
  hardenWebContents(win.webContents);

  win.on('closed', () => {
    clearTimeout(quickReadyTimer);
    quickReadyTimer = null;
    if (quickWin === win) quickWin = null;
  });

  win.webContents.once('did-finish-load', () => {
    clearTimeout(quickReadyTimer);
    quickReadyTimer = setTimeout(() => {
      if (quickWin === win && !win.isDestroyed() && !win.isVisible()) {
        win.show();
        win.focus();
      }
    }, 900);
  });

  win.loadFile(path.join(SRC_DIR, 'quick.html'));
}

/* ------------------------------------------------------------------ */
/* Tray bubble / saved toast window                                    */
/* ------------------------------------------------------------------ */

function trayBubblePosition(width, height) {
  const primary = screen.getPrimaryDisplay();
  let trayBounds = null;
  try {
    if (tray && !tray.isDestroyed()) {
      const b = tray.getBounds();
      if (b && b.width > 0 && b.height > 0) trayBounds = b;
    }
  } catch (_) {
    trayBounds = null;
  }

  let display = primary;
  if (trayBounds) {
    display = screen.getDisplayNearestPoint({
      x: trayBounds.x + trayBounds.width / 2,
      y: trayBounds.y + trayBounds.height / 2
    });
  }
  const wa = display.workArea;

  let x = wa.x + wa.width - width - 8;
  let y = wa.y + wa.height - height - 8;

  if (trayBounds) {
    x = Math.round(trayBounds.x + trayBounds.width / 2 - width / 2);
  }
  x = clamp(x, wa.x + 4, wa.x + Math.max(4, wa.width - width - 4));
  y = clamp(y, wa.y + 4, wa.y + Math.max(4, wa.height - height - 4));
  return { x: Math.round(x), y: Math.round(y) };
}

function closeBubble() {
  clearTimeout(bubbleTimer);
  bubbleTimer = null;
  if (bubbleWin && !bubbleWin.isDestroyed()) {
    const win = bubbleWin;
    bubbleWin = null;
    try {
      win.destroy();
    } catch (_) {
      /* ignore */
    }
  } else {
    bubbleWin = null;
  }
}

function showBubble(mode) {
  if (isQuitting) return;
  closeBubble();
  const saved = mode === 'saved';
  const width = saved ? SAVED_WIDTH : BUBBLE_WIDTH;
  const height = saved ? SAVED_HEIGHT : BUBBLE_HEIGHT;
  const pos = trayBubblePosition(width, height);

  const win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width,
    height,
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    focusable: true,
    title: '小待办',
    icon: ICON_APP,
    webPreferences: {
      ...WEB_PREFS,
      backgroundThrottling: false
    }
  });
  bubbleWin = win;
  win.setMenu(null);
  hardenWebContents(win.webContents);

  win.on('closed', () => {
    if (bubbleWin === win) {
      bubbleWin = null;
      clearTimeout(bubbleTimer);
      bubbleTimer = null;
    }
  });

  const show = () => {
    if (bubbleWin === win && !win.isDestroyed() && !win.isVisible() && !isQuitting) {
      win.showInactive();
    }
  };
  win.once('ready-to-show', () => setTimeout(show, 0));
  win.webContents.once('did-finish-load', () => setTimeout(show, 30));

  let fontStyle = 'cute';
  try {
    if (store) fontStyle = store.readData().settings.fontStyle;
  } catch (_) {
    fontStyle = 'cute';
  }
  win.loadFile(path.join(SRC_DIR, 'bubble.html'), {
    query: { mode: saved ? 'saved' : 'tray', font: fontStyle }
  });

  bubbleTimer = setTimeout(
    () => {
      if (bubbleWin === win) closeBubble();
    },
    saved ? 2600 : 9000
  );
}

/* ------------------------------------------------------------------ */
/* Tray and global shortcut                                            */
/* ------------------------------------------------------------------ */

function createTray() {
  try {
    const img = nativeImage.createFromPath(ICON_TRAY);
    if (img.isEmpty()) {
      console.error('[main] tray icon is empty:', ICON_TRAY);
      trayReady = false;
      return;
    }
    tray = new Tray(img);
    tray.setToolTip(TRAY_TIP);
    const menu = Menu.buildFromTemplate([
      {
        label: '打开主窗口',
        click: () => showMain()
      },
      {
        label: '快速新建',
        click: () => {
          openQuick();
        }
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          performQuit();
        }
      }
    ]);
    trayMenuTemplate = [
      { label: '打开主窗口' },
      { label: '快速新建' },
      { label: '退出' }
    ];
    tray.on('click', () => showMain());
    tray.on('double-click', () => showMain());
    tray.on('right-click', () => {
      if (tray && !tray.isDestroyed()) tray.popUpContextMenu(menu);
    });
    trayReady = true;
  } catch (err) {
    console.error('[main] tray init failed:', err && err.message);
    trayReady = false;
  }
}

function registerGlobalShortcut() {
  try {
    const ok = globalShortcut.register(SHORTCUT, () => {
      openQuick();
    });
    shortcutRegistered = !!ok && globalShortcut.isRegistered(SHORTCUT);
    if (!ok) console.warn('[main] failed to register global shortcut:', SHORTCUT);
  } catch (err) {
    console.error('[main] global shortcut error:', err && err.message);
    shortcutRegistered = false;
  }
}

/* ------------------------------------------------------------------ */
/* Quick save (main-process merge)                                     */
/* ------------------------------------------------------------------ */

function cleanTagName(raw) {
  return String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ');
}

function charCount(s) {
  return Array.from(s).length;
}

function pickColor(usedTags, preferred) {
  const used = new Set(usedTags.map((t) => t.color));
  if (Number.isInteger(preferred)) {
    const c = ((preferred % TAG_COLOR_COUNT) + TAG_COLOR_COUNT) % TAG_COLOR_COUNT;
    if (!used.has(c) || used.size >= TAG_COLOR_COUNT) return c;
  }
  let c = 0;
  while (used.has(c) && c < TAG_COLOR_COUNT) c++;
  return c % TAG_COLOR_COUNT;
}

function uniqueTagId(base, tags) {
  let id = typeof base === 'string' && base ? base : randomId('t');
  if (tags.some((t) => t.id === id)) {
    if (base && typeof base === 'string' && !tags.some((t) => t.id === base)) return base;
    id = randomId('t');
  }
  while (tags.some((t) => t.id === id)) id = randomId('t');
  return id;
}

function saveQuickPayload(payload) {
  const data = store.readData();
  const body = payload && typeof payload.body === 'string' ? payload.body.trim() : '';
  if (!body) return { ok: false, error: '内容不能为空' };

  const newTagsRaw = payload && Array.isArray(payload.newTags) ? payload.newTags : [];
  const requestedIds = payload && Array.isArray(payload.tagIds) ? payload.tagIds : [];

  const draftTags = [];
  const draftSeenIds = new Set();
  for (const item of newTagsRaw) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id : '';
    const name = cleanTagName(item.name);
    if (!id || !name || draftSeenIds.has(id)) continue;
    if (charCount(name) > 12) continue;
    draftSeenIds.add(id);
    draftTags.push({ id, name, color: item.color });
  }

  const tags = data.tags.slice();
  const resolvedIds = [];
  const idRemap = new Map();

  for (const rawId of requestedIds) {
    if (typeof rawId !== 'string' || !rawId) continue;
    let targetId = null;

    if (data.tags.some((t) => t.id === rawId)) {
      targetId = rawId;
    } else {
      const draft = draftTags.find((t) => t.id === rawId);
      if (!draft) continue;
      if (idRemap.has(draft.id)) {
        targetId = idRemap.get(draft.id);
      } else {
        const existing = tags.find(
          (t) => t.name.toLowerCase() === draft.name.toLowerCase()
        );
        if (existing) {
          targetId = existing.id;
        } else {
          const tag = {
            id: uniqueTagId(draft.id, tags),
            name: draft.name,
            color: pickColor(tags, draft.color)
          };
          tags.push(tag);
          targetId = tag.id;
        }
        idRemap.set(draft.id, targetId);
      }
    }

    if (targetId && !resolvedIds.includes(targetId) && resolvedIds.length < TAG_LIMIT) {
      resolvedIds.push(targetId);
    }
  }

  let noteId = randomId('n');
  while (data.notes.some((n) => n.id === noteId)) noteId = randomId('n');
  const now = Date.now();
  const note = {
    id: noteId,
    title: '',
    body,
    tagIds: resolvedIds,
    dateKey: null,
    pinned: false,
    completed: false,
    createdAt: now,
    updatedAt: now
  };

  data.tags = tags;
  data.notes.push(note);
  data.seq = (Number.isInteger(data.seq) ? data.seq : 0) + 1;
  data.view = 'all';
  data.completedOpen = true;
  data.selectedId = noteId;

  const written = store.writeData(data);
  if (!written.ok) return { ok: false, error: '保存失败' };
  return { ok: true, noteId };
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

function registerIpc() {
  ipcMain.handle('data:get', () => {
    return store.readData();
  });

  ipcMain.handle('data:save', (event, raw) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win !== mainWin) return { ok: false, error: 'forbidden' };
    const normalized = normalizeData(raw);
    const res = store.writeData(normalized);
    return res.ok ? { ok: true } : { ok: false, error: 'write failed' };
  });

  ipcMain.handle('quick:save', (event, payload) => {
    let result;
    try {
      result = saveQuickPayload(payload || {});
    } catch (err) {
      console.error('[main] quick save failed:', err && err.message);
      return { ok: false, error: '保存失败' };
    }
    if (!result.ok) return result;

    const senderWin = BrowserWindow.fromWebContents(event.sender);
    const noteId = result.noteId;
    const mainVisible = !!(
      mainWin &&
      !mainWin.isDestroyed() &&
      mainWin.isVisible() &&
      !mainWin.isMinimized()
    );

    if (mainVisible) {
      closeBubble();
      mainWin.show();
      mainWin.focus();
      if (!mainWin.webContents.isDestroyed()) {
        mainWin.webContents.send('quick-saved', { selectedId: noteId });
      }
    } else {
      pendingQuickSelectId = noteId;
      if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isDestroyed()) {
        mainWin.webContents.send('data-changed', { selectedId: noteId, hidden: true });
      }
      showBubble('saved');
    }

    if (senderWin && !senderWin.isDestroyed()) {
      setTimeout(() => {
        if (senderWin === quickWin && !senderWin.isDestroyed()) senderWin.close();
      }, 60);
    }
    return { ok: true, noteId };
  });

  ipcMain.handle('window:toggle-pin', () => {
    if (!mainWin || mainWin.isDestroyed()) return { pinned: false };
    const pinned = !mainWin.isAlwaysOnTop();
    mainWin.setAlwaysOnTop(pinned);
    persistMainWindowState();
    if (!mainWin.webContents.isDestroyed()) {
      mainWin.webContents.send('pin-changed', { pinned });
    }
    return { pinned };
  });

  ipcMain.handle('window:hide-to-tray', () => {
    hideMainToTray();
    return { ok: true };
  });

  ipcMain.handle('window:show-main', () => {
    showMain();
    return { ok: true };
  });

  ipcMain.handle('window:close', () => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.close();
    return { ok: true };
  });

  ipcMain.handle('app:quit', () => {
    performQuit();
    return { ok: true };
  });

  ipcMain.handle('quick:open', () => {
    openQuick();
    return { ok: true };
  });

  ipcMain.handle('quick:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.close();
    return { ok: true };
  });

  ipcMain.handle('quick:resize', (event, size) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && win === quickWin && !win.isDestroyed()) {
      placeQuickWindow(win, Number(size && size.height) || 340);
    }
    return { ok: true };
  });

  ipcMain.handle('quick:ready', (event, size) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win !== quickWin || win.isDestroyed()) return { ok: false };
    clearTimeout(quickReadyTimer);
    quickReadyTimer = null;
    placeQuickWindow(win, Number(size && size.height) || 340);
    if (!win.isVisible()) win.show();
    win.focus();
    if (!win.webContents.isDestroyed()) win.webContents.send('quick-focus');
    return { ok: true };
  });

  ipcMain.handle('bubble:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && win === bubbleWin) closeBubble();
    return { ok: true };
  });

  ipcMain.handle('bubble:action', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && win === bubbleWin) closeBubble();
    if (action === 'open-main') showMain();
    else if (action === 'open-quick') openQuick();
    else if (action === 'dismiss') closeBubble();
    return { ok: true };
  });

  ipcMain.handle('app:runtime-info', () => {
    let shortcutNow = false;
    try {
      shortcutNow = globalShortcut.isRegistered(SHORTCUT);
    } catch (_) {
      shortcutNow = false;
    }
    return {
      pinned: !!(mainWin && !mainWin.isDestroyed() && mainWin.isAlwaysOnTop()),
      mainVisible: !!(
        mainWin &&
        !mainWin.isDestroyed() &&
        mainWin.isVisible() &&
        !mainWin.isMinimized()
      ),
      trayReady: !!(tray && !tray.isDestroyed() && trayReady),
      shortcutRegistered: !!shortcutRegistered && shortcutNow
    };
  });

  ipcMain.handle('app:ready', () => {
    mainRendererReady = true;
    showInitialMain(false);
    return { ok: true };
  });
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (app.isReady()) showMain();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('window-all-closed', () => {
    // Keep running in the tray until the user chooses 退出.
  });

  app.on('will-quit', () => {
    clearTimeout(mainStateTimer);
    clearTimeout(quickReadyTimer);
    clearTimeout(bubbleTimer);
    try {
      globalShortcut.unregisterAll();
    } catch (_) {
      /* ignore */
    }
  });

  app.whenReady().then(() => {
    store = createStore(userDataDir);
    if (E2E_HOOKS) {
      // Read-only diagnostics for isolated acceptance runs only.
      globalThis.__STUDYDOCK_E2E__ = {
        getTrayMenuTemplate: () => trayMenuTemplate.map((item) => ({ ...item })),
        getTrayMenuLabels: () => trayMenuTemplate.map((item) => item.label)
      };
    }
    registerIpc();
    try {
      Menu.setApplicationMenu(null);
    } catch (_) {
      /* ignore */
    }
    createMainWindow();
    createTray();
    registerGlobalShortcut();
  });
}
