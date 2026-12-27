'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { _electron: electron } = require('playwright-core');
const { ROOT } = require('./paths.cjs');
const { BlockedError } = require('./harness.cjs');
const { sleep } = require('./data.cjs');

const LAUNCH_TIMEOUT = 60000;
const WINDOW_WAIT_TIMEOUT = 30000;

function fileExists(p) {
  try {
    return !!p && fs.existsSync(p);
  } catch (_) {
    return false;
  }
}

function resolveElectronExecutable() {
  const candidates = [];
  if (process.env.STUDYDOCK_ELECTRON_EXE) candidates.push(process.env.STUDYDOCK_ELECTRON_EXE);
  const electronDir = path.join(ROOT, 'node_modules', 'electron');
  try {
    const exported = require(electronDir);
    if (typeof exported === 'string') candidates.push(exported);
  } catch (_) {
    // 依赖尚未安装时继续尝试约定路径
  }
  if (process.platform === 'win32') {
    candidates.push(path.join(electronDir, 'dist', 'electron.exe'));
  } else if (process.platform === 'darwin') {
    candidates.push(path.join(electronDir, 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron'));
  } else {
    candidates.push(path.join(electronDir, 'dist', 'electron'));
  }
  for (const candidate of candidates) {
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

function checkPrerequisites() {
  const pkgPath = path.join(ROOT, 'package.json');
  if (!fileExists(pkgPath)) {
    throw new BlockedError('实现尚未就绪：项目根目录缺少 package.json，无法定位 Electron 入口');
  }
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch (e) {
    throw new BlockedError(`项目根目录 package.json 无法解析：${e.message}`);
  }
  const mainEntry = pkg && typeof pkg.main === 'string' ? path.join(ROOT, pkg.main) : null;
  if (mainEntry && !fileExists(mainEntry) && !fileExists(`${mainEntry}.js`) && !fileExists(`${mainEntry}.cjs`)) {
    throw new BlockedError(`package.json main 指向的入口不存在：${pkg.main}`);
  }
  const electronExe = resolveElectronExecutable();
  if (!electronExe) {
    throw new BlockedError('未找到 Electron 可执行文件：请先在项目根目录执行 npm install（安装 electron devDependency）');
  }
  return { pkg, electronExe, mainEntry };
}

function classifyUrl(url) {
  const u = String(url || '');
  if (!u || u === 'about:blank') return 'loading';
  const lower = u.toLowerCase();
  if (lower.includes('quick')) return 'quick';
  if (lower.includes('bubble')) return 'bubble';
  if (lower.includes('index.html')) return 'main';
  if (lower.startsWith('file:') || lower.startsWith('app:') || lower.startsWith('http://localhost') || lower.startsWith('http://127.0.0.1')) {
    return 'main';
  }
  return 'other';
}

function safePages(app) {
  try {
    return app.windows().filter((p) => {
      try {
        return !p.isClosed();
      } catch (_) {
        return false;
      }
    });
  } catch (_) {
    return [];
  }
}

async function pageWindowInfo(app, page) {
  try {
    const handle = await app.browserWindow(page);
    const info = await handle.evaluate((w) => {
      if (!w || w.isDestroyed()) return { destroyed: true };
      let url = '';
      try {
        url = w.webContents.getURL();
      } catch (_) {
        // ignore
      }
      const call = (name) => {
        try {
          return typeof w[name] === 'function' ? w[name]() : null;
        } catch (_) {
          return null;
        }
      };
      return {
        destroyed: false,
        id: w.id,
        url,
        visible: call('isVisible'),
        focused: call('isFocused'),
        minimized: call('isMinimized'),
        alwaysOnTop: call('isAlwaysOnTop'),
        resizable: call('isResizable'),
        movable: call('isMovable'),
        minimizable: call('isMinimizable'),
        bounds: call('getBounds'),
        contentBounds: call('getContentBounds'),
        contentSize: call('getContentSize'),
        nativeBounds: (() => {
          try {
            return typeof w.__nativeGetBounds === 'function' ? w.__nativeGetBounds() : null;
          } catch (_) {
            return null;
          }
        })(),
        minSize: call('getMinimumSize'),
        maxSize: call('getMaximumSize'),
        skipTaskbar: call('isSkipTaskbar'),
        title: call('getTitle'),
      };
    });
    return info || { destroyed: true };
  } catch (e) {
    return { destroyed: true, error: String((e && e.message) || e) };
  }
}

async function listPageInfos(app) {
  const out = [];
  for (const page of safePages(app)) {
    let url = '';
    try {
      url = page.url();
    } catch (_) {
      // ignore
    }
    const win = await pageWindowInfo(app, page);
    const effectiveUrl = (win && win.url) || url;
    out.push({
      page,
      url: effectiveUrl,
      kind: classifyUrl(effectiveUrl),
      visible: !!(win && win.visible),
      win,
    });
  }
  return out;
}

async function waitForWindow(app, kind, { visible = true, timeout = WINDOW_WAIT_TIMEOUT } = {}) {
  const deadline = Date.now() + timeout;
  let last = [];
  while (Date.now() < deadline) {
    last = await listPageInfos(app);
    const matches = last.filter((i) => i.kind === kind && (!visible || i.visible));
    if (matches.length) {
      const match = matches[0];
      try {
        await match.page.waitForLoadState('domcontentloaded', { timeout: 5000 });
      } catch (_) {
        // 页面可能已加载完成或正在切换
      }
      return match.page;
    }
    await sleep(120);
  }
  const summary = last.map((i) => ({ kind: i.kind, url: i.url, visible: i.visible, destroyed: i.win && i.win.destroyed }));
  throw new Error(`等待 ${kind} 窗口${visible ? '可见' : '出现'} 超时(${timeout}ms)；当前窗口: ${JSON.stringify(summary)}`);
}

async function waitForWindowHiddenOrClosed(app, kind, { timeout = 6000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const infos = await listPageInfos(app);
    const visible = infos.filter((i) => i.kind === kind && i.visible);
    if (!visible.length) return true;
    await sleep(120);
  }
  return false;
}

async function waitForNoVisibleWindow(app, kind, { timeout = 6000 } = {}) {
  return waitForWindowHiddenOrClosed(app, kind, { timeout });
}

async function mainWindowInfos(app) {
  try {
    return await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .filter((w) => !w.isDestroyed())
        .map((w) => {
          let url = '';
          try {
            url = w.webContents.getURL();
          } catch (_) {
            // ignore
          }
          const call = (name) => {
            try {
              return typeof w[name] === 'function' ? w[name]() : null;
            } catch (_) {
              return null;
            }
          };
          return {
            id: w.id,
            url,
            visible: call('isVisible'),
            bounds: call('getBounds'),
            alwaysOnTop: call('isAlwaysOnTop'),
            minimized: call('isMinimized'),
            focused: call('isFocused'),
            skipTaskbar: call('isSkipTaskbar'),
            title: call('getTitle'),
          };
        })
    );
  } catch (e) {
    return [];
  }
}

async function waitForMainWindowCount(app, expected, { timeout = 8000 } = {}) {
  const deadline = Date.now() + timeout;
  let last = [];
  while (Date.now() < deadline) {
    const infos = await mainWindowInfos(app);
    last = infos.filter((w) => classifyUrl(w.url) === 'main' || !w.url);
    if (last.length === expected) return last;
    await sleep(150);
  }
  throw new Error(`主窗口数量期望 ${expected}，实际 ${last.length}`);
}

async function launchApp({ userDataDir, env = {}, extraArgs = [], launchTimeout = LAUNCH_TIMEOUT } = {}) {
  const prereq = checkPrerequisites();
  if (!userDataDir) throw new Error('launchApp 需要 userDataDir');
  fs.mkdirSync(userDataDir, { recursive: true });

  const childEnv = { ...process.env, ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  childEnv.STUDYDOCK_USER_DATA = userDataDir;
  childEnv.STUDYDOCK_E2E = env.STUDYDOCK_E2E || '1';
  childEnv.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

  let app = null;
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      app = await electron.launch({
        executablePath: prereq.electronExe,
        // 与根目录 npm start 保持一致：electron . --no-sandbox
        args: [ROOT, '--no-sandbox', ...extraArgs],
        cwd: ROOT,
        env: childEnv,
        timeout: launchTimeout,
      });
      break;
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await sleep(1200);
    }
  }
  if (!app) {
    throw new Error(`Electron 启动失败（已重试 2 次）：${(lastErr && lastErr.message) || lastErr}`);
  }

  const stderrTail = [];
  let child = null;
  try {
    child = app.process();
    if (child && child.stderr) {
      child.stderr.on('data', (d) => {
        stderrTail.push(String(d));
        if (stderrTail.length > 40) stderrTail.shift();
      });
    }
  } catch (_) {
    // ignore
  }

  let mainPage = null;
  try {
    mainPage = await waitForWindow(app, 'main', { visible: true, timeout: 30000 });
  } catch (e) {
    const infos = await mainWindowInfos(app);
    const stderr = stderrTail.join('').slice(-1500);
    try {
      await disposeApp(app);
    } catch (_) {
      // ignore
    }
    throw new Error(`${e.message}；主进程窗口=${JSON.stringify(infos)}${stderr ? `；stderr=${stderr}` : ''}`);
  }

  return {
    app,
    mainPage,
    userDataDir,
    electronExe: prereq.electronExe,
    rootDir: ROOT,
    async info() {
      return pageWindowInfo(app, mainPage);
    },
    async dispose() {
      await disposeApp(app);
    },
    async quitGracefully(timeout = 8000) {
      return quitAppGracefully(app, timeout);
    },
    stderrTail,
  };
}

async function findPreloadApi(page, preferredMethod = 'getRuntimeInfo') {
  return page.evaluate((method) => {
    const hasMethod = (obj, m) => {
      try {
        return !!obj && (typeof obj === 'object' || typeof obj === 'function') && typeof obj[m] === 'function';
      } catch (_) {
        return false;
      }
    };
    const preferred = ['StudyDock', 'studydock', 'studyDock', 'electronAPI', 'desktopAPI', 'appAPI', 'preloadAPI', 'windowAPI', 'bridge', 'api'];
    for (const key of preferred) {
      try {
        if (window[key] && (hasMethod(window[key], method) || hasMethod(window[key], 'getRuntimeInfo') || hasMethod(window[key], 'getData'))) {
          return key;
        }
      } catch (_) {
        // ignore
      }
    }
    for (const key of Object.getOwnPropertyNames(window)) {
      if (['window', 'self', 'document', 'top', 'parent', 'frames', 'globalThis', 'location', 'history', 'navigator'].includes(key)) continue;
      try {
        const val = window[key];
        if (val && (hasMethod(val, method) || hasMethod(val, 'getRuntimeInfo') || hasMethod(val, 'getData'))) return key;
      } catch (_) {
        // ignore
      }
    }
    return null;
  }, preferredMethod);
}

async function callPreload(page, method, args = []) {
  const key = await findPreloadApi(page, method);
  if (!key) throw new Error(`未发现 preload API（尝试调用 ${method}）`);
  return page.evaluate(
    ({ apiKey, methodName, callArgs }) => {
      const api = window[apiKey];
      if (!api || typeof api[methodName] !== 'function') {
        throw new Error(`preload API ${apiKey}.${methodName} 不存在`);
      }
      return api[methodName](...callArgs);
    },
    { apiKey: key, methodName: method, callArgs: args }
  );
}

async function getRuntimeInfo(app, mainPage) {
  let preload = null;
  let preloadError = null;
  try {
    const key = await findPreloadApi(mainPage, 'getRuntimeInfo');
    if (key) {
      preload = await mainPage.evaluate(({ apiKey }) => {
        const res = window[apiKey].getRuntimeInfo();
        return res && typeof res.then === 'function' ? res : Promise.resolve(res);
      }, { apiKey: key });
    }
  } catch (e) {
    preloadError = String((e && e.message) || e);
  }

  let shortcutRegistered = null;
  let userDataPath = null;
  try {
    const res = await app.evaluate(({ app: electronApp, globalShortcut }) => {
      let udp = null;
      try {
        udp = electronApp.getPath('userData');
      } catch (_) {
        // ignore
      }
      return {
        shortcutRegistered: globalShortcut.isRegistered('CommandOrControl+Shift+Space'),
        userDataPath: udp,
      };
    });
    shortcutRegistered = res.shortcutRegistered;
    userDataPath = res.userDataPath;
  } catch (_) {
    // ignore
  }

  const shortcutFromRuntime =
    preload && (preload.shortcutRegistered ?? preload.shortcut ?? preload.hotkeyRegistered ?? null);
  const trayReady =
    preload && (preload.trayReady ?? preload.trayCreated ?? preload.tray ?? null);

  return {
    runtime: preload,
    runtimeError: preloadError,
    shortcutRegistered,
    shortcutFromRuntime,
    trayReady,
    userDataPath,
  };
}

async function probeMainDiagnostics(app) {
  try {
    return await app.evaluate(({ app: electronApp, Menu, globalShortcut, BrowserWindow }) => {
      const out = {
        env: {
          STUDYDOCK_E2E: process.env.STUDYDOCK_E2E || null,
          STUDYDOCK_USER_DATA: process.env.STUDYDOCK_USER_DATA || null,
        },
        userDataPath: null,
        shortcutRegistered: null,
        appMenuLabels: null,
        globals: {},
      };
      try {
        out.userDataPath = electronApp.getPath('userData');
      } catch (_) {
        // ignore
      }
      try {
        out.shortcutRegistered = globalShortcut.isRegistered('CommandOrControl+Shift+Space');
      } catch (_) {
        // ignore
      }
      try {
        const am = Menu.getApplicationMenu();
        out.appMenuLabels = am ? am.items.map((i) => i.label) : null;
      } catch (_) {
        // ignore
      }

      const safe = (value, depth = 0, seen = new WeakSet()) => {
        if (value === null || value === undefined) return value;
        const t = typeof value;
        if (t === 'string' || t === 'number' || t === 'boolean') return value;
        if (t === 'function') return '[function]';
        if (depth > 4) return '[depth]';
        if (value instanceof BrowserWindow) return '[BrowserWindow]';
        try {
          if (seen.has(value)) return '[circular]';
          seen.add(value);
        } catch (_) {
          // ignore
        }
        if (Array.isArray(value)) {
          return value.slice(0, 30).map((item) => safe(item, depth + 1, seen));
        }
        const result = {};
        let keys = [];
        try {
          keys = Object.keys(value).slice(0, 40);
        } catch (_) {
          return '[unreadable]';
        }
        for (const key of keys) {
          if (/^_events$|^domain$/.test(key)) continue;
          try {
            const v = value[key];
            if (typeof v === 'function') {
              if (/^(getTray|getMenu|getRuntime|getState|getDiagnostics|getWindowState)/i.test(key)) {
                try {
                  result[`__${key}`] = safe(v.call(value), depth + 1, seen);
                } catch (err) {
                  result[`__${key}`] = { error: String((err && err.message) || err) };
                }
              } else if (/menu|tray|label|runtime|window/i.test(key)) {
                result[key] = '[function]';
              }
              continue;
            }
            if (/menu|tray|label|accelerator|role|template|items|runtime|pinned|visible|shortcut|window|state|toggle|diagnostic/i.test(key)) {
              result[key] = safe(v, depth + 1, seen);
            }
          } catch (err) {
            result[key] = `[getter error: ${String((err && err.message) || err)}]`;
          }
        }
        return result;
      };

      const names = new Set([
        '__STUDYDOCK_E2E__',
        '__studydockE2E',
        '__studydockE2EState',
        '__studydockDiag',
        '__studydockDiagnostics',
        '__STUDYDOCK_DIAG__',
        '__e2e',
        '__e2eState',
        'STUDYDOCK_E2E_STATE',
        'tray',
        '__tray',
        '__trayMenu',
        'trayMenu',
        '__studydock',
        'studydockE2E',
      ]);
      try {
        for (const key of Object.getOwnPropertyNames(globalThis)) {
          if (/studydock|e2e|diag/i.test(key) && !['process', 'console', 'Buffer'].includes(key)) names.add(key);
        }
      } catch (_) {
        // ignore
      }

      for (const name of names) {
        try {
          if (!(name in globalThis)) continue;
          const val = globalThis[name];
          if (val === undefined) continue;
          if (typeof val === 'function') {
            if (/^get/i.test(name)) {
              try {
                out.globals[name] = safe(val());
              } catch (err) {
                out.globals[name] = { error: String((err && err.message) || err) };
              }
            } else {
              out.globals[name] = '[function]';
            }
          } else {
            out.globals[name] = safe(val);
          }
        } catch (err) {
          out.globals[name] = `[unreadable: ${String((err && err.message) || err)}]`;
        }
      }
      return out;
    });
  } catch (e) {
    return { error: String((e && e.message) || e), globals: {} };
  }
}

function labelsFromContainer(container) {
  if (container === null || container === undefined) return null;
  if (typeof container === 'string') return [container];
  if (Array.isArray(container)) {
    const labels = [];
    for (const item of container) {
      if (typeof item === 'string') labels.push(item);
      else if (item && typeof item === 'object') {
        if (typeof item.label === 'string') labels.push(item.label);
        else if (typeof item.name === 'string') labels.push(item.name);
        else if (typeof item.text === 'string') labels.push(item.text);
      }
    }
    return labels.length ? labels : null;
  }
  if (typeof container === 'object') {
    for (const key of ['items', 'labels', 'menuItems', 'template', 'menu', 'trayMenu', 'trayMenuItems', 'trayMenuTemplate']) {
      if (container[key] !== undefined) {
        const found = labelsFromContainer(container[key]);
        if (found) return found;
      }
    }
    if (typeof container.label === 'string') return [container.label];
  }
  return null;
}

function extractTrayMenuLabels(diag) {
  if (!diag || typeof diag !== 'object') return null;
  const visited = [];
  const tryKey = (obj, key) => {
    if (!obj || typeof obj !== 'object') return null;
    if (!/tray.*menu|menu.*tray|trayMenu|menuTemplate|getTrayMenu|getMenuTemplate/i.test(key)) return null;
    const labels = labelsFromContainer(obj[key]);
    if (labels) visited.push({ key, labels });
    return labels;
  };

  // 1) 优先读取 preload getRuntimeInfo 直接返回的菜单字段
  const runtime = diag.runtime;
  if (runtime && typeof runtime === 'object') {
    for (const key of Object.keys(runtime)) {
      const labels = tryKey(runtime, key);
      if (labels) return labels;
    }
    if (runtime.trayMenuTemplate || runtime.trayMenuItems) {
      const labels = labelsFromContainer(runtime.trayMenuTemplate || runtime.trayMenuItems);
      if (labels) return labels;
    }
  }

  // 2) 读取主进程诊断钩子（如 globalThis.__STUDYDOCK_E2E__）
  const globals = (diag.main && diag.main.globals) || diag.globals || {};
  for (const [globalName, value] of Object.entries(globals)) {
    if (!value || typeof value !== 'object') continue;
    if (/trayMenu|menuTemplate/i.test(globalName)) {
      const labels = labelsFromContainer(value);
      if (labels) return labels;
    }
    for (const key of Object.keys(value)) {
      if (/TrayMenu|MenuTemplate|menu/i.test(key)) {
        const labels = labelsFromContainer(value[key]);
        if (labels) return labels;
        if (/trayMenu|menuTemplate/i.test(key) && value[key]) {
          for (const subKey of Object.keys(value[key])) {
            const sub = labelsFromContainer(value[key][subKey]);
            if (sub) return sub;
          }
        }
      }
    }
  }

  // 应用菜单不是托盘菜单，不作为托盘菜单标签依据；保留在诊断信息里供人工区分
  return null;
}

async function getBrowserWindowState(app, page) {
  return pageWindowInfo(app, page);
}

async function setWindowBounds(app, page, bounds, { waitMs = 350 } = {}) {
  const handle = await app.browserWindow(page);
  const applied = await handle.evaluate((w, b) => {
    if (!w || w.isDestroyed()) throw new Error('窗口已销毁');
    w.setBounds(b);
    return w.getBounds();
  }, bounds);
  await sleep(waitMs);
  return applied;
}

async function getSafeWindowBounds(app, width, height, { offsetX = 40, offsetY = 40 } = {}) {
  try {
    return await app.evaluate(
      ({ screen }, { width: w, height: h, offsetX: ox, offsetY: oy }) => {
        const area = screen.getPrimaryDisplay().workArea;
        return {
          x: Math.round(area.x + Math.min(ox, Math.max(0, area.width - w - 10))),
          y: Math.round(area.y + Math.min(oy, Math.max(0, area.height - h - 10))),
          width: w,
          height: h,
        };
      },
      { width, height, offsetX, offsetY }
    );
  } catch (_) {
    return { x: offsetX, y: offsetY, width, height };
  }
}

async function showMainWindow(app, mainPage) {
  try {
    await callPreload(mainPage, 'showMain');
    await sleep(300);
    const info = await pageWindowInfo(app, mainPage);
    if (info && info.visible) return true;
  } catch (_) {
    // fallback to main process
  }
  try {
    await app.evaluate(({ BrowserWindow }) => {
      const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
      const main =
        wins.find((w) => {
          try {
            const u = w.webContents.getURL().toLowerCase();
            return u.includes('index.html') || (!u.includes('quick') && !u.includes('bubble'));
          } catch (_) {
            return false;
          }
        }) || wins[0];
      if (main) {
        main.show();
        main.focus();
      }
    });
    await sleep(300);
    return !!(await pageWindowInfo(app, mainPage)).visible;
  } catch (_) {
    return false;
  }
}

async function hideMainWindowViaPreload(app, mainPage) {
  try {
    await callPreload(mainPage, 'hideToTray');
    await sleep(350);
    return true;
  } catch (_) {
    return false;
  }
}

async function waitForExit(app, timeout = 8000) {
  let child = null;
  try {
    child = app.process();
  } catch (_) {
    return true;
  }
  if (!child) return true;
  if (child.exitCode !== null || child.signalCode !== null) return true;

  const exited = await new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeout);
    child.once('exit', () => finish(true));
    try {
      app.once('close', () => finish(true));
    } catch (_) {
      // ignore
    }
  });
  if (exited) {
    // 给 Playwright 一点清理时间
    await sleep(150);
  }
  return exited;
}

