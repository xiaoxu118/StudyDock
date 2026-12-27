'use strict';

const fs = require('node:fs');
const path = require('node:path');

// tests/e2e/lib -> project root
const ROOT = path.resolve(__dirname, '..', '..', '..');
const TESTS_DIR = path.join(ROOT, 'tests');
const TMP_DIR = path.join(ROOT, '.tmp');
const EVIDENCE_DIR = path.join(TMP_DIR, 'test-evidence');
const RESULTS_DIR = path.join(EVIDENCE_DIR, 'results');
const USERDATA_ROOT = path.join(TMP_DIR, 'test-userdata');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeRm(target) {
  if (!target) return;
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  } catch (_) {
    // 清理失败不阻塞测试主流程
  }
}

function createUserDataDir(label) {
  ensureDir(USERDATA_ROOT);
  const safeLabel = String(label || 'suite').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40);
  const dir = path.join(
    USERDATA_ROOT,
    `${safeLabel}-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 7)}`
  );
  ensureDir(dir);
  return dir;
}

function evidencePath(name) {
  ensureDir(EVIDENCE_DIR);
  return path.join(EVIDENCE_DIR, name);
}

function resultPath(suiteName) {
  ensureDir(RESULTS_DIR);
  return path.join(RESULTS_DIR, `${suiteName}.json`);
}

module.exports = {
  ROOT,
  TESTS_DIR,
  TMP_DIR,
  EVIDENCE_DIR,
  RESULTS_DIR,
  USERDATA_ROOT,
  ensureDir,
  safeRm,
  createUserDataDir,
  evidencePath,
  resultPath,
};
