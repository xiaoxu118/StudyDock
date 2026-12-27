'use strict';

const { sleep } = require('./data.cjs');

/* ============================ 等待与通用定位 ============================ */

async function waitUntil(fn, { timeout = 8000, interval = 100, label = '条件' } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = null;
  let lastVal = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      lastVal = val;
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await sleep(interval);
  }
  const err = new Error(`等待超时(${timeout}ms)：${label}`);
  if (lastErr) err.cause = lastErr;
  err.lastValue = lastVal;
  throw err;
}

function resolveCandidate(page, candidate) {
  if (typeof candidate === 'function') return candidate(page);
  if (typeof candidate === 'string') return page.locator(candidate);
  return candidate;
}

async function firstVisible(page, candidates, { timeout = 8000, label = '' } = {}) {
  const list = Array.isArray(candidates) ? candidates : [candidates];
  return waitUntil(
    async () => {
      for (const candidate of list) {
        try {
          const loc = resolveCandidate(page, candidate);
          if (!loc) continue;
          if (typeof loc.isVisible === 'function') {
            if (await loc.isVisible().catch(() => false)) return loc;
          }
          if (typeof loc.count === 'function' && typeof loc.nth === 'function') {
            const n = await loc.count();
            for (let i = 0; i < n; i += 1) {
              const item = loc.nth(i);
              if (await item.isVisible().catch(() => false)) return item;
            }
          }
        } catch (_) {
          // 元素可能因重新渲染而失效
        }
      }
      return null;
    },
    { timeout, interval: 80, label: label || `可见元素: ${list.map(String).join(' | ')}` }
  );
}

async function isVisible(page, candidates) {
  try {
    const loc = await firstVisible(page, candidates, { timeout: 250 });
    return !!loc;
  } catch (_) {
    return false;
  }
}

async function waitGone(page, candidates, { timeout = 6000 } = {}) {
  const list = Array.isArray(candidates) ? candidates : [candidates];
  return waitUntil(
    async () => {
      for (const candidate of list) {
        try {
          const loc = resolveCandidate(page, candidate);
          if (typeof loc.isVisible === 'function') {
            if (await loc.isVisible().catch(() => false)) return false;
          } else if (loc && typeof loc.count === 'function' && typeof loc.nth === 'function') {
            const n = await loc.count();
            for (let i = 0; i < n; i += 1) {
              if (await loc.nth(i).isVisible().catch(() => false)) return false;
            }
          }
        } catch (_) {
          // ignore
        }
      }
      return true;
    },
    { timeout, interval: 100, label: `元素消失: ${list.map(String).join(' | ')}` }
  );
}

async function click(page, candidates, { timeout = 10000, force = false, label = '' } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const loc = await firstVisible(page, candidates, { timeout, label: label || undefined });
      await loc.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      await loc.click({ timeout: Math.min(timeout, 6000), force });
      return;
    } catch (e) {
      lastErr = e;
      await sleep(160);
    }
  }
  throw lastErr;
}

async function fill(page, candidates, value, { timeout = 8000, label = '' } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const loc = await firstVisible(page, candidates, { timeout, label: label || undefined });
      await loc.click({ timeout: 3000 }).catch(() => {});
      await loc.fill(String(value), { timeout: 5000 });
      return loc;
    } catch (e) {
      lastErr = e;
      await sleep(160);
    }
  }
  throw lastErr;
}

async function press(page, key, { timeout = 5000 } = {}) {
  await page.keyboard.press(key, { timeout }).catch(async () => {
    await page.keyboard.press(key);
  });
}

async function textOf(page, candidates, { timeout = 6000 } = {}) {
  const loc = await firstVisible(page, candidates, { timeout });
  return ((await loc.innerText()) || '').trim();
}

async function bodyText(page) {
  return page.evaluate(() => (document.body.innerText || '').replace(/\r/g, ''));
}

async function waitText(page, needle, { timeout = 6000 } = {}) {
  return waitUntil(
    async () => {
      const t = await bodyText(page);
      return t.includes(needle) ? t : null;
    },
    { timeout, interval: 100, label: `页面文本包含「${needle}」` }
  );
}

async function waitTextRegex(page, regex, { timeout = 6000 } = {}) {
  return waitUntil(
    async () => {
      const t = await bodyText(page);
      return regex.test(t) ? t : null;
    },
    { timeout, interval: 100, label: `页面文本匹配 ${regex}` }
  );
}

/* ============================ Toast 观察器 ============================ */

async function installToastObserver(page) {
  try {
    await page.evaluate(() => {
      if (window.__sdTestHooks && window.__sdTestHooks.observerInstalled) return;
      const hooks = window.__sdTestHooks || {};
      hooks.toasts = hooks.toasts || [];
      hooks.observerInstalled = true;
      window.__sdTestHooks = hooks;
      const read = () => {
        try {
          const els = [];
          const push = (el) => {
            if (el && !els.includes(el)) els.push(el);
          };
          // 优先只观察真正的 Toast 容器，避免把编辑器「已保存」状态误记为 Toast
          document.querySelectorAll('#toast, .toast, [data-toast]').forEach(push);
          if (!els.length) {
            document.querySelectorAll('[role="status"]').forEach(push);
          }
          let picked = '';
          for (const el of els) {
            const txt = (el.innerText || el.textContent || '').trim();
            if (!txt) continue;
            const cls = String(el.className || '');
            const style = getComputedStyle(el);
            const shown =
              /show|visible|active|open/.test(cls) ||
              el.getAttribute('data-show') === 'true' ||
              (style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0.05 && el.getBoundingClientRect().width > 0);
            if (shown) {
              picked = txt;
            } else if (!picked) {
              picked = txt;
            }
          }
          if (picked) {
            const last = hooks.toasts[hooks.toasts.length - 1];
            if (!last || last.text !== picked) {
              hooks.toasts.push({ text: picked, at: Date.now() });
              if (hooks.toasts.length > 40) hooks.toasts.splice(0, hooks.toasts.length - 40);
            }
          }
        } catch (_) {
          // ignore
        }
      };
      hooks.readToasts = read;
      try {
        const mo = new MutationObserver(read);
        mo.observe(document.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'hidden', 'aria-hidden', 'style', 'data-show'],
        });
        hooks.observer = mo;
      } catch (_) {
        // ignore
      }
      read();
    });
  } catch (_) {
    // 页面尚未就绪时忽略，waitMainReady 会再次安装
  }
}

async function clearToasts(page) {
  await installToastObserver(page);
  await page.evaluate(() => {
    if (!window.__sdTestHooks) window.__sdTestHooks = { toasts: [] };
    window.__sdTestHooks.toasts = [];
  });
}

async function getToasts(page) {
  return page.evaluate(() => (window.__sdTestHooks && window.__sdTestHooks.toasts) || []);
}

