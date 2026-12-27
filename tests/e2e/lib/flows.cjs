'use strict';

const ui = require('./ui.cjs');
const { sleep } = require('./data.cjs');
const { evidencePath } = require('./paths.cjs');
const { launchApp } = require('./electron.cjs');

async function createNoteViaMain(page, { title = '', body = '', back = true } = {}) {
  if (!title && !body) throw new Error('createNoteViaMain 需要 title 或 body');
  await ui.waitScreen(page, 'list');
  await ui.clickNewButton(page);
  if (title) {
    await ui.fillEditorTitle(page, title);
    await ui.waitEditorSaved(page);
  }
  if (body) {
    await ui.fillEditorBody(page, body);
    await ui.waitEditorSaved(page);
  }
  if (back) {
    await ui.backFromEditor(page, { to: 'list' });
    await sleep(220);
  }
}

async function quitForRestart(ctx, { timeout = 8000 } = {}) {
  const exited = await ctx.quitGracefully(timeout);
  if (exited) {
    try {
      await Promise.race([ctx.app.close(), sleep(2200)]);
    } catch (_) {
      // ignore
    }
  } else {
    await ctx.dispose();
  }
  await sleep(250);
  return exited;
}

async function relaunch(userDataDir, opts = {}) {
  const ctx = await launchApp({ userDataDir, ...opts });
  await ui.waitMainReady(ctx.mainPage);
  return ctx;
}

async function captureScreenshot(page, fileName, suite) {
  const file = evidencePath(fileName);
  await sleep(180);
  await page.screenshot({ path: file, animations: 'disabled' }).catch(async () => {
    await page.screenshot({ path: file });
  });
  if (suite) suite.attach(file);
  return file;
}

module.exports = {
  createNoteViaMain,
  quitForRestart,
  relaunch,
  captureScreenshot,
};
