'use strict';

const assert = require('node:assert/strict');
const { Suite } = require('./lib/harness.cjs');
const { createUserDataDir, safeRm } = require('./lib/paths.cjs');
const {
  launchApp,
  waitForWindow,
  waitForWindowHiddenOrClosed,
  pageWindowInfo,
  mainWindowInfos,
  getRuntimeInfo,
  callPreload,
  waitForExit,
  spawnSecondInstance,
  waitForChildExit,
  killChildTree,
  getProcessTreePids,
  waitForPidsGone,
  isPidAlive,
} = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('07-settings-quit', {
  title: '设置与字体切换（即时生效、作用主/快速/气泡、重启保持）、单实例、退出无残留与退出前落盘',
  acceptance: '12, 15, 18, 19',
  description: '字体设置、单实例运行、UI 退出应用、进程清理、退出前落盘与重启恢复',
});

const SYSTEM_FONT_RE = /Segoe UI|Microsoft YaHei|system-ui|PingFang/i;
const CUTE_FONT_RE = /ZCOOL|KuaiLe|ChillRound/i;

function assertSystemFont(audit, label) {
  assert.equal(audit.htmlFont, 'system', `${label}: data-font 应为 system，实际 ${audit.htmlFont}`);
  for (const key of ['body', 'appName', 'title', 'quickTitle', 'quickTitleContainer', 'settingsTitle', 'settingsTitleContainer']) {
    const c = audit.computed[key];
    if (!c) continue;
    assert.ok(!CUTE_FONT_RE.test(c.fontFamily), `${label}: ${key} 不应再使用可爱字体，实际 ${c.fontFamily}`);
    assert.ok(SYSTEM_FONT_RE.test(c.fontFamily), `${label}: ${key} 应使用系统字体栈，实际 ${c.fontFamily}`);
  }
}

function assertCuteFont(audit, label, { requireAppName = true } = {}) {
  assert.equal(audit.htmlFont, 'cute', `${label}: data-font 应为 cute，实际 ${audit.htmlFont}`);
  assert.ok(audit.computed.body && /ChillRound/i.test(audit.computed.body.fontFamily), `${label}: 正文应使用 ChillRound，实际 ${audit.computed.body && audit.computed.body.fontFamily}`);
  if (requireAppName && audit.computed.appName) {
    assert.ok(/ZCOOL|KuaiLe/i.test(audit.computed.appName.fontFamily), `${label}: 品牌名应使用 ZCOOL KuaiLe，实际 ${audit.computed.appName.fontFamily}`);
  }
}

