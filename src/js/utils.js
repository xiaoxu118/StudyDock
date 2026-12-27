(function () {
  'use strict';

  const TAG_LIMIT = 5;
  const TAG_NAME_MAX = 12;
  const TAG_COLORS = [
    { bg: '#DDF2EA', fg: '#2A6B59', dot: '#4CA68B' },
    { bg: '#E3F3FC', fg: '#356F95', dot: '#6FAFD8' },
    { bg: '#FFE9D8', fg: '#96551F', dot: '#EB9A5E' },
    { bg: '#FDE7E7', fg: '#9C4448', dot: '#E88A8E' },
    { bg: '#EFE9FB', fg: '#5F4B9A', dot: '#A18AD9' },
    { bg: '#FFF3D6', fg: '#8A6419', dot: '#E0B449' }
  ];

  function pad(n) {
    return n < 10 ? '0' + n : '' + n;
  }
  function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  function dateKeyOf(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function todayKey() {
    return dateKeyOf(new Date());
  }
  function parseKey(k) {
    const p = String(k).split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }
  function addDaysKey(k, n) {
    const d = parseKey(k);
    d.setDate(d.getDate() + n);
    return dateKeyOf(d);
  }
  function weekdayName(d) {
    return '周' + '日一二三四五六'.charAt(d.getDay());
  }
  function fmtDateFull(key) {
    if (!key) return '';
    const d = parseKey(key);
    const tk = todayKey();
    const now = new Date();
    const md = d.getMonth() + 1 + '月' + d.getDate() + '日';
    if (key === tk) return '今天 · ' + md;
    if (key === addDaysKey(tk, 1)) return '明天 · ' + md;
    const y = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '年' : '';
    return y + md + ' ' + weekdayName(d);
  }
  function fmtCardDate(key) {
    if (!key) return '';
    const d = parseKey(key);
    const tk = todayKey();
    const now = new Date();
    if (key === tk) return '今天';
    if (key === addDaysKey(tk, 1)) return '明天';
    const y = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '-' : '';
    return y + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function fmtTime(ts) {
    const d = new Date(ts);
    const now = new Date();
    const dd = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (dd <= 0) return '今天 ' + hm;
    if (dd === 1) return '昨天 ' + hm;
    if (d.getFullYear() === now.getFullYear()) return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function chars(s) {
    return Array.from(s);
  }
  function clip(s, n) {
    const a = chars(s);
    return a.length > n ? a.slice(0, n).join('') + '…' : a.join('');
  }
  function clipLen(s, n) {
    const a = chars(s);
    return a.length > n ? a.slice(0, n).join('') + '…' : a.join('');
  }
  function uid(p) {
    return p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function byUpdated(a, b) {
    return b.updatedAt - a.updatedAt;
  }
  function colorOf(tag) {
    return TAG_COLORS[((tag && tag.color) || 0) % TAG_COLORS.length];
  }
  function tagVars(tag) {
    const c = colorOf(tag);
    return '--tag-bg:' + c.bg + ';--tag-fg:' + c.fg + ';--tag-dot:' + c.dot + ';';
  }
  function validDateKey(v) {
    if (typeof v !== 'string') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return v;
  }

  window.SDUtils = {
    TAG_LIMIT,
    TAG_NAME_MAX,
    TAG_COLORS,
    pad,
    startOfDay,
    dateKeyOf,
    todayKey,
    parseKey,
    addDaysKey,
    weekdayName,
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
  };
})();
