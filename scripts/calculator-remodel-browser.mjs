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
import { readDamageUiFlow, checkDamageUiFlow } from './damage-ui-flow.mjs';
import { runClientPerformanceBrowserChecks, runSlotCacheBrowserChecks } from './client-performance-browser-checks.mjs';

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
  await client.send('Emulation.setTouchEmulationEnabled', {
    enabled: width <= 760,
    maxTouchPoints: width <= 760 ? 5 : 1,
  });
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


    checkDamageUiFlow(await client.evaluate(`(${readDamageUiFlow.toString()})()`, true));
    check(true, 'damage cards, hit controls and observed-field navigation agree');
    await client.evaluate('window.damageFlowBeforeReload = true');
    await client.send('Page.reload', {});
    await waitFor(() => client.evaluate("!window.damageFlowBeforeReload && document.readyState==='complete' && typeof applyPokemonToCalcSide==='function'"));
    await client.evaluate("document.getElementById('nav-calc').click()");
    await waitFor(() => client.evaluate("document.getElementById('nav-calc').getAttribute('aria-selected')==='true'"));
    const report=[];
    await client.evaluate("state.atk=makeSideState('garchomp');state.def=makeSideState('dragonite');state.atk.moves=['earthquake','dragonclaw','rockslide','firefang'];state.atk.item='lifeorb';state.def.evs.hp=32;renderSide('atk');renderSide('def');runCalc();");
    check(await client.evaluate("document.querySelectorAll('#calc-results-body .move-row').length===4"),'four moves render in the shared result grid');
    check(await client.evaluate("[...document.querySelectorAll('#calc-results-body .move-select')].every(button=>getComputedStyle(button).borderTopWidth==='0px' && !button.classList.contains('ui-field-trigger'))"),'damage rows use the borderless move selector');
    await client.evaluate("document.querySelector('[data-side=atk][data-cb-type=item]').click()");
    check(await client.evaluate("document.querySelectorAll('dialog.picker-dialog[open] .combobox-option').length===ITEMS.length+1"),'item picker exposes the complete catalog');
    await client.evaluate("document.querySelector('[data-picker-close]').click()");
    await runClientPerformanceBrowserChecks(client,check,{publicMode:PUBLIC_MODE});
    await runSlotCacheBrowserChecks(client,check);
    await client.evaluate("var point=document.querySelector('[data-calc-ev=hp]');point.focus();point.value='20';point.dispatchEvent(new Event('input',{bubbles:true}));");
    check(await client.evaluate("state.atk.evs.hp===20 && document.activeElement.dataset.calcEv==='hp'"),'live effort input preserves focus');
    check(await client.evaluate(`(() => {
      const card = document.getElementById('atk-body');
      const actions = [...card.querySelectorAll('.participant-actions button')];
      const select = getComputedStyle(document.querySelector('#calc-field-controls select'));
      return !!card.querySelector('.side-top [data-calc-side-settings]') && actions.length === 4 &&
        actions.every(button => !button.querySelector('svg') &&
          getComputedStyle(button).backgroundColor === select.backgroundColor &&
          getComputedStyle(button).borderTopColor === select.borderTopColor &&
          getComputedStyle(button).borderRadius === select.borderRadius);
    })()`), 'card actions share the dropdown surface and settings sits beside the budget');
    await client.evaluate("document.querySelector('[data-calc-side-settings=atk]').click()");
    check(await client.evaluate("document.getElementById('calc-side-settings').open && document.querySelectorAll('[data-calc-preset]').length===7"),'additional settings and effort presets are available');
    await client.evaluate("document.getElementById('calc-side-settings').close()");
    await setViewport(client,390,844);
    const mysticWaterSearch=await client.evaluate(`(async()=>{
      const control=document.querySelector('#atk-body [data-cb-type="item"]');
      control.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const dialog=document.querySelector('dialog.picker-dialog[open]');
      const search=dialog.querySelector('.picker-search input');
      search.value='신비의물방울';search.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const ids=[...dialog.querySelectorAll('.combobox-option:not(.empty)')].map(option=>option.dataset.id);
      dialog.querySelector('[data-id="mysticwater"]')?.click();
      await new Promise(resolve=>requestAnimationFrame(resolve));
      return {ids,selected:state.atk.item,label:document.querySelector('#atk-body [data-cb-type="item"] .ui-select-value')?.textContent,closed:!document.querySelector('dialog.picker-dialog[open]')};
    })()`,true);
    check(mysticWaterSearch.ids.length===1 && mysticWaterSearch.ids[0]==='mysticwater' && mysticWaterSearch.selected==='mysticwater' && mysticWaterSearch.label==='신비의물방울' && mysticWaterSearch.closed,'Mystic Water is searchable and selectable by its Korean name on mobile',JSON.stringify(mysticWaterSearch));
    const mobilePickerSelectors={pokemon:'#atk-body [data-cb-type="pokemon"]',ability:'#atk-body [data-cb-type="ability"]',item:'#atk-body [data-cb-type="item"]',nature:'#atk-body [data-cb-type="nature"]',move:'#calc-results-body [data-cb-type="move"]'};
    for(const [kind,selector] of Object.entries(mobilePickerSelectors)) {
      const audit=await client.evaluate(`(async()=>{
        const control=document.querySelector(${JSON.stringify(selector)});
        control.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const dialog=document.querySelector('dialog.picker-dialog[open]'),search=dialog?.querySelector('.picker-search input'),list=dialog?.querySelector('.combobox-options');
        const row=list?.querySelector('.combobox-option:not(.empty)'),selected=list?.querySelector('.combobox-option.selected');
        const rect=dialog?.getBoundingClientRect(),rowRect=row?.getBoundingClientRect();
        const result={kind:dialog?.dataset.kind,searchFont:parseFloat(getComputedStyle(search).fontSize),searchFocused:document.activeElement===search,
          dialogFits:!!rect&&rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight,rowHeight:rowRect?.height||0,
          scrollSnap:getComputedStyle(list).scrollSnapType,selectedId:selected?.dataset.id||'',optionCount:list?.querySelectorAll('.combobox-option:not(.empty)').length||0};
        (selected||dialog?.querySelector('[data-picker-close]'))?.click();
        await new Promise(resolve=>requestAnimationFrame(resolve));
        result.closed=!document.querySelector('dialog.picker-dialog[open]');
        return result;
      })()`,true);
      check(audit.kind===kind && audit.searchFont>=16 && !audit.searchFocused && audit.dialogFits && audit.rowHeight>=44 && !audit.scrollSnap.includes('mandatory') && audit.selectedId && audit.optionCount>0 && audit.closed,'mobile '+kind+' picker opens, scrolls and selects without forced search zoom',JSON.stringify(audit));
    }
    for(const width of [1440,1100,1000,768,390,320]) {
      await setViewport(client,width,1000);
      await client.evaluate("window.scrollTo(0,0)");
      await captureScreenshot(client,'calculator-remodel-'+width);
      const layout=await client.evaluate(`({width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,statInputs:document.querySelectorAll('#page-calc .stat-table input').length})`);
      check(layout.overflow<=1 && layout.statInputs===12,'calculator fits and both effort rows stay visible at '+width+'px',JSON.stringify(layout));
      report.push(layout);
      await client.evaluate("document.getElementById('damage-results').scrollIntoView({block:'start'})");
      const comparison=await client.evaluate(`(() => {
        const row=document.querySelector('.move-row:has(.move-power):has(.damage-bar)'), power=row.querySelector('.move-power'), damage=row.querySelector('.damage-summary');
        const p=power.getBoundingClientRect(),d=damage.getBoundingClientRect();
        return {eligible:[...document.querySelectorAll('.move-row')].filter(card=>card.querySelector('.damage-bar')).length,count:document.querySelectorAll('.move-power-value').length,sideBySide:p.right<=d.left+1,barWidth:row.querySelector('.damage-bar').getBoundingClientRect().width,
          textFits:[...row.querySelectorAll('.damage-amount,.move-power-value')].every(el=>el.scrollWidth<=el.clientWidth+1),
          font:getComputedStyle(power).fontFamily,baseFont:getComputedStyle(document.body).fontFamily};
      })()`);
      check(comparison.count>0 && comparison.count===comparison.eligible && comparison.sideBySide && comparison.barWidth<=229 && comparison.textFits && comparison.font===comparison.baseFont,'power index and compact HP bar fit with the original font at '+width+'px',JSON.stringify(comparison));
      await captureScreenshot(client,'calculator-remodel-results-'+width);
      await client.evaluate("document.querySelector('[data-move-settings=\"0\"]').click()");
      check(await client.evaluate("document.getElementById('calc-move-settings').open"),'move settings open at '+width+'px');
      await captureScreenshot(client,'calculator-remodel-settings-'+width);
      await client.evaluate("document.getElementById('calc-move-settings').close();document.querySelector('#calc-results-body .cb-input').click()");
      check(await client.evaluate("document.querySelector('dialog.picker-dialog[open]') && document.querySelectorAll('[data-picker-category]').length===4"),'move search has all category filters at '+width+'px');
      await captureScreenshot(client,'calculator-remodel-picker-'+width);
      await client.evaluate("document.querySelector('[data-picker-close]').click()");await sleep(80);
    }
    await installAxe(client);
    await checkAxe(client,'remodeled calculator');
    await client.evaluate("document.documentElement.dataset.theme='dark'");
    await client.evaluate("document.getElementById('damage-results').scrollIntoView({block:'start'})");
    await captureScreenshot(client,'calculator-remodel-results-dark');
    await checkAxe(client,'remodeled calculator dark');
    await client.evaluate("document.querySelector('[data-calc-side-settings=atk]').click()");
    await checkAxe(client,'side settings dialog');
    await client.evaluate("document.getElementById('calc-side-settings').close();document.querySelector('[data-move-settings=\"0\"]').click()");
    await checkAxe(client,'move settings dialog');
    const exceptions=browserErrors.filter(e=>!/(net::ERR|Failed to load resource|favicon|pokeapi|pokemonshowdown)/i.test(e));
    check(!exceptions.length,'no runtime exceptions',exceptions.join(' | '));
    writeFileSync(path.join(ROOT,'docs/calculator-remodel-browser-verification.json'),JSON.stringify(report,null,2)+'\n');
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
