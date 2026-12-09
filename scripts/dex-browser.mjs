import { prepareModuleBrowserFixture, installModuleTestBridge } from './browser-module-fixture.mjs';
// Dex checks against the actual public or standalone browser build.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import {checkDexTableScrolling} from './dex-table-browser-checks.mjs';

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


    const report = [];
    await client.evaluate("activateMainPage('dex', { updateHash: true })", true);
    check(await client.evaluate(`(() => {
      const button = document.querySelector('#dexTypeFilter [data-filter-type="Normal"]');
      const width = button.getBoundingClientRect().width;
      button.focus();
      button.click();
      const selected = button.isConnected && document.activeElement === button &&
        button.getAttribute('aria-pressed') === 'true' && getComputedStyle(button).boxShadow === 'none' &&
        button.getBoundingClientRect().width === width;
      button.click();
      return selected && button.getAttribute('aria-pressed') === 'false' && document.activeElement === button;
    })()`), 'toggling a type keeps its width and its original focused button');
    await client.evaluate("openDexDetailPage('pokemon','charizard')");
    for (const category of ['Physical', 'Special', 'Status', '']) {
      await client.evaluate(`document.querySelector('#dexFullPageDetail [data-learnset-category="${category}"]').click()`);
      check(await client.evaluate(`(() => {
        const links = [...document.querySelectorAll('#dexFullPageDetail .dex-learnset-move-link')];
        return links.length > 0 && links.every(link => !'${category}' || MoveById[link.dataset.id].cat === '${category}')
          && document.activeElement.dataset.learnsetCategory === '${category}';
      })()`), 'category filter and focus work for '+(category || 'all'));
    }
    await client.evaluate("document.querySelector('#dexFullPageDetail [data-learnset-filter=Fire]').click();document.querySelector('#dexFullPageDetail [data-learnset-category=Physical]').click()");
    check(await client.evaluate("[...document.querySelectorAll('#dexFullPageDetail .dex-learnset-move-link')].every(link=>MoveById[link.dataset.id].type==='Fire'&&MoveById[link.dataset.id].cat==='Physical') && document.querySelectorAll('#dexFullPageDetail .dex-learnset-move-link').length>0"), 'category and type filters apply together');
    await client.evaluate("document.querySelector('#dexFullPageDetail [data-dex-link=pokemon][data-id=charizardmegax]').click();document.querySelector('#dexDetailBody [data-learnset-category=Special]').click()");
    check(await client.evaluate("document.getElementById('dexDetailModal').open && [...document.querySelectorAll('#dexDetailBody .dex-learnset-move-link')].every(link=>MoveById[link.dataset.id].cat==='Special')"), 'form popup supports the same category filtering');
    await client.evaluate("document.getElementById('dexDetailClose').click()");
    check(await client.evaluate("document.querySelector('#dexFullPageDetail [data-learnset-category=Physical]').getAttribute('aria-pressed')==='true' && document.querySelector('#dexFullPageDetail [data-learnset-filter=Fire]').getAttribute('aria-pressed')==='true'"), 'closing a form popup preserves the underlying filters');
    await client.evaluate("document.querySelector('#dexFullPageDetail [data-learnset-category=Status]').focus()");
    await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
    await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await sleep(80);
    check(await client.evaluate("document.querySelector('#dexFullPageDetail [data-learnset-category=Status]').getAttribute('aria-pressed')==='true'"), 'keyboard can switch the category filter');
    await client.evaluate("openDexDetailPage('pokemon','garchomp')");
    check(await client.evaluate("dexFullPageCtx.learnsetFilter.type===null && dexFullPageCtx.learnsetFilter.category===null"), 'a newly opened Pokemon starts with all moves');
    for (const [tab, type, id] of [['pokemon','pokemon','charizard'], ['moves','move','knockoff'], ['abilities','ability','overgrow'], ['items','item','charizarditex']]) {
      await client.evaluate(`document.querySelector('[data-dex="${tab}"]').click();document.getElementById('dexResetFilters').click();document.querySelector('#dex-${tab} [data-dex-id="${id}"] .dex-row-open').click()`);
      check(await client.evaluate(`document.querySelector('#dexFullPageBody[data-detail-kind="${type}"] .dex-detail-overview h2')?.textContent.trim() && !document.getElementById('dexDetailModal').open && document.activeElement.id==='dexFullPageBack'`), tab + ' list opens its named full page');
      if (type === 'item') {
        await client.evaluate("document.querySelector('#dexFullPageBody [data-dex-link=pokemon][data-id=charizardmegax]').click()");
        check(await client.evaluate("document.getElementById('dexDetailModal').open && dexFullPageCtx.id==='charizarditex'"), 'mega stone links to its form without losing the item page');
        await client.evaluate("closeDexDetail()");
      }
      await client.evaluate("document.getElementById('dexFullPageBack').click()");
      check(await client.evaluate(`document.activeElement.closest('[data-dex-id]')?.dataset.dexId==='${id}'`), tab + ' back returns to the originating row');
    }
    await client.evaluate("openDexDetailPage('move','knockoff')");
    check(await client.evaluate("document.getElementById('dexFullPageBody').innerText.includes('메가스톤 제외') && document.getElementById('dexFullPageBody').innerText.includes('PP') && !document.getElementById('dexFullPageBody').innerText.includes('플래그')"), 'move detail shows PP, corrected conditions and readable traits');
    for (const [type, id] of [['move','earthquake'], ['move','protect'], ['item','leftovers']]) {
      await client.evaluate(`openDexDetailPage('${type}','${id}')`);
      check(await client.evaluate("!document.querySelector('#dexFullPageDetail [data-dex-apply], #dexFullPageActions')"), type + ' page has no calculator shortcuts or action footer');
      await client.evaluate(`openDexDetail('${type}','${id}')`);
      check(await client.evaluate("document.getElementById('dexDetailActions').hidden && !document.querySelector('#dexDetailActions button')"), type + ' dialog has no calculator shortcuts or empty action bar');
      await client.evaluate("closeDexDetail()");
    }
    await client.evaluate("openDexDetailPage('pokemon','garchomp')");
    check(await client.evaluate("document.querySelectorAll('#dexFullPageDetail [data-dex-apply]').length===2"), 'Pokemon detail retains both calculator destinations');
    await client.evaluate("closeDexFullPage();document.querySelector('[data-dex=moves]').click();document.getElementById('dexSearch').value='baddybad';renderDexContent('baddybad')");
    check(await client.evaluate("document.querySelectorAll('#dexBodyMoves tr[data-dex-id]').length===0"), 'default move scope excludes unconnected reference moves');
    check(await client.evaluate("!document.querySelector('[data-dex-scope]') && !buildDexContent('move','baddybad')"), 'reference moves have no browsing or detail route');
    await client.evaluate("document.querySelector('[data-dex=abilities]').click();document.getElementById('dexResetFilters').click()");
    check(await client.evaluate("document.querySelectorAll('#dexBodyAbilities tr[data-dex-id]').length===ABILITIES.filter(a=>PokemonByAbility[a.id]?.length).length && !buildDexContent('ability','airlock')"),'ability list and detail are limited to roster abilities');
    await client.evaluate("document.querySelector('[data-dex=moves]').click()");
    check(await client.evaluate("document.getElementById('dexSearch').value==='baddybad'"), 'search survives switching Dex tabs');
    await client.evaluate("document.getElementById('dexResetFilters').click()");
    check(await client.evaluate("document.querySelectorAll('#dexBodyMoves tr[data-dex-id]').length===MOVES.filter(m=>m.id==='struggle'||PokemonByMove[m.id]?.length).length && !MOVES.some(m=>m.id.startsWith('gmax')) && MOVES.every(m=>Number.isInteger(m.pp))"), 'reset shows all roster moves with PP');
    const summarySpecies=await client.evaluate("['venusaur', [...POKEMON].sort((a,b)=>relatedPokemonForms(b).length-relatedPokemonForms(a).length)[0].id, POKEMON.find(p=>!relatedPokemonForms(p).length).id]");
    for (const width of [1440,768,375,320]) {
      await setViewport(client,width,1000);
      for (const id of summarySpecies) {
        await client.evaluate('openDexDetailPage("pokemon",'+JSON.stringify(id)+');document.querySelector(".dex-detail-overview").scrollIntoView({block:"start"})');
        report.push({width,id,summary:await client.evaluate("(()=>{const root=document.querySelector('#dexFullPageBody'),frame=root.querySelector('.dex-detail-summary');return {height:frame.getBoundingClientRect().height,abilitiesHeight:root.querySelector('.dex-detail-abilities').getBoundingClientRect().height,overflow:document.documentElement.scrollWidth-innerWidth,clipped:[...frame.querySelectorAll('.dex-detail-fact,.dex-matchup-types')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.textContent)}})()")});
        await captureScreenshot(client,'dex-summary-'+id+'-'+width);
      }
      await client.evaluate("openDexDetail('pokemon','venusaur')");
      await captureScreenshot(client,'dex-summary-popup-'+width);
      await client.evaluate('closeDexDetail()');
    }
    for (const width of [1440,375,320]) {
      await setViewport(client,width,1000);
      await client.evaluate("openDexDetailPage('pokemon','charizard');document.querySelector('#dexFullPageDetail [data-learnset-category=Special]').click();document.querySelector('#dexFullPageDetail [data-learnset-filter=Fire]').click();document.querySelector('.dex-learnset-section').scrollIntoView({block:'start'})");
      const layout = await client.evaluate(`(() => ({
        viewport:innerWidth, scale:visualViewport.scale, overflow:document.documentElement.scrollWidth-innerWidth,
        controls:[...document.querySelectorAll('#dexFullPageDetail [data-learnset-category]')].map(el=>({label:el.innerText,left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right})),
        shown:document.querySelector('#dexFullPageDetail .dex-learnset-count').innerText,
      }))()`);
      check(layout.overflow<=1 && layout.viewport<=width+1 && Math.abs(layout.scale-1)<0.01, 'Dex detail fits at '+width+'px',JSON.stringify(layout));
      check(layout.controls.every(el=>el.left>=0&&el.right<=width+1), 'category buttons fit at '+width+'px',JSON.stringify(layout));
      report.push({width,...layout});
      await captureScreenshot(client,'dex-learnset-'+width);
    }
    await installAxe(client);
    await checkAxe(client,'Dex filtered Pokemon detail');
    await client.evaluate("document.documentElement.dataset.theme='dark'");
    await checkAxe(client,'Dex filtered Pokemon detail in dark theme');
    await captureScreenshot(client,'dex-learnset-dark');
    await client.evaluate("openDexDetail('move','knockoff')");
    check(await client.evaluate("document.getElementById('dexDetailBody').scrollTop===0"), 'new popup starts at its basic information instead of the previous scroll position');
    await checkAxe(client,'Dex move popup in dark theme');
    await captureScreenshot(client,'dex-move-popup-dark');
    await client.evaluate("closeDexDetail();document.documentElement.dataset.theme='light';closeDexFullPage();document.querySelector('[data-dex=moves]').click()");
    check(await client.evaluate("document.documentElement.scrollWidth<=innerWidth+1"),'mobile move list including PP has no page overflow');
    await checkAxe(client,'Champions move list with PP');
    await captureScreenshot(client,'dex-move-list-320');
    for (const width of [320,390,768,1440]) {
      await setViewport(client,width,1000);
      for (const [species, move, power] of [['gengar','nightshade','고정 피해'],['hydrapple','ficklebeam','80/160']]) {
        const geometry = await client.evaluate(`(() => {
          openDexDetailPage('pokemon', ${JSON.stringify(species)});
          const row = document.querySelector('#dexFullPageBody [data-dex-link="move"][data-id="${move}"]');
          const value = row.querySelector('.picker-move-power'), category = row.querySelector('.picker-move-category');
          const text = document.createRange(); text.selectNodeContents(value);
          return { label: value.textContent, right: text.getBoundingClientRect().right, next: category.getBoundingClientRect().left };
        })()`);
        check(geometry.label===power && geometry.right<=geometry.next+1, move+' power fits at '+width+'px',JSON.stringify(geometry));
      }
      await client.evaluate("closeDexFullPage();document.querySelector('[data-dex=pokemon]').click();document.getElementById('dexSearch').value='켄타로스';renderDexContent('켄타로스')");
      check(await client.evaluate("(()=>{const names=[...document.querySelectorAll('#dexBodyPokemon [data-dex-id^=taurospaldea] .dex-pokemon-name-text')];return names.length>=3 && names.every(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1)})()"), 'Paldean Tauros form names fit at '+width+'px');
      await client.evaluate("closeDexFullPage();document.querySelector('[data-dex=moves]').click();document.getElementById('dexSearch').value='나이트헤드';renderDexContent('나이트헤드')");
      check(await client.evaluate("(()=>{const cell=document.querySelector('#dexBodyMoves [data-dex-id=nightshade] .dex-power');return cell.textContent==='고정 피해'&&cell.scrollWidth<=cell.clientWidth+1})()"), 'Dex power column fits at '+width+'px');
    }
    await client.evaluate("document.querySelector('[data-dex=pokemon]').click();document.getElementById('dexSearch').value='팬텀';renderDexContent('팬텀');document.querySelector('[data-dex-id=gengar] .dex-row-open').click()");
    check(await client.evaluate("document.activeElement.id==='dexFullPageBack'"), 'Dex detail receives focus');
    await client.evaluate("document.getElementById('dexFullPageBack').click()");
    check(await client.evaluate("document.activeElement.closest('[data-dex-id]')?.dataset.dexId==='gengar'"), 'Dex back restores the original row');
    await checkDexTableScrolling({client,check,setViewport,captureScreenshot,checkAxe,report});
    const exceptions=browserErrors.filter(e=>!/(net::ERR|Failed to load resource|favicon|pokeapi|pokemonshowdown)/i.test(e));
    check(!exceptions.length,'no runtime exceptions',exceptions.join(' | '));
    writeFileSync(path.join(ROOT,'docs/dex-browser-verification.json'),JSON.stringify(report,null,2)+'\n');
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
