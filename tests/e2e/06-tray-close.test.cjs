'use strict';

const assert = require('node:assert/strict');
const { Suite } = require('./lib/harness.cjs');
const { createUserDataDir, safeRm } = require('./lib/paths.cjs');
const {
  launchApp,
  waitForWindow,
  waitForWindowHiddenOrClosed,
  pageWindowInfo,
  listPageInfos,
  getRuntimeInfo,
  probeMainDiagnostics,
  extractTrayMenuLabels,
  getSafeWindowBounds,
  setWindowBounds,
} = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('06-tray-close', {
  title: 'Pin 真实置顶与视觉反馈、关闭提示/不再提示/设置联动、托盘气泡、托盘菜单诊断、窗口状态持久化',
  acceptance: '9, 13, 15, 17, 19',
  description: '主窗口 Pin、关闭到托盘对话框、气泡浮窗、窗口状态/设置重启恢复',
});

function parseWindowState(ws) {
  if (!ws || typeof ws !== 'object') return null;
  const b = ws.bounds && typeof ws.bounds === 'object' ? ws.bounds : ws;
  const width = b.width ?? b.w ?? ws.width ?? ws.w;
  const height = b.height ?? b.h ?? ws.height ?? ws.h;
  const x = b.x ?? ws.x;
  const y = b.y ?? ws.y;
  const pinned = ws.pinned ?? ws.isPinned ?? b.pinned;
  return { x, y, width, height, pinned };
}

