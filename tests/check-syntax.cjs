'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const TESTS_DIR = __dirname;

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.isFile() && /\.(cjs|mjs|js)$/i.test(entry.name)) acc.push(full);
  }
  return acc;
}

const files = walk(TESTS_DIR).sort();
let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    console.log(`[OK]   ${path.relative(TESTS_DIR, file)}`);
  } catch (e) {
    failed += 1;
    console.error(`[FAIL] ${path.relative(TESTS_DIR, file)}`);
    const msg = `${(e.stderr && e.stderr.toString()) || ''}${(e.stdout && e.stdout.toString()) || ''}`.trim() || String(e.message || e);
    console.error(msg);
  }
}

console.log(`\n语法检查完成：${files.length - failed}/${files.length} 通过${failed ? `，${failed} 个失败` : ''}`);
process.exitCode = failed ? 1 : 0;
