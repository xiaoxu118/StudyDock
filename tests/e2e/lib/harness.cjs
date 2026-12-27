'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resultPath, ensureDir, EVIDENCE_DIR } = require('./paths.cjs');

const STATUS_LABEL = {
  passed: '通过',
  failed: '失败',
  blocked: '阻塞',
  skipped: '未执行',
};

class BlockedError extends Error {
  constructor(reason, extra = {}) {
    super(reason);
    this.name = 'BlockedError';
    this.reason = reason;
    this.manual = !!extra.manual;
    this.detail = extra.detail || null;
    this.evidence = Array.isArray(extra.evidence) ? extra.evidence : extra.evidence ? [extra.evidence] : [];
  }
}

class AssertionError extends Error {}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`步骤超时(${ms}ms)：${label}`)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function formatError(err) {
  if (!err) return '未知错误';
  const msg = err.message || String(err);
  const stack = err.stack ? String(err.stack).split('\n').slice(0, 6).join('\n') : '';
  return stack ? `${msg}\n${stack}` : msg;
}

function formatErrorShort(err) {
  if (!err) return '未知错误';
  return String(err.message || err).split('\n')[0];
}

class Suite {
  constructor(name, meta = {}) {
    this.name = name;
    this.title = meta.title || name;
    this.acceptance = meta.acceptance || '';
    this.description = meta.description || '';
    this.results = [];
    this.current = null;
    this.aborted = false;
    this.runId = process.env.STUDYDOCK_RUN_ID || `run-${Date.now()}`;
    this.startedAt = new Date().toISOString();
    ensureDir(EVIDENCE_DIR);
  }

  attach(filePath) {
    if (!filePath || !this.current) return;
    if (!this.current.evidence.includes(filePath)) this.current.evidence.push(filePath);
  }

  attachJSON(fileName, obj) {
    ensureDir(EVIDENCE_DIR);
    const file = path.join(EVIDENCE_DIR, fileName);
    fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
    this.attach(file);
    return file;
  }

  writeResult(finished = false) {
    const summary = this.summary();
    const payload = {
      suite: this.name,
      title: this.title,
      acceptance: this.acceptance,
      description: this.description,
      runId: this.runId,
      startedAt: this.startedAt,
      finishedAt: finished ? new Date().toISOString() : null,
      environment: {
        platform: process.platform,
        platformRelease: os.release(),
        arch: process.arch,
        node: process.version,
        cwd: process.cwd(),
        keepData: process.env.STUDYDOCK_KEEP_DATA === '1',
      },
      results: this.results,
      summary,
    };
    const file = resultPath(this.name);
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    return file;
  }

  summary() {
    const s = { passed: 0, failed: 0, blocked: 0, skipped: 0, total: this.results.length };
    for (const r of this.results) {
      if (s[r.status] !== undefined) s[r.status] += 1;
    }
    return s;
  }

  /** 记录一个前置阻塞（例如环境缺失、实现尚未就绪），不会中断进程。 */
  async recordBlocked(id, title, reason, opts = {}) {
    return this.check(
      id,
      title,
      () => ({ status: 'blocked', reason, manual: !!opts.manual, detail: opts.detail }),
      opts
    );
  }

  async recordSkipped(id, title, reason, opts = {}) {
    return this.check(id, title, () => ({ status: 'skipped', reason }), opts);
  }

  async check(id, title, fn, opts = {}) {
    if (this.aborted) {
      return this._push({
        id,
        title,
        acceptance: opts.acceptance || this.acceptance,
        status: 'skipped',
        reason: '前置关键步骤失败/阻塞，本用例未执行',
        manual: false,
        durationMs: 0,
        evidence: [],
        error: null,
      });
    }

    const started = Date.now();
    const result = {
      id,
      title,
      acceptance: opts.acceptance || this.acceptance,
      status: 'passed',
      reason: null,
      detail: null,
      manual: !!opts.manual,
      durationMs: 0,
      evidence: [],
      error: null,
    };
    this.current = result;

    try {
      const timeoutMs = opts.timeoutMs || 60000;
      const ret = await withTimeout(Promise.resolve().then(fn), timeoutMs, `${id} ${title}`);
      if (ret && typeof ret === 'object') {
        if (ret.status && ['passed', 'failed', 'blocked', 'skipped'].includes(ret.status)) {
          result.status = ret.status;
        }
        if (ret.reason) result.reason = ret.reason;
        if (ret.detail !== undefined) result.detail = ret.detail;
        if (ret.manual !== undefined) result.manual = !!ret.manual;
        if (ret.error) result.error = String(ret.error);
        if (ret.evidence) {
          for (const f of [].concat(ret.evidence)) {
            if (f && !result.evidence.includes(f)) result.evidence.push(f);
          }
        }
      }
    } catch (err) {
      if (err instanceof BlockedError) {
        result.status = 'blocked';
        result.reason = err.reason;
        result.manual = err.manual;
        result.detail = err.detail;
        for (const f of err.evidence || []) {
          if (f && !result.evidence.includes(f)) result.evidence.push(f);
        }
      } else {
        result.status = 'failed';
        result.error = formatError(err);
        result.reason = formatErrorShort(err);
        if (typeof opts.onFail === 'function') {
          try {
            await opts.onFail(err, result);
          } catch (hookErr) {
            result.detail = `${result.detail || ''}\n[fail hook] ${formatErrorShort(hookErr)}`.trim();
          }
        }
        if (opts.critical) this.aborted = true;
      }
    }

    result.durationMs = Date.now() - started;
    this.current = null;
    return this._push(result);
  }

  _push(result) {
    this.results.push(result);
    this.writeResult(false);
    const label = STATUS_LABEL[result.status] || result.status;
    const mark = result.status === 'passed' ? '[PASS]' : result.status === 'failed' ? '[FAIL]' : result.status === 'blocked' ? '[BLOCK]' : '[SKIP]';
    let line = `${mark} ${result.id} ${result.title} (${result.status === 'passed' ? label : label}${result.durationMs ? `, ${result.durationMs}ms` : ''})`;
    if (result.reason) line += ` — ${result.reason}`;
    if (result.manual) line += ' [需人工/平台确认]';
    console.log(line);
    return result;
  }

  async finalize() {
    const file = this.writeResult(true);
    const s = this.summary();
    console.log(`\n[${this.name}] 汇总: 通过 ${s.passed} / 失败 ${s.failed} / 阻塞 ${s.blocked} / 未执行 ${s.skipped}（共 ${s.total}）`);
    console.log(`[${this.name}] 结果文件: ${file}`);
    return s;
  }

  exitCode() {
    const s = this.summary();
    if (s.failed > 0) return 1;
    if (s.blocked > 0) return 2;
    if (s.total === 0) return 2;
    return 0;
  }
}

module.exports = {
  Suite,
  BlockedError,
  AssertionError,
  withTimeout,
  formatError,
  formatErrorShort,
  STATUS_LABEL,
};