async function quitAppGracefully(app, timeout = 8000) {
  try {
    await app.evaluate(({ app: electronApp }) => {
      electronApp.quit();
    });
  } catch (_) {
    // app 可能在 evaluate 返回前已经开始退出
  }
  let exited = await waitForExit(app, timeout);
  if (!exited) {
    try {
      await app.evaluate(({ app: electronApp }) => electronApp.exit(0));
    } catch (_) {
      // ignore
    }
    exited = await waitForExit(app, 3000);
  }
  return exited;
}

function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

function getProcessTreePids(rootPid) {
  if (!rootPid) return [];
  if (process.platform === 'win32') {
    try {
      const script = [
        `$root = ${Number(rootPid)}`,
        '$pids = @($root)',
        '$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId',
        '$changed = $true',
        'while ($changed) {',
        '  $changed = $false',
        '  foreach ($p in $all) {',
        '    if (($pids -contains [int]$p.ParentProcessId) -and -not ($pids -contains [int]$p.ProcessId)) {',
        '      $pids += [int]$p.ProcessId',
        '      $changed = $true',
        '    }',
        '  }',
        '}',
        '$pids -join ","',
      ].join('\n');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
      });
      return String(out || '')
        .split(/[\s,]+/)
        .map((x) => Number(x))
        .filter((n) => Number.isInteger(n) && n > 0);
    } catch (_) {
      return [rootPid];
    }
  }
  try {
    const out = execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8', timeout: 8000 });
    const rows = String(out || '')
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter((a) => a.length === 2 && Number.isInteger(a[0]) && Number.isInteger(a[1]));
    const set = new Set([Number(rootPid)]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, ppid] of rows) {
        if (set.has(ppid) && !set.has(pid)) {
          set.add(pid);
          changed = true;
        }
      }
    }
    return Array.from(set);
  } catch (_) {
    return [rootPid];
  }
}