async function waitForToast(page, expected, { timeout = 3500 } = {}) {
  return waitUntil(
    async () => {
      const toasts = await getToasts(page);
      const found = toasts.find((t) => t.text && t.text.includes(expected));
      if (found) return found;
      const current = await page.evaluate(() => {
        const el = document.querySelector('#toast, .toast, [role="status"]');
        return el ? (el.innerText || el.textContent || '').trim() : '';
      });
      if (current && current.includes(expected)) return { text: current, fallback: true };
      return null;
    },
    { timeout, interval: 80, label: `Toast 包含「${expected}」` }
  );
}

/* ============================ 主窗口基础 ============================ */

async function waitMainReady(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
  await waitUntil(
    async () =>
      page.evaluate(() => {
        const root = document.querySelector('#appBody, .app-body, #listView, .view-list, #appWindow, .app-window');
        return !!root && document.readyState !== 'loading';
      }),
    { timeout: 25000, interval: 120, label: '主窗口 DOM 就绪' }
  );
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve())).catch(() => {});
  await waitUntil(
    async () =>
      page.evaluate(() => {
        const lb = document.querySelector('#listBody, .list-body');
        if (lb && lb.children.length > 0) return true;
        const txt = document.body.innerText || '';
        return txt.includes('还没有待办') || !!document.querySelector('.empty, .note-card');
      }),
    { timeout: 15000, interval: 120, label: '主窗口首屏数据渲染完成' }
  ).catch(() => {});
  await sleep(250);
  await installToastObserver(page);
}

const SCREEN_PANES = {
  list: ['#listView', '.view-list', '[data-screen="list"] .view-list'],
  detail: ['#editorPane', '.view-editor', '[data-screen="detail"] .view-editor'],
  calendar: ['#calendarPane', '.view-calendar', '[data-screen="calendar"] .view-calendar'],
  settings: ['#settingsPane', '.view-settings', '[data-screen="settings"] .view-settings'],
};

async function waitScreen(page, screen, { timeout = 8000 } = {}) {
  const candidates = SCREEN_PANES[screen];
  if (!candidates) throw new Error(`未知 screen: ${screen}`);
  await firstVisible(page, candidates, { timeout, label: `界面切换到 ${screen}` });
  await waitUntil(
    async () =>
      page.evaluate((s) => {
        const body = document.querySelector('#appBody, .app-body');
        if (!body) return true;
        if (!body.hasAttribute('data-screen')) return true;
        return body.getAttribute('data-screen') === s;
      }, screen),
    { timeout: 3000, interval: 80, label: `data-screen=${screen}` }
  ).catch(() => {});
  await sleep(120);
}

async function clickNewButton(page) {
  await click(page, ['#btnNew', 'button[title="新建待办"]', '#listView button:has-text("新建")', 'button:has-text("新建待办")'], {
    label: '列表新建按钮',
  });
  await waitEditorReady(page, { expectDraft: true });
}

/* ============================ 信息减法 / emoji / 图标 / 字体审计 ============================ */

async function auditInfoSubtraction(page, { kind = 'main' } = {}) {
  return page.evaluate(
    ({ kind }) => {
      const text = (document.body.innerText || '').replace(/\r/g, '');
      const attrs = [];
      for (const el of document.querySelectorAll('*')) {
        for (const a of ['title', 'aria-label', 'placeholder', 'alt']) {
          const v = el.getAttribute && el.getAttribute(a);
          if (v) attrs.push(v);
        }
      }
      const combined = `${text}\n${attrs.join('\n')}`;
      const emojiRe = /\p{Extended_Pictographic}|\uFE0F/gu;
      const emojis = Array.from(new Set(combined.match(emojiRe) || []));

      const forbidden =
        kind === 'quick'
          ? [
              ['快捷键提示', /Ctrl|⌘|Command\s*\+|快捷键|键帽/i],
              ['Esc/Enter 提示', /\bEsc\b|\bEnter\b/i],
              ['存储/说明文案', /仅保存在本机|仅存本机|保存在本机|无账号|本地存储|自动保存/],
              ['副标题', /记下就收起/],
            ]
          : kind === 'bubble'
            ? [
                ['快捷键提示', /Ctrl|⌘|Command\s*\+|快捷键|键帽/i],
                ['存储/说明文案', /仅保存在本机|仅存本机|保存在本机|无账号|本地存储|自动保存/],
              ]
            : [
                ['快捷键提示', /Ctrl|⌘|Command\s*\+|快捷键|键帽/i],
                ['存储/底栏文案', /仅保存在本机|仅存本机|保存在本机|无账号|本地存储|自动保存/],
                ['演示控制', /模拟首次启动|恢复示例数据|演示条|演示控制/],
                ['登录/向导', /登录|注册|向导|欢迎使用/],
              ];

      const found = [];
      for (const [name, re] of forbidden) {
        const m = combined.match(re);
        if (m) found.push({ name, pattern: String(re), match: m[0] });
      }

      const visible = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };

      const demoEls = {
        demoBar: !!document.querySelector('.demo-bar, #demoEmptyBtn, #demoSeedBtn'),
        fakeTaskbar: !!document.querySelector('.taskbar, #tbApp, #trayBtn'),
        quitOverlay: !!document.querySelector('#quitOverlay') && visible(document.querySelector('#quitOverlay')),
      };
      const footEls = Array.from(document.querySelectorAll('.list-foot, .detail-foot, .bottom-bar, .storage-hint')).filter(visible);
      const kbd = Array.from(document.querySelectorAll('kbd')).filter(visible);

      return {
        kind,
        textLength: text.length,
        textSample: text.slice(0, 500),
        attrsSample: attrs.slice(0, 40),
        kbdCount: document.querySelectorAll('kbd').length,
        visibleKbdCount: kbd.length,
        emojis,
        forbidden: found,
        svgCount: document.querySelectorAll('svg').length,
        visibleSvgCount: Array.from(document.querySelectorAll('svg')).filter(visible).length,
        imgCount: document.querySelectorAll('img').length,
        externalImgs: Array.from(document.querySelectorAll('img'))
          .map((i) => i.src)
          .filter((s) => /^https?:/i.test(s)),
        demoEls,
        footElsCount: footEls.length,
        hasListFooter: !!document.querySelector('.list-foot'),
        hasDetailFooter: !!document.querySelector('.detail-foot'),
      };
    },
    { kind }
  );
}

async function auditFonts(page) {
  return page.evaluate(async () => {
    try {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
    } catch (_) {
      // ignore
    }
    const htmlFont = document.documentElement.getAttribute('data-font');
    const faces = [];
    try {
      document.fonts.forEach((f) => faces.push({ family: f.family, status: f.status, weight: f.weight }));
    } catch (_) {
      // ignore
    }
    const pick = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const style = getComputedStyle(el);
      return { fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontSize: style.fontSize };
    };
    const fontCheck = (spec) => {
      try {
        return document.fonts.check(spec);
      } catch (_) {
        return null;
      }
    };
    return {
      htmlFont,
      faces,
      fontsCheck: {
        zcool: fontCheck('16px "ZCOOL KuaiLe"'),
        chill: fontCheck('16px "ChillRound"') || fontCheck('16px "ChillRoundM"'),
      },
      computed: {
        body: pick('body'),
        appName: pick('.app-name'),
        title: pick('.card-title, .editor-title, #edTitle, .capture-title strong, .quick-title strong, .capture-title, .quick-title'),
        quickTitle: pick('.capture-title strong, .quick-title strong, .capture-title, .quick-title'),
        quickTitleContainer: pick('.capture-title, .quick-title'),
        settingsTitle: pick('.settings-head h1, .settings-head'),
        settingsTitleContainer: pick('.settings-head'),
      },
      bodyText: (document.body.innerText || '').slice(0, 120),
    };
  });
}

