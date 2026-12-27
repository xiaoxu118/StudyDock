'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Suite } = require('./lib/harness.cjs');
const { createUserDataDir, safeRm } = require('./lib/paths.cjs');
const {
  launchApp,
  waitForWindow,
  waitForWindowHiddenOrClosed,
  pageWindowInfo,
  listPageInfos,
  showMainWindow,
} = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('08-visual-screenshots', {
  title: '视觉证据截图：默认空态、列表、详情、日历、设置、快速新建、关闭提示、Pin、气泡',
  acceptance: '1, 1a, 11, 19',
  description: '在 .tmp/test-evidence/ 输出固定命名截图供人工核对设计一致性（截图本身需人工审阅）',
});

(async () => {
  const userDataDir = createUserDataDir('08-visual');
  let ctx = null;
  let app = null;
  let mainPage = null;

  async function shot(page, name) {
    const file = await flows.captureScreenshot(page, name, suite);
    const stat = fs.statSync(file);
    assert.ok(stat.size > 4096, `截图 ${name} 文件过小（${stat.size} bytes），可能未正确渲染`);
    return { file, size: stat.size };
  }

  try {
    ctx = await launchApp({ userDataDir });
    app = ctx.app;
    mainPage = ctx.mainPage;
    await ui.waitMainReady(mainPage);

    await suite.check(
      'E2E-08-01',
      '截图：默认空态（448×620）',
      async () => {
        const info = await pageWindowInfo(app, mainPage);
        assert.ok(Math.abs(info.bounds.width - 448) <= 2 && Math.abs(info.bounds.height - 620) <= 2, `默认尺寸应 448×620，实际 ${info.bounds.width}×${info.bounds.height}`);
        const s = await shot(mainPage, '01-empty-default.png');
        return { detail: { bounds: info.bounds, size: s.size }, evidence: [s.file] };
      },
      { acceptance: '1, 1a, 2' }
    );

    await suite.check(
      'E2E-08-02',
      '准备视觉演示数据：3 条待办、标签、日期、置顶与已完成',
      async () => {
        // 1) 置顶 + 标签 + 今天日期
        await flows.createNoteViaMain(mainPage, { title: '整理旅行清单', body: '护照、充电器、转换插头' });
        await ui.clickCardByTitle(mainPage, '整理旅行清单');
        await ui.waitEditorReady(mainPage);
        await ui.openTagPopover(mainPage);
        const e1 = await ui.createTagInPopover(mainPage, '生活');
        assert.equal(e1, '');
        await ui.waitEditorSaved(mainPage);
        await ui.closeTagPopoverIfOpen(mainPage);
        await ui.setDateOnEditingNote(mainPage, 'today');
        await ui.waitEditorSaved(mainPage);
        await ui.click(mainPage, ['#edPinBtn', '.editor-head-actions button:has-text("置顶")'], { label: '详情置顶按钮' });
        await ui.waitEditorSaved(mainPage);
        await ui.backFromEditor(mainPage, { to: 'list' });

        // 2) 标签 + 明天日期
        await flows.createNoteViaMain(mainPage, { title: '买咖啡豆和燕麦奶', body: '下班顺路去超市\n顺便取快递' });
        await ui.clickCardByTitle(mainPage, '买咖啡豆和燕麦奶');
        await ui.waitEditorReady(mainPage);
        await ui.openTagPopover(mainPage);
        const e2 = await ui.createTagInPopover(mainPage, '采购');
        assert.equal(e2, '');
        await ui.waitEditorSaved(mainPage);
        await ui.closeTagPopoverIfOpen(mainPage);
        await ui.setDateOnEditingNote(mainPage, 'tomorrow');
        await ui.waitEditorSaved(mainPage);
        await ui.backFromEditor(mainPage, { to: 'list' });

        // 3) 已完成项
        await flows.createNoteViaMain(mainPage, { title: '预约牙医', body: '周四下午三点' });
        await ui.clickCardByTitle(mainPage, '预约牙医');
        await ui.waitEditorReady(mainPage);
        await ui.openTagPopover(mainPage);
        await ui.toggleExistingTagInPopover(mainPage, '生活');
        await ui.waitUntil(async () => (await ui.getEditorState(mainPage)).tags.some((t) => t.name === '生活'), { timeout: 3000, label: '绑定已有标签 生活' });
        await ui.waitEditorSaved(mainPage);
        await ui.closeTagPopoverIfOpen(mainPage);
        await ui.backFromEditor(mainPage, { to: 'list' });
        await ui.clickCardCheckboxByTitle(mainPage, '预约牙医');
        await data.waitForDataFile(
          userDataDir,
          (n) => {
            const note = n && n.notes ? n.notes.find((x) => x.title === '预约牙医') : null;
            return note && note.completed === true;
          },
          { label: '视觉演示数据落盘', timeout: 6000 }
        );
        await ui.ensureCompletedExpanded(mainPage);
        const cards = await ui.getListCards(mainPage);
        assert.ok(cards.some((c) => c.title === '整理旅行清单' && c.pinned), '应存在置顶待办');
        assert.ok(cards.some((c) => c.title === '预约牙医' && c.done), '应存在已完成待办');
        return { detail: { cards: cards.map((c) => ({ title: c.title, pinned: c.pinned, done: c.done, tags: c.tags, date: c.date })) } };
      },
      { acceptance: '1, 11' }
    );

    await suite.check(
      'E2E-08-03',
      '截图：列表有数据（置顶/待办/已完成、标签、日期徽标）',
      async () => {
        await ui.waitScreen(mainPage, 'list');
        await ui.ensureCompletedExpanded(mainPage);
        // 等待上一步完成操作的 Toast 自然消失，保证列表视觉截图干净
        await sleepMs(2400);
        const s = await shot(mainPage, '02-list-data.png');
        return { detail: { size: s.size }, evidence: [s.file] };
      },
      { acceptance: '1, 1a, 11' }
    );

    await suite.check(
      'E2E-08-04',
      '截图：详情就地编辑（标题/正文/日期/标签/操作栏）',
      async () => {
        await ui.clickCardByTitle(mainPage, '买咖啡豆和燕麦奶');
        await ui.waitEditorReady(mainPage);
        await ui.waitEditorStatus(mainPage, '已保存');
        await sleepMs(180);
        const s = await shot(mainPage, '03-detail.png');
        const st = await ui.getEditorState(mainPage);
        assert.equal(st.title, '买咖啡豆和燕麦奶');
        assert.ok(st.tags.some((t) => t.name.includes('采购')), '详情应显示标签');
        assert.ok(st.dateText.length > 0, '详情应显示日期 chip');
        await ui.backFromEditor(mainPage, { to: 'list' });
        return { detail: { size: s.size, dateText: st.dateText, tags: st.tags }, evidence: [s.file] };
      },
      { acceptance: '1, 1a, 11' }
    );

    await suite.check(
      'E2E-08-05',
      '截图：日历视图（月历圆点、选中今天、当天待办）',
      async () => {
        await ui.openCalendar(mainPage);
        await ui.clickCalendarDay(mainPage, data.todayKey());
        const state = await ui.getCalendarState(mainPage);
        assert.ok(state.markedKeys.length >= 0, '日历状态读取失败');
        assert.ok(state.cells.length >= 28, '月历未渲染日期格');
        await sleepMs(200);
        const s = await shot(mainPage, '04-calendar.png');
        await ui.closeCalendar(mainPage);
        return { detail: { size: s.size, month: state.month, marked: state.markedKeys }, evidence: [s.file] };
      },
      { acceptance: '1, 10, 11' }
    );

    await suite.check(
      'E2E-08-06',
      '截图：设置页（可爱字体；切换系统字体对比后切回）',
      async () => {
        await ui.openSettings(mainPage);
        await sleepMs(180);
        const s1 = await shot(mainPage, '05-settings.png');
        await ui.clickFontChoice(mainPage, 'system');
        await ui.waitUntil(async () => (await ui.getSettingsState(mainPage)).htmlFont === 'system', { timeout: 4000, label: '切换系统字体截图态' });
        await sleepMs(180);
        const s2 = await shot(mainPage, '05b-settings-system.png');
        await ui.clickFontChoice(mainPage, 'cute');
        await ui.waitUntil(async () => (await ui.getSettingsState(mainPage)).htmlFont === 'cute', { timeout: 4000, label: '切回可爱字体' });
        await ui.closeSettings(mainPage);
        return { detail: { cuteSize: s1.size, systemSize: s2.size }, evidence: [s1.file, s2.file] };
      },
      { acceptance: '1, 11, 12' }
    );

    await suite.check(
      'E2E-08-07',
      '截图：快速新建浮窗（输入内容与标签，截图后 Esc 取消不保存）',
      async () => {
        await ui.clickTitlebarQuick(mainPage);
        const quick = await waitForWindow(app, 'quick', { visible: true, timeout: 12000 });
        await ui.waitQuickReady(quick);
        await ui.quickFill(quick, '去花店买一束小雏菊');
        const hasTag = await ui.isVisible(quick, ['#quickTagList [data-quick-tag]', '.capture-tags [data-quick-tag]']);
        if (hasTag) {
          const idx = await quick.evaluate(() => {
            const els = Array.from(document.querySelectorAll('#quickTagList [data-quick-tag], .capture-tags [data-quick-tag]'));
            return els.findIndex((el) => (el.innerText || '').includes('生活'));
          });
          if (idx >= 0) await ui.quickSelectTag(quick, '生活');
        }
        await sleepMs(180);
        const s = await shot(quick, '06-quick-new.png');
        const before = data.getNotes(data.normalizeDataShape(data.readDataFile(userDataDir).data)).length;
        await ui.quickEsc(quick);
        const closed = await waitForWindowHiddenOrClosed(app, 'quick', { timeout: 5000 });
        assert.ok(closed, '快速新建浮窗应在 Esc 后关闭');
        await sleepMs(300);
        const after = data.getNotes(data.normalizeDataShape(data.readDataFile(userDataDir).data)).length;
        assert.equal(after, before, '视觉截图用快速新建草稿不应保存');
        return { detail: { size: s.size, selectedExistingTag: hasTag }, evidence: [s.file] };
      },
      { acceptance: '1, 16, 19' }
    );

    await suite.check(
      'E2E-08-08',
      '截图：关闭到托盘提示对话框（含不再提示/退出应用/最小化到托盘）',
      async () => {
        await ui.clickClose(mainPage);
        await ui.waitForDialog(mainPage, { title: '小待办仍在托盘运行' });
        await sleepMs(180);
        const s = await shot(mainPage, '07-close-prompt.png');
        await ui.closeDialogViaEsc(mainPage);
        return { detail: { size: s.size }, evidence: [s.file] };
      },
      { acceptance: '1, 9' }
    );

    await suite.check(
      'E2E-08-09',
      '截图：Pin 置顶态（按钮激活、窗口高亮环、Toast）',
      async () => {
        await ui.clickPinButton(mainPage);
        await ui.waitUntil(async () => (await pageWindowInfo(app, mainPage)).alwaysOnTop === true, { timeout: 4000, label: 'Pin 置顶' });
        await sleepMs(120);
        const s = await shot(mainPage, '08-pin-on.png');
        await ui.clickPinButton(mainPage);
        await ui.waitUntil(async () => (await pageWindowInfo(app, mainPage)).alwaysOnTop === false, { timeout: 4000, label: '取消 Pin' });
        return { detail: { size: s.size }, evidence: [s.file] };
      },
      { acceptance: '1, 13' }
    );

    await suite.check(
      'E2E-08-10',
      '截图：隐藏到托盘后的气泡浮窗',
      async () => {
        await ui.clickMinimize(mainPage);
        await ui.waitUntil(async () => !(await pageWindowInfo(app, mainPage)).visible, { timeout: 5000, label: '主窗口隐藏' });
        const bubble = await waitForWindow(app, 'bubble', { visible: true, timeout: 8000 });
        await sleepMs(250);
        const s = await shot(bubble, '09-tray-bubble.png');
        await ui.clickBubbleOpen(bubble);
        await ui.waitUntil(async () => (await pageWindowInfo(app, mainPage)).visible, { timeout: 5000, label: '打开主窗口' });
        await waitForWindowHiddenOrClosed(app, 'bubble', { timeout: 5000 }).catch(() => {});
        await ui.waitScreen(mainPage, 'list');
        return { detail: { size: s.size }, evidence: [s.file] };
      },
      { acceptance: '1, 9' }
    );

    await suite.check(
      'E2E-08-11',
      '截图：主窗口隐藏时快速保存后的「已保存」气泡，并再次打开主窗口选中新待办',
      async () => {
        await ui.waitScreen(mainPage, 'list');
        await ui.clickMinimize(mainPage);
        await ui.waitUntil(async () => !(await pageWindowInfo(app, mainPage)).visible, { timeout: 5000, label: '主窗口隐藏' });
        const trayBubble = await waitForWindow(app, 'bubble', { visible: true, timeout: 8000 });
        await ui.clickBubbleQuick(trayBubble);
        const quick = await waitForWindow(app, 'quick', { visible: true, timeout: 10000 });
        await ui.waitQuickReady(quick);
        const quickText = '隐藏时保存后弹出的已保存气泡';
        await ui.quickFill(quick, quickText);
        await ui.quickCtrlEnter(quick);
        const quickClosed = await waitForWindowHiddenOrClosed(app, 'quick', { timeout: 5000 });
        assert.ok(quickClosed, '快速新建保存后浮窗应关闭');
        const savedBubble = await ui.waitUntil(
          async () => {
            const infos = await listPageInfos(app);
            for (const info of infos.filter((i) => i.kind === 'bubble' && i.visible)) {
              try {
                const t = await info.page.evaluate(() => (document.body.innerText || '').trim());
                if (t.includes('已保存')) return info.page;
              } catch (_) {
                // 气泡可能在切换
              }
            }
            return null;
          },
          { timeout: 5000, interval: 120, label: '隐藏态保存后出现「已保存」气泡' }
        );
        await sleepMs(120);
        const s = await shot(savedBubble, '09b-saved-bubble.png');
        // 已保存气泡为纯提示，通过主进程显示主窗口，确认自动选中新待办
        await showMainWindow(app, mainPage);
        await ui.waitUntil(async () => (await pageWindowInfo(app, mainPage)).visible, { timeout: 5000, label: '重新打开主窗口' });
        await ui.waitScreen(mainPage, 'list');
        await ui.waitUntil(
          async () => {
            const cards = await ui.getListCards(mainPage);
            const c = cards.find((x) => x.title === quickText);
            return c && c.selected ? c : null;
          },
          { timeout: 5000, label: '重新打开主窗口后自动选中新待办' }
        );
        return { detail: { size: s.size, quickText }, evidence: [s.file] };
      },
      { acceptance: '1, 9, 16' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-08-99' : 'E2E-08-00',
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