async function waitForPidsGone(pids, { timeout = 6000 } = {}) {
  const deadline = Date.now() + timeout;
  let alive = pids.filter(isPidAlive);
  while (alive.length && Date.now() < deadline) {
    await sleep(250);
    alive = pids.filter(isPidAlive);
  }
  return alive;
}

async function disposeApp(app) {
  if (!app) return;
  let child = null;
  try {
    child = app.process();
  } catch (_) {
    // ignore
  }
  try {
    if (await waitForExit(app, 1200)) {
      try {
        await Promise.race([app.close(), sleep(2500)]);
      } catch (_) {
        // ignore
      }
      return;
    }
  } catch (_) {
    // ignore
  }
  try {
    await Promise.race([
      app.evaluate(({ app: electronApp }) => {
        electronApp.quit();
      }),
      sleep(2500),
    ]);
  } catch (_) {
    // ignore
  }
  let exited = await waitForExit(app, 3200);
  if (!exited) {
    try {
      await Promise.race([
        app.evaluate(({ app: electronApp }) => {
          electronApp.exit(0);
        }),
        sleep(1500),
      ]);
    } catch (_) {
      // ignore
    }
    exited = await waitForExit(app, 2200);
  }
  if (!exited && child && child.pid) {
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 });
      } else {
        process.kill(child.pid, 'SIGKILL');
      }
    } catch (_) {
      // ignore
    }
    await waitForExit(app, 2000);
  }
  try {
    await Promise.race([app.close(), sleep(2200)]);
  } catch (_) {
    // ignore
  }
  if (child && child.pid) {
    const alive = await waitForPidsGone([child.pid], { timeout: 1800 });
    if (alive.length) {
      try {
        if (process.platform === 'win32') {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 });
        } else {
          process.kill(child.pid, 'SIGKILL');
        }
      } catch (_) {
        // ignore
      }
    }
  }
}

