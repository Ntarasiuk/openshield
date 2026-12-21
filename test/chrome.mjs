// Finds and launches Chrome for Testing (used by the browser tests).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(os.homedir(), '.cache/puppeteer/chrome');
  for (const v of fs.existsSync(base) ? fs.readdirSync(base).sort().reverse() : []) {
    for (const p of [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-linux64/chrome', 'chrome-win64/chrome.exe',
    ]) {
      const full = path.join(base, v, p);
      if (fs.existsSync(full)) return full;
    }
  }
  throw new Error('Chrome for Testing not found. Run: npx @puppeteer/browsers install chrome@stable  (or set CHROME_PATH)');
}

/** Launching is occasionally flaky (TargetCloseError), so retry a few times. */
export async function launch({ extension, args = [] } = {}) {
  let last;
  for (let i = 0; i < 5; i++) {
    let browser;
    try {
      browser = await puppeteer.launch({
        executablePath: findChrome(), headless: process.env.HEADFUL ? false : 'new', pipe: true,
        ignoreDefaultArgs: ['--disable-extensions'], args: ['--no-first-run', '--disable-audio-output', '--enable-unsafe-extension-debugging', ...args],
      });
      if (!extension) return { browser };
      const { id } = await (await browser.target().createCDPSession()).send('Extensions.loadUnpacked', { path: extension });
      return { browser, extId: id };
    } catch (e) { last = e; await browser?.close().catch(() => {}); await new Promise((r) => setTimeout(r, 1000)); }
  }
  throw last;
}
