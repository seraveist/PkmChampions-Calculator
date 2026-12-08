import { prepareModuleBrowserFixture, installModuleTestBridge } from './browser-module-fixture.mjs';
// Fine-tune planner checks against the actual public or standalone browser build.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_MODE = process.argv.includes('--public');
const AD_FREE = process.argv.includes('--ad-free');
const REQUIRE_BROWSER = process.argv.includes('--require-browser') || process.env.CI === 'true';
const DISABLE_BROWSER_SANDBOX = process.argv.includes('--disable-browser-sandbox') || process.env.UI_SMOKE_DISABLE_SANDBOX === '1';
const {publicRoot:PUBLIC_ROOT,htmlPath:HTML_PATH} = await prepareModuleBrowserFixture({publicMode:PUBLIC_MODE,adFree:AD_FREE});
const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

function contentType(file) {
  const extension = path.extname(file).toLowerCase();
  if (extension === '.html') return 'text/html; charset=utf-8';
  if (extension === '.css') return 'text/css; charset=utf-8';
  if (extension === '.js') return 'text/javascript; charset=utf-8';
  if (extension === '.json') return 'application/json; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

async function startPublicServer() {
  const headersSource = readFileSync(path.join(PUBLIC_ROOT, '_headers'), 'utf8');
  const csp = headersSource.match(/^\s*Content-Security-Policy:\s*(.+)$/m)?.[1]?.trim();
  if (!csp) throw new Error('Public build CSP header was not found.');

  const server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url || '/', 'http://127.0.0.1').pathname);
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_ROOT, relative);
    if (!file.startsWith(`${path.resolve(PUBLIC_ROOT)}${path.sep}`) || !existsSync(file)) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentType(file),
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(readFileSync(file));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

function chromeCandidates() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return [
      process.env.CHROME_PATH,
      path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.PROGRAMFILES || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
  }
  if (process.platform === 'darwin') {
    return [
      process.env.CHROME_PATH,
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
    ];
  }
  return [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

function findChrome() {
  return chromeCandidates().filter(Boolean).find(existsSync) || '';
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function removeTempProfile(dir) {
  const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(dir));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Temporary browser profile is outside the expected directory.');
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) {
        console.warn(`[WARN] Could not remove temporary Chrome profile: ${error.message}`);
        return;
      }
      await sleep(250 * (attempt + 1));
    }
  }
}

