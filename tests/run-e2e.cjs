'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT, TESTS_DIR, RESULTS_DIR, EVIDENCE_DIR, ensureDir } = require('./e2e/lib/paths.cjs');
const { resultPath } = require('./e2e/lib/paths.cjs');

const SUITES = [
  { name: '01-launch-ui', file: 'e2e/01-launch-ui.test.cjs', title: '首次启动空状态/信息减法/无 emoji/默认字体/窗口几何', acceptance: '1a,2,11,12,18,19' },
  { name: '02-notes-crud', file: 'e2e/02-notes-crud.test.cjs', title: '待办 CRUD/自动保存/标题回退/编辑/置顶/完成/删除/重启恢复', acceptance: '3,4,6,7,18' },
  { name: '03-tags-search', file: 'e2e/03-tags-search.test.cjs', title: '标签规则/绑定/筛选/移除/上限/重名与搜索', acceptance: '5,8,18' },
  { name: '04-calendar', file: 'e2e/04-calendar.test.cjs', title: '日历设置日期/圆点/按日新建/无日期/完成联动', acceptance: '10,18' },
  { name: '05-quick-pin', file: 'e2e/05-quick-pin.test.cjs', title: '快速新建浮窗/全局快捷键注册/隐藏主窗口保存', acceptance: '3,16,19' },
  { name: '06-tray-close', file: 'e2e/06-tray-close.test.cjs', title: 'Pin 真实置顶/关闭提示与设置联动/气泡/托盘/窗口状态持久化', acceptance: '9,13,15,17,19' },
  { name: '07-settings-quit', file: 'e2e/07-settings-quit.test.cjs', title: '字体设置/单实例/退出无残留/退出前落盘/重启恢复', acceptance: '12,15,18,19' },
  { name: '08-visual-screenshots', file: 'e2e/08-visual-screenshots.test.cjs', title: '视觉证据截图（空态/列表/详情/日历/设置/快速新建/关闭提示/Pin/气泡）', acceptance: '1,1a,11,19' },
];

function parseArgs(argv) {
  const out = { list: false, keepData: false, suites: [], help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--list' || a === '-l') out.list = true;
    else if (a === '--keep-data') out.keepData = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--suite' || a === '-s') {
      const val = argv[i + 1];
      i += 1;
      if (!val) throw new Error('--suite 需要参数，如 --suite 01,03 或 --suite 01-launch-ui');
      out.suites.push(...val.split(',').map((s) => s.trim()).filter(Boolean));
    } else if (!a.startsWith('-')) {
      out.suites.push(a);
    } else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  return out;
}

function selectSuites(selectors) {
  if (!selectors.length) return SUITES;
  const selected = [];
  for (const sel of selectors) {
    const matches = SUITES.filter((s) => s.name === sel || s.name.startsWith(sel) || s.name.includes(sel));
    if (!matches.length) throw new Error(`未找到测试套件: ${sel}`);
    for (const m of matches) {
      if (!selected.includes(m)) selected.push(m);
    }
  }
  return selected;
}

function preflight() {
  try {
    require.resolve('playwright-core', { paths: [TESTS_DIR] });
  } catch (e) {
    return { ok: false, reason: '未安装 playwright-core：请在 tests/ 目录执行 npm install（或 npm install --prefix tests playwright-core）' };
  }
  try {
    const { checkPrerequisites } = require('./e2e/lib/electron.cjs');
    const p = checkPrerequisites();
    return { ok: true, electronExe: p.electronExe, pkg: p.pkg };
  } catch (e) {
    return { ok: false, reason: String(e.message || e) };
  }
}

function readSuiteResult(name) {
  try {
    return JSON.parse(fs.readFileSync(resultPath(name), 'utf8'));
  } catch (_) {
    return null;
  }
}

function fmtSummary(s) {
  if (!s) return '无结果';
  return `通过 ${s.passed} / 失败 ${s.failed} / 阻塞 ${s.blocked} / 未执行 ${s.skipped}（共 ${s.total}）`;
}