/* ============================ 列表与卡片 ============================ */

async function getListCards(page) {
  return page.evaluate(() => {
    const scope = document.querySelector('#listBody') || document.querySelector('#listView') || document.body;
    const visible = (el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };
    return Array.from(scope.querySelectorAll('.note-card'))
      .filter(visible)
      .map((el) => {
        const q = (s) => el.querySelector(s);
        const titleEl = q('.card-title');
        const excerptEl = q('.card-excerpt');
        const chk = q('.checkbox, [role="checkbox"]');
        const tags = Array.from(el.querySelectorAll('.tag-chip'))
          .map((t) => (t.innerText || '').trim())
          .filter(Boolean);
        return {
          id: el.getAttribute('data-id'),
          title: titleEl ? (titleEl.innerText || '').trim() : '',
          excerpt: excerptEl ? (excerptEl.innerText || '').trim() : '',
          text: (el.innerText || '').trim(),
          selected:
            el.classList.contains('selected') ||
            el.getAttribute('aria-pressed') === 'true' ||
            el.getAttribute('data-selected') === 'true',
          done: el.classList.contains('done') || (chk ? chk.getAttribute('aria-checked') === 'true' : false),
          checked: chk ? chk.getAttribute('aria-checked') === 'true' : null,
          pinned: !!q('.card-pin') || el.classList.contains('pinned'),
          tags,
          date: q('.card-date') ? (q('.card-date').innerText || '').trim() : '',
        };
      });
  });
}

async function getListSections(page) {
  return page.evaluate(() => {
    const scope = document.querySelector('#listBody') || document.querySelector('#listView') || document.body;
    return Array.from(scope.querySelectorAll('.list-section-head')).map((el) => ({
      text: (el.innerText || '').trim().replace(/\s+/g, ' '),
      collapsed: el.classList.contains('collapsed'),
      expanded: el.getAttribute('aria-expanded'),
    }));
  });
}

async function waitForCardTitle(page, title, { timeout = 6000, present = true } = {}) {
  return waitUntil(
    async () => {
      const cards = await getListCards(page);
      const found = cards.find((c) => c.title === title || c.title.includes(title));
      if (present) return found || null;
      return found ? null : true;
    },
    { timeout, interval: 120, label: `列表卡片${present ? '出现' : '消失'}「${title}」` }
  );
}

async function waitForListCount(page, expected, { timeout = 6000 } = {}) {
  return waitUntil(
    async () => {
      const cards = await getListCards(page);
      return cards.length === expected ? cards : null;
    },
    { timeout, interval: 120, label: `列表卡片数量为 ${expected}` }
  );
}

async function ensureCompletedExpanded(page) {
  const cards = await getListCards(page);
  const hasDoneVisible = cards.some((c) => c.done);
  if (hasDoneVisible) return;
  const sections = await getListSections(page);
  const doneSection = sections.find((s) => s.text.includes('已完成'));
  if (!doneSection) return;
  if (doneSection.collapsed || doneSection.expanded === 'false') {
    await click(
      page,
      ['[data-toggle-completed]', '#listBody .list-section-head:has-text("已完成")', '#listView .list-section-head:has-text("已完成")'],
      { label: '展开已完成分组' }
    );
    await sleep(250);
  }
}

async function clickCardByTitle(page, title, { scope = '#listBody' } = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const idx = await page.evaluate(
      ({ scopeSel, wanted }) => {
        let root = document.querySelector(scopeSel);
        if (!root) root = document.querySelector('#listView, .view-list') || document.body;
        const cards = Array.from(root.querySelectorAll('.note-card')).filter((el) => {
          const style = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.display !== 'none' && rect.width > 0 && rect.height > 0;
        });
        return cards.findIndex((c) => {
          const t = c.querySelector('.card-title');
          return t && (t.innerText || '').trim() === wanted;
        });
      },
      { scopeSel: scope, wanted: title }
    );
    if (idx < 0) {
      await sleep(180);
      continue;
    }
    const rootSel = (await page.locator(scope).count().catch(() => 0)) > 0 ? scope : '#listView, .view-list';
    const card = page.locator(`${rootSel} .note-card`).nth(idx);
    const mainPart = card.locator('.card-main');
    if (await mainPart.count().catch(() => 0)) await mainPart.first().click({ timeout: 5000 });
    else await card.click({ timeout: 5000 });
    return;
  }
  throw new Error(`未找到待办卡片「${title}」`);
}

async function clickCardCheckboxByTitle(page, title, { scope = '#listBody' } = {}) {
  const idx = await page.evaluate(
    ({ scopeSel, wanted }) => {
      let root = document.querySelector(scopeSel);
      if (!root) root = document.querySelector('#listView, .view-list') || document.body;
      const cards = Array.from(root.querySelectorAll('.note-card')).filter((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && rect.width > 0 && rect.height > 0;
      });
      return cards.findIndex((c) => {
        const t = c.querySelector('.card-title');
        return t && (t.innerText || '').trim() === wanted;
      });
    },
    { scopeSel: scope, wanted: title }
  );
  if (idx < 0) throw new Error(`未找到待办卡片「${title}」的勾选框`);
  const rootSel = (await page.locator(scope).count().catch(() => 0)) > 0 ? scope : '#listView, .view-list';
  const card = page.locator(`${rootSel} .note-card`).nth(idx);
  const chk = card.locator('.checkbox, [role="checkbox"]').first();
  await chk.click({ timeout: 5000 });
}

async function clickNavView(page, view) {
  await click(
    page,
    [`#sideNav [data-view="${view}"]`, `[data-view="${view}"]`, `button:has-text("${view === 'all' ? '全部' : view === 'pinned' ? '置顶' : '已完成'}")`],
    { label: `切换导航视图 ${view}` }
  );
  await sleep(200);
}

/* ============================ 编辑 / 详情 ============================ */

const SEL_TITLE = ['#edTitle', 'input.editor-title', 'input[aria-label="待办标题"]', 'input[placeholder="标题"]'];
const SEL_BODY = ['#edBody', 'textarea.editor-body', 'textarea[aria-label="待办正文"]', 'textarea[placeholder="写点什么…"]'];
const SEL_STATUS = ['#edStatus', '.editor-status', '.detail-head .editor-status'];

async function waitEditorReady(page, { expectDraft = false } = {}) {
  await waitScreen(page, 'detail');
  await firstVisible(page, SEL_TITLE, { timeout: 6000, label: '详情标题输入框' });
  await sleep(120);
  if (expectDraft) {
    const status = await getEditorStatus(page);
    if (!/未保存/.test(status)) {
      // 首次渲染略有延迟时再等待一下
      await waitEditorStatus(page, '未保存', { timeout: 2500 }).catch(() => {});
    }
  }
}

