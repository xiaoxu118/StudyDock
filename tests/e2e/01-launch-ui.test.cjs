'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { Suite } = require('./lib/harness.cjs');
const { createUserDataDir, safeRm } = require('./lib/paths.cjs');
const {
  launchApp,
  listPageInfos,
  pageWindowInfo,
  mainWindowInfos,
  getRuntimeInfo,
  setWindowBounds,
} = require('./lib/electron.cjs');
const ui = require('./lib/ui.cjs');
const data = require('./lib/data.cjs');
const flows = require('./lib/flows.cjs');

const suite = new Suite('01-launch-ui', {
  title: '首次启动空状态、信息减法、无 emoji、默认字体与窗口几何',
  acceptance: '1a, 2, 11, 12, 18, 19',
  description: '隔离 STUDYDOCK_USER_DATA 首次启动；主窗口默认尺寸/最小最大/可缩放；界面审计',
});

async function setMainSize(app, mainPage, width, height, waitMs = 650) {
  const info = await pageWindowInfo(app, mainPage);
  const b = (info && info.bounds) || { x: 80, y: 60 };
  await setWindowBounds(app, mainPage, { x: b.x, y: b.y, width, height }, { waitMs });
  return pageWindowInfo(app, mainPage);
}

function assertNear(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}：期望 ${expected}±${tolerance}，实际 ${actual}`);
}

(async () => {
  const userDataDir = createUserDataDir('01-launch-ui');
  let ctx = null;
  try {
    ctx = await launchApp({ userDataDir });
    const { app, mainPage } = ctx;
    await ui.waitMainReady(mainPage);
    mainPage.on('pageerror', (err) => {
      console.log(`[pageerror] ${err && err.message}`);
    });

    await suite.check(
      'E2E-01-00',
      '应用启动并显示主窗口（单实例主窗口，加载主界面）',
      async () => {
        const infos = await listPageInfos(app);
        const mainInfos = infos.filter((i) => i.kind === 'main');
        assert.equal(mainInfos.length, 1, `应只有一个主窗口，实际 ${mainInfos.length}`);
        assert.ok(mainInfos[0].visible, '主窗口应可见');
        assert.ok(/index\.html/i.test(mainInfos[0].url) || mainInfos[0].url.startsWith('file:'), `主窗口 URL 异常: ${mainInfos[0].url}`);
        const wins = await mainWindowInfos(app);
        assert.equal(wins.length, 1, `BrowserWindow 数量应为 1，实际 ${wins.length}`);
        return {
          detail: {
            url: mainInfos[0].url,
            bounds: mainInfos[0].win && mainInfos[0].win.bounds,
          },
        };
      },
      { acceptance: '1a, 15, 18' }
    );

    await suite.check(
      'E2E-01-01',
      '首次启动直接为空状态：无登录/向导，有新建入口，无示例数据',
      async () => {
        const cards = await ui.getListCards(mainPage);
        assert.equal(cards.length, 0, `首次启动不应有示例待办，实际 ${cards.length} 条`);
        const text = await ui.bodyText(mainPage);
        assert.ok(text.includes('还没有待办'), '空状态应显示「还没有待办」');
        assert.ok(text.includes('新建待办'), '空状态应有「新建待办」入口');
        assert.ok(!/登录|注册|向导|欢迎使用/.test(text), '不应出现登录/注册/向导等文案');
        const hasNew = await ui.isVisible(mainPage, ['#btnNew', 'button[title="新建待办"]', '[data-empty-action="new"]', 'button:has-text("新建待办")']);
        assert.ok(hasNew, '应存在新建入口按钮');
        const counts = await mainPage.evaluate(() => {
          const get = (v) => {
            const el = document.querySelector(`[data-count="${v}"], [data-view="${v}"] .seg-count`);
            return el ? (el.innerText || '').trim() : null;
          };
          return { all: get('all'), pinned: get('pinned'), completed: get('completed') };
        });
        if (counts.all !== null) assert.equal(counts.all, '0', `全部计数应为 0，实际 ${counts.all}`);
        if (counts.completed !== null) assert.equal(counts.completed, '0', `已完成计数应为 0，实际 ${counts.completed}`);

        // 数据文件：首次启动可不存在；若存在必须为空数据，不能预置示例
        const res = data.readDataFile(userDataDir);
        if (res.data) {
          const norm = data.normalizeDataShape(res.data);
          assert.ok(norm && Array.isArray(norm.notes), 'data.json 存在时应包含 notes 数组');
          assert.equal(norm.notes.length, 0, `首次启动 data.json notes 应为空，实际 ${norm.notes.length}`);
          assert.equal(data.getTags(norm).length, 0, '首次启动 data.json tags 应为空');
        }
        return { detail: { counts, dataFileExists: !!res.data } };
      },
      { acceptance: '2, 18' }
    );

    await suite.check(
      'E2E-01-02',
      '信息减法：无 kbd/快捷键提示/底栏存储提示/演示条/冗余说明，无登录向导文案',
      async () => {
        const audit = await ui.auditInfoSubtraction(mainPage, { kind: 'main' });
        assert.equal(audit.kbdCount, 0, `界面不应出现 kbd 元素，实际 ${audit.kbdCount}`);
        assert.equal(audit.visibleKbdCount, 0, `界面不应出现可见 kbd，实际 ${audit.visibleKbdCount}`);
        assert.deepEqual(audit.emojis, [], `界面不应出现 emoji：${audit.emojis.join(' ')}`);
        assert.deepEqual(audit.forbidden, [], `发现禁止文案: ${JSON.stringify(audit.forbidden)}`);
        assert.equal(audit.demoEls.demoBar, false, '正式产品不应包含演示控制条');
        assert.equal(audit.demoEls.fakeTaskbar, false, '正式产品不应包含模拟任务栏/自绘托盘');
        assert.equal(audit.demoEls.quitOverlay, false, '不应出现退出态覆盖层');
        assert.equal(audit.footElsCount, 0, '不应出现底部信息栏/存储提示栏');
        assert.equal(audit.externalImgs.length, 0, '不应引用外部图片');
        return { detail: { textSample: audit.textSample, svgCount: audit.svgCount, imgCount: audit.imgCount } };
      },
      { acceptance: '2, 19' }
    );

    await suite.check(
      'E2E-01-03',
      '视觉图标：内联可爱 SVG 图标存在，无 emoji 图标/无外链图片',
      async () => {
        const audit = await ui.auditInfoSubtraction(mainPage, { kind: 'main' });
        assert.ok(audit.svgCount >= 5, `应包含多个内联 SVG 图标，实际 ${audit.svgCount}`);
        assert.ok(audit.visibleSvgCount >= 5, `应包含多个可见 SVG 图标，实际 ${audit.visibleSvgCount}`);
        assert.deepEqual(audit.emojis, [], `发现 emoji 图标/字符：${audit.emojis.join(' ')}`);
        assert.equal(audit.externalImgs.length, 0, '图标不应引用外链图片');
        assert.ok(audit.imgCount === 0 || audit.externalImgs.length === 0, '不应使用外链 img 图标');
        return { detail: { svgCount: audit.svgCount, visibleSvgCount: audit.visibleSvgCount, imgCount: audit.imgCount } };
      },
      { acceptance: '11, 19' }
    );

    await suite.check(
      'E2E-01-04',
      '默认为可爱字体：html[data-font=cute]，标题使用 ZCOOL KuaiLe，正文使用 ChillRound',
      async () => {
        const fonts = await ui.auditFonts(mainPage);
        assert.equal(fonts.htmlFont, 'cute', `默认 data-font 应为 cute，实际 ${fonts.htmlFont}`);
        assert.ok(fonts.computed.appName && /ZCOOL|KuaiLe/i.test(fonts.computed.appName.fontFamily), `品牌名应使用站酷快乐体，实际 ${fonts.computed.appName && fonts.computed.appName.fontFamily}`);
        assert.ok(fonts.computed.body && /ChillRound/i.test(fonts.computed.body.fontFamily), `正文应使用寒蝉圆体，实际 ${fonts.computed.body && fonts.computed.body.fontFamily}`);
        const loadedFaceFamilies = fonts.faces.filter((f) => f.status === 'loaded').map((f) => f.family);
        const hasZcoolLoaded = loadedFaceFamilies.some((f) => /ZCOOL|KuaiLe/i.test(f));
        const hasChillLoaded = loadedFaceFamilies.some((f) => /ChillRound/i.test(f));
        assert.ok(hasZcoolLoaded || fonts.fontsCheck.zcool === true, `ZCOOL KuaiLe 字体应已加载；loaded faces=${JSON.stringify(loadedFaceFamilies)}`);
        assert.ok(hasChillLoaded || fonts.fontsCheck.chill === true, `ChillRound 字体应已加载；loaded faces=${JSON.stringify(loadedFaceFamilies)}`);
        return {
          detail: {
            htmlFont: fonts.htmlFont,
            appNameFont: fonts.computed.appName && fonts.computed.appName.fontFamily,
            bodyFont: fonts.computed.body && fonts.computed.body.fontFamily,
            fontsCheck: fonts.fontsCheck,
            loadedFaceFamilies,
          },
        };
      },
      { acceptance: '11, 12, 19' }
    );

    await suite.check(
      'E2E-01-05',
      '主窗口默认 448×620，可缩放，最小 360×420、最大 920×760 配置与实际边界生效',
      async () => {
        // 等待首屏校准定时器（80/220/380ms）结束，避免在启动瞬间调整尺寸与初始校准竞态
        await data.sleep(900);
        const info = await pageWindowInfo(app, mainPage);
        assert.ok(info && info.bounds, '无法读取主窗口 bounds');
        const b = info.bounds;
        assert.ok(Math.abs(b.width - 448) <= 2, `默认宽度应为 448，实际 ${b.width}`);
        assert.ok(Math.abs(b.height - 620) <= 2, `默认高度应为 620，实际 ${b.height}`);
        assert.ok(Array.isArray(info.contentSize), `无法读取实际 contentSize: ${JSON.stringify(info.contentSize)}`);
        assertNear(info.contentSize[0], 448, 2, '默认实际内容宽度');
        assertNear(info.contentSize[1], 620, 2, '默认实际内容高度');
        assert.equal(info.resizable, true, '主窗口应可缩放（isResizable=true）');
        assert.deepEqual(info.minSize, [360, 420], `最小尺寸配置应为 [360,420]，实际 ${JSON.stringify(info.minSize)}`);
        assert.deepEqual(info.maxSize, [920, 760], `最大尺寸配置应为 [920,760]，实际 ${JSON.stringify(info.maxSize)}`);

        // 在允许范围内实际调整尺寸，并用实际 contentSize/视口校验（不只看被逻辑回显的 getBounds）
        const minInfo = await setMainSize(app, mainPage, 360, 420);
        assert.ok(Array.isArray(minInfo.contentSize), '最小尺寸下无法读取实际 contentSize');
        assert.ok(minInfo.contentSize[0] >= 360 && minInfo.contentSize[0] <= 364, `最小实际内容宽度应在 360~364（Windows 边框取整），实际 ${minInfo.contentSize[0]}`);
        assert.ok(minInfo.contentSize[1] >= 420 && minInfo.contentSize[1] <= 424, `最小实际内容高度应在 420~424（Windows 边框取整），实际 ${minInfo.contentSize[1]}`);
        await ui.waitScreen(mainPage, 'list');
        const minLayout = await mainPage.evaluate(() => {
          const de = document.documentElement;
          const titlebar = document.querySelector('.titlebar, #titlebar');
          const newBtn = document.querySelector('#btnNew, [data-empty-action="new"]');
          const vis = (el) => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
          };
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            docScrollWidth: de.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            titlebarVisible: vis(titlebar),
            newBtnVisible: vis(newBtn),
          };
        });
        assert.ok(minLayout.innerWidth >= 360 && minLayout.innerWidth <= 366, `最小尺寸视口宽度应约为 360，实际 ${minLayout.innerWidth}`);
        assert.ok(minLayout.innerHeight >= 420 && minLayout.innerHeight <= 428, `最小尺寸视口高度应约为 420，实际 ${minLayout.innerHeight}`);
        assert.ok(minLayout.titlebarVisible, '360×420 下标题栏应可见');
        assert.ok(minLayout.newBtnVisible, '360×420 下新建入口应可见');
        assert.ok(minLayout.docScrollWidth <= minLayout.innerWidth + 1, `360×420 下不应横向溢出：scrollWidth=${minLayout.docScrollWidth}, innerWidth=${minLayout.innerWidth}`);
        assert.ok(minLayout.bodyScrollWidth <= minLayout.innerWidth + 1, `360×420 下 body 不应横向溢出：${minLayout.bodyScrollWidth} > ${minLayout.innerWidth}`);
        await flows.captureScreenshot(mainPage, '10-min-size-360x420.png', suite);

        const maxInfo = await setMainSize(app, mainPage, 920, 760);
        assert.ok(maxInfo.contentSize && maxInfo.contentSize[0] >= 918 && maxInfo.contentSize[0] <= 922, `最大实际内容宽度应约为 920，实际 ${maxInfo.contentSize && maxInfo.contentSize[0]}`);
        assert.ok(maxInfo.contentSize && maxInfo.contentSize[1] >= 758 && maxInfo.contentSize[1] <= 762, `最大实际内容高度应约为 760，实际 ${maxInfo.contentSize && maxInfo.contentSize[1]}`);

        // 越界请求：Windows 实际内容尺寸应被夹在最小/最大边界内
        const tooSmall = await setMainSize(app, mainPage, 200, 200);
        assert.ok(tooSmall.contentSize && tooSmall.contentSize[0] >= 360 && tooSmall.contentSize[0] <= 364, `请求 200 宽应被夹到最小边界附近，实际 ${tooSmall.contentSize && tooSmall.contentSize[0]}`);
        assert.ok(tooSmall.contentSize && tooSmall.contentSize[1] >= 420 && tooSmall.contentSize[1] <= 424, `请求 200 高应被夹到最小边界附近，实际 ${tooSmall.contentSize && tooSmall.contentSize[1]}`);
        const tooLarge = await setMainSize(app, mainPage, 1200, 1000);
        assert.ok(tooLarge.contentSize && tooLarge.contentSize[0] <= 922 && tooLarge.contentSize[0] >= 918, `请求 1200 宽应被夹到最大边界附近，实际 ${tooLarge.contentSize && tooLarge.contentSize[0]}`);
        assert.ok(tooLarge.contentSize && tooLarge.contentSize[1] <= 762 && tooLarge.contentSize[1] >= 758, `请求 1000 高应被夹到最大边界附近，实际 ${tooLarge.contentSize && tooLarge.contentSize[1]}`);
        const clampObservation = {
          tooSmallRequested: { width: 200, height: 200 },
          tooSmallApplied: { bounds: tooSmall.bounds, contentSize: tooSmall.contentSize },
          tooLargeRequested: { width: 1200, height: 1000 },
          tooLargeApplied: { bounds: tooLarge.bounds, contentSize: tooLarge.contentSize },
        };

        // 恢复默认尺寸，避免影响后续用例
        const restored = await setMainSize(app, mainPage, 448, 620);
        assert.ok(restored.contentSize && Math.abs(restored.contentSize[0] - 448) <= 2, `恢复默认宽度失败：${restored.contentSize && restored.contentSize[0]}`);
        assert.ok(restored.contentSize && Math.abs(restored.contentSize[1] - 620) <= 2, `恢复默认高度失败：${restored.contentSize && restored.contentSize[1]}`);

        return {
          detail: {
            defaultBounds: b,
            defaultContentSize: info.contentSize,
            minSize: info.minSize,
            maxSize: info.maxSize,
            minContentSize: minInfo.contentSize,
            minLayout,
            maxContentSize: maxInfo.contentSize,
            clampObservation,
            restoredContentSize: restored.contentSize,
          },
        };
      },
      { acceptance: '1a, 13, 17' }
    );

    await suite.check(
      'E2E-01-06',
      '默认 448×620 紧凑可用：列表头部/搜索/新建/标签条/空状态均在窗口内可见且无横向溢出',
      async () => {
        await ui.waitScreen(mainPage, 'list');
        const layout = await mainPage.evaluate(() => {
          const vis = (el) => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && r.right <= window.innerWidth + 2 && r.left >= -2;
          };
          const q = (sels) => {
            for (const sel of sels) {
              const el = document.querySelector(sel);
              if (vis(el)) return true;
            }
            return false;
          };
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            docScrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            titlebar: q(['.titlebar', '#titlebar']),
            search: q(['#searchInput', '.search-box input']),
            newBtn: q(['#btnNew', '[data-empty-action="new"]']),
            tagRow: q(['.tag-row', '#tagStrip', '.tag-scroll']),
            nav: q(['#sideNav', '.seg-nav', '[data-view="all"]']),
            emptyNew: q(['[data-empty-action="new"]', '.empty .btn.primary']),
          };
        });
        assert.ok(layout.titlebar, '标题栏应在默认窗口内可见');
        assert.ok(layout.search, '搜索框应可见');
        assert.ok(layout.newBtn, '新建按钮应可见');
        assert.ok(layout.tagRow, '标签条应可见');
        assert.ok(layout.nav, '导航应可见');
        assert.ok(layout.emptyNew, '空状态新建入口应可见');
        assert.ok(layout.docScrollWidth <= layout.innerWidth + 1, '默认尺寸不应横向溢出');
        assert.ok(layout.bodyScrollWidth <= layout.innerWidth + 1, '默认尺寸 body 不应横向溢出');
        const shot = await flows.captureScreenshot(mainPage, '01-empty-default.png', suite);
        return { detail: layout, evidence: [shot] };
      },
      { acceptance: '1a, 2, 11' }
    );

    await suite.check(
      'E2E-01-07',
      '隔离数据目录生效：运行期 userData 指向 STUDYDOCK_USER_DATA 临时目录',
      async () => {
        const rt = await getRuntimeInfo(app, mainPage);
        assert.ok(rt.userDataPath, '无法读取主进程 userData 路径');
        const got = path.resolve(rt.userDataPath).toLowerCase();
        const expected = path.resolve(userDataDir).toLowerCase();
        assert.equal(got, expected, `userData 应隔离到临时目录；期望 ${expected}，实际 ${got}`);
        return { detail: { userDataPath: rt.userDataPath, shortcutRegistered: rt.shortcutRegistered, runtime: rt.runtime } };
      },
      { acceptance: '18' }
    );
  } catch (err) {
    await suite.check(
      ctx ? 'E2E-01-99' : 'E2E-01-00',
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
