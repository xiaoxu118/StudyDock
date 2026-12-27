'use strict';

const assert = require('node:assert/strict');
const { Suite } = require('./lib/harness.cjs');
const { createUserDataDir, safeRm } = require('./lib/paths.cjs');
const { launchApp } = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('04-calendar', {
  title: '轻量日历：设置日期、未完成圆点、按日查看/新建预填、无日期列表/新建、完成圆点消失',
  acceptance: '10, 18',
  description: '月历标记、当天面板、日期浮层、无日期分页与完成联动',
});

const TODAY = data.todayKey();
const { year: CUR_YEAR, month: CUR_MONTH } = data.monthKey(TODAY);
const DATE_A = data.monthDayKey(CUR_YEAR, CUR_MONTH, 10);
const DATE_B = data.monthDayKey(CUR_YEAR, CUR_MONTH, 11);
const DATE_C = data.monthDayKey(CUR_YEAR, CUR_MONTH, 12);
const DATE_EMPTY = data.monthDayKey(CUR_YEAR, CUR_MONTH, 13);

(async () => {
  const userDataDir = createUserDataDir('04-calendar');
  let ctx = null;
  let mainPage = null;

  const readNorm = () => data.normalizeDataShape(data.readDataFile(userDataDir).data);
  const waitData = async (predicate, label) => {
    const res = await data.waitForDataFile(userDataDir, (norm) => !!norm && predicate(norm), { label, timeout: 7000 });
    return res.normalized;
  };
  const noteByTitle = (norm, title) => (norm && norm.notes ? norm.notes.find((n) => String(n.title || '').trim() === title) : null);

  async function backFromEditorToCalendar() {
    await ui.backFromEditor(mainPage, { to: 'calendar' });
    await ui.waitUntil(
      async () => !!(await mainPage.locator('#calendarPane .cal-grid, #calendarPane .cal-undated, .view-calendar .cal-grid, .view-calendar .cal-undated').first().isVisible().catch(() => false)),
      { timeout: 4000, label: '返回日历视图' }
    );
  }

  try {
    ctx = await launchApp({ userDataDir });
    mainPage = ctx.mainPage;
    await ui.waitMainReady(mainPage);

    await suite.check(
      'E2E-04-01',
      '为待办设置日期（日期浮层选具体日期）：卡片显示日期徽标，data.json 记录 dateKey',
      async () => {
        await flows.createNoteViaMain(mainPage, { title: '月历标记', body: '验证月历圆点' });
        await ui.clickCardByTitle(mainPage, '月历标记');
        await ui.waitEditorReady(mainPage);
        await ui.setDateOnEditingNote(mainPage, DATE_A);
        await ui.waitEditorSaved(mainPage);
        const st = await ui.getEditorState(mainPage);
        assert.ok(st.dateText.includes(data.mdLabel(DATE_A)), `日期 chip 应显示 ${data.mdLabel(DATE_A)}，实际「${st.dateText}」`);
        const { normalized: norm } = await data.waitForDataFile(
          userDataDir,
          (n) => {
            const note = noteByTitle(n, '月历标记');
            return note && note.dateKey === DATE_A;
          },
          { label: 'dateKey 写入 data.json', timeout: 7000 }
        );
        await ui.backFromEditor(mainPage, { to: 'list' });
        const card = await ui.waitForCardTitle(mainPage, '月历标记');
        assert.ok(card.date && card.date.length > 0, `列表卡片应显示日期徽标，实际「${card.date}」`);
        assert.ok(card.date.includes(String(Number(DATE_A.slice(8, 10)))), `日期徽标应包含日期数字，实际「${card.date}」`);
        return { detail: { dateChip: st.dateText, cardDate: card.date, dateKey: noteByTitle(norm, '月历标记').dateKey } };
      },
      { acceptance: '10, 18' }
    );

    await suite.check(
      'E2E-04-02',
      '创建无日期待办与另一条带日期待办（供月历圆点/完成联动测试）',
      async () => {
        await flows.createNoteViaMain(mainPage, { title: '无日期任务', body: '还没有安排日期' });
        await flows.createNoteViaMain(mainPage, { title: '完成后圆点消失', body: '勾选后日期圆点应消失' });
        await ui.clickCardByTitle(mainPage, '完成后圆点消失');
        await ui.waitEditorReady(mainPage);
        await ui.setDateOnEditingNote(mainPage, DATE_C);
        await ui.waitEditorSaved(mainPage);
        await ui.backFromEditor(mainPage, { to: 'list' });
        const norm = await waitData((n) => {
          const u = noteByTitle(n, '无日期任务');
          const c = noteByTitle(n, '完成后圆点消失');
          return u && (u.dateKey === null || u.dateKey === undefined || u.dateKey === '') && c && c.dateKey === DATE_C;
        }, '无日期与 DATE_C 写入 data.json');
        return {
          detail: {
            undatedDateKey: noteByTitle(norm, '无日期任务').dateKey,
            datedDateKey: noteByTitle(norm, '完成后圆点消失').dateKey,
          },
        };
      },
      { acceptance: '10, 18' }
    );

    await suite.check(
      'E2E-04-03',
      '月历未完成圆点：有未完成待办的日期显示圆点，点击日期查看当天待办；空日期显示空态',
      async () => {
        await ui.openCalendar(mainPage);
        const state = await ui.getCalendarState(mainPage);
        assert.ok(state.month.includes(`${CUR_YEAR}年${CUR_MONTH}月`), `默认应显示当前月 ${CUR_YEAR}年${CUR_MONTH}月，实际「${state.month}」`);
        assert.ok(state.cells.length >= 28, `月历应展示当月日期，实际 ${state.cells.length} 格`);
        const cellA = state.cells.find((c) => c.key === DATE_A);
        assert.ok(cellA && cellA.marked, `日期 ${DATE_A} 有未完成待办应显示圆点；cells=${JSON.stringify(state.cells.filter((c) => c.marked))}`);
        assert.ok(!(state.cells.find((c) => c.key === DATE_EMPTY) || {}).marked, `空日期 ${DATE_EMPTY} 不应有圆点`);

        await ui.clickCalendarDay(mainPage, DATE_A);
        const dayState = await ui.getCalendarState(mainPage);
        assert.equal(dayState.selectedKey, DATE_A, `点击日期后应选中 ${DATE_A}，实际 ${dayState.selectedKey}`);
        assert.ok(dayState.dayTitle.includes(data.mdLabel(DATE_A)), `当天面板标题应显示 ${data.mdLabel(DATE_A)}，实际「${dayState.dayTitle}」`);
        assert.ok(dayState.dayCards.some((c) => c.title === '月历标记'), '当天列表应显示该日待办「月历标记」');

        await ui.clickCalendarDay(mainPage, DATE_EMPTY);
        const emptyDay = await ui.getCalendarState(mainPage);
        assert.equal(emptyDay.selectedKey, DATE_EMPTY);
        assert.ok(emptyDay.dayTitle.includes(data.mdLabel(DATE_EMPTY)), '空日期标题应更新');
        assert.equal(emptyDay.dayCards.length, 0, '空日期不应显示卡片');
        assert.ok(emptyDay.bodyText.includes('这一天还没有待办'), '空日期应显示「这一天还没有待办」');
        return { detail: { month: state.month, marked: state.cells.filter((c) => c.marked).map((c) => c.key), dayTitleA: dayState.dayTitle } };
      },
      { acceptance: '10' }
    );

    await suite.check(
      'E2E-04-04',
      '日历按日新建：预填所选日期，保存后返回同一天且列表/圆点即时更新',
      async () => {
        await ui.clickCalendarDay(mainPage, DATE_B);
        await ui.calendarNewFromDayPanel(mainPage);
        const draft = await ui.getEditorState(mainPage);
        assert.match(draft.status, /未保存/, `日历新建应为草稿状态，实际「${draft.status}」`);
        assert.ok(draft.dateText.includes(data.mdLabel(DATE_B)) || draft.dateText.includes('今天'), `按日新建应预填日期 ${data.mdLabel(DATE_B)}，实际「${draft.dateText}」`);
        await ui.fillEditorTitle(mainPage, '按日新建内容');
        await ui.waitEditorSaved(mainPage);
        await backFromEditorToCalendar();
        await ui.waitUntil(
          async () => {
            const s = await ui.getCalendarState(mainPage);
            return s.dayCards.some((c) => c.title === '按日新建内容') ? s : null;
          },
          { timeout: 5000, label: '返回日历后当天列表出现新建待办' }
        );
        const state = await ui.getCalendarState(mainPage);
        assert.equal(state.selectedKey, DATE_B, `保存返回后应仍选中 ${DATE_B}，实际 ${state.selectedKey}`);
        assert.ok(state.markedKeys.includes(DATE_B), `新增未完成待办后 ${DATE_B} 应显示圆点`);
        const norm = await waitData((n) => {
          const note = noteByTitle(n, '按日新建内容');
          return note && note.dateKey === DATE_B;
        }, '按日新建内容 dateKey 写入 data.json');
        const note = noteByTitle(norm, '按日新建内容');
        assert.equal(note.dateKey, DATE_B);
        return { detail: { draftDateChip: draft.dateText, selected: state.selectedKey, marked: state.markedKeys } };
      },
      { acceptance: '10, 18' }
    );

    await suite.check(
      'E2E-04-05',
      '今天新建预填：日历选中今天后新建，日期预填「今天」；空草稿取消不产生空待办',
      async () => {
        await ui.clickCalendarDay(mainPage, TODAY);
        const beforeCount = data.getNotes(readNorm()).length;
        await ui.calendarNewFromDayPanel(mainPage);
        const draft = await ui.getEditorState(mainPage);
        assert.match(draft.status, /未保存/);
        assert.ok(
          draft.dateText.includes('今天') && (draft.dateText.includes(data.mdLabel(TODAY)) || /\d+月\d+日/.test(draft.dateText)),
          `今天新建应预填今天日期，实际「${draft.dateText}」`
        );
        await ui.cancelDraft(mainPage, { to: 'calendar' });
        await ui.waitUntil(async () => {
          const t = await ui.bodyText(mainPage);
          return t.includes('月历') && t.includes('今天');
        }, { timeout: 3000, label: '取消草稿后回到日历' });
        const afterNorm = readNorm();
        assert.equal(data.getNotes(afterNorm).length, beforeCount, '取消空草稿不应新增待办');
        const state = await ui.getCalendarState(mainPage);
        assert.ok(state.selectedKey === TODAY || state.dayTitle.includes('今天'), '取消后应回到今天/日历视图');
        return { detail: { draftDateChip: draft.dateText, count: beforeCount } };
      },
      { acceptance: '10' }
    );

    await suite.check(
      'E2E-04-06',
      '无日期分页：列出无日期待办，新建时日期为空，保存后进入无日期列表',
      async () => {
        await ui.switchCalendarMode(mainPage, 'undated');
        let state = await ui.getCalendarState(mainPage);
        assert.ok(state.tab.includes('无日期'), `应切换到无日期标签页，实际「${state.tab}」`);
        assert.ok(state.undatedCards.some((c) => c.title === '无日期任务'), '无日期列表应包含「无日期任务」');
        assert.ok(!state.undatedCards.some((c) => c.title === '月历标记'), '已设日期的待办不应出现在无日期列表');

        await ui.calendarNewUndated(mainPage);
        const draft = await ui.getEditorState(mainPage);
        assert.match(draft.status, /未保存/);
        assert.ok(draft.dateText.includes('添加日期') || !/月\d+日/.test(draft.dateText), `无日期新建不应预填日期，实际「${draft.dateText}」`);
        await ui.fillEditorTitle(mainPage, '无日期新建');
        await ui.waitEditorSaved(mainPage);
        await backFromEditorToCalendar();
        await ui.waitUntil(
          async () => {
            const s = await ui.getCalendarState(mainPage);
            return s.undatedCards.some((c) => c.title === '无日期新建') ? s : null;
          },
          { timeout: 5000, label: '无日期列表出现新建待办' }
        );
        state = await ui.getCalendarState(mainPage);
        assert.ok(state.undatedCards.some((c) => c.title === '无日期任务'), '原有「无日期任务」应仍在');
        assert.ok(state.tab.includes('无日期'), '保存返回后应仍在无日期模式');
        const norm = await waitData((n) => {
          const note = noteByTitle(n, '无日期新建');
          return note && (note.dateKey === null || note.dateKey === undefined || note.dateKey === '');
        }, '无日期新建保持无日期');
        assert.ok(!noteByTitle(norm, '无日期新建').dateKey, '无日期新建的 dateKey 应为空');
        return { detail: { tab: state.tab, undated: state.undatedCards.map((c) => c.title), draftDateChip: draft.dateText } };
      },
      { acceptance: '10, 18' }
    );

    await suite.check(
      'E2E-04-07',
      '完成联动圆点：勾选当天待办后圆点消失并归入已完成，恢复未完成后圆点重新出现',
      async () => {
        await ui.switchCalendarMode(mainPage, 'month');
        await ui.clickCalendarDay(mainPage, DATE_C);
        let state = await ui.getCalendarState(mainPage);
        assert.ok(state.markedKeys.includes(DATE_C), `完成前 ${DATE_C} 应有圆点`);
        assert.ok(state.dayCards.some((c) => c.title === '完成后圆点消失' && !c.done), '当天列表应包含未完成的该待办');

        await ui.completeCalendarCardByTitle(mainPage, '完成后圆点消失');
        await ui.waitUntil(
          async () => {
            const s = await ui.getCalendarState(mainPage);
            return !s.markedKeys.includes(DATE_C) ? s : null;
          },
          { timeout: 5000, label: '完成后日期圆点消失' }
        );
        state = await ui.getCalendarState(mainPage);
        const doneCard = state.dayCards.find((c) => c.title === '完成后圆点消失');
        assert.ok(doneCard && doneCard.done, `完成后当天列表卡片应为已完成视觉，实际 ${JSON.stringify(state.dayCards)}`);
        const normDone = await waitData((n) => {
          const note = noteByTitle(n, '完成后圆点消失');
          return note && note.completed === true;
        }, '日历勾选完成写入 data.json');

        await ui.completeCalendarCardByTitle(mainPage, '完成后圆点消失');
        await ui.waitUntil(
          async () => {
            const s = await ui.getCalendarState(mainPage);
            return s.markedKeys.includes(DATE_C) ? s : null;
          },
          { timeout: 5000, label: '恢复未完成后日期圆点重新出现' }
        );
        state = await ui.getCalendarState(mainPage);
        assert.ok(state.dayCards.some((c) => c.title === '完成后圆点消失' && !c.done), '恢复后当天卡片应为未完成状态');
        await waitData((n) => {
          const note = noteByTitle(n, '完成后圆点消失');
          return note && note.completed === false;
        }, '恢复未完成写入 data.json');
        return { detail: { markedAfterComplete: [], markedAfterRestore: state.markedKeys } };
      },
      { acceptance: '10, 18' }
    );

    await suite.check(
      'E2E-04-08',
      '清除日期：详情日期设为「无日期」后从月历消失并归入无日期列表，返回来源日历',
      async () => {
        await ui.switchCalendarMode(mainPage, 'month');
        await ui.clickCalendarDay(mainPage, DATE_A);
        const stateBefore = await ui.getCalendarState(mainPage);
        assert.ok(stateBefore.markedKeys.includes(DATE_A), `${DATE_A} 清除前应有圆点`);
        await ui.clickCardByTitle(mainPage, '月历标记', { scope: '.cal-day-list' });
        await ui.waitEditorReady(mainPage);
        await ui.setDateOnEditingNote(mainPage, 'none');
        await ui.waitEditorSaved(mainPage);
        const st = await ui.getEditorState(mainPage);
        assert.ok(st.dateText.includes('添加日期'), `清除日期后 chip 应显示「添加日期」，实际「${st.dateText}」`);
        await backFromEditorToCalendar();
        await ui.waitUntil(
          async () => {
            const s = await ui.getCalendarState(mainPage);
            return !s.markedKeys.includes(DATE_A) ? s : null;
          },
          { timeout: 5000, label: `清除日期后 ${DATE_A} 圆点消失` }
        );
        const norm = await waitData((n) => {
          const note = noteByTitle(n, '月历标记');
          return note && (note.dateKey === null || note.dateKey === undefined || note.dateKey === '');
        }, '清除日期写入 data.json');
        await ui.switchCalendarMode(mainPage, 'undated');
        const undated = await ui.getCalendarState(mainPage);
        assert.ok(undated.undatedCards.some((c) => c.title === '月历标记'), '清除日期后待办应出现在无日期列表');
        return { detail: { dateChip: st.dateText, undated: undated.undatedCards.map((c) => c.title) } };
      },
      { acceptance: '10, 18' }
    );

    await suite.check(
      'E2E-04-09',
      '月历月份切换与「今天」返回：切换月份后回到当月并选中今天',
      async () => {
        await ui.switchCalendarMode(mainPage, 'month');
        const before = await ui.getCalendarState(mainPage);
        await ui.click(mainPage, ['[data-cal-nav="1"]', '.cal-monthbar button[aria-label="下个月"]'], { label: '下个月按钮' });
        await ui.waitUntil(
          async () => {
            const s = await ui.getCalendarState(mainPage);
            return s.month && s.month !== before.month;
          },
          { timeout: 4000, label: '切换到下个月' }
        );
        await ui.click(mainPage, ['#calTodayBtn', '.cal-head button:has-text("今天")'], { label: '日历今天按钮' });
        await ui.waitUntil(
          async () => {
            const s = await ui.getCalendarState(mainPage);
            return s.month.includes(`${CUR_YEAR}年${CUR_MONTH}月`) && s.selectedKey === TODAY;
          },
          { timeout: 4000, label: '点击今天回到当月并选中今天' }
        );
        const after = await ui.getCalendarState(mainPage);
        assert.equal(after.selectedKey, TODAY, '点击今天后应选中今天');
        return { detail: { monthBefore: before.month, monthAfter: after.month, selected: after.selectedKey } };
      },
      { acceptance: '10' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-04-99' : 'E2E-04-00',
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