async function getEditorStatus(page) {
  try {
    const loc = await firstVisible(page, SEL_STATUS, { timeout: 1500 });
    return ((await loc.innerText()) || '').trim();
  } catch (_) {
    return '';
  }
}

async function waitEditorStatus(page, expected, { timeout = 5000 } = {}) {
  return waitUntil(
    async () => {
      const s = await getEditorStatus(page);
      return s.includes(expected) ? s : null;
    },
    { timeout, interval: 60, label: `详情状态包含「${expected}」` }
  );
}

async function waitEditorSaved(page, { timeout = 6000 } = {}) {
  return waitEditorStatus(page, '已保存', { timeout });
}

/**
 * 输入后观察「正在保存… → 已保存」过渡。返回 {seenSaving, seenSaved, statuses}。
 */
async function observeEditorSavingAndSaved(page, { timeout = 6000 } = {}) {
  const statuses = [];
  let seenSaving = false;
  let seenSaved = false;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const s = await getEditorStatus(page);
    if (s && statuses[statuses.length - 1] !== s) statuses.push(s);
    if (/正在保存|保存中/.test(s)) seenSaving = true;
    if (/已保存/.test(s)) {
      seenSaved = true;
      if (seenSaving) break;
    }
    await sleep(35);
  }
  return { seenSaving, seenSaved, statuses };
}

async function getEditorState(page) {
  return page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const val = (s) => {
      const el = q(s);
      return el ? el.value : null;
    };
    const text = (s) => {
      const el = q(s);
      return el ? (el.innerText || '').trim() : '';
    };
    const tagChips = Array.from(document.querySelectorAll('#edTagList .tag-chip, .editor-tags .tag-chip, .editor-tag-list .tag-chip'))
      .map((el) => ({
        name: (el.innerText || '').trim().replace(/[×✕x]$/i, '').trim(),
        text: (el.innerText || '').trim(),
      }))
      .filter((t) => t.name);
    const pinBtn = q('#edPinBtn');
    const doneBtn = q('#edDoneBtn');
    const dateBtn = q('#edDateBtn, .date-chip');
    return {
      title: val('#edTitle') ?? val('input.editor-title') ?? val('input[aria-label="待办标题"]'),
      body: val('#edBody') ?? val('textarea.editor-body') ?? val('textarea[aria-label="待办正文"]'),
      status: text('#edStatus, .editor-status'),
      dateText: dateBtn ? (dateBtn.innerText || '').trim() : '',
      dateAria: dateBtn ? dateBtn.getAttribute('aria-label') : null,
      tags: tagChips,
      pinActive: pinBtn ? pinBtn.classList.contains('active') || pinBtn.getAttribute('aria-pressed') === 'true' : null,
      doneActive: doneBtn ? doneBtn.classList.contains('done-on') || doneBtn.getAttribute('aria-pressed') === 'true' : null,
      backText: text('#edBackBtn, .back-btn'),
    };
  });
}

async function fillEditorTitle(page, value) {
  return fill(page, SEL_TITLE, value, { label: '详情标题输入框' });
}

async function fillEditorBody(page, value) {
  return fill(page, SEL_BODY, value, { label: '详情正文输入框' });
}

async function backFromEditor(page, { to = 'list' } = {}) {
  await click(page, ['#edBackBtn', '.detail-head .back-btn', 'button:has-text("返回")', 'button:has-text("取消")'], {
    label: '详情返回按钮',
  });
  await waitScreen(page, to);
  await sleep(150);
}

async function cancelDraft(page, { to = 'list' } = {}) {
  const state = await getEditorState(page);
  if (!/未保存/.test(state.status) && state.title === '' && state.body === '') {
    // 已经是草稿状态
  }
  await click(page, ['#edBackBtn', '.detail-head .back-btn', 'button:has-text("取消")', 'button:has-text("返回")'], {
    label: '草稿取消按钮',
  });
  await waitScreen(page, to);
}

/* -------- 日期浮层 -------- */

const SEL_DATE_CHIP = ['#edDateBtn', '.detail-date .date-chip', '.date-chip', '.detail-date button'];
const SEL_DATE_POPOVER = ['#datePopover', '.date-popover', '[role="dialog"][aria-label="设置日期"]'];

async function openDatePopover(page) {
  await click(page, SEL_DATE_CHIP, { label: '日期 chip' });
  await firstVisible(page, SEL_DATE_POPOVER, { timeout: 4000, label: '日期选择浮层' });
  await sleep(100);
}

async function closeDatePopoverIfOpen(page) {
  if (await isVisible(page, SEL_DATE_POPOVER)) {
    await press(page, 'Escape');
    await waitGone(page, SEL_DATE_POPOVER, { timeout: 2500 }).catch(() => {});
  }
}

async function chooseDateQuick(page, quick) {
  await openDatePopover(page);
  const labels = { today: ['[data-dp-quick="today"]', 'button:has-text("今天")'], tomorrow: ['[data-dp-quick="tomorrow"]', 'button:has-text("明天")'], none: ['[data-dp-quick="none"]', 'button:has-text("无日期")'] };
  await click(page, labels[quick], { label: `日期快捷选项 ${quick}` });
  await waitGone(page, SEL_DATE_POPOVER, { timeout: 2500 }).catch(() => {});
  await sleep(120);
}

async function chooseDateSpecific(page, dateKey) {
  await openDatePopover(page);
  const [y, m] = dateKey.split('-').map(Number);
  const targetVal = y * 12 + m;
  for (let i = 0; i < 18; i += 1) {
    const cur = await page.evaluate(() => {
      const el = document.querySelector('#datePopover .dp-month, .date-popover .dp-month');
      return el ? (el.innerText || el.textContent || '').trim() : '';
    });
    const match = cur.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
    if (!match) throw new Error(`无法解析日期浮层月份标签: 「${cur}」`);
    const curVal = Number(match[1]) * 12 + Number(match[2]);
    if (curVal === targetVal) break;
    const goNext = targetVal > curVal;
    await click(page, [goNext ? '#datePopover [data-dp-nav="1"], .date-popover [data-dp-nav="1"]' : '#datePopover [data-dp-nav="-1"], .date-popover [data-dp-nav="-1"]'], {
      label: '日期浮层切换月份',
    });
    await sleep(80);
  }
  await click(page, [`#datePopover [data-pick-date="${dateKey}"]`, `[data-pick-date="${dateKey}"]`], {
    label: `日期浮层选择 ${dateKey}`,
  });
  await waitGone(page, SEL_DATE_POPOVER, { timeout: 2500 }).catch(() => {});
  await sleep(120);
}

async function setDateOnEditingNote(page, dateKeyOrQuick) {
  if (['today', 'tomorrow', 'none'].includes(dateKeyOrQuick)) {
    await chooseDateQuick(page, dateKeyOrQuick);
  } else if (dateKeyOrQuick) {
    await chooseDateSpecific(page, dateKeyOrQuick);
  } else {
    await chooseDateQuick(page, 'none');
  }
  // 日期修改会自动保存（已有待办）或仅更新草稿
  await sleep(150);
}

