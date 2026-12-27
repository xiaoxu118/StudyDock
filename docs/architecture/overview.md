# 架构概览

> 更新日期：2026-12-24。v1 开发版采用 Electron 桌面应用，Windows 优先。

## 技术栈

- 运行时：Electron 45.1.0（`electron` devDependency），主进程 CommonJS；渲染进程为原生 HTML / CSS / JavaScript（无框架、无打包器，本地 classic script），直接复用设计稿的视觉与交互实现。`npm start` 使用 `electron . --no-sandbox`（本机 Windows 会话下 Chromium 沙箱直接启动会异常退出；安全隔离仍由 `contextIsolation`、关闭 `nodeIntegration`、CSP 与导航拦截保证）。
- 数据：主进程读写本机 JSON 文件（`app.getPath('userData')/data.json`，应用目录固定为 `%APPDATA%/StudyDock`；测试可用环境变量 `STUDYDOCK_USER_DATA` 覆盖用户数据目录），窗口状态单独存 `window-state.json`。不使用 localStorage 持久化业务数据。
- 字体：`src/assets/fonts/zcool-kuaile.woff2`（标题/强调）与 `chillround.woff2`（正文），随应用本地加载；设置项 `settings.fontStyle` 为 `cute`（默认）或 `system`。
- 图标：手绘风内联 SVG 复用设计原型；应用/托盘图标由脚本生成 PNG 资源（`src/assets/icons/`）。
- 测试：`playwright-core` Electron 驱动端到端验证（独立 `tests/package.json` 与根 devDependency），不下载 Playwright 浏览器；`STUDYDOCK_E2E=1` 时主进程暴露只读托盘菜单诊断钩子，生产环境不挂载。

## 进程与窗口

| 组件 | 说明 |
| --- | --- |
| 主窗口 `src/index.html` | 无边框、可缩放、单实例；默认 448×620，最小 360×420，最大 920×760；标题栏 `-webkit-app-region: drag` 拖动，系统边框/角落缩放；Pin → `setAlwaysOnTop` 并持久化；位置/大小/Pin 写入 `window-state.json`。 |
| 快速新建浮窗 `src/quick.html` | 372px 级轻量面板，独立无边框置顶小窗（不占任务栏）；由标题栏按钮、托盘菜单、全局快捷键 `Ctrl+Shift+Space` 唤起；`Esc` 取消，`Ctrl+Enter` 保存。 |
| 托盘气泡/提示浮窗 `src/bubble.html` | 靠近系统托盘的无边框置顶小窗：隐藏到托盘后的"小待办在托盘运行"气泡（打开主窗口 / 快速新建），以及主窗口隐藏时快速保存的"已保存"轻提示。 |
| 系统托盘 | 原生 Tray：左键打开主窗口；右键菜单「打开主窗口 / 快速新建 / 退出」。 |
| 关闭流程 | 主窗口拦截 `close`（`isQuitting` 时放行）→ 渲染进程按 `settings.trayTipDismissed` 决定直接隐藏或展示"小待办仍在托盘运行"对话框；最小化按钮直接隐藏到托盘并显示气泡。 |
| 全局快捷键 | `globalShortcut.register('CommandOrControl+Shift+Space')` 打开快速新建；退出时注销。 |

## IPC 边界（`electron/preload.js` → `contextBridge`，`contextIsolation: true`、`nodeIntegration: false`）

- 数据：`getData()` / `saveData(data)` / `saveQuick(payload)`；主进程校验并原子写入（临时文件 + rename），快速保存后向主窗口广播 `data-changed`，并携带新待办 id 触发选中。
- 窗口：`togglePin()` → `{ pinned }`；`hideToTray()`；`showMain()`；`closeWindow()`（触发关闭流程）；`quitApp()`；`openQuick()`；`closeQuick()`；`closeBubble()`。
- 事件：`onCloseRequested`、`onPinChanged`、`onDataChanged`、`onQuickSaved`、`onMainShown`。
- 运行信息：`getRuntimeInfo()` 返回 `{ pinned, mainVisible, trayReady, shortcutRegistered }`，供界面状态同步与验收使用。

## 目录职责

