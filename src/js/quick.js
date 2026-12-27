(function () {
  'use strict';

  const { ICON, paintStatic } = window.SDIcons;
  const { TAG_LIMIT, TAG_NAME_MAX, TAG_COLORS, chars, esc, uid, tagVars } = window.SDUtils;
  const api = window.StudyDock;
  const $ = (s) => document.querySelector(s);

  const q = {
    tags: [],
    selectedIds: [],
    newTags: [],
    error: '',
    tagError: '',
    newTagOpen: false
  };
  let saving = false;
  let closing = false;
  let readySent = false;
  let resizeQueued = false;

  function applyFont(settings) {
    const f = settings && settings.fontStyle === 'system' ? 'system' : 'cute';
    document.documentElement.setAttribute('data-font', f);
  }

  function currentHeight() {
    const root = $('#quickRoot');
    const rect = root.getBoundingClientRect();
    return Math.max(200, Math.ceil(rect.height));
  }

  function resizeNow() {
    const h = currentHeight();
    if (!readySent) return;
    api.resizeQuick({ height: h }).catch(() => {});
  }

  function resizeSoon() {
    if (!readySent) return;
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      resizeNow();
    });
  }

  function renderTags() {
    const list = $('#quickTagList');
    const allTags = q.tags.concat(q.newTags);
    list.innerHTML = allTags
      .map((t) => {
        const on = q.selectedIds.indexOf(t.id) !== -1;
        return (
          '<button type="button" class="pick-chip' + (on ? ' on' : '') + '" data-quick-tag="' + esc(t.id) + '" style="' + tagVars(t) + '" aria-pressed="' + on + '">' +
          '<span class="dot"></span><span>' + esc(t.name) + '</span>' + (on ? ICON.check : '') +
          '</button>'
        );
      })
      .join('');
    const cnt = $('#quickTagCount');
    cnt.textContent = q.selectedIds.length + '/' + TAG_LIMIT;
    cnt.classList.toggle('full', q.selectedIds.length >= TAG_LIMIT);
    $('#quickNewTagBtn').hidden = q.newTagOpen;
    $('#quickNewTagRow').hidden = !q.newTagOpen;

    const err = $('#quickTagError');
    if (q.tagError) {
      err.textContent = q.tagError;
      err.hidden = false;
    } else {
      err.textContent = '';
      err.hidden = true;
    }
    resizeSoon();
  }

  function showContentError(msg) {
    const ta = $('#quickBody');
    const err = $('#quickError');
    err.innerHTML = ICON.alert + '<span>' + esc(msg) + '</span>';
    err.hidden = false;
    ta.classList.add('invalid');
    const panel = $('#quickPanel');
    if (panel) {
      panel.classList.remove('shake');
      void panel.offsetWidth;
      panel.classList.add('shake');
    }
    resizeSoon();
    ta.focus();
  }

  function clearContentError() {
    if (!q.error) return;
    q.error = '';
    const err = $('#quickError');
    if (err) {
      err.hidden = true;
      err.innerHTML = '';
    }
    const ta = $('#quickBody');
    if (ta) ta.classList.remove('invalid');
    resizeSoon();
  }

  function toggleQuickTag(id) {
    const ids = q.selectedIds;
    const i = ids.indexOf(id);
    if (i >= 0) {
      ids.splice(i, 1);
    } else {
      if (ids.length >= TAG_LIMIT) {
        q.tagError = '最多选择 ' + TAG_LIMIT + ' 个标签';
        renderTags();
        return;
      }
      ids.push(id);
    }
    q.tagError = '';
    renderTags();
  }

  function openNewTagRow() {
    q.newTagOpen = true;
    q.tagError = '';
    renderTags();
    setTimeout(() => {
      const i = $('#quickNewTagInput');
      if (i) i.focus();
    }, 20);
  }

  function createQuickTag() {
    const inp = $('#quickNewTagInput');
    if (!inp) return;
    const name = String(inp.value == null ? '' : inp.value).trim().replace(/\s+/g, ' ');
    if (!name) {
      q.tagError = '标签名不能为空';
      renderTags();
      inp.focus();
      return;
    }
    if (chars(name).length > TAG_NAME_MAX) {
      q.tagError = '标签名最长 ' + TAG_NAME_MAX + ' 个字';
      renderTags();
      inp.focus();
      return;
    }
    const allTags = q.tags.concat(q.newTags);
    const existing = allTags.find((t) => t.name.toLowerCase() === name.toLowerCase());
    let tag = existing || null;
    if (!tag) {
      if (q.selectedIds.length >= TAG_LIMIT) {
        q.tagError = '最多选择 ' + TAG_LIMIT + ' 个标签';
        renderTags();
        inp.focus();
        return;
      }
      const used = new Set(allTags.map((t) => t.color));
      let c = 0;
      while (used.has(c) && c < TAG_COLORS.length) c++;
      c = c % TAG_COLORS.length;
      tag = { id: uid('t'), name, color: c };
      q.newTags.push(tag);
    }
    if (q.selectedIds.indexOf(tag.id) === -1) {
      if (q.selectedIds.length >= TAG_LIMIT) {
        q.tagError = '最多选择 ' + TAG_LIMIT + ' 个标签';
        renderTags();
        inp.focus();
        return;
      }
      q.selectedIds.push(tag.id);
    }
    q.newTagOpen = false;
    q.tagError = '';
    inp.value = '';
    renderTags();
    const ta = $('#quickBody');
    if (ta) ta.focus();
  }

  async function saveQuick() {
    if (saving || closing) return;
    const ta = $('#quickBody');
    const text = ta.value.trim();
    if (!text) {
      q.error = '内容不能为空';
      showContentError('内容不能为空');
      return;
    }
    saving = true;
    const selectedNewTags = q.newTags.filter((t) => q.selectedIds.indexOf(t.id) !== -1);
    const payload = {
      body: text,
      tagIds: q.selectedIds.slice(),
      newTags: selectedNewTags.map((t) => ({ id: t.id, name: t.name, color: t.color }))
    };
    try {
      const res = await api.saveQuick(payload);
      if (!res || !res.ok) {
        saving = false;
        q.error = (res && res.error) || '保存失败';
        showContentError(q.error);
        return;
      }
      // Main process closes this window after replying.
    } catch (err) {
      saving = false;
      q.error = '保存失败';
      showContentError('保存失败');
    }
  }

  function closeQuick() {
    if (closing) return;
    closing = true;
    // Let the current key event (keydown/keyup) finish before the window goes
    // away; closing synchronously during keydown can cut off the keyup event.
    setTimeout(() => {
      api.closeQuick().catch(() => {});
    }, 45);
  }

  function focusBody() {
    const ta = $('#quickBody');
    if (ta) ta.focus();
  }

  function bindEvents() {
    $('#quickCancel').addEventListener('click', closeQuick);
    $('#quickSave').addEventListener('click', saveQuick);
    $('#quickPanel').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-quick-tag]');
      if (chip) {
        toggleQuickTag(chip.dataset.quickTag);
        return;
      }
      if (e.target.closest('#quickNewTagBtn')) {
        openNewTagRow();
        return;
      }
      if (e.target.closest('#quickNewTagCreate')) {
        createQuickTag();
      }
    });
    $('#quickBody').addEventListener('input', function () {
      if (q.error) clearContentError();
    });
    $('#quickNewTagInput').addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) saveQuick();
        else createQuickTag();
      }
    });
    $('#quickNewTagInput').addEventListener('input', () => {
      if (q.tagError) {
        q.tagError = '';
        const err = $('#quickTagError');
        if (err) {
          err.hidden = true;
          err.textContent = '';
        }
        resizeSoon();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeQuick();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        saveQuick();
      }
    });
    api.onQuickFocus(() => {
      focusBody();
    });
  }

  async function init() {
    paintStatic();
    bindEvents();
    let data = null;
    try {
      data = await api.getData();
    } catch (_) {
      data = null;
    }
    q.tags = data && Array.isArray(data.tags) ? data.tags : [];
    applyFont(data && data.settings);
    renderTags();
    const ta = $('#quickBody');
    if (ta) ta.value = '';
    readySent = true;
    const h = currentHeight();
    try {
      await api.quickReady({ height: h });
    } catch (_) {
      /* ignore */
    }
    setTimeout(() => {
      focusBody();
    }, 30);
  }

  init();
})();