function spawnSecondInstance({ userDataDir, env = {} } = {}) {
  const prereq = checkPrerequisites();
  const childEnv = { ...process.env, ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  childEnv.STUDYDOCK_USER_DATA = userDataDir;
  childEnv.STUDYDOCK_E2E = env.STUDYDOCK_E2E || '1';
  childEnv.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
  const child = spawn(prereq.electronExe, [ROOT, '--no-sandbox'], {
    cwd: ROOT,
    env: childEnv,
    stdio: 'ignore',
    windowsHide: true,
    detached: false,
  });
  return child;
}

function waitForChildExit(child, timeout = 8000) {
  if (!child) return Promise.resolve(true);
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeout);
    child.once('exit', () => finish(true));
  });
}

function killChildTree(child) {
  if (!child) return;
  try {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 });
      } else {
        child.kill('SIGKILL');
      }
    }
  } catch (_) {
    // ignore
  }
}

module.exports = {
  ROOT,
  LAUNCH_TIMEOUT,
  WINDOW_WAIT_TIMEOUT,
  classifyUrl,
  resolveElectronExecutable,
  checkPrerequisites,
  launchApp,
  listPageInfos,
  waitForWindow,
  waitForWindowHiddenOrClosed,
  waitForNoVisibleWindow,
  pageWindowInfo,
  mainWindowInfos,
  waitForMainWindowCount,
  getBrowserWindowState,
  setWindowBounds,
  getSafeWindowBounds,
  findPreloadApi,
  callPreload,
  getRuntimeInfo,
  probeMainDiagnostics,
  extractTrayMenuLabels,
  showMainWindow,
  hideMainWindowViaPreload,
  waitForExit,
  quitAppGracefully,
  disposeApp,
  isPidAlive,
  getProcessTreePids,
  waitForPidsGone,
  spawnSecondInstance,
  waitForChildExit,
  killChildTree,
};