/* -------- 标签 -------- */

const SEL_TAG_POPOVER = ['#tagPopover', '.tag-popover', '[role="dialog"][aria-label="添加标签"]'];

async function openTagPopover(page) {
  await click(page, ['#edAddTag', '.add-tag-btn', 'button:has-text("添加标签")'], { label: '添加标签按钮' });
  await firstVisible(page, SEL_TAG_POPOVER, { timeout: 4000, label: '标签选择浮层' });
  await sleep(100);
}

async function closeTagPopoverIfOpen(page) {
  if (await isVisible(page, SEL_TAG_POPOVER)) {
    await press(page, 'Escape');
    await waitGone(page, SEL_TAG_POPOVER, { timeout: 2500 }).catch(() => {});
  }
}

async function createTagInPopover(page, name) {
  await fill(page, ['#tagNewInput', '#tagPopover input[placeholder="新标签名"]', '.tag-popover input'], name, { label: '新标签输入框' });
  await click(page, ['#tagCreateBtn', '#tagPopover button:has-text("创建")', '.tag-popover button:has-text("创建")'], {
    label: '创建标签按钮',
  });
  await sleep(250);
  const error = await page.evaluate(() => {
    const el = document.querySelector('#tagPickError, .tag-popover .field-error');
    if (!el || el.hidden) return '';
    return (el.innerText || '').trim();
  });
  return error;
}

async function toggleExistingTagInPopover(page, name) {
  const idx = await page.evaluate((wanted) => {
    const pops = Array.from(document.querySelectorAll('#tagPopover .pop-tag, .tag-popover .pop-tag, .tag-popover [data-pick-tag]'));
    return pops.findIndex((el) => (el.innerText || '').includes(wanted));
  }, name);
  if (idx < 0) throw new Error(`标签浮层中未找到标签「${name}」`);
  const pop = await firstVisible(page, SEL_TAG_POPOVER, { timeout: 3000 });
  const item = pop.locator('.pop-tag, [data-pick-tag]').nth(idx);
  await item.click({ timeout: 5000 });
  await sleep(220);
}

async function getTagPickState(page) {
  return page.evaluate(() => {
    const pop = document.querySelector('#tagPopover, .tag-popover');
    if (!pop) return null;
    const items = Array.from(pop.querySelectorAll('.pop-tag, [data-pick-tag]')).map((el) => ({
      name: (el.innerText || '').replace(/\d+\s*条/g, '').trim(),
      on: el.classList.contains('on') || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true',
    }));
    const cnt = pop.querySelector('#tagPickCount, .pop-count');
    const err = pop.querySelector('#tagPickError, .field-error');
    return {
      items,
      countText: cnt ? (cnt.innerText || '').trim() : '',
      error: err && !err.hidden ? (err.innerText || '').trim() : '',
    };
  });
}

async function unbindTagInEditor(page, name) {
  const idx = await page.evaluate((wanted) => {
    const chips = Array.from(document.querySelectorAll('#edTagList .tag-chip, .editor-tags .tag-chip, .editor-tag-list .tag-chip'));
    return chips.findIndex((el) => (el.innerText || '').includes(wanted));
  }, name);
  if (idx < 0) throw new Error(`编辑区未找到已绑定标签「${name}」`);
  const chip = page
    .locator('#edTagList .tag-chip, .editor-tags .tag-chip, .editor-tag-list .tag-chip')
    .nth(idx);
  const x = chip.locator('.chip-x, button').first();
  await x.click({ timeout: 5000 });
  await sleep(220);
}

async function getTagStrip(page) {
  return page.evaluate(() => {
    const strip = document.querySelector('#tagStrip, .tag-scroll, [aria-label="标签筛选"]');
    if (!strip) return [];
    return Array.from(strip.querySelectorAll('.tag-filter, [data-tag]')).map((el) => {
      const cnt = el.querySelector('.cnt');
      return {
        name: (el.querySelector('span:nth-child(2)') || el).innerText.trim(),
        fullText: (el.innerText || '').trim().replace(/\s+/g, ' '),
        count: cnt ? Number((cnt.innerText || '').trim()) : null,
        active: el.classList.contains('active') || el.getAttribute('aria-pressed') === 'true',
      };
    });
  });
}

async function clickTagFilter(page, name) {
  const idx = await page.evaluate((wanted) => {
    const strip = document.querySelector('#tagStrip, .tag-scroll, [aria-label="标签筛选"]');
    if (!strip) return -1;
    const els = Array.from(strip.querySelectorAll('.tag-filter, [data-tag]'));
    return els.findIndex((el) => (el.innerText || '').includes(wanted));
  }, name);
  if (idx < 0) throw new Error(`标签条未找到「${name}」`);
  const strip = page.locator('#tagStrip, .tag-scroll, [aria-label="标签筛选"]').first();
  await strip.locator('.tag-filter, [data-tag]').nth(idx).click({ timeout: 5000 });
  await sleep(250);
}

async function createTagFromSideInput(page, name) {
  await click(page, ['[data-add-tag="1"]', '.tag-add', '#tagStrip button:has-text("新建标签")'], { label: '标签条新建标签' });
  await firstVisible(page, ['#sideNewTag', '#sideTagInput'], { timeout: 3000, label: '侧边新建标签输入区' });
  await fill(page, ['#sideTagInput', '#sideNewTag input'], name, { label: '侧边新标签输入框' });
  await press(page, 'Enter');
  await sleep(300);
  const error = await page.evaluate(() => {
    const el = document.querySelector('#sideTagError');
    if (!el || el.hidden) return '';
    return (el.innerText || '').trim();
  });
  return error;
}

/* ============================ 设置 ============================ */

async function openSettings(page) {
  await click(page, ['#openSettings', 'button[aria-label="设置"]', 'button[title="设置"]', '.icon-btn:has(svg)'], {
    label: '打开设置按钮',
  });
  await waitScreen(page, 'settings');
  await firstVisible(page, ['[data-font-choice="cute"]', '[data-font-choice="system"]', '#setTrayTipSwitch'], {
    timeout: 5000,
    label: '设置页内容',
  });
}

async function closeSettings(page) {
  await click(page, ['#settingsBack', '.settings-head .back-btn', '.settings-head button:has-text("返回")'], {
    label: '设置返回按钮',
  });
  await waitScreen(page, 'list');
}

async function getSettingsState(page) {
  return page.evaluate(() => {
    const fontBtns = Array.from(document.querySelectorAll('[data-font-choice]'));
    const fonts = {};
    for (const b of fontBtns) {
      fonts[b.getAttribute('data-font-choice')] = {
        checked: b.getAttribute('aria-checked') === 'true' || b.classList.contains('on'),
        text: (b.innerText || '').trim(),
        fontFamily: getComputedStyle(b).fontFamily,
      };
    }
    const sw = document.querySelector('#setTrayTipSwitch, [role="switch"]');
    return {
      htmlFont: document.documentElement.getAttribute('data-font'),
      fonts,
      switchChecked: sw ? sw.getAttribute('aria-checked') : null,
      switchText: sw ? (sw.innerText || '').trim() : '',
      bodyText: (document.body.innerText || '').trim(),
    };
  });
}

