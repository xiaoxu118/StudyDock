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
  showMainWindow,
} = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('05-quick-pin', {
  title: '快速新建浮窗（标题栏/气泡打开、空校验、标签草稿、Ctrl+Enter、Esc、隐藏主窗口保存）与全局快捷键注册',
  acceptance: '3, 16, 19',
  description: '独立快速浮窗窗口、主窗口可见/隐藏两种保存路径与快捷键注册',
});

(async () => {
  const userDataDir = createUserDataDir('05-quick-pin');
  let ctx = null;
  let app = null;
  let mainPage = null;

  const readNorm = () => data.normalizeDataShape(data.readDataFile(userDataDir).data);
  const waitData = async (predicate, label) => {
    const res = await data.waitForDataFile(userDataDir, (norm) => !!norm && predicate(norm), { label, timeout: 7000 });
    return res.normalized;
  };

  async function openQuick() {
    await ui.clickTitlebarQuick(mainPage);
    const quick = await waitForWindow(app, 'quick', { visible: true, timeout: 12000 });
    await ui.waitQuickReady(quick);
    return quick;
  }

  async function expectQuickClosed(label) {
    const ok = await waitForWindowHiddenOrClosed(app, 'quick', { timeout: 5000 });
    assert.ok(ok, `${label}：快速新建浮窗应关闭/隐藏`);
  }

  async function waitBubbleWithText(text, { timeout = 5000 } = {}) {
    return ui.waitUntil(
      async () => {
        const infos = await listPageInfos(app);
        const bubbles = infos.filter((i) => i.kind === 'bubble' && i.visible);
        for (const b of bubbles) {
          try {
            const t = await b.page.evaluate(() => (document.body.innerText || '').trim().replace(/\s+/g, ' '));
            if (t.includes(text)) return { page: b.page, text: t };
          } catch (_) {
            // 页面可能刚刷新
          }
        }
        return null;
      },
      { timeout, interval: 150, label: `气泡浮窗显示「${text}」` }
    );
  }

  try {
    ctx = await launchApp({ userDataDir });
    app = ctx.app;
    mainPage = ctx.mainPage;
    await ui.waitMainReady(mainPage);

    await suite.check(
      'E2E-05-01',
      '标题栏按钮打开独立快速新建浮窗：内容/信息减法/无 emoji/可爱字体正确',
      async () => {
        const quick = await openQuick();
        const mainInfo = await pageWindowInfo(app, mainPage);
        const quickInfo = await pageWindowInfo(app, quick);
        assert.ok(quickInfo.visible, '快速新建浮窗应可见');
        assert.notEqual(quickInfo.id, mainInfo.id, '快速新建必须是独立窗口，不能是主窗口内浮层');
        const st = await ui.quickGetState(quick);
        assert.ok(st.text.includes('快速新建'), `浮窗应显示标题「快速新建」，实际「${st.text.slice(0, 120)}」`);
        const hasCancel = await ui.isVisible(quick, ['#quickCancel', 'button:has-text("取消")']);
        const hasSave = await ui.isVisible(quick, ['#quickSave', 'button:has-text("保存")']);
        assert.ok(hasCancel && hasSave, '浮窗应有取消/保存按钮');
        const placeholderOk = await quick.evaluate(() => {
          const ta = document.querySelector('#quickBody, textarea.capture-input, textarea');
          return ta ? ta.getAttribute('placeholder') : null;
        });
        assert.equal(placeholderOk, '记下要做的事…', `输入框占位应为「记下要做的事…」，实际「${placeholderOk}」`);
        const audit = await ui.auditInfoSubtraction(quick, { kind: 'quick' });
        assert.equal(audit.kbdCount, 0, '快速新建不应出现 kbd');
        assert.deepEqual(audit.emojis, [], `快速新建不应出现 emoji：${audit.emojis.join(' ')}`);
        assert.deepEqual(audit.forbidden, [], `快速新建发现禁止文案: ${JSON.stringify(audit.forbidden)}`);
        assert.equal(audit.externalImgs.length, 0, '快速新建不应引用外链图片');
        assert.ok(audit.svgCount >= 1, '快速新建应包含手绘 SVG 图标/Logo');
        const fonts = await ui.auditFonts(quick);
        assert.equal(fonts.htmlFont, 'cute', `快速新建默认应为可爱字体，实际 data-font=${fonts.htmlFont}`);
        assert.ok(fonts.computed.body && /ChillRound/i.test(fonts.computed.body.fontFamily), `快速新建正文应使用寒蝉圆体，实际 ${fonts.computed.body && fonts.computed.body.fontFamily}`);
        assert.ok(fonts.computed.quickTitle && /ZCOOL|KuaiLe/i.test(fonts.computed.quickTitle.fontFamily), `快速新建标题应使用快乐体，实际 ${fonts.computed.quickTitle && fonts.computed.quickTitle.fontFamily}`);
        assert.ok(fonts.computed.quickTitleContainer && /ZCOOL|KuaiLe/i.test(fonts.computed.quickTitleContainer.fontFamily), `快速新建标题容器应使用快乐体，实际 ${fonts.computed.quickTitleContainer && fonts.computed.quickTitleContainer.fontFamily}`);
        await ui.quickEsc(quick);
        await expectQuickClosed('Esc 关闭');
        return { detail: { quickBounds: quickInfo.bounds, quickAlwaysOnTop: quickInfo.alwaysOnTop, audit: { svgCount: audit.svgCount, imgCount: audit.imgCount }, fonts: fonts.computed } };
      },
      { acceptance: '11, 16, 19' }
    );

    await suite.check(
      'E2E-05-02',
      '快速新建空内容保存：工具栏保存触发「内容不能为空」，浮窗保持打开且不产生待办',
      async () => {
        const before = data.getNotes(readNorm()).length;
        const quick = await openQuick();
        await ui.quickSaveClick(quick);
        await ui.waitUntil(
          async () => {
            const s = await ui.quickGetState(quick);
            return s.error.includes('内容不能为空') || s.text.includes('内容不能为空');
          },
          { timeout: 4000, label: '空保存显示「内容不能为空」' }
        );
        const info = await pageWindowInfo(app, quick);
        assert.equal(info.visible, true, '校验失败后快速新建浮窗应保持打开');
        const errorText = (await ui.quickGetState(quick)).error;
        assert.equal(data.getNotes(readNorm()).length, before, '空保存不应新增待办');
        // 空状态下 Ctrl+Enter 同样触发校验
        await ui.quickCtrlEnter(quick);
        await ui.waitUntil(
          async () => {
            const s = await ui.quickGetState(quick);
            return s.error.includes('内容不能为空') || s.text.includes('内容不能为空');
          },
          { timeout: 3000, label: 'Ctrl+Enter 空保存同样提示' }
        );
        assert.equal((await pageWindowInfo(app, quick)).visible, true, 'Ctrl+Enter 空校验后浮窗应保持打开');
        await ui.quickEsc(quick);
        await expectQuickClosed('空校验后 Esc');
        return { detail: { error: errorText } };
      },
      { acceptance: '3, 16' }
    );

    await suite.check(
      'E2E-05-03',
      '快速新建 Esc 取消：输入内容后按 Esc 关闭且不保存',
      async () => {
        const beforeNotes = data.getNotes(readNorm()).length;
        const quick = await openQuick();
        await ui.quickFill(quick, '不会保存的内容');
        await ui.quickEsc(quick);
        await expectQuickClosed('Esc 取消');
        await sleepMs(350);
        const cards = await ui.getListCards(mainPage);
        assert.ok(!cards.some((c) => c.text.includes('不会保存的内容')), 'Esc 取消后内容不应出现在主窗口列表');
        assert.equal(data.getNotes(readNorm()).length, beforeNotes, 'Esc 取消不应保存待办');
        return { detail: { notesBefore: beforeNotes, notesAfter: data.getNotes(readNorm()).length } };
      },
      { acceptance: '3, 16' }
    );

    await suite.check(
      'E2E-05-04',
      '快速新建保存（Ctrl+Enter）：标签+草稿新标签，保存后浮窗关闭、主窗口 Toast「已保存」并选中新待办',
      async () => {
        const quick = await openQuick();
        await ui.quickFill(quick, '买牛奶\n顺便买面包');
        await ui.quickCreateDraftTag(quick, '购物');
        await ui.waitUntil(
          async () => {
            const s = await ui.quickGetState(quick);
            return s.chips.some((c) => c.name.includes('购物') && c.on) ? s : null;
          },
          { timeout: 4000, label: '草稿标签「购物」创建并选中' }
        );
        const pre = await ui.quickGetState(quick);
        assert.ok(pre.countText.includes('1/5'), `标签计数应为 1/5，实际「${pre.countText}」`);
        // 草稿标签在保存前不应入库
        const preNorm = readNorm();
        assert.ok(!preNorm || !data.getTags(preNorm).some((t) => t.name === '购物'), '草稿新标签在保存前不应写入 data.json');

        await ui.clearToasts(mainPage);
        await ui.quickCtrlEnter(quick);
        await expectQuickClosed('Ctrl+Enter 保存');
        const toast = await ui.waitForToast(mainPage, '已保存', { timeout: 4000 });
        const norm = await waitData((n) => {
          const notes = data.getNotes(n);
          const note = notes.find((x) => String(x.body || '').includes('买牛奶'));
          const tag = data.getTags(n).find((t) => t.name === '购物');
          return note && tag && (note.tagIds || []).includes(tag.id);
        }, '快速新建待办与标签写入 data.json');
        const note = data.getNotes(norm).find((x) => String(x.body || '').includes('买牛奶'));
        assert.equal(note.title, '', '快速新建应将输入内容整体作为正文，标题留空');
        assert.equal(note.body.replace(/\r\n/g, '\n').trim(), '买牛奶\n顺便买面包');
        const tag = data.getTags(norm).find((t) => t.name === '购物');
        assert.ok(note.tagIds.includes(tag.id), '新待办应绑定草稿新标签「购物」');
        await ui.waitForCardTitle(mainPage, '买牛奶');
        const card = await ui.waitUntil(
          async () => {
            const cards = await ui.getListCards(mainPage);
            const c = cards.find((x) => x.title === '买牛奶');
            return c && c.selected ? c : null;
          },
          { timeout: 5000, label: '新建待办出现在列表并选中' }
        );
        const cards = await ui.getListCards(mainPage);
        assert.equal(cards[0].title, '买牛奶', `新建待办应位于待办列表顶部，实际第一项「${cards[0] && cards[0].title}」`);
        assert.ok(card.tags.some((t) => t.includes('购物')), `卡片应显示标签「购物」，实际 ${JSON.stringify(card.tags)}`);
        assert.equal(card.selected, true, '保存后应选中/高亮新待办');
        const screen = await mainPage.evaluate(() => {
          const b = document.querySelector('#appBody, .app-body');
          return {
            dataScreen: b ? b.getAttribute('data-screen') : null,
            listVisible: !!(document.querySelector('#listView') && getComputedStyle(document.querySelector('#listView')).display !== 'none'),
          };
        });
        assert.ok(screen.listVisible || screen.dataScreen === 'list', `保存后主窗口应回到列表并选中新待办，实际 ${JSON.stringify(screen)}`);
        return { detail: { toast, tagName: tag.name, noteId: note.id, card } };
      },
      { acceptance: '3, 16, 18' }
    );

    await suite.check(
      'E2E-05-05',
      '快速新建草稿标签取消不入库：新建草稿标签后 Esc 取消，标签与待办均不落库',
      async () => {
        const beforeNotes = data.getNotes(readNorm()).length;
        const beforeTags = data.getTags(readNorm()).length;
        const quick = await openQuick();
        await ui.quickFill(quick, '取消的快速内容');
        await ui.quickCreateDraftTag(quick, '临时标签');
        await ui.waitUntil(
          async () => (await ui.quickGetState(quick)).chips.some((c) => c.name.includes('临时标签') && c.on),
          { timeout: 4000, label: '草稿标签「临时标签」创建并选中' }
        );
        // 同时选择已有标签「购物」，验证多选状态可取消
        await ui.quickSelectTag(quick, '购物');
        await ui.waitUntil(
          async () => {
            const s = await ui.quickGetState(quick);
            return s.chips.some((c) => c.name.includes('购物') && c.on) && s.countText.includes('2/5');
          },
          { timeout: 3000, label: '选中已有标签后计数 2/5' }
        );
        await ui.quickEsc(quick);
        await expectQuickClosed('Esc 取消草稿标签');
        await sleepMs(350);
        const norm = readNorm();
        assert.equal(data.getNotes(norm).length, beforeNotes, '取消后不应新增待办');
        assert.equal(data.getTags(norm).length, beforeTags, '取消后标签数量不应增加');
        assert.ok(!data.getTags(norm).some((t) => t.name === '临时标签'), '草稿新标签「临时标签」不应入库');
        assert.ok(!(await ui.getListCards(mainPage)).some((c) => c.text.includes('取消的快速内容')), '取消内容不应出现在列表');
        return { detail: { notes: data.getNotes(norm).length, tags: data.getTags(norm).map((t) => t.name) } };
      },
      { acceptance: '16, 18' }
    );

    await suite.check(
      'E2E-05-06',
      '快速新建选择已有标签并保存：复用已有标签不重复创建',
      async () => {
        const tagsBefore = data.getTags(readNorm());
        const shopTag = tagsBefore.find((t) => t.name === '购物');
        assert.ok(shopTag, '应已有「购物」标签');
        const quick = await openQuick();
        await ui.quickFill(quick, '用已有标签');
        await ui.quickSelectTag(quick, '购物');
        await ui.waitUntil(
          async () => (await ui.quickGetState(quick)).chips.some((c) => c.name.includes('购物') && c.on),
          { timeout: 3000, label: '选择已有标签「购物」' }
        );
        await ui.quickCtrlEnter(quick);
        await expectQuickClosed('已有标签快速保存关闭');
        const norm = await waitData((n) => data.getNotes(n).some((x) => String(x.body || '').includes('用已有标签')), '已有标签待办写入 data.json');
        const note = data.getNotes(norm).find((x) => String(x.body || '').includes('用已有标签'));
        const shop = data.getTags(norm).find((t) => t.name === '购物');
        assert.ok((note.tagIds || []).includes(shop.id), '新待办应绑定已有「购物」标签');
        assert.equal(data.getTags(norm).filter((t) => t.name === '购物').length, 1, '选择已有标签不应重复创建');
        await ui.waitForCardTitle(mainPage, '用已有标签');
        return { detail: { tagId: shop.id, tagCount: data.getTags(norm).length } };
      },
      { acceptance: '16, 18' }
    );

    await suite.check(
      'E2E-05-07',
      '全局快捷键 Ctrl+Shift+Space 已注册（globalShortcut + getRuntimeInfo）',
      async () => {
        let isReg = null;
        try {
          isReg = await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Shift+Space'));
        } catch (e) {
          isReg = null;
        }
        const rt = await getRuntimeInfo(app, mainPage);
        const fromRuntime = rt.runtime ? rt.runtime.shortcutRegistered : undefined;
        const registered = isReg === true || fromRuntime === true;
        const diag = { isRegistered: isReg, runtime: rt.runtime, runtimeError: rt.runtimeError };
        if (!registered) {
          const reason = `全局快捷键 CommandOrControl+Shift+Space 未注册（globalShortcut.isRegistered=${isReg}，runtime.shortcutRegistered=${fromRuntime}）`;
          // 注册失败通常是系统热键冲突；仍需失败/阻塞呈现，不写通过
          throw new Error(`${reason}；若为本机其他应用占用热键，请人工确认平台环境后重测`);
        }
        if (isReg === true && fromRuntime === false) {
          throw new Error('globalShortcut 显示已注册，但 getRuntimeInfo().shortcutRegistered 为 false，界面状态同步不一致');
        }
        return { detail: diag };
      },
      { acceptance: '16' }
    );

    await suite.check(
      'E2E-05-08',
      '主窗口隐藏时快速新建保存：不显示主窗口，气泡提示「已保存」，再次打开主窗口自动选中新待办',
      async () => {
        // 最小化到托盘，主窗口隐藏并出现气泡
        await ui.clickMinimize(mainPage);
        await ui.waitUntil(async () => !(await pageWindowInfo(app, mainPage)).visible, {
          timeout: 4000,
          label: '主窗口隐藏到托盘',
        });
        const bubble = await waitForWindow(app, 'bubble', { visible: true, timeout: 8000 });
        const bubbleText = await bubble.evaluate(() => (document.body.innerText || '').trim());
        assert.ok(bubbleText.includes('小待办在托盘运行'), `气泡应显示「小待办在托盘运行」，实际「${bubbleText.replace(/\s+/g, ' ').slice(0, 120)}」`);
        const bubbleButtons = await bubble.evaluate(() => Array.from(document.querySelectorAll('button')).map((b) => (b.innerText || '').trim()));
        assert.ok(bubbleButtons.some((t) => t.includes('打开主窗口')), `气泡应有「打开主窗口」按钮，实际 ${JSON.stringify(bubbleButtons)}`);
        assert.ok(bubbleButtons.some((t) => t.includes('快速新建')), `气泡应有「快速新建」按钮，实际 ${JSON.stringify(bubbleButtons)}`);

        // 从气泡快速新建打开独立浮窗（此时主窗口隐藏）
        await ui.clickBubbleQuick(bubble);
        const quick = await waitForWindow(app, 'quick', { visible: true, timeout: 10000 });
        await ui.waitQuickReady(quick);
        assert.equal((await pageWindowInfo(app, mainPage)).visible, false, '打开快速新建后主窗口应保持隐藏');
        await ui.quickFill(quick, '隐藏时看的新待办');
        await ui.quickCtrlEnter(quick);
        await expectQuickClosed('隐藏态保存后快速浮窗关闭');
        await sleepMs(250);
        assert.equal((await pageWindowInfo(app, mainPage)).visible, false, '主窗口隐藏时快速保存不应显示主窗口');

        const savedHint = await waitBubbleWithText('已保存', { timeout: 5000 });
        // 主窗口仍隐藏，数据已落盘
        const norm = await waitData((n) => data.getNotes(n).some((x) => String(x.body || '').includes('隐藏时看的新待办')), '隐藏态快速保存写入 data.json');
        const note = data.getNotes(norm).find((x) => String(x.body || '').includes('隐藏时看的新待办'));
        assert.ok(note, '隐藏态快速保存的待办应写入 data.json');

        // 再打开主窗口：优先点击气泡「打开主窗口」，若气泡已切换为纯提示则通过 IPC/主进程显示
        const bubbleNow = savedHint.page || bubble;
        let clickedOpen = false;
        if (await ui.isVisible(bubbleNow, ['#restOpen', '#bubbleOpen', 'button:has-text("打开主窗口")'])) {
          await ui.clickBubbleOpen(bubbleNow);
          clickedOpen = true;
        } else {
          await showMainWindow(app, mainPage);
        }
        await ui.waitUntil(async () => (await pageWindowInfo(app, mainPage)).visible, {
          timeout: 5000,
          label: '再次打开主窗口',
        });
        await ui.waitScreen(mainPage, 'list');
        await ui.waitForCardTitle(mainPage, '隐藏时看的新待办');
        const selected = await ui.waitUntil(
          async () => {
            const cards = await ui.getListCards(mainPage);
            const card = cards.find((c) => c.title === '隐藏时看的新待办');
            return card && card.selected ? card : null;
          },
          { timeout: 5000, label: '重新打开主窗口后自动选中新待办' }
        );
        assert.equal(selected.selected, true, '重新打开主窗口后新待办应处于选中态');
        return {
          detail: {
            bubbleText,
            bubbleButtons,
            bubbleHintText: savedHint.text,
            reopenedViaBubbleButton: clickedOpen,
            selectedTitle: selected.title,
            noteId: note.id,
          },
        };
      },
      { acceptance: '16, 17, 19' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-05-99' : 'E2E-05-00',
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