function printHelp() {
  console.log(`StudyDock 独立验收测试批量运行器

用法:
  node tests/run-e2e.cjs                      运行全部套件（串行）
  node tests/run-e2e.cjs --suite 01,02        只运行指定套件（前缀/名称匹配）
  node tests/run-e2e.cjs --list               列出套件（不启动应用）
  node tests/run-e2e.cjs --keep-data          保留 .tmp/test-userdata/ 下的临时用户目录用于排查

说明:
  - 每个套件使用独立的 .tmp/test-userdata/<suite>-* 作为 STUDYDOCK_USER_DATA，结束后自动清理。
  - 截图与结果输出到 .tmp/test-evidence/（results/<suite>.json、last-run-summary.json）。
  - 退出码: 0 全部通过；1 存在失败；2 无失败但存在阻塞/未执行或环境前置不可用。
  - 运行前需在根目录执行 npm install，在 tests/ 目录执行 npm install（安装 playwright-core）。
`);
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`参数错误: ${e.message}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    printHelp();
    return;
  }

  console.log('可用测试套件:');
  for (const s of SUITES) {
    console.log(`  ${s.name.padEnd(22)} ${s.acceptance.padEnd(18)} ${s.title}`);
  }
  if (args.list) return;

  let selected;
  try {
    selected = selectSuites(args.suites);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
    return;
  }

  const pre = preflight();
  if (!pre.ok) {
    console.error(`\n[阻塞] 运行前置不满足：${pre.reason}`);
    console.error('未启动 Electron，所有用例记为未执行。');
    process.exitCode = 2;
    return;
  }
  console.log(`\nElectron: ${pre.electronExe}`);
  console.log(`Playwright: playwright-core (tests/node_modules)`);
  console.log(`临时数据根目录: ${path.join(ROOT, '.tmp', 'test-userdata')}`);
  console.log(`证据输出目录: ${EVIDENCE_DIR}\n`);

  ensureDir(RESULTS_DIR);
  const runId = `run-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const startedAt = new Date().toISOString();
  const suiteRuns = [];

  for (const suite of selected) {
    const file = path.join(TESTS_DIR, suite.file);
    console.log(`\n${'='.repeat(78)}\n▶ 运行套件 ${suite.name} — ${suite.title}\n${'='.repeat(78)}`);
    const env = { ...process.env, STUDYDOCK_RUN_ID: runId };
    if (args.keepData) env.STUDYDOCK_KEEP_DATA = '1';
    const res = spawnSync(process.execPath, [file], {
      cwd: ROOT,
      env,
      stdio: 'inherit',
      timeout: 15 * 60 * 1000,
    });
    const exitCode = res.status === null ? 124 : res.status;
    const result = readSuiteResult(suite.name);
    const summary = result ? result.summary : null;
    let note = '';
    if (res.error) note = `spawn error: ${res.error.message}`;
    else if (res.signal) note = `signal: ${res.signal}`;
    else if (res.status === null) note = 'timeout(15min) 或异常终止';
    else if (!result) note = '未生成结果文件';
    suiteRuns.push({
      name: suite.name,
      title: suite.title,
      acceptance: suite.acceptance,
      exitCode,
      summary,
      resultFile: resultPath(suite.name),
      note,
    });
    console.log(`\n◀ ${suite.name} 结束：退出码 ${exitCode}；${fmtSummary(summary)}${note ? `；${note}` : ''}`);
  }

  const totals = { passed: 0, failed: 0, blocked: 0, skipped: 0, total: 0 };
  let crashedSuites = 0;
  for (const r of suiteRuns) {
    if (r.summary) {
      totals.passed += r.summary.passed || 0;
      totals.failed += r.summary.failed || 0;
      totals.blocked += r.summary.blocked || 0;
      totals.skipped += r.summary.skipped || 0;
      totals.total += r.summary.total || 0;
    }
    if (!r.summary || r.exitCode >= 1) crashedSuites += 1;
  }

  const finishedAt = new Date().toISOString();
  const summaryFile = path.join(EVIDENCE_DIR, 'last-run-summary.json');
  fs.writeFileSync(
    summaryFile,
    JSON.stringify(
      {
        runId,
        startedAt,
        finishedAt,
        electronExe: pre.electronExe,
        keepData: args.keepData,
        suites: suiteRuns,
        totals,
        crashedSuites,
      },
      null,
      2
    ),
    'utf8'
  );

  console.log(`\n${'='.repeat(78)}\n运行汇总（${runId}）\n${'='.repeat(78)}`);
  for (const r of suiteRuns) {
    console.log(`  ${r.name.padEnd(22)} 退出码=${String(r.exitCode).padEnd(3)} ${fmtSummary(r.summary)}${r.note ? `  [${r.note}]` : ''}`);
  }
  console.log(`  合计: 通过 ${totals.passed} / 失败 ${totals.failed} / 阻塞 ${totals.blocked} / 未执行 ${totals.skipped}（共 ${totals.total}）`);
  console.log(`  汇总文件: ${summaryFile}`);
  console.log(`  截图/诊断目录: ${EVIDENCE_DIR}`);

  if (totals.failed > 0 || crashedSuites > 0) {
    process.exitCode = 1;
  } else if (totals.blocked > 0 || totals.skipped > 0 || totals.total === 0) {
    process.exitCode = 2;
  } else {
    process.exitCode = 0;
  }
}

main();
