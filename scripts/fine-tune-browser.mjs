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


    const report = [];
    await client.evaluate("activateMainPage('finetune', { updateHash: true })", true);
    await client.evaluate("state.atk=makeSideState('qwilfish');state.atk.ability='swiftswim';state.def=makeSideState('garchomp');state.def.evs={hp:32,atk:0,def:32,spa:0,spd:2,spe:0};state.def.nature='impish';state.def.item='leftovers';state.def.moves=['earthquake'];state.field=makeFieldState({weather:'Rain',defReflect:true});globalThis.ftOpponentBefore=JSON.stringify(state.def);loadSideToFineTune('atk');");
    check(await client.evaluate("ftMySpeed(fineTuneState.my)===210 && document.querySelector('[data-ft-field=weather]').value==='Rain'"), 'calculator import keeps visible rain and Swift Swim speed');
    await client.evaluate("document.querySelector('[data-ft-ev=spe]').value='1';document.querySelector('[data-ft-ev=spe]').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[data-ft-apply-side=atk]').click()");
    check(await client.evaluate("JSON.stringify(state.def)===ftOpponentBefore && effectiveSpeed(state.atk,state.field,state.def)===212 && state.field.defReflect"), 'real calculator apply preserves the opposing build and shared conditions');
    await client.evaluate("activateMainPage('finetune', { updateHash: true })",true);
    await client.evaluate("ftSelectCombo('my','garchomp');ftSelectCombo('opp','qwilfish');fineTuneState.my.evs={hp:32,atk:32,def:0,spa:0,spd:0,spe:0};fineTuneState.opp.ability='swiftswim';renderFineTuneAll();");
    check(await client.evaluate("ftOppSpeedCase(fineTuneState.opp,32,'hardy')===274"), 'opponent rain ability is applied by the same engine');
    for (const value of ['-10','10001','12.5','200','']) {
      const entered = await client.evaluate(`(() => {
        const input=document.getElementById('ftTargetSpeed');input.value=${JSON.stringify(value)};
        input.dispatchEvent(new Event('input',{bubbles:true}));
        const row=ftBuildSpeedTable().find(entry=>entry.label==='직접 입력');
        return {invalid:input.getAttribute('aria-invalid'),note:!document.getElementById('ftSpeedError').hidden,speed:row?.oppSpe ?? null};
      })()`);
      const invalid=['-10','10001','12.5'].includes(value);
      check(entered.invalid===String(invalid) && entered.note===invalid && entered.speed===(value==='200'?200:null),'manual speed input and table agree for '+value);
    }
    await client.evaluate("var field=document.querySelector('[data-ft-field=weather]');field.value='none';field.dispatchEvent(new Event('change',{bubbles:true}));");
    check(await client.evaluate("document.getElementById('ft-speed-body').innerText.includes('27pt 부족') && !document.querySelector('[data-ft-target=spe][data-ft-point=\"29\"]:not(:disabled)')"), 'over-budget speed goal shows reallocation and cannot apply');
    await client.evaluate("var point=document.querySelector('[data-ft-ev=hp]');point.value='5';point.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[data-ft-target=spe][data-ft-point=\"29\"]').click();");
    check(await client.evaluate("fineTuneState.my.evs.spe===29 && fineTuneState.my.evs.hp===5 && fineTuneState.my.evs.atk===32"), 'speed goal applies without silently changing other investments');
    await client.evaluate("var margin=document.getElementById('ftMargin');margin.value='0';margin.dispatchEvent(new Event('input',{bubbles:true}));");
    check(await client.evaluate("ftBuildSpeedTable().every(row=>row.oppSpe===row.target) && document.getElementById('ft-speed-body').innerText.includes('동속 이상')"), 'zero margin is shown as allowing a tie');
    await client.evaluate("ftSelectCombo('my','gengar');fineTuneState.field=makeFieldState();renderFineTuneAll()");
    check(await client.evaluate("document.querySelectorAll('[data-ft-target-hp=\"137\"]').length===1 && document.querySelectorAll('[data-ft-target-hp=\"137\"] [data-ft-target=hp]').length===1"), 'same target HP has one row and one apply button');
    await client.evaluate(`document.querySelector('[data-ft-hp-toggle="137"]').focus()`);
    await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
    await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    check(await client.evaluate(`(() => {
      const toggle = document.activeElement, rules = document.getElementById(toggle.getAttribute('aria-controls'));
      if (!rules || rules.hidden || toggle.getAttribute('aria-expanded') !== 'true') return false;
      const pairs = [...rules.children].map(row => [row.firstElementChild.textContent,row.lastElementChild.textContent]);
      return fineTuneState.my.evs.hp === 0 && JSON.stringify(pairs) === JSON.stringify([['스텔스록 1배','8n+1'],['압정 1중','8n+1'],['압정 3중','4n+1']]);
    })()`),'keyboard disclosure pairs each condition with its own formula without applying a target');
    await client.evaluate("document.querySelector('[data-ft-target-hp=\"137\"] [data-ft-target=hp]').click()");
    check(await client.evaluate("calcStats(fineTuneState.my).hp===137 && !!document.querySelector('#ft-hp-body>.ft-hp-current') && !document.querySelector('[data-ft-hp-section=investment] [data-ft-target-hp=\"145\"]') && !document.querySelector('[data-ft-hp-section=savings]').open"), 'applying a target updates fulfilled rules and leaves savings collapsed');
    await client.evaluate("document.querySelector('[data-ft-hp-section=savings]>summary').focus()");
    await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
    await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    check(await client.evaluate("document.querySelector('[data-ft-hp-section=savings]').open"), 'effort savings opens by keyboard');
    await client.evaluate("document.querySelector('[data-ft-hp-section=savings] [data-ft-point=\"0\"]').click()");
    check(await client.evaluate("fineTuneState.my.evs.hp===0 && calcStats(fineTuneState.my).hp===135"), 'savings applies the displayed lower HP allocation');
    await client.evaluate("ftSelectCombo('my','qwilfish');fineTuneState.my.item='sitrusberry';fineTuneState.my.evs.hp=17;renderFineTuneAll();document.querySelector('[data-ft-target=hp][data-ft-point=\"20\"]').click();");
    check(await client.evaluate("fineTuneState.my.evs.hp===20 && calcStats(fineTuneState.my).hp===160 && !/효과 상세|1회 소모/.test(document.getElementById('ft-hp-body').innerText)"), 'compact HP goal still applies the correct HP and points');
    check(await client.evaluate("!document.getElementById('ftNotice') && !document.querySelector('.ft-comparison,[data-ft-baseline]')"), 'comparison controls and adjustment notices stay absent');
    await client.evaluate("var point=document.querySelector('[data-ft-ev=hp]');point.focus();point.select()");
    await client.send('Input.insertText',{text:'2'});
    await client.send('Input.insertText',{text:'0'});
    check(await client.evaluate("fineTuneState.my.evs.hp===20 && document.activeElement.dataset.ftEv==='hp'"), 'point typing keeps focus across live rerenders');
    await client.evaluate("fineTuneState.my.status='Paralysis';fineTuneState.my.tailwind=true;renderFineTuneAll();document.querySelector('[data-ft-clear-conditions=my]').click();");
    check(await client.evaluate("fineTuneState.my.status==='none' && !fineTuneState.my.tailwind"), 'visible condition reset clears status and Tailwind');
    await client.evaluate("fineTuneState.targetSpeed='170';renderFineTuneAll();loadSideToFineTune('atk');");
    check(await client.evaluate("document.getElementById('ftTargetSpeed').value==='' && fineTuneState.targetSpeed===''"), 'calculator import clears the previous manual speed target in state and UI');
    await client.evaluate("ftSelectCombo('my','garchomp');fineTuneState.my.item='leftovers';fineTuneState.my.evs={hp:16,atk:0,def:0,spa:0,spd:0,spe:0};ftSelectCombo('opp','houndoom');fineTuneState.margin=1;document.getElementById('ftMargin').value='1';fineTuneState.field=makeFieldState();renderFineTuneAll();");
    for (const width of [1440,375,320]) {
      await setViewport(client,width,1000);
      await client.evaluate("document.getElementById('page-finetune').scrollIntoView({block:'start'})");
      await captureScreenshot(client,'fine-tune-editor-'+width);
      const layout = await client.evaluate("({viewport:innerWidth,scale:visualViewport.scale,overflow:document.documentElement.scrollWidth-innerWidth, goalCount:document.querySelectorAll('[data-ft-target]').length, clipped:[...document.querySelectorAll('.ft-hp-target,.ft-speed-case')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>({text:e.innerText,width:e.clientWidth,scroll:e.scrollWidth}))})");
      check(layout.overflow<=1 && layout.viewport<=width+1 && Math.abs(layout.scale-1)<0.01, 'no horizontal page overflow or automatic shrink at '+width+'px',JSON.stringify(layout));
      check(layout.clipped.length===0, 'HP target cards fit at '+width+'px',JSON.stringify(layout.clipped));
      check(layout.goalCount>0, 'goal controls exist at '+width+'px');
      const outcomes=await client.evaluate(`[...document.querySelectorAll('.ft-speed-outcome')].map(el=>({
        label:el.textContent, action:el.matches('button[data-ft-target]'), status:el.matches('span.ui-state'), focusable:el.tabIndex>=0,
        height:el.getBoundingClientRect().height, border:getComputedStyle(el).borderTopWidth,
      }))`);
      check(outcomes.some(e=>e.label==='적용' && e.action) && outcomes.some(e=>e.label==='현재 달성' && e.status)
        && outcomes.some(e=>e.label==='도달 불가' && e.status)
        && outcomes.every(e=>e.action ? e.focusable && e.height>=40 && e.border==='1px' : e.status && !e.focusable && e.border==='0px'),
        'speed table distinguishes actionable targets from read-only results at '+width+'px',JSON.stringify(outcomes));
      check(await client.evaluate("!document.querySelector('.ft-speed-summary .muted') && getComputedStyle(document.querySelector('.ft-speed-summary>strong')).fontSize==='22px' && !/효과 상세|1회 소모|반복 횟수|내림 구간/.test(document.getElementById('ft-hp-body').textContent) && [...document.querySelectorAll('.ft-hp-toggle strong,.ft-hp-effort b')].every(e=>Number(getComputedStyle(e).fontWeight)>=650)"), 'HP typography and concise speed summary at '+width+'px');
      report.push({width,...layout});
      await client.evaluate("document.getElementById('ft-hp-panel').scrollIntoView({block:'start'})");
      await captureScreenshot(client,'fine-tune-hp-'+width);
      await client.evaluate("document.querySelectorAll('.ft-hp-disclosure').forEach(el=>el.open=true)");
      check(await client.evaluate("document.documentElement.scrollWidth<=innerWidth+1 && [...document.querySelectorAll('.ft-hp-target,.ft-hp-current')].every(el=>el.scrollWidth<=el.clientWidth+1) && (()=>{const cards=[...document.querySelectorAll('[data-ft-target-hp]')];return new Set(cards.map(el=>el.dataset.ftTargetHp)).size===cards.length})()"), 'expanded savings and reference targets fit without duplicate HP cards at '+width+'px');
      await client.evaluate("document.querySelector('[data-ft-hp-section=savings]').scrollIntoView({block:'start'})");
      await captureScreenshot(client,'fine-tune-hp-expanded-'+width);
      await client.evaluate("document.querySelectorAll('.ft-hp-disclosure').forEach(el=>el.open=false)");

      await client.evaluate("document.querySelector('.ft-speed-panel').scrollIntoView({block:'start'})");
      await captureScreenshot(client,'fine-tune-speed-'+width);
    }
    await installAxe(client);
    await checkAxe(client,'fine-tune rebuilt menu');
    await client.evaluate("document.documentElement.dataset.theme='dark'");
    await checkAxe(client,'fine-tune rebuilt menu in dark theme');
    await captureScreenshot(client,'fine-tune-dark');
    const exceptions=browserErrors.filter(e=>!/(net::ERR|Failed to load resource|favicon|pokeapi|pokemonshowdown)/i.test(e));
    check(!exceptions.length,'no runtime exceptions',exceptions.join(' | '));
    writeFileSync(path.join(ROOT,'docs/fine-tune-browser-verification.json'),JSON.stringify(report,null,2)+'\n');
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