async function waitForFile(file, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (existsSync(file)) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${file}`);
}

async function waitFor(predicate, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await sleep(80);
  }
  throw new Error('Timed out waiting for browser state');
}

class CdpClient {
  constructor(url, timeoutMs = 12000) {
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closedError = null;
  }

  rejectPending(error) {
    if (this.closedError) return;
    this.closedError = error;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener('message', async event => {
      try {
        const raw = typeof event.data === 'string'
          ? event.data
          : typeof event.data?.text === 'function'
            ? await event.data.text()
            : Buffer.from(event.data).toString('utf8');
        const message = JSON.parse(raw);
        if (!message.id) {
          for (const listener of this.listeners.get(message.method) || []) listener(message.params || {});
          return;
        }
        if (!this.pending.has(message.id)) return;
        const { resolve, reject, timer } = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } catch (error) {
        this.rejectPending(new Error(`Invalid browser debugging message: ${error.message}`));
      }
    });
    this.socket.addEventListener('close', () => {
      this.rejectPending(new Error('Browser debugging connection closed unexpectedly'));
    });
    this.socket.addEventListener('error', event => {
      const detail = event?.error?.message || event?.message || '';
      this.rejectPending(new Error(`Browser debugging connection failed${detail ? `: ${detail}` : ''}`));
    });
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
      this.socket.addEventListener('close', () => reject(new Error('Browser debugging connection closed before opening')), { once: true });
    });
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) || [];
    listeners.push(listener);
    this.listeners.set(method, listeners);
  }

  send(method, params = {}) {
    if (this.closedError) return Promise.reject(this.closedError);
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Browser debugging connection is unavailable for ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Browser command timed out: ${method}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, awaitPromise = false) {
    const response = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    }
    return response.result?.value;
  }

  close() {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('Browser debugging client closed'));
    }
    this.pending.clear();
    this.socket?.close();
  }
}

function check(condition, label, detail = '') {
  if (!condition) throw new Error(`${label}${detail ? `: ${detail}` : ''}`);
  console.log(`[PASS] ${label}`);
}

async function setViewport(client, width, height) {
  await client.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width <= 760,
  });
  await sleep(80);
}

async function captureScreenshot(client, name) {
  const outputDir = process.env.UI_SMOKE_SCREENSHOT_DIR;
  if (!outputDir) return;
  mkdirSync(outputDir, { recursive: true });
  const result = await client.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
  });
  writeFileSync(path.join(outputDir, `${name}.png`), Buffer.from(result.data, 'base64'));
}

async function installAxe(client) {
  await client.evaluate(AXE_SOURCE);
  check(await client.evaluate(`typeof axe?.run === 'function'`), 'axe accessibility runtime is available');
}

async function checkAxe(client, label) {
  const violations = await client.evaluate(`axe.run(document, { resultTypes: ['violations'] }).then(result => (
    result.violations
      .filter(violation => ['critical', 'serious', 'moderate'].includes(violation.impact))
      .map(violation => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.slice(0, 3).map(node => ({
          target: node.target.join(' '),
          summary: node.failureSummary,
        })),
      }))
  ))`, true);
  check(violations.length === 0, `${label} has no critical, serious, or moderate accessibility violations`, JSON.stringify(violations));
}

async function main() {
  check(existsSync(HTML_PATH), `${PUBLIC_MODE ? 'public index' : 'generated HTML'} exists`);
  const chrome = findChrome();
  if (!chrome) {
    if (REQUIRE_BROWSER) throw new Error('Chrome/Edge executable is required but was not found.');
    console.log('[SKIP] Chrome/Edge executable was not found; browser layout smoke did not run.');
    return;
  }

  const publicServer = PUBLIC_MODE ? await startPublicServer() : null;
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'pkmchampions-ui-'));
  const activePortFile = path.join(userDataDir, 'DevToolsActivePort');
  const url = `${publicServer?.url || pathToFileURL(HTML_PATH).href}#calc`;
  const browserArgs = [
    '--headless=new',
    '--disable-gpu-sandbox',
    '--disable-gpu-shader-disk-cache',
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-allow-origins=*',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
  ];
  if (DISABLE_BROWSER_SANDBOX) browserArgs.push('--no-sandbox');
  browserArgs.push('about:blank');
  const browser = spawn(chrome, browserArgs, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let browserDiagnostics = '';
  browser.stderr?.on('data', chunk => {
    if (browserDiagnostics.length < 16000) browserDiagnostics += chunk.toString();
  });

  let client;
  try {
    await waitForFile(activePortFile);
    const [port] = readFileSync(activePortFile, 'utf8').trim().split(/\r?\n/);
    const targets = await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        return response.ok ? response.json() : null;
      } catch (_) {
        return null;
      }
    });
    const target = targets.find(item => item.type === 'page');
    check(target?.webSocketDebuggerUrl, 'browser page target is available');

    client = new CdpClient(target.webSocketDebuggerUrl);
    await client.connect();
    const browserErrors = [];
    client.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      browserErrors.push(exceptionDetails?.exception?.description || exceptionDetails?.text || 'Runtime exception');
    });
    client.on('Log.entryAdded', ({ entry }) => {
      if (entry?.level === 'error') browserErrors.push(`${entry.text}${entry.url ? ` (${entry.url})` : ''}`);
    });
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await client.send('Log.enable');
    await installModuleTestBridge(client);
    await client.send('Page.navigate', { url });
    await sleep(200);
    await waitFor(() => client.evaluate(`document.readyState === 'complete'`));
    const appReady = await waitFor(
      () => client.evaluate(`typeof applyPokemonToCalcSide === 'function'`),
      10000,
    ).catch(() => false);
    if (!appReady) console.error('Startup state:', await client.evaluate(`({url:location.href, title:document.title, ready:document.readyState, scripts:[...document.scripts].map(s=>s.src), body:document.body?.innerText?.slice(0,400)})`));
    check(appReady, `${PUBLIC_MODE ? 'public' : 'standalone'} app runtime initializes`, browserErrors.join(' | '));
    if (PUBLIC_MODE && AD_FREE) {
      const advertisingRailCount = await client.evaluate(`document.querySelectorAll('.ad-rail, .side-rail').length`);
      check(advertisingRailCount === 0, 'ad-free public runtime contains no advertising rails', String(advertisingRailCount));
    }


    const report=[];
    await client.evaluate("initPartyPresets();openPartyPresetModal()");
    check(await client.evaluate("document.getElementById('partyPresetModal').open && document.querySelector('.party-preset-empty-group').open"),'new profiles can access empty parties');
    await client.evaluate("closePartyPresetModal();updatePartyPresetPokemon(0,0,'garchomp');updatePartyPresetPokemon(8,2,'snorlax');openPartyPresetModal()");
    const disclosure = index => '[data-party-toggle="' + index + '"]';
    const isOpen = index => client.evaluate("document.querySelector(" + JSON.stringify(disclosure(index)) + ").getAttribute('aria-expanded')==='true'");
    check(await isOpen(0) && await isOpen(8) && !await isOpen(1),'every populated party opens, including a later numbered party');
    check(await client.evaluate("!document.querySelector('.party-preset-empty-group').open && document.querySelectorAll('.party-preset-empty-list .party-preset-party').length===8"),'unused parties share one collapsed section');
    await client.evaluate("document.querySelector(" + JSON.stringify(disclosure(8)) + ").click();renderPartyPresetModal()");
    check(!await isOpen(8),'a manual collapse survives a redraw while editing');
    check(await client.evaluate("document.querySelector('#party-slots-0 .party-preset-available:not([open])') && !document.querySelector('#party-slots-0 > .party-preset-slot-grid > .party-preset-slot:not(.filled)')"),'member lists hide unused slots until requested');
    await client.evaluate("document.querySelector('#party-slots-0 .party-preset-available summary').click();renderPartyPresetModal()");
    check(await client.evaluate("document.querySelector('#party-slots-0 .party-preset-available').open && document.querySelector('#party-slots-0 [data-slot-index=\\\"5\\\"]').getClientRects().length>0"),'the add control exposes the original empty slot numbers across redraws');
    await client.evaluate("closePartyPresetModal();openPartyPresetModal()");
    check(await isOpen(8),'reopening restores roster-first defaults');
    await client.evaluate("document.querySelector('[data-party-slot-toggle]').click()");
    check(await client.evaluate("document.querySelectorAll('#partyPresetBody .party-preset-detail:not([hidden]) .stat-table input').length===6 && !document.querySelector('#partyPresetBody .stat-table select')"),'party has the shared six-stat effort table without battle ranks');
    await client.evaluate("document.querySelector('[data-preset-ev=hp]').value='32';document.querySelector('[data-preset-ev=hp]').dispatchEvent(new Event('change',{bubbles:true}));");
    check(await client.evaluate("partyPresetData.parties[0].members[0].evs.hp===32"),'party effort edit persists');
    for(const width of [1440,768,390,320]) {
      await setViewport(client,width,1000);
      await captureScreenshot(client,'party-remodel-'+width);
      const layout=await client.evaluate("({width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,body:document.getElementById('partyPresetBody').scrollWidth-document.getElementById('partyPresetBody').clientWidth,outerScroll:document.getElementById('partyPresetModal').scrollHeight-document.getElementById('partyPresetModal').clientHeight})");
      check(layout.overflow<=1 && layout.body<=1 && layout.outerScroll<=1,'party editor fits '+width+'px',JSON.stringify(layout));report.push(layout);
      const detailBeforePicker = await client.evaluate(`(() => {
        const row = document.querySelector('.party-preset-slot.filled .party-preset-slot-head');
        const toggle = row.querySelector('[data-party-slot-toggle]');
        const sprite = row.querySelector('.pokemon-sprite-slot');
        const picker = row.querySelector('[data-preset-field=pokemon]');
        return toggle.getBoundingClientRect().right <= sprite.getBoundingClientRect().left &&
          sprite.getBoundingClientRect().right <= picker.getBoundingClientRect().left &&
          !!toggle.querySelector('svg:not(.ui-chevron)') && !!picker.querySelector('.ui-chevron');
      })()`);
      check(detailBeforePicker,'member details have a distinct icon before the sprite at '+width+'px');
      await client.evaluate("document.querySelector('[data-preset-field=pokemon]').click()");
      check(await client.evaluate("document.querySelector('dialog.picker-dialog[data-kind=pokemon][open]') && document.querySelector('.pokemon-option .picker-pokemon-types')"),'party Pokemon picker shares stat/type columns at '+width+'px');
      await captureScreenshot(client,'party-remodel-picker-'+width);
      await client.evaluate("document.querySelector('[data-picker-close]').click()");await sleep(80);
    }
    await installAxe(client);
    await checkAxe(client,'party editor light');
    await client.evaluate("document.documentElement.dataset.theme='dark'");
    await checkAxe(client,'party editor dark');
    await client.evaluate("document.querySelector('[data-preset-field=nature]').click()");
    await checkAxe(client,'party nature picker');
    await client.evaluate("document.querySelector('.picker-dialog .nature-option[data-id=adamant]').click()");await sleep(100);
    check(await client.evaluate("partyPresetData.parties[0].members[0].nature==='adamant' && document.activeElement.dataset.presetField==='nature'"),'party selection updates state and restores trigger focus');
    await client.evaluate("document.querySelector('[data-party-slot-toggle]').click()");
    check(await client.evaluate("document.querySelector('[data-party-slot-toggle]').getAttribute('aria-expanded')==='false' && document.activeElement.hasAttribute('data-party-slot-toggle')"),'slot disclosure state and focus stay synchronized');
    await client.evaluate("openPartyPresetTextDialog(0,'export')");
    check(await client.evaluate("document.getElementById('partyPresetTextDialog').open && document.getElementById('partyPresetTextArea').value.includes('Garchomp')"),'Showdown export retains the stored build');
    await checkAxe(client,'party text dialog');
    await captureScreenshot(client,'party-remodel-text-320');
    await client.evaluate("closePartyPresetTextDialog();document.querySelector('.party-preset-clear:not(:disabled)').click()");
    await waitFor(()=>client.evaluate("!!document.querySelector('[data-undo-cleared-slot]')"));
    check(await client.evaluate("document.querySelector('[data-undo-cleared-slot]').getClientRects().length>0"),'clearing the last member keeps Undo visible');
    await client.evaluate("document.querySelector('[data-undo-cleared-slot]').click()");
    check(await client.evaluate("partyPresetData.parties[0].members[0].pokemon==='garchomp' && partyPresetData.parties[0].members[0].evs.hp===32"), 'undo restores the cleared party member and its build');
    await client.evaluate("closePartyPresetModal();openPartyPresetPicker('calc:atk')");
    await checkAxe(client,'party member load dialog');
    await captureScreenshot(client,'party-remodel-load-320');
    await client.evaluate("document.querySelector('[data-party-picker-slot]').click()");
    check(await client.evaluate("state.atk.pokemonIdx==='garchomp' && state.atk.evs.hp===32 && state.atk.nature==='adamant'"),'load dialog sends the complete build to calculator');
    const exceptions=browserErrors.filter(e=>!/(net::ERR|Failed to load resource|favicon|pokeapi|pokemonshowdown)/i.test(e));
    check(!exceptions.length,'no runtime exceptions',exceptions.join(' | '));
    writeFileSync(path.join(ROOT,'docs/party-remodel-browser-verification.json'),JSON.stringify(report,null,2)+'\n');
  } catch (error) {
    const detail = browserDiagnostics.trim().split(/\r?\n/).slice(-6).join(' | ');
    if (detail) error.message = `${error.message} (${detail})`;
    throw error;
  } finally {
    if (client) {
      try {
        await Promise.race([client.send('Browser.close'), sleep(500)]);
      } catch (_) {}
    }
    client?.close();
    const browserExited = new Promise(resolve => browser.once('exit', resolve));
    browser.kill();
    await Promise.race([browserExited, sleep(1500)]);
    await removeTempProfile(userDataDir);
    if (publicServer) await new Promise(resolve => publicServer.server.close(resolve));
  }
}

main().catch(error => {
  console.error(`[FAIL] ${error.message}`);
  process.exit(1);
});
