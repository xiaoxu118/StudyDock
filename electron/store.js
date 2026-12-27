'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TAG_LIMIT = 5;
const TAG_COLOR_COUNT = 6;
const DEFAULT_SETTINGS = Object.freeze({ trayTipDismissed: false, fontStyle: 'cute' });

function defaultData() {
  return {
    seq: 0,
    tags: [],
    notes: [],
    view: 'all',
    selectedId: null,
    completedOpen: true,
    settings: { trayTipDismissed: false, fontStyle: 'cute' }
  };
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function validDateKey(v) {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return v;
}

function randomId(prefix) {
  return (
    prefix +
    '_' +
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 8)
  );
}

/**
 * Sanitize arbitrary data (from disk or renderer) into the persisted schema.
 * Never throws for malformed input; falls back to safe defaults.
 */
function normalizeData(raw) {
  const base = defaultData();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  const tags = [];
  const tagIds = new Set();
  const rawTags = Array.isArray(raw.tags) ? raw.tags : [];
  for (const item of rawTags) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name == null ? '' : item.name).trim().replace(/\s+/g, ' ');
    if (!name) continue;
    let id = typeof item.id === 'string' && item.id ? item.id : randomId('t');
    if (tagIds.has(id)) {
      if (typeof item.id === 'string' && item.id) id = randomId('t');
      else continue;
    }
    if (tagIds.has(id)) continue;
    tagIds.add(id);
    let color = Number.isInteger(item.color) ? item.color : 0;
    color = ((color % TAG_COLOR_COUNT) + TAG_COLOR_COUNT) % TAG_COLOR_COUNT;
    tags.push({ id, name, color });
  }

  const notes = [];
  const noteIds = new Set();
  const rawNotes = Array.isArray(raw.notes) ? raw.notes : [];
  for (const item of rawNotes) {
    if (!item || typeof item !== 'object') continue;
    let id = typeof item.id === 'string' && item.id ? item.id : randomId('n');
    if (noteIds.has(id)) {
      if (typeof item.id === 'string' && item.id) id = randomId('n');
      else continue;
    }
    if (noteIds.has(id)) continue;
    noteIds.add(id);

    const bound = [];
    if (Array.isArray(item.tagIds)) {
      for (const tid of item.tagIds) {
        if (typeof tid === 'string' && tagIds.has(tid) && !bound.includes(tid) && bound.length < TAG_LIMIT) {
          bound.push(tid);
        }
      }
    }

    let created = isFiniteNumber(item.createdAt) && item.createdAt > 0 ? item.createdAt : Date.now();
    let updated = isFiniteNumber(item.updatedAt) && item.updatedAt > 0 ? item.updatedAt : created;
    if (updated < created) updated = created;

    notes.push({
      id,
      title: typeof item.title === 'string' ? item.title : '',
      body: typeof item.body === 'string' ? item.body : '',
      tagIds: bound,
      dateKey: validDateKey(item.dateKey),
      pinned: !!item.pinned,
      completed: !!item.completed,
      createdAt: created,
      updatedAt: updated
    });
  }

  let view = typeof raw.view === 'string' ? raw.view : 'all';
  const validView =
    view === 'all' ||
    view === 'pinned' ||
    view === 'completed' ||
    (view.startsWith('tag:') && tagIds.has(view.slice(4)));
  if (!validView) view = 'all';

  let selectedId = typeof raw.selectedId === 'string' ? raw.selectedId : null;
  if (selectedId && !noteIds.has(selectedId)) selectedId = null;

  const rawSettings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const settings = {
    trayTipDismissed: !!rawSettings.trayTipDismissed,
    fontStyle: rawSettings.fontStyle === 'system' ? 'system' : 'cute'
  };

  let seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;

  return {
    seq,
    tags,
    notes,
    view,
    selectedId,
    completedOpen: raw.completedOpen !== false,
    settings
  };
}

function writeJsonAtomic(filePath, value) {
  const dir = path.dirname(filePath);
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const json = JSON.stringify(value, null, 2);
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch (err) {
    console.error('[store] write failed:', filePath, err && err.message);
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* ignore cleanup errors */
    }
    return false;
  }
}

function readJsonFile(filePath) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, missing: true };
    console.error('[store] read failed:', filePath, err && err.message);
    return { ok: false, missing: false };
  }
}

function createStore(dir) {
  const dataPath = path.join(dir, 'data.json');
  const windowStatePath = path.join(dir, 'window-state.json');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    console.error('[store] cannot create user data dir:', dir, err && err.message);
  }

  function readData() {
    const res = readJsonFile(dataPath);
    if (!res.ok) return defaultData();
    return normalizeData(res.value);
  }

  function writeData(rawData) {
    const normalized = normalizeData(rawData);
    const ok = writeJsonAtomic(dataPath, normalized);
    return { ok, data: normalized };
  }

  function readWindowState() {
    const res = readJsonFile(windowStatePath);
    if (!res.ok || !res.value || typeof res.value !== 'object' || Array.isArray(res.value)) return null;
    const o = res.value;
    const out = {};
    if (isFiniteNumber(o.x) && isFiniteNumber(o.y)) {
      out.x = o.x;
      out.y = o.y;
    }
    if (isFiniteNumber(o.w)) out.w = o.w;
    if (isFiniteNumber(o.h)) out.h = o.h;
    if (typeof o.pinned === 'boolean') out.pinned = o.pinned;
    return out;
  }

  function writeWindowState(state) {
    if (!state || typeof state !== 'object') return false;
    const out = {};
    if (isFiniteNumber(state.x)) out.x = Math.round(state.x);
    if (isFiniteNumber(state.y)) out.y = Math.round(state.y);
    if (isFiniteNumber(state.w)) out.w = Math.round(state.w);
    if (isFiniteNumber(state.h)) out.h = Math.round(state.h);
    out.pinned = !!state.pinned;
    return writeJsonAtomic(windowStatePath, out);
  }

  return {
    dir,
    dataPath,
    windowStatePath,
    defaultData,
    normalizeData,
    readData,
    writeData,
    readWindowState,
    writeWindowState,
    randomId
  };
}

module.exports = {
  createStore,
  normalizeData,
  defaultData,
  validDateKey,
  randomId,
  DEFAULT_SETTINGS,
  TAG_LIMIT,
  TAG_COLOR_COUNT
};