async function clickFontChoice(page, choice) {
  await click(
    page,
    [
      `[data-font-choice="${choice}"]`,
      choice === 'system' ? 'button:has-text("系统字体")' : 'button:has-text("可爱字体")',
    ],
    { label: `字体选项 ${choice}` }
  );
  await sleep(220);
}

async function toggleTrayTipSwitch(page) {
  const before = await getSettingsState(page);
  await click(page, ['#setTrayTipSwitch', '[role="switch"]'], { label: '关闭主窗口时提示开关' });
  await sleep(250);
  const after = await getSettingsState(page);
  return { before, after };
}

/* ============================ 日历 ============================ */

async function openCalendar(page) {
  await click(page, ['#openCalendar', 'button[aria-label="打开日历"]', 'button[title="日历"]'], { label: '打开日历按钮' });
  await waitScreen(page, 'calendar');
  await firstVisible(page, ['#calendarPane .cal-grid', '#calendarPane .cal-head', '.view-calendar .cal-grid'], {
    timeout: 5000,
    label: '日历内容',
  });
  await sleep(180);
}

async function closeCalendar(page) {
  await click(page, ['#calBack', '.cal-head .back-btn', '.cal-head button:has-text("返回")'], { label: '日历返回按钮' });
  await waitScreen(page, 'list');
}

async function ensureCalendarMonth(page, year, month1) {
  const target = `${year}年${month1}月`;
  for (let i = 0; i < 18; i += 1) {
    const cur = await page.evaluate(() => {
      const el = document.querySelector('.cal-month-label');
      return el ? (el.innerText || el.textContent || '').trim() : '';
    });
    if (cur === target) return;
    if (!cur) throw new Error('未找到日历月份标签 .cal-month-label');
    const [cy, cm] = cur.replace('年', '-').replace('月', '').split('-').map(Number);
    const curVal = cy * 12 + cm;
    const tgtVal = year * 12 + month1;
    const dir = tgtVal > curVal ? '1' : '-1';
    await click(page, [`[data-cal-nav="${dir}"]`, `.cal-monthbar button[aria-label="${dir === '1' ? '下个月' : '上个月'}"]`], {
      label: '日历切换月份',
    });
    await sleep(180);
  }
  throw new Error(`无法切换到月份 ${target}`);
}

async function clickCalendarDay(page, dateKey) {
  const [y, m] = dateKey.split('-').map(Number);
  await ensureCalendarMonth(page, y, m);
  await click(page, [`[data-cal-day="${dateKey}"]`, `.cal-cell[aria-label*="${m}月${Number(dateKey.slice(8, 10))}日"]`], {
    label: `日历日期 ${dateKey}`,
  });
  await sleep(220);
}

async function switchCalendarMode(page, mode) {
  const label = mode === 'undated' ? 'undated' : 'month';
  await click(page, [`[data-cal-mode="${label}"]`, `.cal-tab[data-cal-mode="${label}"]`], {
    label: `日历模式 ${mode}`,
  });
  await sleep(220);
}

async function getCalendarState(page) {
  return page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const month = q('.cal-month-label');
    const activeTab = q('.cal-tab.active, .cal-tab[aria-selected="true"]');
    const dayTitle = q('.cal-day-title, .cal-day-head .cal-day-title');
    const selected = q('.cal-cell.sel, .cal-cell[aria-pressed="true"]');
    const markedCells = Array.from(document.querySelectorAll('.cal-cell .mark, .cal-cell.marked'))
      .map((el) => {
        const btn = el.closest('[data-cal-day]');
        return btn ? btn.getAttribute('data-cal-day') : null;
      })
      .filter(Boolean);
    const cells = Array.from(document.querySelectorAll('.cal-cell[data-cal-day]')).map((el) => ({
      key: el.getAttribute('data-cal-day'),
      marked: !!el.querySelector('.mark') || el.classList.contains('marked'),
      selected: el.classList.contains('sel') || el.getAttribute('aria-pressed') === 'true',
      today: el.classList.contains('today'),
      aria: el.getAttribute('aria-label'),
    }));
    const dayScope = q('.cal-day-list');
    const dayCards = dayScope
      ? Array.from(dayScope.querySelectorAll('.note-card')).map((el) => {
          const t = el.querySelector('.card-title');
          const chk = el.querySelector('.checkbox, [role="checkbox"]');
          return {
            title: t ? (t.innerText || '').trim() : '',
            done: el.classList.contains('done') || (chk ? chk.getAttribute('aria-checked') === 'true' : false),
            tags: Array.from(el.querySelectorAll('.tag-chip')).map((x) => (x.innerText || '').trim()),
          };
        })
      : [];
    const undatedScope = q('.cal-undated-list');
    const undatedCards = undatedScope
      ? Array.from(undatedScope.querySelectorAll('.note-card')).map((el) => {
          const t = el.querySelector('.card-title');
          return { title: t ? (t.innerText || '').trim() : '' };
        })
      : [];
    return {
      month: month ? (month.innerText || '').trim() : '',
      tab: activeTab ? (activeTab.innerText || '').trim() : '',
      dayTitle: dayTitle ? (dayTitle.innerText || '').trim().replace(/\s+/g, ' ') : '',
      selectedKey: selected ? selected.getAttribute('data-cal-day') : null,
      markedKeys: Array.from(new Set(markedCells)),
      cells,
      dayCards,
      undatedCards,
      dayListText: dayScope ? (dayScope.innerText || '').trim() : '',
      undatedText: undatedScope ? (undatedScope.innerText || '').trim() : '',
      bodyText: (document.body.innerText || '').trim(),
    };
  });
}

async function calendarNewFromDayPanel(page) {
  await click(page, ['[data-cal-new="1"]', '.cal-day-head button:has-text("新建")', '.cal-day-head .btn.primary'], {
    label: '日历当天新建按钮',
  });
  await waitEditorReady(page, { expectDraft: true });
}

async function calendarNewUndated(page) {
  await click(page, ['[data-cal-new-undated="1"]', '.cal-undated-head button:has-text("新建")'], {
    label: '无日期新建按钮',
  });
  await waitEditorReady(page, { expectDraft: true });
}

async function completeCalendarCardByTitle(page, title) {
  const idx = await page.evaluate((wanted) => {
    const scope = document.querySelector('.cal-day-list') || document.querySelector('.cal-undated-list');
    if (!scope) return -1;
    const cards = Array.from(scope.querySelectorAll('.note-card'));
    return cards.findIndex((c) => {
      const t = c.querySelector('.card-title');
      return t && (t.innerText || '').trim() === wanted;
    });
  }, title);
  if (idx < 0) throw new Error(`日历当天列表未找到卡片「${title}」`);
  const scopeSel = (await page.locator('.cal-day-list').count().catch(() => 0)) > 0 ? '.cal-day-list' : '.cal-undated-list';
  const card = page.locator(`${scopeSel} .note-card`).nth(idx);
  await card.locator('.checkbox, [role="checkbox"]').first().click({ timeout: 5000 });
  await sleep(300);
}

