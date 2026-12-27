# StudyDock · 小待办（v1）

小巧、低侵入的 Windows 桌面待办工具（Electron），含轻量日历代办、快速新建浮窗、托盘与 Pin 置顶。界面与规则见 [产品概览](docs/product/overview.md)，需求与验收见 [001 轻量待办](docs/requirements/001-轻量待办.md)。

## 运行

```bash
npm install
npm start
```

- 首次启动为空状态；数据保存在 `%APPDATA%/StudyDock/data.json`，无账号、无云同步。
- 全局快捷键 `Ctrl+Shift+Space` 唤起快速新建；关闭主窗口默认驻留托盘，托盘右键菜单含「打开主窗口 / 快速新建 / 退出」。

## 打包 Windows 安装包

```bash
npm run dist
```

产物输出到 `dist/`：

- `dist/XiaoDaiBan-1.0.0-Setup.exe`：Windows x64 NSIS 一键安装包（安装到当前用户的 Programs 目录，创建「小待办」桌面/开始菜单快捷方式；快捷方式带 `--no-sandbox` 参数以兼容本机受限会话，安装前会自动关闭运行中的小待办）。
- `dist/XiaoDaiBan-1.0.0-win64.zip`：免安装版，解压后运行 `启动小待办.bat` 或 `小待办.exe --no-sandbox`。

如果 `npm run dist` 下载 Electron 卡住，可直接用本机缓存 zip：

```bash
npx electron-builder --win nsis --x64 -c.electronDist="$LOCALAPPDATA/electron/Cache/aaf6f0d50457ca990261d018944055084f99ff44386590983c0cfac6a979c69d/electron-v45.1.0-win32-x64.zip"
```

## 验收测试

```bash
npm install --prefix tests
node tests/check-syntax.cjs
node tests/run-e2e.cjs            # 全量 8 个套件；--suite 01 可分套件运行
```

测试使用临时 `STUDYDOCK_USER_DATA` 隔离数据，结果与截图输出到 `.tmp/test-evidence/`。测试计划见 [001 验收测试计划](tests/plan/001-验收测试计划.md)。

## 目录

- `electron/`：主进程（窗口 / 托盘 / 快捷键 / IPC / 数据存储）与 preload。
- `src/`：主窗口、快速新建浮窗、托盘气泡，以及样式、脚本、字体与图标资源。
- `scripts/make-icons.mjs`：生成应用与托盘图标。
- `docs/`：需求、产品规则、架构概览、设计稿与原型。
- `tests/`：验收测试计划与 Playwright Electron 自动化用例。