(async () => {
  const userDataDir = createUserDataDir('06-tray-close');
  let ctx = null;
  let app = null;
  let mainPage = null;
  let expectedBounds = null;

  async function currentMainInfo() {
    return pageWindowInfo(app, mainPage);
  }

  async function waitMainVisible(visible, label) {
    await ui.waitUntil(
      async () => {
        const info = await currentMainInfo();
        return !!info.visible === visible;
      },
      { timeout: 6000, label }
    );
  }

  async function waitBubbleVisible() {
    const bubble = await waitForWindow(app, 'bubble', { visible: true, timeout: 8000 });
    await ui.waitUntil(
      async () => {
        try {
          const t = await bubble.evaluate(() => (document.body.innerText || '').trim());
          return t.length > 0;
        } catch (_) {
          return false;
        }
      },
      { timeout: 4000, label: '气泡内容渲染' }
    );
    return bubble;
  }

  async function reopenMainViaBubble(bubble) {
    await ui.clickBubbleOpen(bubble);
    await waitMainVisible(true, '气泡按钮打开主窗口');
    await waitForWindowHiddenOrClosed(app, 'bubble', { timeout: 5000 }).catch(() => {});
    await ui.waitScreen(mainPage, 'list').catch(() => {});
    await sleepMs(200);
  }

  try {
    ctx = await launchApp({ userDataDir });
    app = ctx.app;
    mainPage = ctx.mainPage;
    await ui.waitMainReady(mainPage);

    await suite.check(
      'E2E-06-00',
      '准备数据：创建一条待办并返回列表',
      async () => {
        await flows.createNoteViaMain(mainPage, { title: 'Pin 测试待办', body: '验证置顶与关闭提示' });
        await ui.waitForCardTitle(mainPage, 'Pin 测试待办');
        return { detail: { cards: (await ui.getListCards(mainPage)).map((c) => c.title) } };
      },
      { acceptance: '18' }
    );

    await suite.check(
      'E2E-06-01',
      'Pin 开启：主窗口真实 alwaysOnTop=true，按钮 aria-pressed/激活态与高亮环可见，Toast「已开启置顶」',
      async () => {
        const beforeWin = await currentMainInfo();
        assert.equal(beforeWin.alwaysOnTop, false, '初始不应置顶');
        const beforePin = await ui.getPinState(mainPage);
        await ui.clearToasts(mainPage);
        await ui.clickPinButton(mainPage);
        await ui.waitUntil(
          async () => (await currentMainInfo()).alwaysOnTop === true,
          { timeout: 4000, label: '主窗口 alwaysOnTop=true' }
        );
        const afterPin = await ui.getPinState(mainPage);
        assert.equal(afterPin.ariaPressed, 'true', `Pin 按钮 aria-pressed 应为 true，实际 ${afterPin.ariaPressed}`);
        assert.ok(afterPin.highlight, `应显示按钮激活态/窗口高亮环，实际状态 ${JSON.stringify(afterPin)}`);
        const toast = await ui.waitForToast(mainPage, '已开启置顶', { timeout: 3500 });
        const rt = await getRuntimeInfo(app, mainPage);
        if (rt.runtime && rt.runtime.pinned !== undefined) {
          assert.equal(rt.runtime.pinned, true, 'getRuntimeInfo().pinned 应同步为 true');
        }
        const shot = await flows.captureScreenshot(mainPage, '08-pin-on.png', suite);
        void beforePin;
        return { detail: { beforeWin, afterWin: await currentMainInfo(), afterPin, toast }, evidence: [shot] };
      },
      { acceptance: '13, 17' }
    );

    await suite.check(
      'E2E-06-02',
      'Pin 关闭：alwaysOnTop=false，按钮/高亮恢复，Toast「已取消置顶」；再次开启并设置窗口位置大小以供重启验证',
      async () => {
        await ui.clearToasts(mainPage);
        await ui.clickPinButton(mainPage);
        await ui.waitUntil(
          async () => (await currentMainInfo()).alwaysOnTop === false,
          { timeout: 4000, label: '取消 Pin 后 alwaysOnTop=false' }
        );
        const offPin = await ui.getPinState(mainPage);
        assert.equal(offPin.ariaPressed, 'false', `取消 Pin 后 aria-pressed 应为 false，实际 ${offPin.ariaPressed}`);
        assert.equal(offPin.highlight, false, `取消 Pin 后不应保留高亮反馈，实际 ${JSON.stringify(offPin)}`);
        const toastOff = await ui.waitForToast(mainPage, '已取消置顶', { timeout: 3500 });

        // 再次开启 Pin 并移动/调整窗口，用于重启恢复验证
        await ui.clickPinButton(mainPage);
        await ui.waitUntil(async () => (await currentMainInfo()).alwaysOnTop === true, { timeout: 4000, label: '再次开启 Pin' });
        const target = await getSafeWindowBounds(app, 520, 560, { offsetX: 40, offsetY: 40 });
        const applied = await setWindowBounds(app, mainPage, target, { waitMs: 600 });
        expectedBounds = applied;
        assert.ok(Math.abs(applied.width - 520) <= 2, `设置窗口宽度应为 520，实际 ${applied.width}`);
        assert.ok(Math.abs(applied.height - 560) <= 2, `设置窗口高度应为 560，实际 ${applied.height}`);
        // 窗口状态文件可能延迟或退出时落盘，先观察但不强制此刻已写入
        let fileAtSetup = null;
        try {
          const res = await data.waitForWindowStateFile(
            userDataDir,
            (ws) => {
              const p = parseWindowState(ws);
              return p && p.pinned === true && Math.abs((p.width || 0) - applied.width) <= 2 && Math.abs((p.height || 0) - applied.height) <= 2;
            },
            { timeout: 2200, label: 'window-state 写入位置/大小/Pin' }
          );
          fileAtSetup = res.path;
        } catch (_) {
          fileAtSetup = null;
        }
        return { detail: { offPin, toastOff, applied, fileAtSetup } };
      },
      { acceptance: '13, 17' }
    );

    await suite.check(
      'E2E-06-03',
      '关闭主窗口首次提示：含不再提示/退出应用/最小化到托盘；Esc 取消不隐藏；不勾选却最小化后下次仍提示',
      async () => {
        await ui.clickClose(mainPage);
        const dlg = await ui.waitForDialog(mainPage, { title: '小待办仍在托盘运行' });
        assert.ok(dlg.text.includes('小待办仍在托盘运行'), `关闭提示标题不正确：${dlg.text}`);
        assert.ok(dlg.hasCheckbox, '关闭提示应包含「不再提示」复选框');
        assert.ok((dlg.checkboxLabel || '').includes('不再提示'), `复选框文案应含「不再提示」，实际「${dlg.checkboxLabel}」`);
        assert.equal(dlg.checkboxChecked, false, '默认不勾选「不再提示」');
        assert.ok(dlg.buttons.some((b) => b.text.includes('退出应用')), `应有「退出应用」按钮，实际 ${JSON.stringify(dlg.buttons)}`);
        assert.ok(dlg.buttons.some((b) => b.text.includes('最小化到托盘')), `应有「最小化到托盘」按钮，实际 ${JSON.stringify(dlg.buttons)}`);
        assert.equal((await currentMainInfo()).visible, true, '打开关闭提示时主窗口应仍可见');

        // Esc 取消关闭
        await ui.closeDialogViaEsc(mainPage);
        assert.equal((await ui.getDialogState(mainPage)).open, false, 'Esc 应关闭关闭提示对话框');
        assert.equal((await currentMainInfo()).visible, true, '取消后主窗口应保持可见');

        // 不勾选不再提示，直接最小化到托盘
        await ui.clickClose(mainPage);
        await ui.waitForDialog(mainPage, { title: '小待办仍在托盘运行' });
        const dlgState = await ui.getDialogState(mainPage);
        assert.equal(dlgState.checkboxChecked, false, '再次打开提示时仍应默认不勾选');
        await ui.dialogMinimizeToTray(mainPage);
        await waitMainVisible(false, '确认关闭提示后主窗口隐藏到托盘');
        const bubble = await waitBubbleVisible();
        const bstate = await ui.getBubbleState(bubble);
        assert.ok(bstate.text.includes('小待办在托盘运行'), `气泡应显示运行提示，实际「${bstate.text.slice(0, 120)}」`);
        assert.ok(bstate.buttons.some((b) => b.text.includes('打开主窗口')), '气泡应有「打开主窗口」按钮');
        assert.ok(bstate.buttons.some((b) => b.text.includes('快速新建')), '气泡应有「快速新建」按钮');
        const audit = await ui.auditInfoSubtraction(bubble, { kind: 'bubble' });
        assert.equal(audit.kbdCount, 0, '气泡不应出现 kbd');
        assert.deepEqual(audit.emojis, [], `气泡不应出现 emoji：${audit.emojis.join(' ')}`);
        assert.deepEqual(audit.forbidden, [], `气泡发现禁止文案: ${JSON.stringify(audit.forbidden)}`);
        const fonts = await ui.auditFonts(bubble);
        assert.equal(fonts.htmlFont, 'cute', `气泡默认应为可爱字体，实际 data-font=${fonts.htmlFont}`);
        assert.ok(fonts.computed.body && /ChillRound/i.test(fonts.computed.body.fontFamily), `气泡正文应使用寒蝉圆体，实际 ${fonts.computed.body && fonts.computed.body.fontFamily}`);

        // 未勾选不再提示：数据中 trayTipDismissed 应保持 false
        const norm = data.normalizeDataShape(data.readDataFile(userDataDir).data);
        assert.notEqual(norm && norm.settings && norm.settings.trayTipDismissed, true, '未勾选不再提示时 trayTipDismissed 不应变为 true');

        // 点击气泡「打开主窗口」恢复主窗口
        await reopenMainViaBubble(bubble);
        assert.equal((await currentMainInfo()).visible, true, '气泡打开主窗口后应可见');
        // 再次关闭仍应出现提示
        await ui.clickClose(mainPage);
        await ui.waitForDialog(mainPage, { title: '小待办仍在托盘运行', timeout: 3500 });
        await ui.closeDialogViaEsc(mainPage);
        return { detail: { dialog: dlg, bubbleState: bstate, bubbleFonts: fonts.computed } };
      },
      { acceptance: '9, 15, 19' }
    );

    await suite.check(
      'E2E-06-04',
      '勾选「不再提示」持久化：关闭直接隐藏；设置页开关联动（关/开/关）与气泡/主窗口行为一致',
      async () => {
        await ui.clickClose(mainPage);
        await ui.waitForDialog(mainPage, { title: '小待办仍在托盘运行' });
        await ui.setDialogDontAsk(mainPage, true);
        const dlg = await ui.getDialogState(mainPage);
        assert.equal(dlg.checkboxChecked, true, '应能勾选「不再提示」');
        await ui.dialogMinimizeToTray(mainPage);
        await waitMainVisible(false, '勾选不再提示后最小化到托盘');
        await waitBubbleVisible();
        await data.waitForDataFile(
          userDataDir,
          (norm) => norm && norm.settings && norm.settings.trayTipDismissed === true,
          { label: 'trayTipDismissed=true 写入 data.json', timeout: 6000 }
        );

        let bubble = await waitBubbleVisible();
        await reopenMainViaBubble(bubble);
        await ui.openSettings(mainPage);
        let settings = await ui.getSettingsState(mainPage);
        assert.equal(settings.switchChecked, 'false', `勾选不再提示后设置开关应关闭，实际 aria-checked=${settings.switchChecked}`);
        await ui.closeSettings(mainPage);

        // 提示关闭后关闭主窗口：不应出现对话框，直接隐藏并出现气泡
        await ui.clickClose(mainPage);
        await waitMainVisible(false, '关闭提示关闭后主窗口直接隐藏');
        const dlgAfter = await ui.getDialogState(mainPage);
        assert.equal(dlgAfter.open, false, '关闭提示关闭后不应再弹出对话框');
        await waitBubbleVisible();
        bubble = await waitBubbleVisible();
        await reopenMainViaBubble(bubble);

        // 设置页重新打开提示开关
        await ui.openSettings(mainPage);
        const toggledOn = await ui.toggleTrayTipSwitch(mainPage);
        await ui.waitUntil(
          async () => (await ui.getSettingsState(mainPage)).switchChecked === 'true',
          { timeout: 3000, label: '设置开关切回开启' }
        );
        await data.waitForDataFile(
          userDataDir,
          (norm) => norm && norm.settings && norm.settings.trayTipDismissed === false,
          { label: 'trayTipDismissed=false 写入 data.json', timeout: 6000 }
        );
        await ui.closeSettings(mainPage);
        await ui.clickClose(mainPage);
        await ui.waitForDialog(mainPage, { title: '小待办仍在托盘运行', timeout: 3500 });
        await ui.closeDialogViaEsc(mainPage);
        assert.equal((await currentMainInfo()).visible, true, '取消对话框后主窗口应保持可见');

        // 再切回关闭提示（供持久化验证）
        await ui.openSettings(mainPage);
        const toggledOff = await ui.toggleTrayTipSwitch(mainPage);
        await ui.waitUntil(
          async () => (await ui.getSettingsState(mainPage)).switchChecked === 'false',
          { timeout: 3000, label: '设置开关再次关闭' }
        );
        await data.waitForDataFile(
          userDataDir,
          (norm) => norm && norm.settings && norm.settings.trayTipDismissed === true,
          { label: 'trayTipDismissed=true 再次写入 data.json', timeout: 6000 }
        );
        await ui.closeSettings(mainPage);
        return {
          detail: {
            switchAfterDontAsk: settings.switchChecked,
            toggledOn: toggledOn.after.switchChecked,
            toggledOff: toggledOff.after.switchChecked,
            settingsText: settings.bodyText.slice(0, 200),
          },
        };
      },
      { acceptance: '9, 15, 17' }
    );

    await suite.check(
      'E2E-06-05',
      '重启恢复：Pin 真实置顶、窗口位置/大小、关闭提示开关均恢复；关闭提示关闭后重启仍直接隐藏',
      async () => {
        assert.ok(expectedBounds, '缺少前面步骤设置的窗口 bounds');
        const exited = await flows.quitForRestart(ctx);
        assert.equal(exited, true, '应用应正常退出以便重启');
        const wsRes = data.readWindowStateFile(userDataDir);
        assert.ok(wsRes.data, '退出后应存在 window-state.json');
        const ws = parseWindowState(wsRes.data);
        assert.ok(ws, 'window-state.json 内容无法解析');
        assert.equal(ws.pinned, true, `退出后 window-state.json pin 应为 true，实际 ${ws.pinned}`);
        assert.ok(Math.abs((ws.width || 0) - expectedBounds.width) <= 2, `退出后窗口宽度应记忆为 ${expectedBounds.width}，实际 ${ws.width}`);
        assert.ok(Math.abs((ws.height || 0) - expectedBounds.height) <= 2, `退出后窗口高度应记忆为 ${expectedBounds.height}，实际 ${ws.height}`);

        ctx = await flows.relaunch(userDataDir);
        app = ctx.app;
        mainPage = ctx.mainPage;
        const info = await currentMainInfo();
        assert.equal(info.visible, true, '重启后主窗口应可见');
        assert.ok(Math.abs(info.bounds.width - expectedBounds.width) <= 2, `重启后窗口宽度应恢复为 ${expectedBounds.width}，实际 ${info.bounds.width}`);
        assert.ok(Math.abs(info.bounds.height - expectedBounds.height) <= 2, `重启后窗口高度应恢复为 ${expectedBounds.height}，实际 ${info.bounds.height}`);
        assert.ok(Array.isArray(info.contentSize), `重启后无法读取实际 contentSize: ${JSON.stringify(info.contentSize)}`);
        assert.ok(Math.abs(info.contentSize[0] - expectedBounds.width) <= 3, `重启后实际内容宽度应恢复为约 ${expectedBounds.width}，实际 ${info.contentSize[0]}`);
        assert.ok(Math.abs(info.contentSize[1] - expectedBounds.height) <= 3, `重启后实际内容高度应恢复为约 ${expectedBounds.height}，实际 ${info.contentSize[1]}`);
        assert.ok(Math.abs(info.bounds.x - expectedBounds.x) <= 6, `重启后窗口 x 应恢复为约 ${expectedBounds.x}，实际 ${info.bounds.x}`);
        assert.ok(Math.abs(info.bounds.y - expectedBounds.y) <= 6, `重启后窗口 y 应恢复为约 ${expectedBounds.y}，实际 ${info.bounds.y}`);
        assert.equal(info.alwaysOnTop, true, '重启后主窗口应恢复 alwaysOnTop=true');
        const pin = await ui.getPinState(mainPage);
        assert.equal(pin.ariaPressed, 'true', '重启后 Pin 按钮应保持激活');
        assert.ok(pin.highlight, '重启后窗口高亮反馈应保持');

        await ui.openSettings(mainPage);
        const settings = await ui.getSettingsState(mainPage);
        assert.equal(settings.switchChecked, 'false', `重启后关闭提示开关应保持关闭，实际 ${settings.switchChecked}`);
        await ui.closeSettings(mainPage);

        // 关闭提示已关闭：重启后点击关闭仍应直接隐藏且无对话框
        await ui.clickClose(mainPage);
        await waitMainVisible(false, '重启后关闭主窗口直接隐藏');
        assert.equal((await ui.getDialogState(mainPage)).open, false, '重启后不应再显示关闭提示对话框');
        const bubble = await waitBubbleVisible();
        await reopenMainViaBubble(bubble);

        const norm = data.normalizeDataShape(data.readDataFile(userDataDir).data);
        assert.ok(data.getNotes(norm).some((n) => n.title === 'Pin 测试待办'), '重启后待办数据应保留');
        return { detail: { windowState: ws, restoredBounds: info.bounds, restoredContentSize: info.contentSize, expectedBounds, pin: { ariaPressed: pin.ariaPressed, highlight: pin.highlight } } };
      },
      { acceptance: '9, 13, 15, 17, 18' }
    );

    await suite.check(
      'E2E-06-06',
      '托盘已创建与运行信息：getRuntimeInfo().trayReady=true，pinned/mainVisible/shortcutRegistered 状态同步',
      async () => {
        const rt = await getRuntimeInfo(app, mainPage);
        assert.ok(rt.runtime, `应可通过 preload 读取 getRuntimeInfo()（错误: ${rt.runtimeError}）`);
        assert.equal(rt.runtime.trayReady, true, `托盘应已创建（trayReady=true），实际 ${rt.runtime.trayReady}`);
        assert.equal(rt.runtime.pinned, true, '运行信息 pinned 应为 true');
        assert.equal(rt.runtime.mainVisible, true, '主窗口可见时 runtime.mainVisible 应为 true');
        assert.equal(rt.runtime.shortcutRegistered, true, '运行信息 shortcutRegistered 应为 true');
        assert.equal(rt.shortcutRegistered, true, '主进程 globalShortcut 应已注册快捷键');

        // 隐藏后状态同步
        await ui.clickMinimize(mainPage);
        await waitMainVisible(false, '最小化到托盘');
        await waitBubbleVisible();
        const rtHidden = await getRuntimeInfo(app, mainPage);
        assert.equal(rtHidden.runtime.mainVisible, false, '隐藏后 runtime.mainVisible 应为 false');
        const bubble = await waitBubbleVisible();
        await reopenMainViaBubble(bubble);
        const rtShown = await getRuntimeInfo(app, mainPage);
        assert.equal(rtShown.runtime.mainVisible, true, '重新打开后 runtime.mainVisible 应为 true');
        return { detail: { visible: rt.runtime, hidden: rtHidden.runtime, shown: rtShown.runtime } };
      },
      { acceptance: '15, 16' }
    );

    await suite.check(
      'E2E-06-07',
      '原生托盘菜单三项（打开主窗口/快速新建/退出）：优先通过 STUDYDOCK_E2E 诊断钩子/getRuntimeInfo 读取；无钩子则记为阻塞并给出替代证据',
      async () => {
        const rt = await getRuntimeInfo(app, mainPage);
        const diag = await probeMainDiagnostics(app);
        const merged = { runtime: rt.runtime, main: diag };
        const labels = extractTrayMenuLabels(merged);
        const diagFile = suite.attachJSON('tray-diagnostics.json', {
          timestamp: new Date().toISOString(),
          runtimeInfo: rt.runtime,
          mainDiagnostics: diag,
          extractedLabels: labels,
        });
        const altEvidence = {
          trayReady: rt.runtime ? rt.runtime.trayReady : null,
          shortcutRegistered: rt.shortcutRegistered,
          bubbleButtonsVerifiedInE2E_06_03: ['打开主窗口', '快速新建'],
          quitFlowVerifiedInSuite07: '关闭提示「退出应用」',
          manualCheck: '右键系统托盘图标，人工核对菜单含「打开主窗口 / 快速新建 / 退出」且三项可点击',
        };
        if (!labels || !labels.length) {
          return {
            status: 'blocked',
            manual: true,
            reason: '未发现可读取原生 Tray 菜单模板的诊断钩子（STUDYDOCK_E2E=1）或 getRuntimeInfo 菜单字段；托盘已创建(trayReady)与功能入口已由气泡/退出流程等价验证，但原生菜单文案与三项点击需人工/钩子确认',
            detail: { alternativeEvidence: altEvidence, mainDiagnostics: diag },
            evidence: [diagFile],
          };
        }
        const clean = labels.map((l) => String(l).replace(/&/g, '').trim()).filter(Boolean);
        assert.ok(clean.includes('打开主窗口'), `托盘菜单应包含「打开主窗口」，实际 ${JSON.stringify(clean)}`);
        assert.ok(clean.includes('快速新建'), `托盘菜单应包含「快速新建」，实际 ${JSON.stringify(clean)}`);
        assert.ok(clean.includes('退出'), `托盘菜单应包含「退出」，实际 ${JSON.stringify(clean)}`);
        assert.ok(!clean.some((l) => /Ctrl|⌘|快捷键|键帽/i.test(l)), `托盘菜单不应展示快捷键提示，实际 ${JSON.stringify(clean)}`);
        assert.ok(!clean.some((l) => /本机|本地|存储|无账号|自动保存/.test(l)), `托盘菜单不应展示存储说明文案，实际 ${JSON.stringify(clean)}`);
        return { detail: { labels: clean, alternativeEvidence: altEvidence }, evidence: [diagFile] };
      },
      { acceptance: '9, 15, 19' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-06-99' : 'E2E-06-00',
      ctx ? '套件执行异常（非预期）' : '环境前置：启动 StudyDock 应用',
      () => {
        throw err;
      },
      { critical: true }
    );
  } finally {
    if (ctx) {
      try {
        await ctx.dispose();
      } catch (_) {
        // ignore
      }
    }
    if (process.env.STUDYDOCK_KEEP_DATA !== '1') safeRm(userDataDir);
    else console.log(`[保留测试数据] ${userDataDir}`);
  }
  await suite.finalize();
  process.exitCode = suite.exitCode();
})();

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