/* ============================ 标题栏按钮 / 对话框 / 气泡 / 快速新建 ============================ */

async function clickTitlebarQuick(page) {
  await click(
    page,
    ['#titleQuickBtn', '.titlebar button[aria-label="快速新建"]', '.titlebar button:has-text("快速新建")', '.quick-btn'],
    { label: '标题栏快速新建按钮' }
  );
}

async function clickPinButton(page) {
  await click(page, ['#btnPin', '.titlebar button[aria-label*="置顶"]', '.pin-btn'], { label: '标题栏 Pin 按钮' });
  await sleep(220);
}

async function clickMinimize(page) {
  await click(
    page,
    ['#btnMin', '.titlebar button[aria-label*="最小化"]', '.win-controls button[aria-label*="最小化"]', '.win-btn:not(.pin-btn):not(.close)'],
    { label: '标题栏最小化按钮' }
  );
  await sleep(220);
}

async function clickClose(page) {
  await click(
    page,
    ['#btnClose', '.titlebar .win-btn.close', '.win-controls button[aria-label*="关闭"]', '.win-btn.close'],
    { label: '标题栏关闭按钮' }
  );
  await sleep(220);
}

async function getPinState(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('#btnPin, .pin-btn, .titlebar button[aria-label*="置顶"]');
    const btnStyle = btn ? getComputedStyle(btn) : null;
    const appWin = document.querySelector('#appWindow, .app-window');
    const frame = document.querySelector('#windowFrame, .window-frame');
    const appStyle = appWin ? getComputedStyle(appWin) : null;
    const frameStyle = frame ? getComputedStyle(frame) : null;
    const pinnedEls = [
      document.querySelector('.is-pinned'),
      document.querySelector('.pinned'),
      document.querySelector('[data-pinned="true"]'),
      document.body.classList.contains('is-pinned') ? document.body : null,
    ].filter(Boolean);
    const shadows = [appStyle, frameStyle]
      .filter(Boolean)
      .map((s) => s.boxShadow || '');
    const highlight =
      pinnedEls.length > 0 ||
      shadows.some((s) => /244,\s*199,\s*107|#f4c76b/i.test(s)) ||
      (btn ? /on|active|pinned/.test(String(btn.className || '')) : false);
    return {
      ariaPressed: btn ? btn.getAttribute('aria-pressed') : null,
      btnClass: btn ? String(btn.className || '') : '',
      btnBg: btnStyle ? btnStyle.backgroundColor : null,
      btnColor: btnStyle ? btnStyle.color : null,
      appClass: appWin ? String(appWin.className || '') : '',
      frameClass: frame ? String(frame.className || '') : '',
      appShadow: appStyle ? appStyle.boxShadow : null,
      frameShadow: frameStyle ? frameStyle.boxShadow : null,
      pinnedElsClasses: pinnedEls.map((el) => String(el.className || '')),
      highlight,
    };
  });
}

const SEL_DIALOG = ['#dialogPanel', '.dialog-panel', '[role="dialog"].dialog-panel'];

async function getDialogState(page) {
  return page.evaluate(() => {
    const overlay = document.querySelector('#dialogOverlay, .overlay:not([hidden])');
    const panel = document.querySelector('#dialogPanel, .dialog-panel');
    const visible = (el) => {
      if (!el) return false;
      if (el.hidden) return false;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };
    if (!panel || !visible(panel)) return { open: false };
    const title = panel.querySelector('h1, h2, h3');
    const checkbox = panel.querySelector('input[type="checkbox"], #trayDontAsk');
    const buttons = Array.from(panel.querySelectorAll('button')).map((b) => ({
      text: (b.innerText || '').trim(),
      action: b.getAttribute('data-dialog-action'),
      aria: b.getAttribute('aria-label'),
    }));
    return {
      open: true,
      title: title ? (title.innerText || '').trim() : '',
      text: (panel.innerText || '').trim().replace(/\s+/g, ' '),
      buttons,
      hasCheckbox: !!checkbox,
      checkboxChecked: checkbox ? !!checkbox.checked : null,
      checkboxLabel: (() => {
        const label = checkbox ? checkbox.closest('label') : null;
        return label ? (label.innerText || '').trim() : '';
      })(),
    };
  });
}

async function waitForDialog(page, { timeout = 5000, title = '' } = {}) {
  return waitUntil(
    async () => {
      const state = await getDialogState(page);
      if (!state.open) return null;
      if (title && !state.title.includes(title) && !state.text.includes(title)) return null;
      return state;
    },
    { timeout, interval: 90, label: `对话框出现${title ? `「${title}」` : ''}` }
  );
}

async function waitForDialogGone(page, { timeout = 4000 } = {}) {
  return waitUntil(
    async () => {
      const state = await getDialogState(page);
      return state.open ? null : true;
    },
    { timeout, interval: 90, label: '对话框关闭' }
  );
}

async function clickDialogAction(page, action, labelCandidates) {
  const byAction = `[data-dialog-action="${action}"]`;
  const candidates = [byAction, ...(labelCandidates || []).map((t) => `#dialogPanel button:has-text("${t}")`), ...(labelCandidates || []).map((t) => `button:has-text("${t}")`)];
  await click(page, candidates, { label: `对话框按钮 ${action}` });
}

async function dialogMinimizeToTray(page) {
  await clickDialogAction(page, 'trayOk', ['最小化到托盘']);
  await sleep(200);
}

async function dialogQuit(page) {
  await clickDialogAction(page, 'quit', ['退出应用']);
  await sleep(200);
}

async function dialogDeleteConfirm(page) {
  await clickDialogAction(page, 'delete', ['删除待办']);
  await sleep(200);
}

async function dialogCancel(page) {
  await clickDialogAction(page, 'cancel', ['取消']);
  await sleep(150);
}

async function setDialogDontAsk(page, checked) {
  const loc = await firstVisible(
    page,
    ['#dialogPanel #trayDontAsk', '#trayDontAsk', '#dialogPanel input[type="checkbox"]', '#dialogPanel label:has-text("不再提示") input'],
    { timeout: 3000, label: '不再提示复选框' }
  );
  if (checked) await loc.check({ timeout: 3000 });
  else await loc.uncheck({ timeout: 3000 });
  await sleep(100);
}

async function closeDialogViaEsc(page) {
  await press(page, 'Escape');
  await waitForDialogGone(page, { timeout: 3000 });
}

/* -------- 气泡窗口 -------- */

async function clickBubbleOpen(bubblePage) {
  await click(bubblePage, ['#restOpen', '#bubbleOpen', 'button:has-text("打开主窗口")'], { label: '气泡打开主窗口按钮' });
  await sleep(250);
}

