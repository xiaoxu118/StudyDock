'use strict';

const fs = require('node:fs');
const path = require('node:path');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

function parseDateKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dateKeyOf(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function todayKey() {
  return dateKeyOf(new Date());
}

function addDaysKey(key, days) {
  const d = parseDateKey(key);
  d.setDate(d.getDate() + days);
  return dateKeyOf(d);
}

function monthKey(dateKey) {
  const d = parseDateKey(dateKey);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function monthDayKey(year, month1, day) {
  return `${year}-${pad2(month1)}-${pad2(day)}`;
}

function mdLabel(dateKey) {
  const d = parseDateKey(dateKey);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function findJsonFiles(userDataDir) {
  const found = [];
  if (!userDataDir || !fs.existsSync(userDataDir)) return found;
  const stack = [userDataDir];
  let visited = 0;
  while (stack.length && visited < 200) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'Cache' || entry.name === 'GPUCache') continue;
        stack.push(full);
      } else if (entry.isFile() && /\.json$/i.test(entry.name)) {
        found.push(full);
        visited += 1;
      }
    }
  }
  return found;
}

function readJsonSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) return null;
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

/**
 * 读取用户数据目录下的 data.json。
 * 约定路径：<userData>/data.json；若实现放进子目录则回退搜索，但会在 meta 中标明实际路径。
 */
function readDataFile(userDataDir) {
  const direct = path.join(userDataDir, 'data.json');
  if (fs.existsSync(direct)) {
    return { path: direct, data: readJsonSafe(direct) };
  }
  const candidates = findJsonFiles(userDataDir).filter((p) => /(^|[\\/])data\.json$/i.test(p));
  for (const file of candidates) {
    const data = readJsonSafe(file);
    if (data && (Array.isArray(data.notes) || Array.isArray(data.tags) || data.settings)) {
      return { path: file, data };
    }
  }
  return { path: direct, data: null };
}

function readWindowStateFile(userDataDir) {
  const direct = path.join(userDataDir, 'window-state.json');
  if (fs.existsSync(direct)) {
    return { path: direct, data: readJsonSafe(direct) };
  }
  const candidates = findJsonFiles(userDataDir).filter((p) => /window[-_]?state\.json$/i.test(p));
  for (const file of candidates) {
    return { path: file, data: readJsonSafe(file) };
  }
  return { path: direct, data: null };
}

function normalizeDataShape(data) {
  if (!data || typeof data !== 'object') return null;
  const notes = Array.isArray(data.notes)
    ? data.notes
    : Array.isArray(data.todos)
      ? data.todos
      : Array.isArray(data.items)
        ? data.items
        : null;
  const tags = Array.isArray(data.tags) ? data.tags : null;
  const settings = data.settings && typeof data.settings === 'object' ? data.settings : {};
  return { notes, tags, settings, raw: data };
}

async function waitForDataFile(userDataDir, predicate = () => true, { timeout = 6000, interval = 120, label = 'data.json 条件' } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = readDataFile(userDataDir);
      last = res;
      if (res.data) {
        const norm = normalizeDataShape(res.data);
        const value = predicate(norm, res.data);
        if (value) return { ...res, normalized: norm };
      }
    } catch (e) {
      lastErr = e;
    }
    await sleep(interval);
  }
  const err = new Error(`等待 ${label} 超时(${timeout}ms)；最后读取: ${last && last.path}`);
  if (lastErr) err.cause = lastErr;
  throw err;
}

async function waitForWindowStateFile(userDataDir, predicate = () => true, { timeout = 5000, interval = 120, label = 'window-state.json 条件' } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    const res = readWindowStateFile(userDataDir);
    last = res;
    if (res.data && predicate(res.data)) return res;
    await sleep(interval);
  }
  throw new Error(`等待 ${label} 超时(${timeout}ms)；最后读取: ${last && last.path}`);
}

function getNotes(normalized) {
  if (!normalized || !Array.isArray(normalized.notes)) return [];
  return normalized.notes;
}

function getTags(normalized) {
  if (!normalized || !Array.isArray(normalized.tags)) return [];
  return normalized.tags;
}

module.exports = {
  sleep,
  pad2,
  parseDateKey,
  dateKeyOf,
  todayKey,
  addDaysKey,
  monthKey,
  monthDayKey,
  mdLabel,
  findJsonFiles,
  readJsonSafe,
  readDataFile,
  readWindowStateFile,
  normalizeDataShape,
  waitForDataFile,
  waitForWindowStateFile,
  getNotes,
  getTags,
};
