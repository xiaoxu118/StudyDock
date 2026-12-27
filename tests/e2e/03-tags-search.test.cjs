'use strict';

const assert = require('node:assert/strict');
const { Suite } = require('./lib/harness.cjs');
const { createUserDataDir, safeRm } = require('./lib/paths.cjs');
const { launchApp } = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('03-tags-search', {
  title: '标签新建/绑定/筛选/移除/上限/重名与搜索（标题/正文/标签、空态、清空恢复）',
  acceptance: '5, 8, 18',
  description: '标签规则（5 个上限、12 字、同名不重复、移除不解绑便签）与实时搜索',
});

const TAG_12 = '测'.repeat(12);
const TAG_13 = '测'.repeat(13);

(async () => {
  const userDataDir = createUserDataDir('03-tags-search');
  let ctx = null;
  let app = null;
  let mainPage = null;

  const waitData = async (predicate, label) => {
    const res = await data.waitForDataFile(
      userDataDir,
      (norm) => !!norm && predicate(norm),
      { label, timeout: 7000 }
    );
    return res.normalized;
  };
  const readNorm = () => data.normalizeDataShape(data.readDataFile(userDataDir).data);
  const tagByName = (norm, name) => data.getTags(norm).filter((t) => String(t.name || '').toLowerCase() === String(name).toLowerCase());
  const noteByTitle = (norm, title) => (norm && norm.notes ? norm.notes.find((n) => String(n.title || '').trim() === title) : null);
  const cardTitles = async () => (await ui.getListCards(mainPage)).map((c) => c.title).sort();

  async function openNote(title) {
    await ui.waitScreen(mainPage, 'list');
    await ui.clickCardByTitle(mainPage, title);
    await ui.waitEditorReady(mainPage);
  }
  async function backToList() {
    await ui.closeTagPopoverIfOpen(mainPage);
    await ui.backFromEditor(mainPage, { to: 'list' });
    await ui.waitScreen(mainPage, 'list');
  }

  try {
    ctx = await launchApp({ userDataDir });
    app = ctx.app;
    mainPage = ctx.mainPage;
    await ui.waitMainReady(mainPage);

    await suite.check(
      'E2E-03-00',
      '准备测试数据：创建 3 条待办（不同标题/正文）',
      async () => {
        await flows.createNoteViaMain(mainPage, { title: 'Read Notion Guide', body: '每周阅读计划\n准备笔记' });
        await flows.createNoteViaMain(mainPage, { title: '买咖啡豆', body: '顺路取快递\n下午烘焙' });
        await flows.createNoteViaMain(mainPage, { title: '准备周会', body: '整理季度材料' });
        const norm = await waitData((n) => data.getNotes(n).length === 3, '3 条测试待办写入 data.json');
        assert.equal(data.getNotes(norm).length, 3);
        return { detail: { notes: data.getNotes(norm).map((n) => n.title) } };
      },
      { acceptance: '18' }
    );

    await suite.check(
      'E2E-03-01',
      '新建标签并绑定：详情标签浮层创建「阅读」，chip 显示、计数 1/5，持久化并在列表标签条展示',
      async () => {
        await openNote('Read Notion Guide');
        await ui.openTagPopover(mainPage);
        const err = await ui.createTagInPopover(mainPage, '阅读');
        assert.equal(err, '', `创建标签不应报错，实际「${err}」`);
        await ui.waitUntil(
          async () => (await ui.getEditorState(mainPage)).tags.some((t) => t.name.includes('阅读')),
          { timeout: 4000, label: '编辑器出现标签 chip「阅读」' }
        );
        const pick = await ui.getTagPickState(mainPage);
        assert.ok(pick && pick.countText.includes('1/5'), `标签选择计数应为 1/5，实际 ${pick && pick.countText}`);
        assert.ok(pick.items.some((i) => i.name.includes('阅读') && i.on), '浮层中「阅读」应处于选中态');
        await ui.waitEditorSaved(mainPage);
        const norm = await waitData((n) => {
          const note = noteByTitle(n, 'Read Notion Guide');
          const tag = tagByName(n, '阅读')[0];
          return note && tag && (note.tagIds || []).includes(tag.id);
        }, '标签「阅读」创建并绑定写入 data.json');
        const tag = tagByName(norm, '阅读')[0];
        assert.equal(tagByName(norm, '阅读').length, 1, '不应重复创建同名标签');
        await ui.closeTagPopoverIfOpen(mainPage);
        await backToList();
        const card = await ui.waitForCardTitle(mainPage, 'Read Notion Guide');
        assert.ok(card.tags.some((t) => t.includes('阅读')), `列表卡片应显示标签「阅读」，实际 ${JSON.stringify(card.tags)}`);
        const strip = await ui.getTagStrip(mainPage);
        const item = strip.find((t) => t.name.includes('阅读') || t.fullText.includes('阅读'));
        assert.ok(item, `标签条应显示「阅读」，实际 ${JSON.stringify(strip)}`);
        assert.equal(item.count, 1, '标签条「阅读」计数应为 1');
        return { detail: { cardTags: card.tags, strip } };
      },
      { acceptance: '5, 18' }
    );

    await suite.check(
      'E2E-03-02',
      '绑定第二个标签并按标签筛选：仅显示该标签待办，再次点击/全部恢复',
      async () => {
        await openNote('买咖啡豆');
        await ui.openTagPopover(mainPage);
        const err = await ui.createTagInPopover(mainPage, '采购');
        assert.equal(err, '', `创建标签「采购」不应报错，实际「${err}」`);
        await ui.waitEditorSaved(mainPage);
        await waitData((n) => {
          const note = noteByTitle(n, '买咖啡豆');
          const tag = tagByName(n, '采购')[0];
          return note && tag && (note.tagIds || []).includes(tag.id);
        }, '「采购」绑定到「买咖啡豆」');
        await ui.closeTagPopoverIfOpen(mainPage);
        await backToList();

        await ui.clickTagFilter(mainPage, '采购');
        await ui.waitUntil(
          async () => {
            const cards = await ui.getListCards(mainPage);
            return cards.length === 1 && cards[0].title === '买咖啡豆' ? cards : null;
          },
          { timeout: 4000, label: '按标签「采购」筛选后仅显示 1 条' }
        );
        const strip = await ui.getTagStrip(mainPage);
        const active = strip.find((t) => t.fullText.includes('采购'));
        assert.ok(active && active.active, `标签「采购」应处于激活态，实际 ${JSON.stringify(strip)}`);
        // 点击当前激活标签切换回全部
        await ui.clickTagFilter(mainPage, '采购');
        await ui.waitUntil(
          async () => {
            const cards = await ui.getListCards(mainPage);
            return cards.length === 3 ? cards : null;
          },
          { timeout: 4000, label: '再次点击标签后恢复全部 3 条' }
        );
        return { detail: { strip } };
      },
      { acceptance: '5, 18' }
    );

    await suite.check(
      'E2E-03-03',
      '移除标签后待办仍存在；在当前标签筛选视图移除该标签后自动回到全部',
      async () => {
        await ui.clickTagFilter(mainPage, '采购');
        await ui.waitUntil(async () => (await ui.getListCards(mainPage)).length === 1, { timeout: 4000, label: '进入采购筛选视图' });
        await openNote('买咖啡豆');
        assert.equal((await ui.getEditorState(mainPage)).tags.some((t) => t.name.includes('采购')), true, '详情应已绑定「采购」');
        await ui.unbindTagInEditor(mainPage, '采购');
        await ui.waitUntil(
          async () => !(await ui.getEditorState(mainPage)).tags.some((t) => t.name.includes('采购')),
          { timeout: 4000, label: '编辑器移除「采购」标签 chip' }
        );
        await ui.waitEditorSaved(mainPage);
        const norm = await waitData((n) => {
          const note = noteByTitle(n, '买咖啡豆');
          const tag = tagByName(n, '采购')[0];
          return note && (!tag || !(note.tagIds || []).includes(tag.id));
        }, '「采购」解绑写入 data.json');
        const note = noteByTitle(norm, '买咖啡豆');
        assert.ok(note, '移除标签后待办本身不应被删除');
        await backToList();
        const cards = await ui.getListCards(mainPage);
        assert.ok(cards.some((c) => c.title === '买咖啡豆'), '移除标签后待办仍应出现在列表');
        assert.equal(cards.length, 3, `移除当前筛选标签后应自动回到全部视图（3 条），实际 ${cards.length}`);
        const nav = await mainPage.evaluate(() => {
          const active = document.querySelector('#sideNav .seg-tab.active, .seg-nav .seg-tab.active');
          return active ? active.getAttribute('data-view') || (active.innerText || '').trim() : null;
        });
        assert.ok(nav === 'all' || (nav && nav.includes('全部')), `移除当前筛选标签后应回到全部视图，实际激活: ${nav}`);
        const after = await ui.getListCards(mainPage);
        assert.ok(after.every((c) => !c.tags.includes('采购')), '卡片不应再显示已移除的「采购」标签');
        return { detail: { noteKept: !!note, activeNav: nav, cardCount: after.length } };
      },
      { acceptance: '5, 18' }
    );

    await suite.check(
      'E2E-03-04',
      '同名标签不重复创建（不区分大小写）：已有 Work 时创建 work 复用并绑定，标签总数不增加',
      async () => {
        await openNote('Read Notion Guide');
        await ui.openTagPopover(mainPage);
        const err1 = await ui.createTagInPopover(mainPage, 'Work');
        assert.equal(err1, '', `创建 Work 不应报错，实际「${err1}」`);
        await ui.waitEditorSaved(mainPage);
        const before = await waitData((n) => tagByName(n, 'work').length === 1, 'Work 标签创建');
        const tagId = tagByName(before, 'Work')[0].id;
        await ui.closeTagPopoverIfOpen(mainPage);
        await backToList();

        await openNote('买咖啡豆');
        await ui.openTagPopover(mainPage);
        const err2 = await ui.createTagInPopover(mainPage, 'work');
        assert.equal(err2, '', `输入已存在标签（不同大小写）不应报错，实际「${err2}」`);
        await ui.waitUntil(
          async () => (await ui.getEditorState(mainPage)).tags.some((t) => t.name.toLowerCase() === 'work'),
          { timeout: 4000, label: '大小写不同的同名标签应复用并绑定到待办' }
        );
        await ui.waitEditorSaved(mainPage);
        const after = await waitData((n) => {
          const note = noteByTitle(n, '买咖啡豆');
          return note && (note.tagIds || []).includes(tagId);
        }, 'work 复用已有 Work 标签并绑定');
        assert.equal(tagByName(after, 'work').length, 1, '大小写不同的同名标签不应重复创建');
        const workTag = tagByName(after, 'work')[0];
        assert.equal(workTag.id, tagId, '应复用已有标签 id');
        assert.equal(tagByName(after, 'Work')[0].name, 'Work', '已有标签名称大小写应保持');
        await ui.closeTagPopoverIfOpen(mainPage);
        await backToList();
        const card = await ui.waitForCardTitle(mainPage, '买咖啡豆');
        assert.ok(card.tags.some((t) => t.toLowerCase() === 'work'), `卡片应显示复用的 Work 标签，实际 ${JSON.stringify(card.tags)}`);
        return { detail: { tagName: workTag.name, tagId } };
      },
      { acceptance: '5' }
    );

    await suite.check(
      'E2E-03-05',
      '标签名规则：空名/超过 12 字被拒绝并提示，恰好 12 字可创建',
      async () => {
        await openNote('准备周会');
        await ui.openTagPopover(mainPage);
        const beforeTags = data.getTags(readNorm()).length;

        await ui.createTagInPopover(mainPage, '   ');
        let pick = await ui.getTagPickState(mainPage);
        const emptyErr = pick ? pick.error : '';
        // 若未在错误行展示，也允许通过未创建标签来判定；但设计要求行内提示
        assert.ok(emptyErr.includes('不能为空') || emptyErr.length > 0, `空标签名应有错误提示，实际「${emptyErr}」`);
        await waitNoNewTag(beforeTags, '空标签名不应创建标签');

        const err13 = await ui.createTagInPopover(mainPage, TAG_13);
        assert.ok(err13.includes('12') || err13.includes('最长'), `超过 12 字应提示最长 12 个字，实际「${err13}」`);
        await waitNoNewTag(beforeTags, '13 字标签不应创建');
        assert.equal(tagByName(readNorm(), TAG_13).length, 0, '13 字标签不应出现在 data.json');

        const err12 = await ui.createTagInPopover(mainPage, TAG_12);
        assert.equal(err12, '', `恰好 12 字应允许创建，实际错误「${err12}」`);
        await ui.waitUntil(
          async () => (await ui.getEditorState(mainPage)).tags.some((t) => t.name === TAG_12),
          { timeout: 4000, label: '12 字标签绑定到待办' }
        );
        await ui.waitEditorSaved(mainPage);
        const norm = await waitData((n) => tagByName(n, TAG_12).length === 1, '12 字标签写入 data.json');
        assert.equal(tagByName(norm, TAG_12).length, 1);
        assert.equal(tagByName(norm, TAG_12)[0].name, TAG_12);
        await ui.closeTagPopoverIfOpen(mainPage);
        await backToList();
        return { detail: { emptyErr, err13, err12, tagCount: data.getTags(norm).length } };
      },
      { acceptance: '5, 18' }
    );

    async function waitNoNewTag(beforeCount, label) {
      await sleepMs(300);
      const norm = readNorm();
      assert.equal(data.getTags(norm).length, beforeCount, `${label}：标签总数应保持 ${beforeCount}，实际 ${data.getTags(norm).length}`);
    }

    await suite.check(
      'E2E-03-06',
      '每条待办最多 5 个标签：达到 5 个后新建第 6 个被拒绝且不误创建标签',
      async () => {
        await openNote('准备周会');
        await ui.openTagPopover(mainPage);
        // 已有 12 字标签；依次绑定 阅读、采购，并新建 生活、学习 凑满 5 个
        for (const name of ['阅读', '采购']) {
          await ui.toggleExistingTagInPopover(mainPage, name);
          await ui.waitUntil(
            async () => (await ui.getEditorState(mainPage)).tags.some((t) => t.name === name),
            { timeout: 3000, label: `绑定标签「${name}」` }
          );
        }
        await ui.createTagInPopover(mainPage, '生活');
        await ui.waitUntil(
          async () => (await ui.getEditorState(mainPage)).tags.length === 4,
          { timeout: 4000, label: '绑定第 4 个标签「生活」' }
        );
        await ui.createTagInPopover(mainPage, '学习');
        await ui.waitUntil(
          async () => (await ui.getEditorState(mainPage)).tags.length === 5,
          { timeout: 4000, label: '绑定第 5 个标签「学习」' }
        );
        const pick5 = await ui.getTagPickState(mainPage);
        assert.ok(pick5 && pick5.countText.includes('5/5'), `标签计数应达到 5/5，实际 ${pick5 && pick5.countText}`);
        await ui.waitEditorSaved(mainPage);
        const before = await waitData((n) => {
          const note = noteByTitle(n, '准备周会');
          return note && (note.tagIds || []).length === 5;
        }, '5 个标签绑定写入 data.json');
        const beforeTagCount = data.getTags(before).length;

        const err6 = await ui.createTagInPopover(mainPage, '第六个');
        assert.ok(err6.includes('最多') || err6.includes('5'), `第 6 个标签应提示上限，实际「${err6}」`);
        await sleepMs(300);
        const after = readNorm();
        assert.equal(data.getTags(after).length, beforeTagCount, '达到 5 个上限时新建第 6 个标签不应误创建标签');
        assert.equal(tagByName(after, '第六个').length, 0, '不应创建「第六个」标签');
        const noteAfter = noteByTitle(after, '准备周会');
        assert.equal((noteAfter.tagIds || []).length, 5, '待办标签数上限应为 5');
        await ui.closeTagPopoverIfOpen(mainPage);
        await backToList();
        const card = await ui.waitForCardTitle(mainPage, '准备周会');
        assert.equal(card.tags.length, 5, `列表卡片应显示 5 个标签，实际 ${card.tags.length}`);
        return { detail: { err6, beforeTagCount, afterTagCount: data.getTags(after).length, tags: card.tags } };
      },
      { acceptance: '5, 18' }
    );

    await suite.check(
      'E2E-03-07',
      '列表标签条新建标签：输入回车创建并进入标签视图；同名再次创建被拒绝/不重复',
      async () => {
        await ui.waitScreen(mainPage, 'list');
        const err = await ui.createTagFromSideInput(mainPage, '运动');
        assert.equal(err, '', `标签条创建「运动」不应报错，实际「${err}」`);
        await waitData((n) => tagByName(n, '运动').length === 1, '「运动」标签创建写入 data.json');
        await ui.waitUntil(
          async () => {
            const strip = await ui.getTagStrip(mainPage);
            const active = strip.find((t) => t.fullText.includes('运动'));
            return active && active.active ? active : null;
          },
          { timeout: 4000, label: '创建标签后进入「运动」标签视图' }
        );
        const emptyShown = await ui.isVisible(mainPage, ['.empty', '.empty h3']);
        assert.ok(emptyShown, '尚无待办使用「运动」时应展示空态');

        const errDup = await ui.createTagFromSideInput(mainPage, '运动');
        assert.ok(errDup.length > 0, `重复创建同名标签应给出提示，实际「${errDup}」`);
        await sleepMs(250);
        const norm = readNorm();
        assert.equal(tagByName(norm, '运动').length, 1, '重复创建同名标签不应新增');
        await ui.press(mainPage, 'Escape');
        await ui.clickNavView(mainPage, 'all');
        const cards = await ui.getListCards(mainPage);
        assert.equal(cards.length, 3, '回到全部后应显示 3 条待办');
        return { detail: { err, errDup, tags: data.getTags(norm).map((t) => t.name) } };
      },
      { acceptance: '5' }
    );

    await suite.check(
      'E2E-03-08',
      '搜索实时过滤标题/正文/标签（不区分大小写）、无结果空态、清空恢复',
      async () => {
        const fillSearch = async (q) => {
          await ui.fill(mainPage, ['#searchInput', 'input[placeholder="搜索"]', 'input[aria-label="搜索待办"]'], q, { label: '搜索输入框' });
          await sleepMs(250);
        };
        const expectTitles = async (expected, label) => {
          const wanted = [...expected].sort();
          await ui.waitUntil(
            async () => {
              const got = (await ui.getListCards(mainPage)).map((c) => c.title).sort();
              return JSON.stringify(got) === JSON.stringify(wanted);
            },
            { timeout: 4000, label }
          );
        };

        await fillSearch('notion');
        await expectTitles(['Read Notion Guide'], '标题搜索 notion（不区分大小写）');

        await fillSearch('取快递');
        await expectTitles(['买咖啡豆'], '正文搜索 取快递');

        await fillSearch('采购');
        await expectTitles(['准备周会'], '标签搜索 采购');

        await fillSearch('work');
        await expectTitles(['Read Notion Guide', '买咖啡豆'], '标签搜索 work（不区分大小写）');

        await fillSearch('zzz不存在');
        await ui.waitUntil(async () => (await ui.getListCards(mainPage)).length === 0, { timeout: 4000, label: '无结果时列表为空' });
        const text = await ui.bodyText(mainPage);
        assert.ok(text.includes('没有找到「zzz不存在」'), `无结果应显示空态「没有找到「…」」，实际文本片段含: ${text.slice(0, 200)}`);
        assert.ok(text.includes('清空搜索'), '无结果空态应提供「清空搜索」按钮');

        await ui.click(mainPage, ['[data-clear-search]', 'button:has-text("清空搜索")', '#searchClear'], { label: '清空搜索按钮' });
        await ui.waitUntil(async () => (await ui.getListCards(mainPage)).length === 3, { timeout: 4000, label: '清空搜索后恢复全部 3 条' });
        const val = await mainPage.evaluate(() => {
          const el = document.querySelector('#searchInput, input[placeholder="搜索"]');
          return el ? el.value : null;
        });
        assert.equal(val, '', '清空搜索后输入框应为空');

        // 搜索框清除按钮（×）恢复
        await fillSearch('咖啡');
        await expectTitles(['买咖啡豆'], '搜索 咖啡');
        const clearVisible = await ui.isVisible(mainPage, ['#searchClear', 'button[aria-label="清空搜索"]', 'button[title="清空搜索"]']);
        if (clearVisible) {
          await ui.click(mainPage, ['#searchClear', 'button[aria-label="清空搜索"]', 'button[title="清空搜索"]'], { label: '搜索框清除按钮' });
          await ui.waitUntil(async () => (await ui.getListCards(mainPage)).length === 3, { timeout: 4000, label: '点击搜索清除后恢复全部' });
        } else {
          await fillSearch('');
          await ui.waitUntil(async () => (await ui.getListCards(mainPage)).length === 3, { timeout: 4000, label: '清空搜索词后恢复全部' });
        }
        return { detail: { emptyText: text.slice(0, 160), clearXVisible: clearVisible } };
      },
      { acceptance: '8, 18' }
    );

    await suite.check(
      'E2E-03-09',
      '标签与绑定重启恢复：重启后标签条、绑定与搜索仍生效',
      async () => {
        const before = readNorm();
        const exited = await flows.quitForRestart(ctx);
        assert.equal(exited, true, '应用应正常退出');
        ctx = await flows.relaunch(userDataDir);
        app = ctx.app;
        mainPage = ctx.mainPage;
        await ui.waitScreen(mainPage, 'list');
        const strip = await ui.getTagStrip(mainPage);
        for (const name of ['阅读', '采购', 'Work', '生活', '学习', '运动', TAG_12]) {
          assert.ok(strip.some((t) => t.fullText.includes(name)), `重启后标签条应包含「${name}」，实际 ${JSON.stringify(strip)}`);
        }
        await ui.fill(mainPage, ['#searchInput', 'input[placeholder="搜索"]', 'input[aria-label="搜索待办"]'], 'work', { label: '搜索输入框' });
        await ui.waitUntil(
          async () => {
            const got = (await ui.getListCards(mainPage)).map((c) => c.title).sort();
            return JSON.stringify(got) === JSON.stringify(['Read Notion Guide', '买咖啡豆']);
          },
          { timeout: 4000, label: '重启后搜索 work 仍命中 2 条' }
        );
        await ui.fill(mainPage, ['#searchInput', 'input[placeholder="搜索"]', 'input[aria-label="搜索待办"]'], '', { label: '搜索输入框' });
        await ui.clickCardByTitle(mainPage, '准备周会');
        await ui.waitEditorReady(mainPage);
        const st = await ui.getEditorState(mainPage);
        assert.equal(st.tags.length, 5, `重启后「准备周会」应保留 5 个标签，实际 ${st.tags.length}`);
        await ui.backFromEditor(mainPage, { to: 'list' });
        return { detail: { tagsBefore: data.getTags(before).map((t) => t.name), strip } };
      },
      { acceptance: '5, 18' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-03-99' : 'E2E-03-00',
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
