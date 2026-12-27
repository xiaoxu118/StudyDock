(function () {
  'use strict';

  const { ICON, paintStatic } = window.SDIcons;
  const U = window.SDUtils;
  const {
    TAG_LIMIT,
    TAG_NAME_MAX,
    TAG_COLORS,
    pad,
    dateKeyOf,
    todayKey,
    parseKey,
    addDaysKey,
    fmtDateFull,
    fmtCardDate,
    fmtTime,
    esc,
    chars,
    clip,
    clipLen,
    uid,
    byUpdated,
    colorOf,
    tagVars,
    validDateKey
  } = U;

  const api = window.StudyDock;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  /* ================= state ================= */

  function emptyData() {
    return {
      seq: 0,
      tags: [],
      notes: [],
      view: 'all',
      selectedId: null,
      completedOpen: true,
      settings: { trayTipDismissed: false, fontStyle: 'cute' },
      search: '',
      draft: null
    };
  }

  function normalizeClientState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyData();
    const tags = [];
    const tagIds = new Set();
    (Array.isArray(raw.tags) ? raw.tags : []).forEach((t) => {
      if (!t || typeof t !== 'object') return;
      const name = String(t.name == null ? '' : t.name).trim();
      if (!name) return;
      let id = typeof t.id === 'string' && t.id ? t.id : uid('t');
      if (tagIds.has(id)) id = uid('t');
      if (tagIds.has(id)) return;
      tagIds.add(id);
      let color = Number.isInteger(t.color) ? t.color : 0;
      color = ((color % TAG_COLORS.length) + TAG_COLORS.length) % TAG_COLORS.length;
      tags.push({ id, name, color });
    });

    const notes = [];
    const noteIds = new Set();
    (Array.isArray(raw.notes) ? raw.notes : []).forEach((n) => {
      if (!n || typeof n !== 'object') return;
      let id = typeof n.id === 'string' && n.id ? n.id : uid('n');
      if (noteIds.has(id)) id = uid('n');
      if (noteIds.has(id)) return;
      noteIds.add(id);
      const bound = [];
      if (Array.isArray(n.tagIds)) {
        n.tagIds.forEach((tid) => {
          if (typeof tid === 'string' && tagIds.has(tid) && !bound.includes(tid) && bound.length < TAG_LIMIT) {
            bound.push(tid);
          }
        });
      }
      const createdAt = typeof n.createdAt === 'number' && Number.isFinite(n.createdAt) && n.createdAt > 0 ? n.createdAt : Date.now();
      let updatedAt = typeof n.updatedAt === 'number' && Number.isFinite(n.updatedAt) && n.updatedAt > 0 ? n.updatedAt : createdAt;
      if (updatedAt < createdAt) updatedAt = createdAt;
      notes.push({
        id,
        title: typeof n.title === 'string' ? n.title : '',
        body: typeof n.body === 'string' ? n.body : '',
        tagIds: bound,
        dateKey: validDateKey(n.dateKey),
        pinned: !!n.pinned,
        completed: !!n.completed,
        createdAt,
        updatedAt
      });
    });

    let view = typeof raw.view === 'string' ? raw.view : 'all';
    const validView =
      view === 'all' ||
      view === 'pinned' ||
      view === 'completed' ||
      (view.indexOf('tag:') === 0 && tagIds.has(view.slice(4)));
    if (!validView) view = 'all';

    let selectedId = typeof raw.selectedId === 'string' ? raw.selectedId : null;
    if (selectedId && !noteIds.has(selectedId)) selectedId = null;

    const rs = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    return {
      seq: Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0,
      tags,
      notes,
      view,
      selectedId,
      completedOpen: raw.completedOpen !== false,
      settings: {
        trayTipDismissed: !!rs.trayTipDismissed,
        fontStyle: rs.fontStyle === 'system' ? 'system' : 'cute'
      },
      search: '',
      draft: null
    };
  }

  let state = emptyData();
  let ui = {
    screen: 'list',
    detailFrom: 'list',
    tagPopover: false,
    datePopover: false,
    dateYear: new Date().getFullYear(),
    dateMonth: new Date().getMonth(),
    calMode: 'month',
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    calSelected: '',
    dialog: null
  };
  let saveTimer = null;
  let listTimer = null;
  let toastTimer = null;
  let pendingSaveChain = Promise.resolve();
  let remoteSyncChain = Promise.resolve();
  let pinnedState = false;
  let isHiddenInTray = false;
  let pendingSelectOnShow = null;

  const getNote = (id) => state.notes.find((n) => n.id === id) || null;
  const getTag = (id) => state.tags.find((t) => t.id === id) || null;

  function resetCalendarDefaults() {
    const d = new Date();
    ui.calMode = 'month';
    ui.calYear = d.getFullYear();
    ui.calMonth = d.getMonth();
    ui.calSelected = dateKeyOf(d);
    ui.dateYear = ui.calYear;
    ui.dateMonth = ui.calMonth;
  }

  function applyFontPreference() {
    const f = state && state.settings && state.settings.fontStyle === 'system' ? 'system' : 'cute';
    document.documentElement.setAttribute('data-font', f);
  }

  /* ================= persistence (IPC) ================= */

  function snapshotData() {
    return {
      seq: state.seq,
      tags: state.tags,
      notes: state.notes,
      view: state.view,
      selectedId: state.selectedId,
      completedOpen: state.completedOpen,
      settings: state.settings
    };
  }

  function trackRemoteSync(task) {
    const p = remoteSyncChain
      .catch(() => {})
      .then(task)
      .catch((err) => {
        console.error('[app] sync failed:', err && err.message);
      });
    remoteSyncChain = p;
    return p;
  }

  function persist() {
    pendingSaveChain = pendingSaveChain
      .catch(() => false)
      .then(() => remoteSyncChain.catch(() => {}))
      .then(() => api.saveData(snapshotData()))
      .then((res) => {
        if (!res || !res.ok) return false;
        return true;
      })
      .catch((err) => {
        console.error('[app] save failed:', err && err.message);
        return false;
      });
    return pendingSaveChain;
  }

  function flushSave() {
    const hadTimer = !!saveTimer;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (listTimer) {
      clearTimeout(listTimer);
      listTimer = null;
    }
    const noteId = !state.draft && state.selectedId ? state.selectedId : null;
    const p = persist();
    if (hadTimer && noteId) {
      p.then((ok) => {
        if (!ok) return;
        if (state.selectedId === noteId && !state.draft && $('#edStatus')) {
          const n = getNote(noteId);
          if (n) setEdStatus('saved', n.updatedAt);
        }
      });
    }
    return p;
  }

  function setEdStatus(kind) {
    const el = $('#edStatus');
    if (!el) return;
    if (kind === 'saving') el.innerHTML = savingStatusHTML();
    else if (kind === 'saved') el.innerHTML = savedStatusHTML();
    else if (kind === 'draft') el.innerHTML = draftStatusHTML();
  }

  function scheduleSave(note) {
    setEdStatus('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persist().then((ok) => {
        if (!ok) return;
        if (state.selectedId === note.id && !state.draft && $('#edStatus')) {
          setEdStatus('saved');
        }
      });
    }, 420);
  }

  /* ================= text helpers ================= */

  function noteTitleText(note) {
    const t = note.title.trim();
    if (t) return t;
    const first = (note.body.split(/\r?\n/).find((l) => l.trim()) || '').trim().replace(/\s+/g, ' ');
    if (!first) return '未命名待办';
    return clip(first, 20);
  }

  function excerptFor(note, q) {
    const hasTitle = note.title.trim().length > 0;
    let base;
    if (hasTitle) {
      base = note.body;
    } else {
      const lines = note.body.split(/\r?\n/);
      const idx = lines.findIndex((l) => l.trim());
      base = idx === -1 ? '' : lines.slice(idx + 1).join(' ');
    }
    base = base.replace(/\s+/g, ' ').trim();
    if (q) {
      const lq = q.toLowerCase();
      const titleText = noteTitleText(note).toLowerCase();
      if (base.toLowerCase().indexOf(lq) === -1 && note.body.toLowerCase().indexOf(lq) !== -1 && titleText.indexOf(lq) === -1) {
        base = note.body.replace(/\s+/g, ' ').trim();
      }
      const i = base.toLowerCase().indexOf(lq);
      if (i > 26) base = '…' + base.slice(i - 16);
    }
    return clipLen(base, 110);
  }

  function highlight(text, q) {
    if (!q) return esc(text);
    const lower = text.toLowerCase();
    const lq = q.toLowerCase();
    if (!lq) return esc(text);
    let out = '';
    let i = 0;
    while (true) {
      const idx = lower.indexOf(lq, i);
      if (idx === -1) {
        out += esc(text.slice(i));
        break;
      }
      out += esc(text.slice(i, idx)) + '<mark>' + esc(text.slice(idx, idx + lq.length)) + '</mark>';
      i = idx + lq.length;
    }
    return out;
  }

  function matchesQuery(note, q) {
    const lq = q.toLowerCase();
    if ((note.title || '').toLowerCase().indexOf(lq) !== -1) return true;
    if ((note.body || '').toLowerCase().indexOf(lq) !== -1) return true;
    for (const id of note.tagIds) {
      const t = getTag(id);
      if (t && t.name.toLowerCase().indexOf(lq) !== -1) return true;
    }
    return false;
  }

  function getSections() {
    const q = state.search.trim();
    const view = state.view;
    let pool;
    if (view === 'pinned') pool = state.notes.filter((n) => n.pinned && !n.completed);
    else if (view === 'completed') pool = state.notes.filter((n) => n.completed);
    else if (view.indexOf('tag:') === 0) {
      const tid = view.slice(4);
      pool = state.notes.filter((n) => n.tagIds.indexOf(tid) !== -1);
    } else pool = state.notes.slice();
    if (q) pool = pool.filter((n) => matchesQuery(n, q));
    const completed = pool.filter((n) => n.completed).sort(byUpdated);
    const active = pool.filter((n) => !n.completed);
    const pinned = active.filter((n) => n.pinned).sort(byUpdated);
    const rest = active.filter((n) => !n.pinned).sort(byUpdated);
    return { pinned, rest, completed, total: pool.length, q, view };
  }

  function visibleIds(sec) {
    return sec.pinned.concat(sec.rest, sec.completed).map((n) => n.id);
  }

  /* ================= fragment rendering ================= */

  function emptyAllHTML() {
    return (
      '<div class="empty empty-hero">' +
      '<svg class="empty-illust" viewBox="0 0 140 112" fill="none" aria-hidden="true">' +
      '<ellipse cx="72" cy="101" rx="44" ry="6.5" fill="#F1E2CB"/>' +
      '<g transform="rotate(-7 62 60)">' +
      '<rect x="26" y="30" width="66" height="64" rx="16" fill="#FFE9D8" stroke="#EBCBA9" stroke-width="2"/>' +
      '</g>' +
      '<g transform="rotate(2 78 58)">' +
      '<rect x="42" y="18" width="72" height="76" rx="19" fill="#FFFDF8" stroke="#E2D1B8" stroke-width="2.4"/>' +
      '<rect x="64" y="9" width="28" height="14" rx="6" fill="#F4C76B" opacity=".9"/>' +
      '<circle cx="63" cy="53" r="3.1" fill="#3D3A35"/>' +
      '<circle cx="64" cy="52" r="1" fill="#fff"/>' +
      '<circle cx="87" cy="53" r="3.1" fill="#3D3A35"/>' +
      '<circle cx="88" cy="52" r="1" fill="#fff"/>' +
      '<ellipse cx="54" cy="61" rx="4.2" ry="2.6" fill="#F6A6A0" opacity=".7"/>' +
      '<ellipse cx="96" cy="61" rx="4.2" ry="2.6" fill="#F6A6A0" opacity=".7"/>' +
      '<path d="M68 63.5c2 3 5 4.5 7.5 4.5s5.5-1.5 7.5-4.5" stroke="#3D3A35" stroke-width="2.4" stroke-linecap="round"/>' +
      '<rect x="54" y="78" width="28" height="5.5" rx="2.75" fill="#DCEFE8"/>' +
      '<rect x="86" y="78" width="14" height="5.5" rx="2.75" fill="#F1E2CB"/>' +
      '</g>' +
      '<circle cx="104" cy="81" r="15" fill="#3E9B82" stroke="#FFFDF8" stroke-width="3.5"/>' +
      '<path d="M97.5 81.3l4.4 4.4 8.3-9" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M25 22l1.9 4.4 4.4 1.9-4.4 1.9L25 34.6l-1.9-4.4L18.7 28.3l4.4-1.9L25 22z" fill="#F4C76B"/>' +
      '<circle cx="118" cy="30" r="3.4" fill="#BFE4D7"/>' +
      '<circle cx="15" cy="70" r="2.6" fill="#F8CBA8"/>' +
      '</svg>' +
      '<h3>还没有待办</h3>' +
      '<div class="empty-actions">' +
      '<button class="btn primary" data-empty-action="new">' + ICON.plus + '<span>新建待办</span></button>' +
      '</div>' +
      '</div>'
    );
  }

  function emptySearchHTML(sec) {
    return (
      '<div class="empty">' +
      '<div class="empty-ico">' + ICON.search + '</div>' +
      '<h3>没有找到「' + esc(sec.q) + '」</h3>' +
      '<div class="empty-action"><button class="btn ghost" data-clear-search="1">清空搜索</button></div>' +
      '</div>'
    );
  }

  function emptySimpleHTML(iconName, titleHtml, btnLabel, btnAttr) {
    return (
      '<div class="empty">' +
      '<div class="empty-ico">' + ICON[iconName] + '</div>' +
      '<h3>' + titleHtml + '</h3>' +
      '<div class="empty-action"><button class="btn ghost" ' + btnAttr + '>' + esc(btnLabel) + '</button></div>' +
      '</div>'
    );
  }

  function emptyCalHTML(title, label, attr) {
    return '<div class="cal-empty"><strong>' + title + '</strong><button class="btn ghost sm" ' + attr + '>' + label + '</button></div>';
  }

  function cardHTML(note, opts) {
    opts = opts || {};
    const q = state.search.trim();
    const title = noteTitleText(note);
    const excerpt = excerptFor(note, q);
    const selected = state.selectedId === note.id && !state.draft;
    const dateBadge = !opts.slim && note.dateKey
      ? '<span class="card-date" title="日期">' + ICON.calendar + '<span>' + esc(fmtCardDate(note.dateKey)) + '</span></span>'
      : '';
    const tags = note.tagIds
      .map(getTag)
      .filter(Boolean)
      .map((t) => '<span class="tag-chip" style="' + tagVars(t) + '">' + highlight(t.name, q) + '</span>')
      .join('');
    const isDone = note.completed;
    const meta = opts.slim ? tags : dateBadge + tags + '<span class="card-time">' + fmtTime(note.updatedAt) + '</span>';
    return (
      '<div class="note-card' + (selected ? ' selected' : '') + (isDone ? ' done' : '') + '" data-id="' + note.id + '" tabindex="0" role="button" aria-pressed="' + selected + '" aria-label="' + esc(title) + '">' +
      '<button class="checkbox' + (isDone ? ' checked' : '') + '" data-check="' + note.id + '" role="checkbox" aria-checked="' + isDone + '" aria-label="' + (isDone ? '标记为未完成' : '标记为已完成') + '" title="' + (isDone ? '标记为未完成' : '标记为已完成') + '">' + ICON.check + '</button>' +
      '<div class="card-main">' +
      '<div class="card-top"><div class="card-title">' + highlight(title, q) + '</div>' + (note.pinned && !isDone ? '<span class="card-pin" title="已置顶">' + ICON.pin + '</span>' : '') + '</div>' +
      (excerpt && !opts.slim ? '<div class="card-excerpt">' + highlight(excerpt, q) + '</div>' : '') +
      (meta ? '<div class="card-meta">' + meta + '</div>' : '') +
      '</div>' +
      '</div>'
    );
  }

  /* ================= list rendering ================= */

  function syncSearchUI() {
    const inp = $('#searchInput');
    if (inp && inp.value !== state.search) inp.value = state.search;
    const clear = $('#searchClear');
    if (clear) clear.hidden = !state.search;
  }

  function listBodyHTML() {
    const sec = getSections();
    const q = sec.q;
    const view = sec.view;
    if (sec.total === 0) {
      if (q) return emptySearchHTML(sec);
      if (view === 'all') return emptyAllHTML();
      if (view === 'pinned') return emptySimpleHTML('pin', '还没有置顶的待办', '查看全部待办', 'data-empty-action="all"');
      if (view === 'completed') return emptySimpleHTML('check-circle', '还没有完成的待办', '回到全部待办', 'data-empty-action="all"');
      if (view.indexOf('tag:') === 0) {
        const t = getTag(view.slice(4));
        return emptySimpleHTML('tag', '「' + esc(t ? t.name : '标签') + '」下还没有待办', '新建一条', 'data-empty-action="new-tag"');
      }
    }
    let html = '';
    if (view === 'pinned') {
      html +=
        '<div class="list-section-head">' + ICON.pin + '<span>置顶</span><span class="sec-count">' + sec.pinned.length + '</span></div>' +
        '<div class="cards">' + sec.pinned.map((n) => cardHTML(n)).join('') + '</div>';
      return html;
    }
    if (view === 'completed') {
      html += '<div class="cards">' + sec.completed.map((n) => cardHTML(n)).join('') + '</div>';
      return html;
    }
    if (sec.pinned.length) {
      html +=
        '<div class="list-section-head">' + ICON.pin + '<span>置顶</span><span class="sec-count">' + sec.pinned.length + '</span></div>' +
        '<div class="cards">' + sec.pinned.map((n) => cardHTML(n)).join('') + '</div>';
    }
    if (sec.rest.length) {
      html +=
        '<div class="list-section-head"><span>待办</span><span class="sec-count">' + sec.rest.length + '</span></div>' +
        '<div class="cards">' + sec.rest.map((n) => cardHTML(n)).join('') + '</div>';
    }
    if (sec.completed.length) {
      html +=
        '<button class="list-section-head' + (state.completedOpen ? '' : ' collapsed') + '" data-toggle-completed="1" aria-expanded="' + state.completedOpen + '">' +
        ICON['check-circle'] + '<span>已完成</span><span class="sec-count">' + sec.completed.length + '</span><span class="chev">' + ICON['chevron-down'] + '</span></button>';
      if (state.completedOpen) html += '<div class="cards">' + sec.completed.map((n) => cardHTML(n)).join('') + '</div>';
    }
    if (!html.trim()) return emptyAllHTML();
    return html;
  }

  function renderList(opts) {
    opts = opts || {};
    const body = $('#listBody');
    if (!body) return;
    const sc = opts.reset ? 0 : body.scrollTop;
    body.innerHTML = listBodyHTML();
    body.scrollTop = sc;
    if (opts.reveal) {
      const el = body.querySelector('.note-card.selected');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    }
    syncSearchUI();
  }

  function renderNavAndTags() {
    const counts = {
      all: state.notes.length,
      pinned: state.notes.filter((n) => n.pinned && !n.completed).length,
      completed: state.notes.filter((n) => n.completed).length
    };
    $$('#sideNav .seg-tab').forEach((btn) => {
      const v = btn.dataset.view;
      btn.classList.toggle('active', ui.screen === 'list' && state.view === v);
      const c = btn.querySelector('.seg-count');
      if (c) c.textContent = counts[v];
    });
    const strip = $('#tagStrip');
    if (!strip) return;
    let html = state.tags
      .map((t) => {
        const cnt = state.notes.filter((n) => n.tagIds.indexOf(t.id) !== -1).length;
        const active = state.view === 'tag:' + t.id;
        return (
          '<button class="tag-filter' + (active ? ' active' : '') + '" data-tag="' + t.id + '" title="' + esc(t.name) + '（' + cnt + ' 条）" style="' + (active ? tagVars(t) : '') + '">' +
          '<span class="dot" style="background:' + colorOf(t).dot + '"></span>' +
          '<span>' + esc(t.name) + '</span>' +
          '<span class="cnt">' + cnt + '</span>' +
          '</button>'
        );
      })
      .join('');
    html += '<button class="tag-add" data-add-tag="1" title="新建标签">' + ICON.plus + '<span>新建标签</span></button>';
    strip.innerHTML = html;
    if (state.view.indexOf('tag:') === 0) {
      const activeEl = strip.querySelector('.tag-filter.active');
      if (activeEl && activeEl.scrollIntoView) {
        try {
          activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest' });
        } catch (_) {
          /* ignore */
        }
      }
    }
  }

  /* ================= detail (editor) view ================= */

  function draftStatusHTML() {
    return '<span class="status-draft"><span class="dot"></span>未保存</span>';
  }
  function savingStatusHTML() {
    return '<span class="status-saving"><span class="spinner"></span><span>正在保存…</span></span>';
  }
  function savedStatusHTML() {
    return '<span class="status-saved">' + ICON['check-circle'] + '<span>已保存</span></span>';
  }

  function editorEmptyHTML() {
    return (
      '<div class="detail-head"><button class="back-btn" id="edBackBtn">' + ICON['chevron-left'] + '<span>返回</span></button><div class="editor-status"></div></div>' +
      '<div class="editor-empty">' +
      '<div class="ee-art">' + ICON.fileText + '</div>' +
      '<h3>没有选中的待办</h3>' +
      '<button class="btn ghost sm" data-back-list="1">' + ICON['chevron-left'] + '<span>返回列表</span></button>' +
      '</div>'
    );
  }

  function editableChipHTML(t) {
    return (
      '<span class="tag-chip editable" style="' + tagVars(t) + '"><span class="dot"></span><span>' + esc(t.name) + '</span>' +
      '<button class="chip-x" data-unbind="' + t.id + '" title="移除标签" aria-label="移除标签 ' + esc(t.name) + '">' + ICON.x + '</button></span>'
    );
  }

  function tagPopListHTML(target) {
    if (!state.tags.length) return '<div class="pop-empty">暂无标签</div>';
    return state.tags
      .map((t) => {
        const on = target.tagIds.indexOf(t.id) !== -1;
        const cnt = state.notes.filter((n) => n.tagIds.indexOf(t.id) !== -1).length;
        return (
          '<button class="pop-tag' + (on ? ' on' : '') + '" data-pick-tag="' + t.id + '" style="' + tagVars(t) + '">' +
          '<span class="dot" style="background:var(--tag-dot)"></span>' +
          '<span class="pop-tag-name">' + esc(t.name) + '</span>' +
          '<span class="pop-tag-count">' + cnt + ' 条</span>' +
          '<span class="pop-tag-check">' + (on ? ICON.check : '') + '</span>' +
          '</button>'
        );
      })
      .join('');
  }

  function tagPopoverHTML(cur) {
    return (
      '<div class="tag-popover" id="tagPopover" role="dialog" aria-label="添加标签">' +
      '<div class="pop-head"><span>选择标签</span><span class="pop-count" id="tagPickCount">' + cur.tagIds.length + '/' + TAG_LIMIT + '</span></div>' +
      '<div class="pop-list" id="tagPickList">' + tagPopListHTML(cur) + '</div>' +
      '<div class="pop-new">' +
      '<input id="tagNewInput" placeholder="新标签名" autocomplete="off" aria-label="新建标签">' +
      '<button class="btn primary sm" id="tagCreateBtn">创建</button>' +
      '</div>' +
      '<div class="field-error" id="tagPickError" hidden></div>' +
      '</div>'
    );
  }

  function currentEditing() {
    if (state.draft) {
      return {
        note: null,
        draft: state.draft,
        tagIds: state.draft.tagIds,
        title: state.draft.title,
        body: state.draft.body
      };
    }
    const n = state.selectedId ? getNote(state.selectedId) : null;
    if (!n) return null;
    return { note: n, draft: null, tagIds: n.tagIds, title: n.title, body: n.body };
  }

  function editingDateKey(cur) {
    return cur.draft ? cur.draft.dateKey || null : cur.note.dateKey || null;
  }

  function dateChipInner(key) {
    return ICON.calendar + '<span>' + esc(key ? fmtDateFull(key) : '添加日期') + '</span>';
  }

  function dateChipHTML(key) {
    return (
      '<button class="date-chip' + (key ? ' set' : '') + '" id="edDateBtn" title="设置日期" aria-label="' +
      (key ? '日期：' + esc(fmtDateFull(key)) + '，点击修改' : '添加日期') + '">' + dateChipInner(key) + '</button>'
    );
  }

  function updateDateChip() {
    const cur = currentEditing();
    if (!cur) return;
    const btn = $('#edDateBtn');
    if (!btn) return;
    const key = editingDateKey(cur);
    btn.classList.toggle('set', !!key);
    btn.innerHTML = dateChipInner(key);
    btn.setAttribute('aria-label', key ? '日期：' + fmtDateFull(key) + '，点击修改' : '添加日期');
  }

  function renderEditor() {
    const pane = $('#editorPane');
    if (!pane) return;
    const cur = currentEditing();
    if (!cur) {
      pane.innerHTML = editorEmptyHTML();
      return;
    }
    const isDraft = !!cur.draft;
    const note = cur.note;
    const tagsHtml = cur.tagIds.map(getTag).filter(Boolean).map(editableChipHTML).join('');
    const pinLabel = note && note.pinned ? '已置顶' : '置顶';
    const doneLabel = note && note.completed ? '已完成' : '完成';
    const pinTitle = note && note.completed ? '已完成的待办不参与置顶' : note && note.pinned ? '取消置顶' : '置顶到列表最前';
    pane.innerHTML =
      '<div class="detail-head">' +
      '<button class="back-btn" id="edBackBtn" title="' + (isDraft ? '取消' : '返回') + '">' + ICON['chevron-left'] + '<span>' + (isDraft ? '取消' : '返回') + '</span></button>' +
      '<div class="editor-status" id="edStatus">' + (isDraft ? draftStatusHTML() : savedStatusHTML()) + '</div>' +
      '<div class="editor-head-actions" id="edEditorActions"' + (isDraft ? ' hidden' : '') + '>' +
      '<button class="tool-btn' + (note && note.pinned ? ' active' : '') + '" id="edPinBtn"' + (note && note.completed ? ' disabled' : '') + ' title="' + pinTitle + '">' + ICON.pin + '<span>' + pinLabel + '</span></button>' +
      '<button class="tool-btn' + (note && note.completed ? ' done-on' : '') + '" id="edDoneBtn" title="' + (note && note.completed ? '恢复为待办' : '标记为已完成') + '">' + ICON['check-circle'] + '<span>' + doneLabel + '</span></button>' +
      '<button class="tool-btn danger icon-only" id="edDeleteBtn" title="删除待办" aria-label="删除待办">' + ICON.trash + '</button>' +
      '</div>' +
      '</div>' +
      '<div class="detail-scroll">' +
      '<div class="detail-props"><div class="detail-date">' + dateChipHTML(editingDateKey(cur)) + (ui.datePopover ? datePopoverHTML() : '') + '</div></div>' +
      '<input class="editor-title" id="edTitle" value="' + esc(cur.title) + '" placeholder="标题" autocomplete="off" spellcheck="false" aria-label="待办标题">' +
      '<textarea class="editor-body" id="edBody" placeholder="写点什么…" spellcheck="false" aria-label="待办正文">' + esc(cur.body) + '</textarea>' +
      '<div class="editor-tags">' +
      '<span class="tags-label">标签</span>' +
      '<div class="editor-tag-list" id="edTagList">' + tagsHtml + '</div>' +
      '<div class="tag-picker">' +
      '<button class="add-tag-btn" id="edAddTag">' + ICON.plus + '<span>添加标签</span></button>' +
      '</div>' +
      (ui.tagPopover ? tagPopoverHTML(cur) : '') +
      '</div>' +
      '</div>';
  }

  function refreshEditorTags() {
    const cur = currentEditing();
    if (!cur) return;
    const list = $('#edTagList');
    if (list) list.innerHTML = cur.tagIds.map(getTag).filter(Boolean).map(editableChipHTML).join('');
    const popList = $('#tagPickList');
    if (popList) popList.innerHTML = tagPopListHTML(cur);
    const cnt = $('#tagPickCount');
    if (cnt) cnt.textContent = cur.tagIds.length + '/' + TAG_LIMIT;
  }

  function setTagPickError(msg) {
    const el = $('#tagPickError');
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.hidden = false;
    } else {
      el.hidden = true;
      el.textContent = '';
    }
  }

  function closeTagPopover() {
    if (!ui.tagPopover) return;
    ui.tagPopover = false;
    const pop = $('#tagPopover');
    if (pop) pop.remove();
  }

  function openTagPopover() {
    const cur = currentEditing();
    if (!cur) return;
    if (ui.tagPopover) return;
    const host = $('.editor-tags');
    if (!host) return;
    closeDatePopover();
    ui.tagPopover = true;
    host.insertAdjacentHTML('beforeend', tagPopoverHTML(cur));
    const inp = $('#tagNewInput');
    if (inp) inp.value = '';
    setTagPickError('');
  }

  /* ---------- date popover ---------- */

  function miniCalCells(year, month, selectedKey) {
    const first = new Date(year, month, 1);
    const days = new Date(year, month + 1, 0).getDate();
    const offset = (first.getDay() + 6) % 7;
    const tk = todayKey();
    const marked = {};
    state.notes.forEach((n) => {
      if (!n.completed && n.dateKey) {
        const p = parseKey(n.dateKey);
        if (p.getFullYear() === year && p.getMonth() === month) marked[n.dateKey] = 1;
      }
    });
    let html = '';
    for (let i = 0; i < offset; i++) html += '<span class="dp-cell blank"></span>';
    for (let d = 1; d <= days; d++) {
      const key = year + '-' + pad(month + 1) + '-' + pad(d);
      const cls = ['dp-cell'];
      if (key === tk) cls.push('today');
      if (key === selectedKey) cls.push('sel');
      if (marked[key]) cls.push('marked');
      html += '<button class="' + cls.join(' ') + '" data-pick-date="' + key + '" aria-label="' + (month + 1) + '月' + d + '日">' + d + '</button>';
    }
    const total = offset + days;
    const tail = (7 - (total % 7)) % 7;
    for (let i = 0; i < tail; i++) html += '<span class="dp-cell blank"></span>';
    return html;
  }

  function datePopoverHTML() {
    const cur = currentEditing();
    if (!cur) return '';
    const key = editingDateKey(cur);
    const tk = todayKey();
    const tm = addDaysKey(tk, 1);
    const year = ui.dateYear;
    const month = ui.dateMonth;
    return (
      '<div class="date-popover" id="datePopover" role="dialog" aria-label="设置日期">' +
      '<div class="dp-quick">' +
      '<button class="dp-q' + (key === tk ? ' on' : '') + '" data-dp-quick="today" aria-pressed="' + (key === tk) + '">今天</button>' +
      '<button class="dp-q' + (key === tm ? ' on' : '') + '" data-dp-quick="tomorrow" aria-pressed="' + (key === tm) + '">明天</button>' +
      '<button class="dp-q' + (!key ? ' on' : '') + '" data-dp-quick="none" aria-pressed="' + !key + '">无日期</button>' +
      '</div>' +
      '<div class="dp-nav"><button class="icon-btn" data-dp-nav="-1" title="上个月" aria-label="上个月">' + ICON['chevron-left'] + '</button><span class="dp-month">' + year + '年' + (month + 1) + '月</span><button class="icon-btn" data-dp-nav="1" title="下个月" aria-label="下个月">' + ICON['chevron-right'] + '</button></div>' +
      '<div class="dp-week"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>' +
      '<div class="dp-grid">' + miniCalCells(year, month, key) + '</div>' +
      '</div>'
    );
  }

  function renderDatePopover() {
    const old = $('#datePopover');
    if (old) old.remove();
    const host = $('.detail-date');
    if (!host) return;
    host.insertAdjacentHTML('beforeend', datePopoverHTML());
  }

  function openDatePopover() {
    const cur = currentEditing();
    if (!cur) return;
    const key = editingDateKey(cur);
    const base = key ? parseKey(key) : new Date();
    ui.dateYear = base.getFullYear();
    ui.dateMonth = base.getMonth();
    ui.datePopover = true;
    renderDatePopover();
  }

  function closeDatePopover() {
    if (!ui.datePopover) return;
    ui.datePopover = false;
    const p = $('#datePopover');
    if (p) p.remove();
  }

  function setEditingDate(key) {
    const cur = currentEditing();
    if (!cur) return;
    const next = key || null;
    if (cur.draft) {
      cur.draft.dateKey = next;
      updateDateChip();
      closeDatePopover();
      return;
    }
    const note = cur.note;
    const old = note.dateKey || null;
    closeDatePopover();
    if (old === next) return;
    note.dateKey = next;
    note.updatedAt = Date.now();
    scheduleSave(note);
    updateDateChip();
    renderList();
  }

  /* ================= tags ================= */

  function createOrGetTag(raw) {
    const name = String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ');
    if (!name) return { error: '标签名不能为空' };
    if (chars(name).length > TAG_NAME_MAX) return { error: '标签名最长 ' + TAG_NAME_MAX + ' 个字' };
    const existing = state.tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (existing) return { tag: existing, existed: true };
    const used = new Set(state.tags.map((t) => t.color));
    let c = 0;
    while (used.has(c) && c < TAG_COLORS.length) c++;
    c = c % TAG_COLORS.length;
    const tag = { id: uid('t'), name, color: c };
    state.tags.push(tag);
    persist();
    return { tag, created: true };
  }

  function toggleTagBinding(tagId) {
    const cur = currentEditing();
    if (!cur) return;
    const ids = cur.tagIds;
    const idx = ids.indexOf(tagId);
    if (idx >= 0) ids.splice(idx, 1);
    else {
      if (ids.length >= TAG_LIMIT) {
        setTagPickError('每条待办最多添加 ' + TAG_LIMIT + ' 个标签');
        return;
      }
      ids.push(tagId);
    }
    setTagPickError('');
    if (cur.note) {
      const note = cur.note;
      note.updatedAt = Date.now();
      scheduleSave(note);
      if (state.view.indexOf('tag:') === 0 && note.tagIds.indexOf(state.view.slice(4)) === -1) {
        state.view = 'all';
        persist();
      }
      renderNavAndTags();
      renderList();
    }
    refreshEditorTags();
  }

  function createTagFromPopover() {
    const inp = $('#tagNewInput');
    if (!inp) return;
    const cur = currentEditing();
    if (!cur) return;
    const name = String(inp.value == null ? '' : inp.value).trim().replace(/\s+/g, ' ');
    if (!name) {
      setTagPickError('标签名不能为空');
      inp.focus();
      return;
    }
    if (chars(name).length > TAG_NAME_MAX) {
      setTagPickError('标签名最长 ' + TAG_NAME_MAX + ' 个字');
      inp.focus();
      return;
    }
    const existing = state.tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (!existing && cur.tagIds.length >= TAG_LIMIT) {
      setTagPickError('每条待办最多添加 ' + TAG_LIMIT + ' 个标签');
      return;
    }
    const res = createOrGetTag(name);
    if (res.error) {
      setTagPickError(res.error);
      inp.focus();
      return;
    }
    if (cur.tagIds.indexOf(res.tag.id) === -1) {
      if (cur.tagIds.length >= TAG_LIMIT) {
        setTagPickError('每条待办最多添加 ' + TAG_LIMIT + ' 个标签');
        return;
      }
      cur.tagIds.push(res.tag.id);
      if (cur.note) {
        cur.note.updatedAt = Date.now();
        scheduleSave(cur.note);
        renderList();
      }
      if (res.created) renderNavAndTags();
    }
    inp.value = '';
    setTagPickError('');
    refreshEditorTags();
  }

  /* ================= editing & draft ================= */

  function convertDraftToNote() {
    const d = state.draft;
    if (!d) return null;
    if (!d.title.trim() && !d.body.trim()) return null;
    const note = {
      id: uid('n'),
      title: d.title,
      body: d.body,
      tagIds: d.tagIds.slice(),
      dateKey: d.dateKey || null,
      pinned: false,
      completed: false,
      createdAt: d.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    state.notes.push(note);
    state.draft = null;
    state.selectedId = note.id;
    const acts = $('#edEditorActions');
    if (acts) acts.hidden = false;
    const backLabel = $('#edBackBtn span');
    if (backLabel) backLabel.textContent = '返回';
    const backBtn = $('#edBackBtn');
    if (backBtn) backBtn.title = '返回';
    renderNavAndTags();
    renderList({ reveal: true });
    return note;
  }

  function onEditorInput(e) {
    const t = e.target;
    const field = t.id === 'edTitle' ? 'title' : 'body';
    if (state.draft) {
      state.draft[field] = t.value;
      if (!state.draft.title.trim() && !state.draft.body.trim()) return;
      const created = convertDraftToNote();
      if (!created) return;
    }
    const n = state.selectedId ? getNote(state.selectedId) : null;
    if (!n) return;
    n[field] = t.value;
    n.updatedAt = Date.now();
    scheduleSave(n);
    clearTimeout(listTimer);
    listTimer = setTimeout(() => {
      listTimer = null;
      if (state.selectedId !== n.id) return;
      renderList();
    }, 120);
  }

  function startDraft(fromScreen, preTagId, preDateKey) {
    flushSave();
    closeTagPopover();
    closeDatePopover();
    closeSideNewTag();
    if (state.view === 'pinned' || state.view === 'completed') state.view = 'all';
    state.search = '';
    state.selectedId = null;
    state.draft = {
      title: '',
      body: '',
      tagIds: preTagId && getTag(preTagId) ? [preTagId] : [],
      dateKey: preDateKey || null,
      createdAt: Date.now()
    };
    ui.detailFrom = fromScreen === 'calendar' ? 'calendar' : 'list';
    ui.screen = 'detail';
    persist();
    syncSearchUI();
    renderNavAndTags();
    renderList({ reset: true });
    renderEditor();
    syncPanes();
    setTimeout(() => {
      const t = $('#edTitle');
      if (t) t.focus();
    }, 30);
  }

  /* ================= selection / complete / pin / delete ================= */

  function selectNote(id, fromScreen) {
    if (!getNote(id)) return;
    flushSave();
    closeTagPopover();
    closeDatePopover();
    state.selectedId = id;
    state.draft = null;
    ui.detailFrom = fromScreen === 'calendar' ? 'calendar' : 'list';
    ui.screen = 'detail';
    persist();
    renderList({ reveal: true });
    renderEditor();
    syncPanes();
    const sc = $('#editorPane .detail-scroll');
    if (sc) sc.scrollTop = 0;
  }

  function backToList() {
    flushSave();
    closeTagPopover();
    closeDatePopover();
    if (state.draft) state.draft = null;
    const target = ui.detailFrom === 'calendar' ? 'calendar' : 'list';
    ui.screen = target;
    syncPanes();
    renderNavAndTags();
    if (target === 'calendar') renderCalendar();
    else renderList({ reveal: true });
    persist();
  }

  function toggleComplete(id) {
    const n = getNote(id);
    if (!n) return;
    flushSave();
    if (state.draft) state.draft = null;
    n.completed = !n.completed;
    n.updatedAt = Date.now();
    if (n.completed) {
      state.completedOpen = true;
      if (ui.screen !== 'calendar' && state.view === 'pinned') state.view = 'all';
    } else {
      if (ui.screen !== 'calendar' && state.view === 'completed') state.view = 'all';
    }
    persist();
    renderNavAndTags();
    renderList({ reveal: ui.screen === 'list' && state.selectedId === id });
    if (ui.screen === 'calendar') renderCalendar();
    if (ui.screen === 'detail' && state.selectedId === id) renderEditor();
    showToast(n.completed ? '已完成，已移入「已完成」分组' : '已恢复为待办');
  }

  function toggleNotePin() {
    if (state.draft || !state.selectedId) return;
    const n = getNote(state.selectedId);
    if (!n || n.completed) return;
    flushSave();
    n.pinned = !n.pinned;
    n.updatedAt = Date.now();
    if (!n.pinned && state.view === 'pinned') state.view = 'all';
    persist();
    renderNavAndTags();
    renderList({ reveal: true });
    renderEditor();
    showToast(n.pinned ? '已置顶，排在列表最前' : '已取消置顶，回到按更新时间排序');
  }

  function openDeleteDialog(id) {
    const n = getNote(id);
    if (!n) return;
    flushSave();
    closeTagPopover();
    closeDatePopover();
    openDialog({ type: 'delete', id });
  }

  function deleteNote(id) {
    const idx = state.notes.findIndex((n) => n.id === id);
    if (idx === -1) {
      closeDialog();
      return;
    }
    const fromCal = ui.detailFrom === 'calendar';
    const beforeIds = visibleIds(getSections());
    const pos = beforeIds.indexOf(id);
    state.notes.splice(idx, 1);
    if (state.selectedId === id) {
      if (fromCal) state.selectedId = null;
      else {
        const remaining = beforeIds.filter((x) => x !== id);
        state.selectedId = remaining.length ? remaining[Math.min(pos, remaining.length - 1)] : null;
      }
    }
    closeDialog();
    ui.tagPopover = false;
    ui.screen = fromCal ? 'calendar' : 'list';
    persist();
    renderAll({ reveal: !fromCal });
    showToast('已删除待办');
  }

  /* ================= view switching ================= */

  function switchView(v) {
    if (ui.dialog) return;
    flushSave();
    closeTagPopover();
    closeSideNewTag();
    const hadDraft = !!state.draft;
    if (state.draft) state.draft = null;
    if (v === state.view && ui.screen === 'list') {
      if (hadDraft) renderAll();
      return;
    }
    state.view = v;
    ui.screen = 'list';
    ui.detailFrom = 'list';
    const ids = visibleIds(getSections());
    if (state.selectedId && ids.indexOf(state.selectedId) === -1) state.selectedId = null;
    persist();
    renderAll({ resetList: true });
  }

  function openSettings() {
    if (ui.dialog) return;
    flushSave();
    closeTagPopover();
    closeDatePopover();
    closeSideNewTag();
    state.draft = null;
    ui.screen = 'settings';
    renderSettings();
    syncPanes();
    const sc = $('#settingsPane .settings-scroll');
    if (sc) sc.scrollTop = 0;
  }

  function closeSettings() {
    ui.screen = 'list';
    syncPanes();
    renderSettings();
    renderNavAndTags();
    renderList({ reveal: true });
  }

  function openCalendar() {
    if (ui.dialog) return;
    flushSave();
    closeTagPopover();
    closeDatePopover();
    closeSideNewTag();
    state.draft = null;
    ui.screen = 'calendar';
    renderCalendar();
    syncPanes();
  }

  function closeCalendar() {
    ui.screen = 'list';
    syncPanes();
    renderCalendar();
    renderNavAndTags();
    renderList({ reveal: true });
  }

  function calGotoMonth(delta) {
    const d = new Date(ui.calYear, ui.calMonth + delta, 1);
    ui.calYear = d.getFullYear();
    ui.calMonth = d.getMonth();
    const tk = todayKey();
    const td = parseKey(tk);
    if (td.getFullYear() === ui.calYear && td.getMonth() === ui.calMonth) ui.calSelected = tk;
    else ui.calSelected = dateKeyOf(d);
    ui.calMode = 'month';
    renderCalendar();
  }

  function calToday() {
    const d = new Date();
    ui.calYear = d.getFullYear();
    ui.calMonth = d.getMonth();
    ui.calSelected = dateKeyOf(d);
    ui.calMode = 'month';
    renderCalendar();
  }

  function syncPanes() {
    const body = $('#appBody');
    if (body) body.setAttribute('data-screen', ui.screen);
  }

  function renderAll(opts) {
    opts = opts || {};
    renderNavAndTags();
    syncSearchUI();
    renderList({ reset: !!opts.resetList, reveal: !!opts.reveal });
    renderEditor();
    renderSettings();
    renderCalendar();
    syncPanes();
  }

  /* ================= calendar view ================= */

  function calendarCells(year, month, selectedKey) {
    const first = new Date(year, month, 1);
    const days = new Date(year, month + 1, 0).getDate();
    const offset = (first.getDay() + 6) % 7;
    const tk = todayKey();
    const activeCount = {};
    state.notes.forEach((n) => {
      if (!n.completed && n.dateKey) {
        const p = parseKey(n.dateKey);
        if (p.getFullYear() === year && p.getMonth() === month) activeCount[n.dateKey] = (activeCount[n.dateKey] || 0) + 1;
      }
    });
    let html = '';
    for (let i = 0; i < offset; i++) html += '<span class="cal-cell blank"></span>';
    for (let d = 1; d <= days; d++) {
      const key = year + '-' + pad(month + 1) + '-' + pad(d);
      const cls = ['cal-cell'];
      if (key === tk) cls.push('today');
      if (key === selectedKey) cls.push('sel');
      const cnt = activeCount[key] || 0;
      const aria =
        month + 1 + '月' + d + '日' + (key === tk ? '，今天' : '') + (cnt ? '，' + cnt + ' 条未完成待办' : '，没有未完成待办');
      html +=
        '<button class="' + cls.join(' ') + '" data-cal-day="' + key + '" aria-label="' + aria + '"' + (key === selectedKey ? ' aria-pressed="true"' : '') + '>' +
        '<span class="dnum">' + d + '</span>' + (cnt ? '<span class="mark"></span>' : '') + '</button>';
    }
    const total = offset + days;
    const tail = (7 - (total % 7)) % 7;
    for (let i = 0; i < tail; i++) html += '<span class="cal-cell blank"></span>';
    return html;
  }

  function dayCardsHTML(list) {
    const aPinned = list.filter((n) => !n.completed && n.pinned).sort(byUpdated);
    const aRest = list.filter((n) => !n.completed && !n.pinned).sort(byUpdated);
    const done = list.filter((n) => n.completed).sort(byUpdated);
    let html = aPinned.concat(aRest).map((n) => cardHTML(n, { slim: true })).join('');
    if (done.length) {
      html += '<div class="cal-sub-label">已完成</div>' + done.map((n) => cardHTML(n, { slim: true })).join('');
    }
    return html;
  }

  function renderCalendar() {
    const pane = $('#calendarPane');
    if (!pane) return;
    if (ui.screen !== 'calendar') {
      pane.innerHTML = '';
      return;
    }
    const undated = state.notes.filter((n) => !n.dateKey);
    const head =
      '<div class="cal-head"><button class="back-btn" id="calBack" title="返回">' + ICON['chevron-left'] + '<span>返回</span></button><h1>日历</h1><button class="btn ghost sm" id="calTodayBtn">今天</button></div>' +
      '<div class="cal-tabs" role="tablist" aria-label="日历模式">' +
      '<button class="cal-tab' + (ui.calMode === 'month' ? ' active' : '') + '" data-cal-mode="month" role="tab" aria-selected="' + (ui.calMode === 'month') + '">月历</button>' +
      '<button class="cal-tab' + (ui.calMode === 'undated' ? ' active' : '') + '" data-cal-mode="undated" role="tab" aria-selected="' + (ui.calMode === 'undated') + '">无日期 <span class="cnt">' + undated.length + '</span></button>' +
      '</div>';
    if (ui.calMode === 'undated') {
      pane.innerHTML =
        head +
        '<div class="cal-undated">' +
        '<div class="cal-undated-head"><strong>无日期</strong><button class="btn primary sm" data-cal-new-undated="1">' + ICON.plus + '<span>新建</span></button></div>' +
        '<div class="cal-undated-list">' + (undated.length ? dayCardsHTML(undated) : emptyCalHTML('没有无日期的待办', '新建', 'data-cal-new-undated="1"')) + '</div>' +
        '</div>';
      return;
    }
    const year = ui.calYear;
    const month = ui.calMonth;
    const sel = ui.calSelected || todayKey();
    const dayNotes = state.notes.filter((n) => n.dateKey === sel);
    const sd = parseKey(sel);
    const isToday = sel === todayKey();
    const dayTitle = '<strong>' + (sd.getMonth() + 1) + '月' + sd.getDate() + '日</strong>' + (isToday ? '<span class="today-tag">今天</span>' : '');
    pane.innerHTML =
      head +
      '<div class="cal-monthbar"><button class="icon-btn" data-cal-nav="-1" title="上个月" aria-label="上个月">' + ICON['chevron-left'] + '</button><div class="cal-month-label">' + year + '年' + (month + 1) + '月</div><button class="icon-btn" data-cal-nav="1" title="下个月" aria-label="下个月">' + ICON['chevron-right'] + '</button></div>' +
      '<div class="cal-weekdays"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>' +
      '<div class="cal-grid">' + calendarCells(year, month, sel) + '</div>' +
      '<div class="cal-day">' +
      '<div class="cal-day-head"><div class="cal-day-title">' + dayTitle + '</div><button class="btn primary sm" data-cal-new="1">' + ICON.plus + '<span>新建</span></button></div>' +
      '<div class="cal-day-list">' + (dayNotes.length ? dayCardsHTML(dayNotes) : emptyCalHTML('这一天还没有待办', '新建', 'data-cal-new="1"')) + '</div>' +
      '</div>';
  }

  /* ================= search ================= */

  function focusSearch() {
    if (ui.screen !== 'list') return;
    const i = $('#searchInput');
    if (!i) return;
    i.focus();
    try {
      i.select();
    } catch (_) {
      /* ignore */
    }
  }

  function applySearch(val) {
    state.search = val;
    syncSearchUI();
    if (!state.draft) {
      const ids = visibleIds(getSections());
      if (state.selectedId && ids.indexOf(state.selectedId) === -1) state.selectedId = null;
    }
    renderList({ reset: true });
  }

  function clearSearch() {
    applySearch('');
  }

  /* ================= settings ================= */

  function renderSettings() {
    const pane = $('#settingsPane');
    if (!pane) return;
    if (ui.screen !== 'settings') {
      pane.innerHTML = '';
      return;
    }
    const isCute = state.settings.fontStyle !== 'system';
    pane.innerHTML =
      '<div class="settings-scroll"><div class="settings-inner">' +
      '<div class="settings-head"><button class="back-btn" id="settingsBack">' + ICON['chevron-left'] + '<span>返回</span></button><h1>设置</h1></div>' +
      '<div class="set-section">' +
      '<div class="set-title">' + ICON.type + '<span>字体</span></div>' +
      '<div class="set-card">' +
      '<div class="set-row set-row-full">' +
      '<div class="font-picker" role="radiogroup" aria-label="字体">' +
      '<button class="font-option cute' + (isCute ? ' on' : '') + '" data-font-choice="cute" role="radio" aria-checked="' + isCute + '">' +
      '<span class="fo-top"><span class="fo-name">可爱字体</span><span class="fo-dot">' + (isCute ? ICON.check : '') + '</span></span>' +
      '<span class="fo-sample">小待办 12月23日</span>' +
      '</button>' +
      '<button class="font-option system' + (!isCute ? ' on' : '') + '" data-font-choice="system" role="radio" aria-checked="' + !isCute + '">' +
      '<span class="fo-top"><span class="fo-name">系统字体</span><span class="fo-dot">' + (!isCute ? ICON.check : '') + '</span></span>' +
      '<span class="fo-sample">小待办 12月23日</span>' +
      '</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="set-section">' +
      '<div class="set-title">' + ICON.monitor + '<span>窗口</span></div>' +
      '<div class="set-card">' +
      '<div class="set-row">' +
      '<div class="set-row-main"><div class="set-row-label">关闭主窗口时提示</div></div>' +
      '<button class="switch' + (state.settings.trayTipDismissed ? '' : ' on') + '" id="setTrayTipSwitch" role="switch" aria-checked="' + (!state.settings.trayTipDismissed) + '" aria-label="关闭主窗口时提示"></button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '</div></div>';
  }

  /* ================= dialogs ================= */

  function openDialog(d) {
    ui.dialog = d;
    closeTagPopover();
    closeDatePopover();
    const overlay = $('#dialogOverlay');
    if (overlay) overlay.hidden = false;
    renderDialog();
  }

  function closeDialog() {
    ui.dialog = null;
    const overlay = $('#dialogOverlay');
    if (overlay) overlay.hidden = true;
    const panel = $('#dialogPanel');
    if (panel) panel.innerHTML = '';
  }

  function renderDialog() {
    const d = ui.dialog;
    const panel = $('#dialogPanel');
    if (!panel) return;
    if (!d) {
      panel.innerHTML = '';
      return;
    }
    if (d.type === 'delete') {
      const n = getNote(d.id);
      if (!n) {
        closeDialog();
        return;
      }
      panel.innerHTML =
        '<div class="dialog-ico danger">' + ICON.trash + '</div>' +
        '<h3>删除这条待办？</h3>' +
        '<p>将删除「<strong>' + esc(noteTitleText(n)) + '</strong>」。删除后无法恢复。</p>' +
        '<div class="dialog-actions"><button class="btn ghost" data-dialog-action="cancel" data-dialog-focus>取消</button><button class="btn danger-solid" data-dialog-action="delete">删除待办</button></div>';
    } else if (d.type === 'trayPrompt') {
      panel.innerHTML =
        '<div class="dialog-ico accent">' + ICON.tray + '</div>' +
        '<h3>小待办仍在托盘运行</h3>' +
        '<p>主窗口已关闭，应用继续在托盘运行。</p>' +
        '<label class="check-row"><input type="checkbox" id="trayDontAsk"><span>不再提示</span></label>' +
        '<div class="dialog-actions"><button class="btn ghost" data-dialog-action="quit">退出应用</button><button class="btn primary" data-dialog-action="trayOk" data-dialog-focus>最小化到托盘</button></div>';
    }
    const f = panel.querySelector('[data-dialog-focus]');
    if (f) {
      setTimeout(() => {
        try {
          f.focus({ preventScroll: true });
        } catch (_) {
          try {
            f.focus();
          } catch (_e) {
            /* ignore */
          }
        }
      }, 30);
    }
  }

  /* ================= toast ================= */

  function showToast(msg, opts) {
    opts = opts || {};
    const t = $('#toast');
    if (!t) return;
    t.innerHTML = ICON['check-circle'] + '<span>' + esc(msg) + '</span>';
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.classList.remove('show');
    }, opts.ms || 2300);
  }

  /* ================= quick tag / side tag ================= */

  function openSideNewTag() {
    const wrap = $('#sideNewTag');
    if (!wrap) return;
    wrap.hidden = false;
    const inp = $('#sideTagInput');
    if (inp) inp.value = '';
    const err = $('#sideTagError');
    if (err) {
      err.hidden = true;
      err.textContent = '';
    }
    if (inp) inp.focus();
    requestAnimationFrame(() => {
      const strip = $('#tagStrip');
      if (strip) strip.scrollLeft = strip.scrollWidth;
    });
  }

  function closeSideNewTag() {
    const wrap = $('#sideNewTag');
    if (!wrap || wrap.hidden) return;
    wrap.hidden = true;
    const inp = $('#sideTagInput');
    if (inp) inp.value = '';
    const err = $('#sideTagError');
    if (err) {
      err.hidden = true;
      err.textContent = '';
    }
  }

  function submitSideTag() {
    const inp = $('#sideTagInput');
    const errEl = $('#sideTagError');
    const res = createOrGetTag(inp ? inp.value : '');
    if (res.error || res.existed) {
      if (errEl) {
        errEl.textContent = res.error || '已存在同名标签';
        errEl.hidden = false;
      }
      if (inp) inp.focus();
      return;
    }
    closeSideNewTag();
    flushSave();
    closeTagPopover();
    state.view = 'tag:' + res.tag.id;
    state.draft = null;
    state.selectedId = null;
    state.search = '';
    state.completedOpen = true;
    ui.screen = 'list';
    ui.detailFrom = 'list';
    persist();
    renderAll({ resetList: true });
    showToast('已创建标签「' + res.tag.name + '」');
  }

  /* ================= desktop integration ================= */

  function applyPinned(value) {
    pinnedState = !!value;
    const aw = $('#appWindow');
    if (aw) aw.classList.toggle('is-pinned', pinnedState);
    document.body.classList.toggle('win-pinned', pinnedState);
    const pb = $('#btnPin');
    if (pb) {
      pb.classList.toggle('on', pinnedState);
      pb.setAttribute('aria-pressed', pinnedState ? 'true' : 'false');
      pb.title = pinnedState ? '取消窗口置顶' : '窗口置顶';
      pb.setAttribute('aria-label', pb.title);
    }
  }

  async function toggleWindowPin() {
    try {
      const res = await api.togglePin();
      if (res && typeof res.pinned === 'boolean') {
        applyPinned(res.pinned);
        showToast(res.pinned ? '已开启置顶' : '已取消置顶');
      }
    } catch (err) {
      console.error('[app] pin toggle failed:', err && err.message);
    }
  }

  async function openQuickWindow() {
    try {
      await flushSave();
      await api.openQuick();
    } catch (err) {
      console.error('[app] open quick failed:', err && err.message);
    }
  }

  function prepareForHide() {
    closeDialog();
    closeSideNewTag();
    closeTagPopover();
    closeDatePopover();
    if (state.draft) {
      state.draft = null;
      if (!state.selectedId) {
        ui.screen = 'list';
        ui.detailFrom = 'list';
        syncPanes();
      }
    }
  }

  function markHidden() {
    isHiddenInTray = true;
    document.body.classList.add('is-tray-hidden');
    clearTimeout(toastTimer);
    toastTimer = null;
    const t = $('#toast');
    if (t) t.classList.remove('show');
  }

  async function hideToTrayNow() {
    prepareForHide();
    await flushSave();
    markHidden();
    try {
      await api.hideToTray();
    } catch (err) {
      console.error('[app] hide failed:', err && err.message);
    }
  }

  async function handleCloseRequested() {
    if (ui.dialog && ui.dialog.type === 'trayPrompt') return;
    if (state.settings.trayTipDismissed) {
      await hideToTrayNow();
      return;
    }
    openDialog({ type: 'trayPrompt' });
  }

  async function applyQuickSavedInternal(selectedId) {
    let raw = null;
    try {
      raw = await api.getData();
    } catch (err) {
      console.error('[app] reload failed:', err && err.message);
      return;
    }
    const data = normalizeClientState(raw);
    adoptData(data);
    applyFontPreference();
    closeDialog();
    closeTagPopover();
    closeDatePopover();
    closeSideNewTag();
    state.view = 'all';
    state.search = '';
    state.draft = null;
    state.completedOpen = true;
    if (selectedId && getNote(selectedId)) state.selectedId = selectedId;
    ui.screen = 'list';
    ui.detailFrom = 'list';
    syncSearchUI();
    renderAll({ resetList: true, reveal: true });
    showToast('已保存');
  }

  function applyQuickSaved(selectedId) {
    return trackRemoteSync(() => applyQuickSavedInternal(selectedId));
  }

  function syncFromDiskSilently() {
    return trackRemoteSync(async () => {
      try {
        const raw = await api.getData();
        adoptData(normalizeClientState(raw));
        applyFontPreference();
      } catch (err) {
        console.error('[app] silent sync failed:', err && err.message);
      }
    });
  }

  function adoptData(data) {
    state.seq = data.seq;
    state.tags = data.tags;
    state.notes = data.notes;
    state.view = data.view;
    state.selectedId = data.selectedId;
    state.completedOpen = data.completedOpen;
    state.settings = data.settings;
  }

  async function handleMainShownInternal(payload) {
    isHiddenInTray = false;
    document.body.classList.remove('is-tray-hidden');
    let raw = null;
    try {
      raw = await api.getData();
    } catch (err) {
      console.error('[app] reload failed:', err && err.message);
      raw = null;
    }
    if (raw) {
      const data = normalizeClientState(raw);
      adoptData(data);
    }
    applyFontPreference();
    try {
      const info = await api.getRuntimeInfo();
      if (info && typeof info.pinned === 'boolean') applyPinned(info.pinned);
    } catch (_) {
      /* ignore */
    }
    const pendingId =
      payload && payload.quickSaved && payload.selectedId
        ? payload.selectedId
        : pendingSelectOnShow;
    pendingSelectOnShow = null;
    if (pendingId && getNote(pendingId)) {
      state.selectedId = pendingId;
      state.view = 'all';
      state.search = '';
      state.draft = null;
      state.completedOpen = true;
      closeDialog();
      closeTagPopover();
      closeDatePopover();
      closeSideNewTag();
      ui.screen = 'list';
      ui.detailFrom = 'list';
      renderAll({ resetList: true, reveal: true });
      return;
    }
    if (state.draft) state.draft = null;
    if (ui.screen === 'detail' && !state.selectedId) ui.screen = 'list';
    renderAll({});
    if (ui.screen === 'list') renderList({ reveal: true });
    else if (ui.screen === 'calendar') renderCalendar();
    else if (ui.screen === 'settings') renderSettings();
    else if (ui.screen === 'detail') renderEditor();
    syncPanes();
  }

  function handleMainShown(payload) {
    return trackRemoteSync(() => handleMainShownInternal(payload));
  }

  /* ================= keyboard ================= */

  function handleEscape(e) {
    if (ui.dialog) {
      e.preventDefault();
      closeDialog();
      return;
    }
    if (ui.datePopover) {
      e.preventDefault();
      closeDatePopover();
      return;
    }
    if (ui.tagPopover) {
      e.preventDefault();
      closeTagPopover();
      return;
    }
    const sideWrap = $('#sideNewTag');
    if (sideWrap && !sideWrap.hidden) {
      e.preventDefault();
      closeSideNewTag();
      return;
    }
    const searchInp = $('#searchInput');
    if (document.activeElement === searchInp) {
      if (state.search) {
        e.preventDefault();
        clearSearch();
      } else {
        searchInp.blur();
      }
      return;
    }
    if (ui.screen === 'detail') {
      e.preventDefault();
      backToList();
      return;
    }
    if (ui.screen === 'calendar') {
      e.preventDefault();
      closeCalendar();
      return;
    }
    if (ui.screen === 'settings') {
      e.preventDefault();
      closeSettings();
      return;
    }
  }

  /* ================= event binding ================= */

  function bindEvents() {
    /* titlebar */
    $('#titleQuickBtn').addEventListener('click', openQuickWindow);
    $('#btnMin').addEventListener('click', () => {
      hideToTrayNow();
    });
    $('#btnPin').addEventListener('click', toggleWindowPin);
    $('#btnClose').addEventListener('click', () => {
      api.closeWindow();
    });

    /* list header */
    $('#sideNav').addEventListener('click', (e) => {
      const b = e.target.closest('[data-view]');
      if (b) switchView(b.dataset.view);
    });
    $('#openCalendar').addEventListener('click', openCalendar);
    $('#openSettings').addEventListener('click', openSettings);
    $('#tagStrip').addEventListener('click', (e) => {
      const add = e.target.closest('[data-add-tag]');
      if (add) {
        e.stopPropagation();
        const wrap = $('#sideNewTag');
        if (wrap && !wrap.hidden) closeSideNewTag();
        else openSideNewTag();
        return;
      }
      const tag = e.target.closest('[data-tag]');
      if (tag) {
        const v = 'tag:' + tag.dataset.tag;
        if (state.view === v) switchView('all');
        else switchView(v);
      }
    });
    $('#sideTagInput').addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSideTag();
      }
    });
    $('#sideTagInput').addEventListener('input', () => {
      const err = $('#sideTagError');
      if (err) {
        err.hidden = true;
        err.textContent = '';
      }
    });

    /* search & new */
    $('#btnNew').addEventListener('click', () => {
      startDraft('list', state.view.indexOf('tag:') === 0 ? state.view.slice(4) : null, null);
    });
    $('#searchInput').addEventListener('input', function () {
      applySearch(this.value);
    });
    $('#searchInput').addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.target.blur();
      }
    });
    $('#searchClear').addEventListener('click', () => {
      clearSearch();
      focusSearch();
    });

    /* list */
    $('#listBody').addEventListener('click', (e) => {
      const chk = e.target.closest('[data-check]');
      if (chk) {
        e.stopPropagation();
        toggleComplete(chk.dataset.check);
        return;
      }
      const clearBtn = e.target.closest('[data-clear-search]');
      if (clearBtn) {
        clearSearch();
        focusSearch();
        return;
      }
      const emptyBtn = e.target.closest('[data-empty-action]');
      if (emptyBtn) {
        const a = emptyBtn.dataset.emptyAction;
        if (a === 'new') startDraft('list', null, null);
        else if (a === 'all') switchView('all');
        else if (a === 'new-tag') {
          const tid = state.view.indexOf('tag:') === 0 ? state.view.slice(4) : null;
          startDraft('list', tid, null);
        }
        return;
      }
      const toggleComp = e.target.closest('[data-toggle-completed]');
      if (toggleComp) {
        state.completedOpen = !state.completedOpen;
        persist();
        renderList();
        return;
      }
      const card = e.target.closest('.note-card');
      if (card) selectNote(card.dataset.id, 'list');
    });
    $('#listBody').addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' || e.key === ' ') {
        const card = e.target.closest('.note-card');
        if (card && e.target === card) {
          e.preventDefault();
          selectNote(card.dataset.id, 'list');
        }
      }
    });

    /* editor */
    $('#editorPane').addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('#edBackBtn') || t.closest('[data-back-list]')) {
        backToList();
        return;
      }
      if (t.closest('#edDateBtn')) {
        if (ui.datePopover) closeDatePopover();
        else openDatePopover();
        return;
      }
      const dpq = t.closest('[data-dp-quick]');
      if (dpq) {
        const k = dpq.dataset.dpQuick;
        setEditingDate(k === 'today' ? todayKey() : k === 'tomorrow' ? addDaysKey(todayKey(), 1) : null);
        return;
      }
      const dpn = t.closest('[data-dp-nav]');
      if (dpn) {
        const d = new Date(ui.dateYear, ui.dateMonth + Number(dpn.dataset.dpNav), 1);
        ui.dateYear = d.getFullYear();
        ui.dateMonth = d.getMonth();
        renderDatePopover();
        return;
      }
      const pickD = t.closest('[data-pick-date]');
      if (pickD) {
        setEditingDate(pickD.dataset.pickDate);
        return;
      }
      const unbind = t.closest('[data-unbind]');
      if (unbind) {
        toggleTagBinding(unbind.dataset.unbind);
        return;
      }
      if (t.closest('#edAddTag')) {
        if (ui.tagPopover) closeTagPopover();
        else openTagPopover();
        return;
      }
      const pick = t.closest('[data-pick-tag]');
      if (pick) {
        toggleTagBinding(pick.dataset.pickTag);
        return;
      }
      if (t.closest('#tagCreateBtn')) {
        createTagFromPopover();
        return;
      }
      if (t.closest('#edPinBtn')) {
        toggleNotePin();
        return;
      }
      if (t.closest('#edDoneBtn')) {
        if (state.selectedId) toggleComplete(state.selectedId);
        return;
      }
      if (t.closest('#edDeleteBtn')) {
        if (state.selectedId) openDeleteDialog(state.selectedId);
      }
    });
    $('#editorPane').addEventListener('input', (e) => {
      const t = e.target;
      if (t.id === 'edTitle' || t.id === 'edBody') {
        onEditorInput(e);
        return;
      }
      if (t.id === 'tagNewInput') setTagPickError('');
    });
    $('#editorPane').addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const t = e.target;
      if (t.id === 'edTitle' && e.key === 'Enter') {
        e.preventDefault();
        const b = $('#edBody');
        if (b) b.focus();
        return;
      }
      if (t.id === 'tagNewInput' && e.key === 'Enter') {
        e.preventDefault();
        createTagFromPopover();
      }
    });

    /* calendar */
    $('#calendarPane').addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('#calBack')) {
        closeCalendar();
        return;
      }
      if (t.closest('#calTodayBtn')) {
        calToday();
        return;
      }
      const mode = t.closest('[data-cal-mode]');
      if (mode) {
        ui.calMode = mode.dataset.calMode;
        renderCalendar();
        return;
      }
      const nav = t.closest('[data-cal-nav]');
      if (nav) {
        calGotoMonth(Number(nav.dataset.calNav));
        return;
      }
      const day = t.closest('[data-cal-day]');
      if (day) {
        ui.calSelected = day.dataset.calDay;
        renderCalendar();
        return;
      }
      if (t.closest('[data-cal-new]')) {
        startDraft('calendar', null, ui.calSelected || todayKey());
        return;
      }
      if (t.closest('[data-cal-new-undated]')) {
        startDraft('calendar', null, null);
        return;
      }
      const chk = t.closest('[data-check]');
      if (chk) {
        e.stopPropagation();
        toggleComplete(chk.dataset.check);
        return;
      }
      const card = t.closest('.note-card');
      if (card) selectNote(card.dataset.id, 'calendar');
    });
    $('#calendarPane').addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' || e.key === ' ') {
        const card = e.target.closest('.note-card');
        if (card && e.target === card) {
          e.preventDefault();
          selectNote(card.dataset.id, 'calendar');
        }
      }
    });

    /* settings */
    $('#settingsPane').addEventListener('click', (e) => {
      if (e.target.closest('#settingsBack')) {
        closeSettings();
        return;
      }
      const fontBtn = e.target.closest('[data-font-choice]');
      if (fontBtn) {
        const choice = fontBtn.getAttribute('data-font-choice') === 'system' ? 'system' : 'cute';
        if (state.settings.fontStyle !== choice) {
          state.settings.fontStyle = choice;
          persist();
          applyFontPreference();
          renderSettings();
          showToast(choice === 'system' ? '已切换为系统字体' : '已切换为可爱字体');
        }
        return;
      }
      if (e.target.closest('#setTrayTipSwitch')) {
        state.settings.trayTipDismissed = !state.settings.trayTipDismissed;
        persist();
        renderSettings();
        showToast(state.settings.trayTipDismissed ? '关闭时不再提示' : '关闭时显示提示');
      }
    });

    /* dialog */
    $('#dialogOverlay').addEventListener('click', function (e) {
      if (e.target === this) {
        closeDialog();
        return;
      }
      const btn = e.target.closest('[data-dialog-action]');
      if (!btn || !ui.dialog) return;
      const act = btn.dataset.dialogAction;
      const d = ui.dialog;
      if (d.type === 'trayPrompt') {
        if (act === 'trayOk') {
          const chk = $('#trayDontAsk');
          if (chk && chk.checked) state.settings.trayTipDismissed = true;
          closeDialog();
          hideToTrayNow();
        } else if (act === 'quit') {
          closeDialog();
          flushSave().then(() => api.quitApp());
        } else {
          closeDialog();
        }
      } else if (d.type === 'delete') {
        if (act === 'delete') deleteNote(d.id);
        else closeDialog();
      }
    });

    /* outside clicks close popovers */
    document.addEventListener('mousedown', (e) => {
      if (ui.datePopover && !e.target.closest('.detail-date') && !e.target.closest('#edDateBtn')) closeDatePopover();
      if (ui.tagPopover && !e.target.closest('#tagPopover') && !e.target.closest('#edAddTag')) closeTagPopover();
      const sn = $('#sideNewTag');
      if (sn && !sn.hidden && !e.target.closest('#sideNewTag') && !e.target.closest('[data-add-tag]')) closeSideNewTag();
    });

    /* global keyboard */
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.code === 'Space' || e.key === ' ')) {
        e.preventDefault();
        openQuickWindow();
        return;
      }
      if (e.key === 'Escape') {
        handleEscape(e);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        if (!ui.dialog && ui.screen === 'list') {
          e.preventDefault();
          focusSearch();
        }
        return;
      }
      if (
        e.key === '/' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !ui.dialog &&
        ui.screen === 'list'
      ) {
        const el = document.activeElement;
        const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
        if (!typing) {
          e.preventDefault();
          focusSearch();
        }
      }
    });

    /* flush before losing focus / closing */
    window.addEventListener('blur', () => {
      if (saveTimer || listTimer) flushSave();
    });
    window.addEventListener('beforeunload', () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      try {
        api.saveData(snapshotData()).catch(() => {});
      } catch (_) {
        /* ignore teardown races */
      }
    });

    /* desktop events */
    api.onCloseRequested(() => {
      handleCloseRequested();
    });
    api.onPinChanged((payload) => {
      if (payload && typeof payload.pinned === 'boolean') applyPinned(payload.pinned);
    });
    api.onDataChanged((payload) => {
      const selectedId = payload && payload.selectedId ? payload.selectedId : null;
      if (isHiddenInTray) {
        pendingSelectOnShow = selectedId;
        // Keep the hidden renderer in sync so a later flush can never
        // overwrite quick-saved notes with stale state.
        syncFromDiskSilently();
        return;
      }
      applyQuickSaved(selectedId);
    });
    api.onQuickSaved((payload) => {
      applyQuickSaved(payload && payload.selectedId ? payload.selectedId : null);
    });
    api.onMainShown((payload) => {
      handleMainShown(payload || {});
    });
  }

  /* ================= init ================= */

  async function init() {
    paintStatic();
    resetCalendarDefaults();
    applyFontPreference();
    bindEvents();

    let raw = null;
    try {
      raw = await api.getData();
    } catch (err) {
      console.error('[app] load failed:', err && err.message);
      raw = null;
    }
    state = normalizeClientState(raw);
    if (state.selectedId && !getNote(state.selectedId)) state.selectedId = null;
    state.search = '';
    state.draft = null;
    ui.screen = 'list';
    ui.detailFrom = 'list';
    applyFontPreference();

    try {
      const info = await api.getRuntimeInfo();
      if (info && typeof info.pinned === 'boolean') applyPinned(info.pinned);
    } catch (_) {
      /* ignore */
    }

    renderAll({ resetList: true });
    try {
      await api.appReady();
    } catch (_) {
      /* ignore */
    }
  }

  window.__studydockFlush = function () {
    return remoteSyncChain.catch(() => {}).then(() => flushSave());
  };

  init();
})();