(async () => {
  const userDataDir = createUserDataDir('07-settings-quit');
  let ctx = null;
  let app = null;
  let mainPage = null;

  async function openQuick() {
    await ui.clickTitlebarQuick(mainPage);
    const quick = await waitForWindow(app, 'quick', { visible: true, timeout: 12000 });
    await ui.waitQuickReady(quick);
    return quick;
  }

  async function hideToBubble() {
    await ui.clickMinimize(mainPage);
    await ui.waitUntil(async () => !(await pageWindowInfo(app, mainPage)).visible, { timeout: 5000, label: '主窗口隐藏' });
    const bubble = await waitForWindow(app, 'bubble', { visible: true, timeout: 8000 });
    await sleepMs(200);
    return bubble;
  }

  async function reopenFromBubble(bubble) {
    await ui.clickBubbleOpen(bubble);
    await ui.waitUntil(async () => (await pageWindowInfo(app, mainPage)).visible, { timeout: 5000, label: '气泡打开主窗口' });
    await waitForWindowHiddenOrClosed(app, 'bubble', { timeout: 5000 }).catch(() => {});
    await ui.waitScreen(mainPage, 'list').catch(() => {});
    await sleepMs(150);
  }

  async function changeFontAndCloseSettings(choice) {
    await ui.openSettings(mainPage);
    await ui.clickFontChoice(mainPage, choice);
    await ui.waitUntil(
      async () => {
        const state = await ui.getSettingsState(mainPage);
        return state.htmlFont === choice ? state : null;
      },
      { timeout: 4000, label: `data-font 切换为 ${choice}` }
    );
    const state = await ui.getSettingsState(mainPage);
    await ui.closeSettings(mainPage);
    return state;
  }

  try {
    ctx = await launchApp({ userDataDir });
    app = ctx.app;
    mainPage = ctx.mainPage;
    await ui.waitMainReady(mainPage);

    await suite.check(
      'E2E-07-00',
      '准备数据：创建一条待办供字体/退出/落盘验证',
      async () => {
        await flows.createNoteViaMain(mainPage, { title: '字体与退出测试待办', body: '初始正文' });
        await ui.waitForCardTitle(mainPage, '字体与退出测试待办');
        return { detail: { cards: (await ui.getListCards(mainPage)).map((c) => c.title) } };
      },
      { acceptance: '18' }
    );

    await suite.check(
      'E2E-07-01',
      '单实例运行：应用运行中再次启动第二实例会快速退出，不产生第二个主窗口',
      async () => {
        const before = await mainWindowInfos(app);
        const beforeMain = before.filter((w) => /index\.html/i.test(w.url) || (!/quick|bubble/i.test(w.url) && w.url));
        assert.equal(beforeMain.length, 1, `启动前应只有 1 个主窗口，实际 ${beforeMain.length}`);
        const child = spawnSecondInstance({ userDataDir });
        let exited = false;
        try {
          exited = await waitForChildExit(child, 12000);
          if (!exited) {
            killChildTree(child);
            assert.fail('第二个实例未在 12s 内退出，单实例运行未生效');
          }
        } catch (e) {
          killChildTree(child);
          throw e;
        } finally {
          if (!exited) killChildTree(child);
        }
        await sleepMs(700);
        const after = await mainWindowInfos(app);
        const afterMain = after.filter((w) => /index\.html/i.test(w.url) || (!/quick|bubble/i.test(w.url) && w.url));
        assert.equal(afterMain.length, 1, `第二实例退出后仍应只有 1 个主窗口，实际 ${afterMain.length}`);
        assert.equal(afterMain[0].visible, true, '原主窗口应保持可见');
        const info = await pageWindowInfo(app, mainPage);
        assert.ok(info && !info.destroyed, '原应用应继续运行');
        return { detail: { secondExitCode: child.exitCode, secondSignal: child.signalCode, mainWindowCount: afterMain.length } };
      },
      { acceptance: '15' }
    );

    await suite.check(
      'E2E-07-02',
      '默认设置页：仅字体（可爱/系统）与关闭主窗口时提示；默认可爱字体且提示开关开启；无多余说明/emoji/kbd',
      async () => {
        await ui.openSettings(mainPage);
        await ui.waitScreen(mainPage, 'settings');
        const state = await ui.getSettingsState(mainPage);
        assert.equal(state.htmlFont, 'cute', `默认 data-font 应为 cute，实际 ${state.htmlFont}`);
        assert.ok(state.fonts.cute && state.fonts.cute.checked, '默认可爱字体选项应为选中');
        assert.ok(state.fonts.system && !state.fonts.system.checked, '默认系统字体选项应未选中');
        assert.equal(state.switchChecked, 'true', `默认「关闭主窗口时提示」开关应为开，实际 ${state.switchChecked}`);
        assert.ok(state.bodyText.includes('字体'), '设置页应包含「字体」');
        assert.ok(state.bodyText.includes('可爱字体') && state.bodyText.includes('系统字体'), '设置页应包含两种字体选项');
        assert.ok(state.bodyText.includes('关闭主窗口时提示'), '设置页应包含「关闭主窗口时提示」');
        const removed = ['快捷键', '数据与存储', '托盘', '演示', '关于', '版本', '仅保存在本机', '自动保存', 'Ctrl', '清空'];
        for (const word of removed) {
          assert.ok(!state.bodyText.includes(word), `设置页不应出现多余内容「${word}」；实际文本: ${state.bodyText.slice(0, 300)}`);
        }
        const audit = await ui.auditInfoSubtraction(mainPage, { kind: 'main' });
        assert.equal(audit.kbdCount, 0, '设置页不应有 kbd');
        assert.deepEqual(audit.emojis, [], `设置页不应有 emoji：${audit.emojis.join(' ')}`);
        assert.deepEqual(audit.forbidden, [], `设置页发现禁止文案: ${JSON.stringify(audit.forbidden)}`);
        const beforeFonts = await ui.auditFonts(mainPage);
        assertCuteFont(beforeFonts, '设置页默认可爱字体', { requireAppName: false });
        assert.ok(beforeFonts.computed.settingsTitle && /ZCOOL|KuaiLe/i.test(beforeFonts.computed.settingsTitle.fontFamily), `设置标题应使用快乐体，实际 ${beforeFonts.computed.settingsTitle && beforeFonts.computed.settingsTitle.fontFamily}`);
        assert.ok(beforeFonts.computed.settingsTitleContainer && /ZCOOL|KuaiLe/i.test(beforeFonts.computed.settingsTitleContainer.fontFamily), `设置标题容器应使用快乐体，实际 ${beforeFonts.computed.settingsTitleContainer && beforeFonts.computed.settingsTitleContainer.fontFamily}`);
        await ui.closeSettings(mainPage);
        await ui.waitScreen(mainPage, 'list');
        return { detail: { fonts: state.fonts, switchChecked: state.switchChecked, bodyText: state.bodyText.slice(0, 260) } };
      },
      { acceptance: '12, 19' }
    );

    await suite.check(
      'E2E-07-03',
      '切换系统字体即时生效：html[data-font=system]，标题/正文计算字体立即变化，单选态同步',
      async () => {
        await ui.openSettings(mainPage);
        const before = await ui.auditFonts(mainPage);
        await ui.clickFontChoice(mainPage, 'system');
        await ui.waitUntil(
          async () => (await ui.getSettingsState(mainPage)).htmlFont === 'system',
          { timeout: 4000, label: 'data-font 即时切换为 system' }
        );
        const after = await ui.auditFonts(mainPage);
        assertSystemFont(after, '设置页切换系统字体');
        assert.notEqual(
          before.computed.settingsTitle && before.computed.settingsTitle.fontFamily,
          after.computed.settingsTitle && after.computed.settingsTitle.fontFamily,
          '切换后设置标题的计算字体应发生变化'
        );
        const state = await ui.getSettingsState(mainPage);
        assert.ok(state.fonts.system.checked, '系统字体选项应为选中');
        assert.ok(state.fonts.cute && !state.fonts.cute.checked, '可爱字体选项应取消选中');
        await data.waitForDataFile(
          userDataDir,
          (norm) => norm && norm.settings && norm.settings.fontStyle === 'system',
          { label: 'fontStyle=system 写入 data.json', timeout: 6000 }
        );
        await ui.closeSettings(mainPage);
        const mainAfter = await ui.auditFonts(mainPage);
        assertSystemFont(mainAfter, '主窗口切换系统字体后');
        return {
          detail: {
            beforeFont: before.computed.settingsTitle,
            afterFont: after.computed.settingsTitle,
            mainBodyFont: mainAfter.computed.body,
            stateFonts: state.fonts,
          },
        };
      },
      { acceptance: '12, 19' }
    );

    await suite.check(
      'E2E-07-04',
      '系统字体作用于快速新建浮窗与托盘气泡（独立窗口同步 data-font 与计算字体）',
      async () => {
        const quick = await openQuick();
        const quickFonts = await ui.auditFonts(quick);
        assertSystemFont(quickFonts, '快速新建浮窗系统字体');
        const quickAudit = await ui.auditInfoSubtraction(quick, { kind: 'quick' });
        assert.equal(quickAudit.kbdCount, 0);
        assert.deepEqual(quickAudit.emojis, []);
        assert.deepEqual(quickAudit.forbidden, []);
        await ui.quickEsc(quick);
        await waitForWindowHiddenOrClosed(app, 'quick', { timeout: 5000 });

        const bubble = await hideToBubble();
        const bubbleFonts = await ui.auditFonts(bubble);
        assertSystemFont(bubbleFonts, '托盘气泡系统字体');
        const bubbleAudit = await ui.auditInfoSubtraction(bubble, { kind: 'bubble' });
        assert.equal(bubbleAudit.kbdCount, 0);
        assert.deepEqual(bubbleAudit.emojis, []);
        assert.deepEqual(bubbleAudit.forbidden, []);
        await reopenFromBubble(bubble);
        return {
          detail: {
            quick: { htmlFont: quickFonts.htmlFont, body: quickFonts.computed.body, title: quickFonts.computed.quickTitle },
            bubble: { htmlFont: bubbleFonts.htmlFont, body: bubbleFonts.computed.body },
          },
        };
      },
      { acceptance: '12, 19' }
    );

    await suite.check(
      'E2E-07-05',
      '系统字体重启保持：重启后主窗口/设置页/快速浮窗/气泡仍为系统字体',
      async () => {
        const exited = await flows.quitForRestart(ctx);
        assert.equal(exited, true, '应用应正常退出');
        ctx = await flows.relaunch(userDataDir);
        app = ctx.app;
        mainPage = ctx.mainPage;
        const mainFonts = await ui.auditFonts(mainPage);
        assertSystemFont(mainFonts, '重启后主窗口');
        await ui.openSettings(mainPage);
        const settings = await ui.getSettingsState(mainPage);
        assert.equal(settings.htmlFont, 'system', '重启后设置页 data-font 应为 system');
        assert.ok(settings.fonts.system && settings.fonts.system.checked, '重启后系统字体应保持选中');
        assert.ok(settings.fonts.cute && !settings.fonts.cute.checked, '重启后可爱字体应保持未选中');
        await ui.closeSettings(mainPage);

        const quick = await openQuick();
        const quickFonts = await ui.auditFonts(quick);
        assertSystemFont(quickFonts, '重启后快速浮窗');
        await ui.quickEsc(quick);
        await waitForWindowHiddenOrClosed(app, 'quick', { timeout: 5000 });

        const bubble = await hideToBubble();
        const bubbleFonts = await ui.auditFonts(bubble);
        assertSystemFont(bubbleFonts, '重启后气泡');
        await reopenFromBubble(bubble);
        return { detail: { mainBody: mainFonts.computed.body, settings: settings.fonts, bubbleBody: bubbleFonts.computed.body } };
      },
      { acceptance: '12, 19' }
    );

    await suite.check(
      'E2E-07-06',
      '切回可爱字体并重启保持：html[data-font=cute]，主窗口/快速浮窗恢复快乐手账字体',
      async () => {
        const state = await changeFontAndCloseSettings('cute');
        assert.ok(state.fonts.cute.checked, '切回后可爱字体应选中');
        const mainFonts = await ui.auditFonts(mainPage);
        assertCuteFont(mainFonts, '切回主窗口');
        await data.waitForDataFile(
          userDataDir,
          (norm) => norm && norm.settings && norm.settings.fontStyle === 'cute',
          { label: 'fontStyle=cute 写入 data.json', timeout: 6000 }
        );

        const exited = await flows.quitForRestart(ctx);
        assert.equal(exited, true, '应用应正常退出');
        ctx = await flows.relaunch(userDataDir);
        app = ctx.app;
        mainPage = ctx.mainPage;
        const after = await ui.auditFonts(mainPage);
        assertCuteFont(after, '重启后主窗口');
        await ui.openSettings(mainPage);
        const settings = await ui.getSettingsState(mainPage);
        assert.equal(settings.htmlFont, 'cute');
        assert.ok(settings.fonts.cute.checked, '重启后可爱字体应保持选中');
        await ui.closeSettings(mainPage);
        const quick = await openQuick();
        const quickFonts = await ui.auditFonts(quick);
        assertCuteFont(quickFonts, '重启后快速浮窗', { requireAppName: false });
        assert.ok(quickFonts.computed.quickTitle && /ZCOOL|KuaiLe/i.test(quickFonts.computed.quickTitle.fontFamily), `快速浮窗标题应使用快乐体，实际 ${quickFonts.computed.quickTitle && quickFonts.computed.quickTitle.fontFamily}`);
        assert.ok(quickFonts.computed.quickTitleContainer && /ZCOOL|KuaiLe/i.test(quickFonts.computed.quickTitleContainer.fontFamily), `快速浮窗标题容器应使用快乐体，实际 ${quickFonts.computed.quickTitleContainer && quickFonts.computed.quickTitleContainer.fontFamily}`);
        await ui.quickEsc(quick);
        await waitForWindowHiddenOrClosed(app, 'quick', { timeout: 5000 });
        return { detail: { mainBody: after.computed.body, quickTitle: quickFonts.computed.quickTitle } };
      },
      { acceptance: '12, 19' }
    );

    await suite.check(
      'E2E-07-07',
      '退出应用（关闭提示「退出应用」）：进程与子进程无残留；重启后数据/字体恢复',
      async () => {
        await ui.waitScreen(mainPage, 'list');
        await ui.openSettings(mainPage);
        const settings = await ui.getSettingsState(mainPage);
        assert.equal(settings.switchChecked, 'true', '退出前提示开关应为开启，以便验证「退出应用」按钮');
        await ui.closeSettings(mainPage);

        const rootPid = ctx.app.process().pid;
        const pidsBefore = getProcessTreePids(rootPid);
        assert.ok(pidsBefore.includes(rootPid), '应能获取 Electron 主进程 PID');

        await ui.clickClose(mainPage);
        await ui.waitForDialog(mainPage, { title: '小待办仍在托盘运行' });
        await ui.dialogQuit(mainPage);
        const exited = await waitForExit(ctx.app, 9000);
        assert.equal(exited, true, '点击「退出应用」后进程应在 9s 内退出');
        const alive = await waitForPidsGone(pidsBefore, { timeout: 6000 });
        assert.deepEqual(alive, [], `退出应用后不应有残留子进程，仍存活: ${alive.join(',')}`);
        assert.equal(isPidAlive(rootPid), false, '主进程 PID 应已不存在');
        // 清理旧 Playwright 连接
        try {
          await ctx.app.close();
        } catch (_) {
          // ignore
        }
        await sleepMs(300);

        ctx = await flows.relaunch(userDataDir);
        app = ctx.app;
        mainPage = ctx.mainPage;
        const cards = await ui.getListCards(mainPage);
        assert.ok(cards.some((c) => c.title === '字体与退出测试待办'), '重启后待办数据应恢复');
        const fonts = await ui.auditFonts(mainPage);
        assertCuteFont(fonts, '退出重启后主窗口');
        await ui.clickCardByTitle(mainPage, '字体与退出测试待办');
        await ui.waitEditorReady(mainPage);
        const st = await ui.getEditorState(mainPage);
        assert.equal(st.body, '初始正文', '重启后正文内容应保持');
        await ui.backFromEditor(mainPage, { to: 'list' });
        return { detail: { rootPid, pidsBefore, exitCode: ctx.app.process() ? 'relaunched' : null, cards: cards.map((c) => c.title) } };
      },
      { acceptance: '15, 18, 19' }
    );

    await suite.check(
      'E2E-07-08',
      '退出前落盘（防抖边界）：编辑后立即退出，重启后最后一次修改不丢失',
      async () => {
        const newBody = '退出前最后一次修改（防抖尚未到点时退出）';
        await ui.clickCardByTitle(mainPage, '字体与退出测试待办');
        await ui.waitEditorReady(mainPage);
        await ui.fillEditorBody(mainPage, newBody);
        const statusAtQuit = await ui.getEditorStatus(mainPage);

        let exited = false;
        let quitVia = null;
        try {
          await callPreload(mainPage, 'quitApp');
          quitVia = 'preload.quitApp';
        } catch (_) {
          quitVia = 'fallback:app.quit';
        }
        exited = await waitForExit(ctx.app, 3000);
        if (!exited) {
          try {
            await ctx.app.evaluate(({ app: electronApp }) => electronApp.quit());
          } catch (_) {
            // ignore
          }
          exited = await waitForExit(ctx.app, 6000);
        }
        assert.equal(exited, true, '退出请求后应用应在限定时间内退出');
        try {
          await ctx.app.close();
        } catch (_) {
          // ignore
        }
        await sleepMs(300);

        const fileNorm = await data.waitForDataFile(
          userDataDir,
          (n) => {
            const note = data.getNotes(n).find((x) => x.title === '字体与退出测试待办');
            return note && String(note.body || '').replace(/\r\n/g, '\n') === newBody;
          },
          { label: '退出前最后修改写入 data.json', timeout: 6000 }
        ).catch(() => null);
        assert.ok(fileNorm, `退出后 data.json 应包含最后一次修改，实际未写入；退出时状态「${statusAtQuit}」，退出方式 ${quitVia}`);

        ctx = await flows.relaunch(userDataDir);
        app = ctx.app;
        mainPage = ctx.mainPage;
        await ui.clickCardByTitle(mainPage, '字体与退出测试待办');
        await ui.waitEditorReady(mainPage);
        const st = await ui.getEditorState(mainPage);
        assert.equal(st.body, newBody, '重启后详情应恢复退出前的最后一次修改');
        await ui.backFromEditor(mainPage, { to: 'list' });
        return { detail: { statusAtQuit, quitVia, bodyAfterRestart: st.body } };
      },
      { acceptance: '18' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-07-99' : 'E2E-07-00',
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