async function clickBubbleQuick(bubblePage) {
  await click(bubblePage, ['#restQuick', '#bubbleQuick', 'button:has-text("快速新建")'], { label: '气泡快速新建按钮' });
  await sleep(250);
}

async function getBubbleState(bubblePage) {
  return bubblePage.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };
    const buttons = Array.from(document.querySelectorAll('button'))
      .filter(visible)
      .map((b) => ({ text: (b.innerText || '').trim(), aria: b.getAttribute('aria-label') }));
    return {
      text: (document.body.innerText || '').trim().replace(/\s+/g, ' '),
      buttons,
      htmlFont: document.documentElement.getAttribute('data-font'),
    };
  });
}

/* -------- 快速新建窗口 -------- */

const SEL_QUICK_TEXTAREA = ['#quickBody', 'textarea.capture-input', 'textarea[aria-label="待办内容"]', 'textarea[placeholder="记下要做的事…"]', 'textarea'];

async function waitQuickReady(quickPage) {
  await quickPage.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
  await firstVisible(quickPage, SEL_QUICK_TEXTAREA, { timeout: 8000, label: '快速新建输入框' });
  await quickPage.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve())).catch(() => {});
  await sleep(180);
  await installToastObserver(quickPage);
}

async function quickFill(quickPage, text) {
  return fill(quickPage, SEL_QUICK_TEXTAREA, text, { label: '快速新建输入框' });
}

async function quickSaveClick(quickPage) {
  await click(quickPage, ['#quickSave', '.capture-foot button:has-text("保存")', 'button:has-text("保存")'], {
    label: '快速新建保存按钮',
  });
  await sleep(150);
}

async function quickCancelClick(quickPage) {
  await click(quickPage, ['#quickCancel', '.capture-foot button:has-text("取消")', 'button:has-text("取消")'], {
    label: '快速新建取消按钮',
  });
  await sleep(150);
}

async function quickCtrlEnter(quickPage) {
  const ta = await firstVisible(quickPage, SEL_QUICK_TEXTAREA, { timeout: 4000 });
  await ta.click({ timeout: 3000 }).catch(() => {});
  await quickPage.keyboard.press('Control+Enter');
  await sleep(220);
}

async function quickEsc(quickPage) {
  try {
    await quickPage.bringToFront();
  } catch (_) {
    // ignore
  }
  await quickPage.keyboard.press('Escape');
  await sleep(220);
}

async function quickGetState(quickPage) {
  return quickPage.evaluate(() => {
    const ta = document.querySelector('#quickBody, textarea.capture-input, textarea');
    const err = document.querySelector('#quickError, .capture-error');
    const errVisible = !!(err && !err.hidden && getComputedStyle(err).display !== 'none' && (err.innerText || '').trim());
    const chipEls = Array.from(document.querySelectorAll('#quickTagList .pick-chip, .capture-tags [data-quick-tag]'));
    const chips = chipEls.map((el) => ({
      name: (el.innerText || '').trim(),
      on: el.classList.contains('on') || el.getAttribute('aria-pressed') === 'true',
    }));
    const countEl = document.querySelector('#quickTagCount, .quick-tag-count');
    return {
      value: ta ? ta.value : null,
      error: errVisible ? (err.innerText || '').trim() : '',
      chips,
      countText: countEl ? (countEl.innerText || '').trim() : '',
      text: (document.body.innerText || '').trim().replace(/\s+/g, ' '),
      htmlFont: document.documentElement.getAttribute('data-font'),
      kbdCount: document.querySelectorAll('kbd').length,
    };
  });
}

async function quickCreateDraftTag(quickPage, name) {
  await click(quickPage, ['#quickNewTagBtn', 'button:has-text("新建标签")', '.capture-tags .dashed'], {
    label: '快速新建标签按钮',
  });
  await fill(quickPage, ['#quickNewTagInput', '.quick-newtag-row input', 'input[placeholder="新标签名"]'], name, {
    label: '快速新建新标签输入框',
  });
  await click(quickPage, ['#quickNewTagCreate', '.quick-newtag-row button:has-text("添加")', 'button:has-text("添加")'], {
    label: '快速新建添加标签按钮',
  });
  await sleep(220);
}

async function quickSelectTag(quickPage, name) {
  const idx = await quickPage.evaluate((wanted) => {
    const els = Array.from(document.querySelectorAll('#quickTagList .pick-chip, .capture-tags [data-quick-tag]'));
    return els.findIndex((el) => (el.innerText || '').includes(wanted));
  }, name);
  if (idx < 0) throw new Error(`快速新建浮窗未找到标签「${name}」`);
  const chip = quickPage.locator('#quickTagList .pick-chip, .capture-tags [data-quick-tag]').nth(idx);
  await chip.click({ timeout: 5000 });
  await sleep(180);
}

module.exports = {
  sleep,
  waitUntil,
  firstVisible,
  isVisible,
  waitGone,
  click,
  fill,
  press,
  textOf,
  bodyText,
  waitText,
  waitTextRegex,
  installToastObserver,
  clearToasts,
  getToasts,
  waitForToast,
  waitMainReady,
  waitScreen,
  clickNewButton,
  auditInfoSubtraction,
  auditFonts,
  getListCards,
  getListSections,
  waitForCardTitle,
  waitForListCount,
  ensureCompletedExpanded,
  clickCardByTitle,
  clickCardCheckboxByTitle,
  clickNavView,
  waitEditorReady,
  getEditorStatus,
  waitEditorStatus,
  waitEditorSaved,
  observeEditorSavingAndSaved,
  getEditorState,
  fillEditorTitle,
  fillEditorBody,
  backFromEditor,
  cancelDraft,
  openDatePopover,
  closeDatePopoverIfOpen,
  chooseDateQuick,
  chooseDateSpecific,
  setDateOnEditingNote,
  openTagPopover,
  closeTagPopoverIfOpen,
  createTagInPopover,
  toggleExistingTagInPopover,
  getTagPickState,
  unbindTagInEditor,
  getTagStrip,
  clickTagFilter,
  createTagFromSideInput,
  openSettings,
  closeSettings,
  getSettingsState,
  clickFontChoice,
  toggleTrayTipSwitch,
  openCalendar,
  closeCalendar,
  ensureCalendarMonth,
  clickCalendarDay,
  switchCalendarMode,
  getCalendarState,
  calendarNewFromDayPanel,
  calendarNewUndated,
  completeCalendarCardByTitle,
  clickTitlebarQuick,
  clickPinButton,
  clickMinimize,
  clickClose,
  getPinState,
  getDialogState,
  waitForDialog,
  waitForDialogGone,
  clickDialogAction,
  dialogMinimizeToTray,
  dialogQuit,
  dialogDeleteConfirm,
  dialogCancel,
  setDialogDontAsk,
  closeDialogViaEsc,
  clickBubbleOpen,
  clickBubbleQuick,
  getBubbleState,
  waitQuickReady,
  quickFill,
  quickSaveClick,
  quickCancelClick,
  quickCtrlEnter,
  quickEsc,
  quickGetState,
  quickCreateDraftTag,
  quickSelectTag,
};