```
StudyDock/
  package.json              # 启动脚本与依赖
  electron/
    main.js                 # app 生命周期、窗口、托盘、快捷键、IPC
    preload.js              # contextBridge 安全 API
    store.js                # data.json / window-state.json 读写与规范化
  src/
    index.html              # 主窗口
    quick.html              # 快速新建浮窗
    bubble.html             # 托盘气泡/提示浮窗
    styles/                 # 从设计稿整理的共享主题与各窗口样式
    js/
      icons.js              # SVG 图标与 Logo
      utils.js              # 日期/文本/标签等共享工具
      app.js                # 主窗口状态与交互（列表/详情/日历/设置/对话框）
      quick.js              # 快速新建浮窗逻辑
      bubble.js             # 托盘气泡/提示逻辑
    assets/fonts/           # WOFF2 字体与许可
    assets/icons/           # 应用与托盘图标
  scripts/
    make-icons.mjs          # 纯 Node 生成应用/托盘图标（app.png 256×256、tray.png 32×32）
  tests/
    plan/                   # 验收测试计划与用例覆盖矩阵
    e2e/                    # 8 个套件（启动与 UI、待办 CRUD、标签搜索、日历、快速新建与 Pin、托盘与关闭、设置与退出、视觉截图）
    run-e2e.cjs / e2e.mjs   # 分批/全量运行入口
```

## 关键实现约定

- 首次启动数据为空（空状态），不写示例数据；`view` 默认 `all`，`settings` 默认 `{ fontStyle: 'cute', trayTipDismissed: false }`。
- 自动保存：编辑输入后状态"正在保存…"，约 420ms 防抖写入并置"已保存"；切换/隐藏前立即 flush；快速保存由主进程直接合并写入。
- 主窗口隐藏时停止渲染无必要动画但保留状态；再次显示时从磁盘刷新数据并同步字体设置。
- 界面信息减法与字体、配色、布局、文案均以 `docs/design/001-轻量待办/design.md` 与 `prototype.html` 为准；不出现快捷键提示、底部存储说明、emoji。
- 原型中的演示条、舞台背景、模拟任务栏、画布注记、退出态页不进入正式应用；主窗口内容占满整个窗口，容器查询响应式保留。

## 运行与测试

- 安装依赖：`npm install`（根目录）；验收脚本依赖另在 `tests/` 下安装 `playwright-core`。
- 启动开发版：`npm start`
- 验收测试：`node tests/check-syntax.cjs`、`node tests/run-e2e.cjs`（或 `node tests/run-e2e.cjs --suite 01` 分批；`npm run test:e2e` 等价入口）。每次运行使用临时 `STUDYDOCK_USER_DATA` 隔离数据，证据输出到 `.tmp/test-evidence/`。
- Windows 打包：`npm run dist`（electron-builder 26，NSIS x64 一键安装包），产物 `dist/XiaoDaiBan-1.0.0-Setup.exe` 与 `dist/XiaoDaiBan-1.0.0-win64.zip`。包名 `xiaodaiban` 使安装在用户 Programs 目录下的文件夹为 `xiaodaiban`，避免与旧目录冲突；`build/installer.nsh` 在安装前安静结束运行中的小待办，并给桌面/开始菜单快捷方式追加 `--no-sandbox`。未配置代码签名。

## 已知限制（v1）

- 无边框窗口不使用 `transparent`（Windows 下透明窗口会破坏原生可缩放），因此窗口外框为直角；Pin 高亮环以窗口内奶油黄环呈现。
- Windows `frame:false + thickFrame` 在 125% DPI 下有 1–2px 不可见边框取整：逻辑最小尺寸 360×420 实际内容约 361×422，逻辑边界与夹取正确。
- 托盘为系统原生菜单（无自绘 Logo 与快捷键），左键打开主窗口、右键菜单三项；托盘气泡/已保存提示为靠近托盘的自定义浮窗。
- 未包含安装包、自动更新、开机自启、多显示器/多 DPI 专项适配（窗口状态恢复会夹取到当前可见屏幕工作区）。
- 中文输入法组合输入保护已在代码中处理，但自动化未覆盖真实 IME；真实鼠标拖拽边框、OS 托盘点击、跨应用物理热键与真实置顶层级属人工确认项。
