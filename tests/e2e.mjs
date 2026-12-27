// 根目录 `npm run test:e2e` 的入口：转发到 tests/run-e2e.cjs。
// 保持根 package.json 不变，由测试侧提供可执行入口。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const runner = path.join(here, 'run-e2e.cjs');
const args = [runner, ...process.argv.slice(2)];
const res = spawnSync(process.execPath, args, { stdio: 'inherit' });
if (res.error) {
  console.error(`[e2e] 无法启动运行器: ${res.error.message}`);
  process.exit(1);
}
process.exit(res.status === null ? 1 : res.status);
