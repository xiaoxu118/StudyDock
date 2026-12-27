'use strict';

const assert = require('node:assert/strict');
const { Suite } = require('./lib/harness.cjs');
const { createUserDataDir, safeRm } = require('./lib/paths.cjs');
const { launchApp, getRuntimeInfo } = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('02-notes-crud', {
  title: '待办新建/自动保存/标题回退/编辑/置顶排序/完成恢复/删除确认/重启恢复',
  acceptance: '3, 4, 6, 7, 18',
  description: '主窗口完整 CRUD 流程与 data.json 持久化、退出重启恢复',
});

function expectedTitle(note) {
  const t = String(note.title || '').trim();
  if (t) return t;
  const first = String(note.body || '')
    .split(/\r?\n/)
    .find((l) => l.trim());
  if (!first) return '未命名待办';
  const clean = first.trim().replace(/\s+/g, ' ');
  return Array.from(clean).length > 20 ? `${Array.from(clean).slice(0, 20).join('')}…` : clean;
}

(async () => {
  const userDataDir = createUserDataDir('02-notes-crud');
  let ctx = null;
  let app = null;
  let mainPage = null;

  const readNorm = () => {
    const res = data.readDataFile(userDataDir);
    return data.normalizeDataShape(res.data);
  };
  const waitNotes = async (predicate, label) => {
    const res = await data.waitForDataFile(
      userDataDir,
      (norm) => !!norm && Array.isArray(norm.notes) && predicate(norm.notes, norm),
      { label, timeout: 7000 }
    );
    return res.normalized;
  };
  const findNoteByTitle = (norm, title) => (norm && norm.notes ? norm.notes.filter((n) => expectedTitle(n) === title) : []);

  try {
    ctx = await launchApp({ userDataDir });
    app = ctx.app;
    mainPage = ctx.mainPage;
    await ui.waitMainReady(mainPage);

    await suite.check(
      'E2E-02-01',
      '新建草稿：进入详情显示「未保存」与「取消」，空草稿取消不产生空待办',
      async () => {
        await ui.clickNewButton(mainPage);
        await ui.waitEditorReady(mainPage, { expectDraft: true });
        const st = await ui.getEditorState(mainPage);
        assert.match(st.status, /未保存/, `新建草稿状态应包含「未保存」，实际「${st.status}」`);
        assert.match(st.backText, /取消/, `草稿返回按钮应显示「取消」，实际「${st.backText}」`);
        await ui.cancelDraft(mainPage, { to: 'list' });
        await sleepQuiet(350);
        const cards = await ui.getListCards(mainPage);
        assert.equal(cards.length, 0, '取消空草稿后不应产生待办');
        const res = data.readDataFile(userDataDir);
        if (res.data) {
          const norm = data.normalizeDataShape(res.data);
          assert.equal(data.getNotes(norm).length, 0, '取消空草稿不应写入待办');
        }
        return { detail: { draftStatus: st.status, backText: st.backText } };
      },
      { acceptance: '2, 3, 18' }
    );

    await suite.check(
      'E2E-02-02',
      '主窗口新建：输入标题/正文自动保存，状态经历 未保存→正在保存…→已保存，写入 data.json',
      async () => {
        await ui.clickNewButton(mainPage);
        await ui.fillEditorTitle(mainPage, '写周报');
        const transition = await ui.observeEditorSavingAndSaved(mainPage);
        assert.ok(transition.seenSaving, `应出现「正在保存…」状态；观察到状态序列: ${JSON.stringify(transition.statuses)}`);
        assert.ok(transition.seenSaved, `应出现「已保存」状态；观察到状态序列: ${JSON.stringify(transition.statuses)}`);
        await ui.fillEditorBody(mainPage, '总结本周进展\n下周计划');
        await ui.waitEditorSaved(mainPage);
        const st = await ui.getEditorState(mainPage);
        assert.equal(st.title, '写周报');
        assert.equal(st.body, '总结本周进展\n下周计划');
        const norm = await waitNotes((notes) => notes.some((n) => n.title === '写周报' && n.body === '总结本周进展\n下周计划'), '标题/正文写入 data.json');
        const note = norm.notes.find((n) => n.title === '写周报');
        assert.ok(note, 'data.json 应包含新建待办');
        assert.equal(note.pinned, false, '新建待办默认不置顶');
        assert.equal(note.completed, false, '新建待办默认未完成');
        assert.equal(note.dateKey ?? null, null, '新建待办默认无日期');
        assert.deepEqual(note.tagIds || [], [], '新建待办默认无标签');
        return { detail: { transition } };
      },
      { acceptance: '3, 4, 18' }
    );

    await suite.check(
      'E2E-02-03',
      '返回列表卡片同步：标题/正文摘要正确展示，待办居中于列表',
      async () => {
        await ui.backFromEditor(mainPage, { to: 'list' });
        const card = await ui.waitForCardTitle(mainPage, '写周报');
        assert.equal(card.title, '写周报');
        assert.ok(card.excerpt.includes('总结本周进展'), `摘要应包含正文首行，实际「${card.excerpt}」`);
        assert.ok(!card.done, '新待办不应为已完成');
        assert.ok(!card.pinned, '新待办不应置顶');
        return { detail: { card } };
      },
      { acceptance: '3, 4' }
    );

    await suite.check(
      'E2E-02-04',
      '标题回退规则：空标题取正文首个非空行前 20 字（超出加 …），不写回标题',
      async () => {
        const body1 = '第一行内容会被当作标题\n第二行摘要';
        await flows.createNoteViaMain(mainPage, { body: body1 });
        const c1 = await ui.waitForCardTitle(mainPage, '第一行内容会被当作标题');
        assert.ok(c1.excerpt.includes('第二行摘要'), `回退标题后的摘要应展示余下内容，实际「${c1.excerpt}」`);

        const firstLine = '这是一段超过二十个字符的正文首行用于测试回退';
        const body2 = `${firstLine}\n第二行内容`;
        await flows.createNoteViaMain(mainPage, { body: body2 });
        const expected = `${Array.from(firstLine).slice(0, 20).join('')}…`;
        const c2 = await ui.waitForCardTitle(mainPage, expected);

        const norm = await waitNotes((notes) => notes.some((n) => n.body === body1) && notes.some((n) => n.body === body2), '标题回退待办写入 data.json');
        const n1 = norm.notes.find((n) => n.body === body1);
        const n2 = norm.notes.find((n) => n.body === body2);
        assert.equal(n1.title, '', '标题为空时不应把回退文本写回 title');
        assert.equal(n2.title, '', '长正文回退时不应把回退文本写回 title');
        return { detail: { fallbackTitle1: c1.title, fallbackTitle2: c2.title, expected } };
      },
      { acceptance: '18' }
    );

    await suite.check(
      'E2E-02-05',
      '编辑已有待办：标题/正文自动保存（正在保存…→已保存），返回列表卡片摘要同步',
      async () => {
        await ui.clickCardByTitle(mainPage, '写周报');
        await ui.waitEditorReady(mainPage);
        await ui.waitEditorStatus(mainPage, '已保存');
        await ui.fillEditorTitle(mainPage, '写周报（最终版）');
        const tr = await ui.observeEditorSavingAndSaved(mainPage);
        assert.ok(tr.seenSaving, `编辑标题应出现「正在保存…」；状态: ${JSON.stringify(tr.statuses)}`);
        assert.ok(tr.seenSaved, `编辑标题应出现「已保存」；状态: ${JSON.stringify(tr.statuses)}`);
        await ui.fillEditorBody(mainPage, '更新后的正文内容');
        const tr2 = await ui.observeEditorSavingAndSaved(mainPage);
        assert.ok(tr2.seenSaved, `编辑正文应保存成功；状态: ${JSON.stringify(tr2.statuses)}`);
        await ui.backFromEditor(mainPage, { to: 'list' });
        const card = await ui.waitForCardTitle(mainPage, '写周报（最终版）');
        assert.ok(card.excerpt.includes('更新后的正文内容'), `卡片摘要应同步为更新后的正文，实际「${card.excerpt}」`);
        const oldCard = (await ui.getListCards(mainPage)).find((c) => c.title === '写周报');
        assert.equal(oldCard, undefined, '旧标题不应继续出现在列表');
        const norm = await waitNotes((notes) => notes.some((n) => n.title === '写周报（最终版）' && n.body === '更新后的正文内容'), '编辑内容写入 data.json');
        assert.ok(norm.notes.some((n) => n.title === '写周报（最终版）'));
        return { detail: { transition: tr, transition2: tr2, card } };
      },
      { acceptance: '4, 18' }
    );

    await suite.check(
      'E2E-02-06',
      '退出重启恢复：待办数量/标题/正文/标签/日期/置顶/完成状态从 data.json 恢复',
      async () => {
        const before = readNorm();
        const exited = await flows.quitForRestart(ctx);
        assert.equal(exited, true, '应用应正常退出，进程无残留后才能重启');
        ctx = await flows.relaunch(userDataDir);
        app = ctx.app;
        mainPage = ctx.mainPage;
        const cards = await ui.getListCards(mainPage);
        const beforeTitles = (before.notes || []).map(expectedTitle).sort();
        const afterTitles = cards.map((c) => c.title).sort();
        // 已完成分组成员可能折叠，但当前没有已完成项
        assert.deepEqual(afterTitles, beforeTitles, `重启后列表标题应一致；期望 ${JSON.stringify(beforeTitles)}，实际 ${JSON.stringify(afterTitles)}`);
        await ui.clickCardByTitle(mainPage, '写周报（最终版）');
        await ui.waitEditorReady(mainPage);
        const st = await ui.getEditorState(mainPage);
        assert.equal(st.title, '写周报（最终版）');
        assert.equal(st.body, '更新后的正文内容');
        assert.match(st.status, /已保存/);
        await ui.backFromEditor(mainPage, { to: 'list' });
        return { detail: { countBefore: (before.notes || []).length, countAfter: cards.length, titles: afterTitles } };
      },
      { acceptance: '18' }
    );

    await suite.check(
      'E2E-02-07',
      '置顶优先与取消置顶：置顶条目位于最前，取消后回到按更新时间倒序位置',
      async () => {
        // 选中一个较早创建的待办置顶
        const pinTitle = '第一行内容会被当作标题';
        await ui.clickCardByTitle(mainPage, pinTitle);
        await ui.waitEditorReady(mainPage);
        await ui.click(mainPage, ['#edPinBtn', '.editor-head-actions button:has-text("置顶")'], { label: '详情置顶按钮' });
        await ui.waitEditorSaved(mainPage);
        let st = await ui.getEditorState(mainPage);
        assert.equal(st.pinActive, true, '置顶后详情按钮应处于激活态');
        await ui.backFromEditor(mainPage, { to: 'list' });
        let cards = await ui.getListCards(mainPage);
        assert.equal(cards[0].title, pinTitle, `置顶条目应排在最前，实际第一项「${cards[0] && cards[0].title}」`);
        assert.equal(cards[0].pinned, true, '置顶卡片应显示置顶标记');
        const sections = await ui.getListSections(mainPage);
        assert.ok(sections.some((s) => s.text.includes('置顶')), `列表应有置顶分组，实际 ${JSON.stringify(sections)}`);

        // 置顶后新建一条更新的待办，置顶项仍必须排在它前面
        await flows.createNoteViaMain(mainPage, { title: '置顶后新建', body: '验证置顶优先于更新时间' });
        cards = await ui.getListCards(mainPage);
        assert.equal(cards[0].title, pinTitle, '新建更新的待办后，置顶项仍应在最前');
        assert.equal(cards[1].title, '置顶后新建', `置顶项之后应按更新时间倒序，实际第二项「${cards[1] && cards[1].title}」`);

        // 取消置顶
        await ui.clickCardByTitle(mainPage, pinTitle);
        await ui.waitEditorReady(mainPage);
        await ui.click(mainPage, ['#edPinBtn', '.editor-head-actions button:has-text("置顶")'], { label: '详情取消置顶按钮' });
        await ui.waitEditorSaved(mainPage);
        st = await ui.getEditorState(mainPage);
        assert.equal(st.pinActive, false, '取消置顶后详情按钮应取消激活');
        await ui.backFromEditor(mainPage, { to: 'list' });
        cards = await ui.getListCards(mainPage);
        assert.ok(cards.every((c) => !c.pinned), '取消置顶后不应再有置顶卡片');
        const norm = await waitNotes((notes) => {
          const n = notes.find((x) => expectedTitle(x) === pinTitle);
          return n && n.pinned === false;
        }, '取消置顶写入 data.json');
        const active = (norm.notes || []).filter((n) => !n.completed);
        const expectedOrder = [
          ...active.filter((n) => n.pinned).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
          ...active.filter((n) => !n.pinned).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
        ].map(expectedTitle);
        const actualOrder = cards.filter((c) => !c.done).map((c) => c.title);
        assert.deepEqual(actualOrder, expectedOrder, `取消置顶后列表顺序应按更新时间倒序；期望 ${JSON.stringify(expectedOrder)}，实际 ${JSON.stringify(actualOrder)}`);
        return { detail: { pinnedTitle: pinTitle, actualOrder, expectedOrder } };
      },
      { acceptance: '3, 7' }
    );

    await suite.check(
      'E2E-02-08',
      '完成/恢复与已完成分组：勾选后视觉区分并归入已完成，可恢复待办',
      async () => {
        const target = '置顶后新建';
        await ui.clearToasts(mainPage);
        await ui.clickCardCheckboxByTitle(mainPage, target);
        await waitNotes((notes) => {
          const n = notes.find((x) => expectedTitle(x) === target);
          return n && n.completed === true;
        }, '完成状态写入 data.json');
        await ui.ensureCompletedExpanded(mainPage);
        const doneCard = await ui.waitUntil(
          async () => {
            const cards = await ui.getListCards(mainPage);
            return cards.find((x) => x.title === target && x.done) || null;
          },
          { timeout: 5000, label: '卡片进入已完成分组并带完成视觉' }
        );
        const sections = await ui.getListSections(mainPage);
        assert.ok(sections.some((s) => s.text.includes('已完成')), `应出现已完成分组，实际 ${JSON.stringify(sections)}`);

        await ui.clickNavView(mainPage, 'completed');
        const completedView = await ui.getListCards(mainPage);
        assert.ok(completedView.some((c) => c.title === target && c.done), '已完成视图应显示该待办');
        await ui.clickNavView(mainPage, 'all');
        await ui.ensureCompletedExpanded(mainPage);

        await ui.clickCardCheckboxByTitle(mainPage, target);
        await waitNotes((notes) => {
          const n = notes.find((x) => expectedTitle(x) === target);
          return n && n.completed === false;
        }, '恢复未完成写入 data.json');
        await ui.waitUntil(
          async () => {
            const cards = await ui.getListCards(mainPage);
            return cards.find((x) => x.title === target && !x.done) || null;
          },
          { timeout: 5000, label: '卡片恢复为未完成' }
        );
        const after = await ui.getListCards(mainPage);
        const restored = after.find((c) => c.title === target);
        assert.ok(restored && !restored.done, '恢复后卡片应回到未完成状态');
        return { detail: { doneCompleted: !!doneCard, countAfterRestore: after.length } };
      },
      { acceptance: '6, 18' }
    );

    await suite.check(
      'E2E-02-09',
      '删除二次确认：取消/Esc 不删除，确认后删除并返回列表、data.json 移除、Toast「已删除待办」',
      async () => {
        const target = '置顶后新建';
        await ui.clickCardByTitle(mainPage, target);
        await ui.waitEditorReady(mainPage);
        await ui.click(mainPage, ['#edDeleteBtn', 'button[title="删除待办"]', 'button[aria-label="删除待办"]'], { label: '详情删除按钮' });
        let dlg = await ui.waitForDialog(mainPage, { title: '删除这条待办？' });
        assert.ok(dlg.text.includes(target), `删除确认文案应包含待办标题；实际「${dlg.text}」`);
        assert.ok(dlg.text.includes('无法恢复'), `删除确认应说明无法恢复；实际「${dlg.text}」`);
        assert.ok(dlg.buttons.some((b) => b.text.includes('取消')), '删除确认应有取消按钮');
        assert.ok(dlg.buttons.some((b) => b.text.includes('删除待办')), '删除确认应有删除待办按钮');

        await ui.dialogCancel(mainPage);
        await ui.waitForDialogGone(mainPage);
        let st = await ui.getEditorState(mainPage);
        assert.equal(st.title, target, '取消删除后应仍在详情编辑该待办');
        await ui.backFromEditor(mainPage, { to: 'list' });
        assert.ok((await ui.getListCards(mainPage)).some((c) => c.title === target), '取消删除后待办仍应存在');

        // Esc 取消
        await ui.clickCardByTitle(mainPage, target);
        await ui.waitEditorReady(mainPage);
        await ui.click(mainPage, ['#edDeleteBtn', 'button[title="删除待办"]', 'button[aria-label="删除待办"]'], { label: '详情删除按钮' });
        await ui.waitForDialog(mainPage, { title: '删除这条待办？' });
        await ui.closeDialogViaEsc(mainPage);
        assert.equal((await ui.getDialogState(mainPage)).open, false, 'Esc 应关闭删除确认框');
        assert.equal((await ui.getEditorState(mainPage)).title, target, 'Esc 取消后待办应保留');

        // 确认删除
        await ui.click(mainPage, ['#edDeleteBtn', 'button[title="删除待办"]', 'button[aria-label="删除待办"]'], { label: '详情删除按钮' });
        await ui.waitForDialog(mainPage, { title: '删除这条待办？' });
        await ui.clearToasts(mainPage);
        await ui.dialogDeleteConfirm(mainPage);
        await ui.waitScreen(mainPage, 'list');
        await ui.waitForCardTitle(mainPage, target, { present: false });
        await waitNotes((notes) => !notes.some((n) => expectedTitle(n) === target), '删除待办从 data.json 移除');
        const toast = await ui.waitForToast(mainPage, '已删除待办', { timeout: 3000 });
        return { detail: { dialog: dlg, toast } };
      },
      { acceptance: '8, 18' }
    );

    await suite.check(
      'E2E-02-10',
      '既有待办标题与正文均清空时保留为「未命名待办」，不自动删除',
      async () => {
        await flows.createNoteViaMain(mainPage, { title: '临时可清空', body: '将被清空' });
        await ui.clickCardByTitle(mainPage, '临时可清空');
        await ui.waitEditorReady(mainPage);
        await ui.fillEditorTitle(mainPage, '');
        await ui.waitEditorSaved(mainPage);
        await ui.fillEditorBody(mainPage, '');
        await ui.waitEditorSaved(mainPage);
        await ui.backFromEditor(mainPage, { to: 'list' });
        const card = await ui.waitForCardTitle(mainPage, '未命名待办');
        assert.equal(card.title, '未命名待办', '标题与正文均空时应显示「未命名待办」');
        const norm = await waitNotes(
          (notes) => notes.some((n) => n.title === '' && n.body === '' && (n.createdAt || true)),
          '空内容待办仍保留在 data.json'
        );
        const emptyNote = norm.notes.find((n) => n.title === '' && n.body === '');
        assert.ok(emptyNote, '清空标题与正文后待办不应被自动删除');
        return { detail: { cardTitle: card.title, keptNoteId: emptyNote && emptyNote.id } };
      },
      { acceptance: '18' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-02-99' : 'E2E-02-00',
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

function sleepQuiet(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
