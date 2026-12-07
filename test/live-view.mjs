/**
 * live 查看端回归：归并器、增量 tail、终端渲染、dashboard 安全边界。离线，不拉 DSH。
 */
import fs, { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { request } from 'node:http';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'dsh-any-agent-live-view-'));
const liveDir = join(root, 'live=a=b');
process.env.DSH_HOME = join(root, 'home');
process.env.DSH_MCP_STATE = join(root, 'state.json');
process.env.DSH_MCP_LIVE_DIR = liveDir;

const { LiveState, LiveTail, splitLines, parseEvent, renderText, relToCwd, writerPid, displayWidth, clipLine, layoutFrame, diffFrame, fmtTokens, cacheHitRate, detectLang, TEXT } = await import(
  '../src/live-view.mjs'
);
const { startDashboard, renderSnapshotHtml } = await import('../src/live-dashboard.mjs');

let passed = 0;
let failed = 0;
function check(name, fn) {
  const pass = (ok) => {
    if (ok === false) throw new Error('断言为 false');
    passed += 1;
    console.log(`  ✓ ${name}`);
  };
  const fail = (e) => {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${e.stack ?? e.message}`);
  };
  try {
    const result = fn();
    if (result instanceof Promise) return result.then(pass).catch(fail);
    pass(result);
  } catch (e) { fail(e); }
}

const ALIVE_W = `${process.pid}:aaaa`;
const DEAD_W = '999999999:dead';
let n = 0;
const ev = (conv, type, extra = {}) => ({ v: 1, ts: new Date(Date.now() + n).toISOString(), conv, w: ALIVE_W, n: ++n, type, ...extra });
const line = (e) => JSON.stringify(e) + '\n';
const writeEvents = (conv, list) => {
  mkdirSync(join(liveDir, conv), { recursive: true });
  appendFileSync(join(liveDir, conv, 'events.jsonl'), list.map(line).join(''));
};

function httpGet(port, path, { host = `127.0.0.1:${port}`, method = 'GET', sse = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        body += d;
        if (sse && body.includes('\n\ndata: ')) {
          const end = body.indexOf('\n\n', body.indexOf('data: '));
          if (end > 0) {
            req.destroy();
            resolve({ status: res.statusCode, headers: res.headers, body });
          }
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', (e) => (sse ? resolve({ status: 0, body: '' }) : reject(e)));
    req.end();
  });
}

// Exercise the shipped scripts through their UI events, without a browser installation or a socket.
const snapshotJson = (html) => /<script id="dsh-snapshot" type="application\/json">([^]*?)<\/script>/.exec(html)?.[1];

function dashboardPage(html, { url, savedSelection } = {}) {
  const handlers = new WeakMap();
  class Element {
    children = [];
    dataset = {};
    style = {};
    attrs = {};
    className = '';
    value = '';
    scrollTop = 0;
    constructor(tag) { this.tag = tag; }
    get textContent() { return this.children.map(n => n.textContent ?? n).join(''); }
    set textContent(value) { this.children = [String(value)]; }
    get elements() { return this.children.filter(n => n instanceof Element); }
    get firstElementChild() { return this.elements[0]; }
    get lastElementChild() { return this.elements.at(-1); }
    get childElementCount() { return this.elements.length; }
    get nextElementSibling() { const list = this.parentElement.elements; return list[list.indexOf(this) + 1]; }
    append(...nodes) {
      for (const n of nodes) if (n instanceof Element) n.parentElement = this;
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    after(node) {
      node.parentElement = this.parentElement;
      const list = this.parentElement.children;
      list.splice(list.indexOf(this) + 1, 0, node);
    }
    remove() { const p = this.parentElement; p.children.splice(p.children.indexOf(this), 1); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    toggleAttribute(k, value) { this[k] = value; }
    get classList() {
      const names = new Set(this.className.split(' '));
      const toggle = (k, on) => { if (on) names.add(k); else names.delete(k); this.className = [...names].join(' '); };
      return { contains: k => names.has(k), add: k => toggle(k, true), remove: k => toggle(k, false), toggle };
    }
    contains(node) { return this === node || this.elements.some(n => n.contains(node)); }
    *walk() { for (const n of this.elements) { yield n; yield* n.walk(); } }
    matches(selector) {
      if (selector.startsWith('.')) return selector.slice(1).split('.').every(k => this.classList.contains(k));
      const attr = /^\[data-([\w-]+)(?:="(.*)")?\]$/.exec(selector);
      if (attr) {
        const value = this.dataset[attr[1].replace(/-(\w)/g, (_, c) => c.toUpperCase())];
        return value != null && (attr[2] == null || attr[2] === value);
      }
      return selector.split(', ').includes(this.tag);
    }
    querySelectorAll(selector) { return [...this.walk()].filter(n => n.matches(selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
    addEventListener(type, fn) {
      if (!handlers.has(this)) handlers.set(this, {});
      (handlers.get(this)[type] ??= []).push(fn);
    }
    async fire(type, target = this, extra = {}) {
      let stopped = false;
      const e = { target, preventDefault() {}, stopPropagation() { stopped = true; }, ...extra };
      for (let n = this; n; n = n.parentElement) {
        for (const fn of handlers.get(n)?.[type] || []) await fn(e);
        if (stopped) break;
      }
    }
    focus() { doc.activeElement = this; }
    blur() { doc.activeElement = doc.body; }
    select() { this.focus(); }
    scrollIntoView(opts) { this.scrolled = opts; page.scrolls.push(this.id); }
    click() { if (this.tag === 'a') page.downloads.push({ href: this.href, name: this.download }); }
  }
  const doc = new Element('document');
  doc.documentElement = new Element('html');
  doc.body = new Element('body');
  doc.append(doc.documentElement);
  doc.documentElement.append(doc.body);
  doc.body.focus();
  for (const [, tag, id] of html.split('<body>')[1].split('<script>')[0].matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"/g)) {
    const el = new Element(tag);
    el.id = id;
    doc.body.append(el);
  }
  const data = snapshotJson(html);
  if (data !== undefined) {
    const el = new Element('script');
    el.id = 'dsh-snapshot';
    el.textContent = data;
    doc.documentElement.append(el);
  }
  doc.getElementById = id => [...doc.walk()].find(n => n.id === id);
  doc.createElement = tag => new Element(tag);
  doc.createElementNS = (_, tag) => new Element(tag);
  doc.createTextNode = String;
  const page = {
    doc, sources: [], time: Date.now(), selection: null, copied: [], timers: new Map(), timeouts: new Map(),
    scrolls: [], downloads: [], revoked: [], requests: [],
    storage: new Map([['dsh-live-theme', 'dark']]),
  };
  if (savedSelection) page.storage.set('dsh-live-sel', savedSelection);
  const media = new Element('media');
  const window = new Element('window');
  Object.assign(window, { getSelection: () => page.selection, scrollTo() {} });
  const location = url ? new URL(url) : { search: '?t=test&lang=en' };
  const scope = {
    document: doc, URLSearchParams, location,
    history: url && { replaceState: (_state, _title, value) => { location.href = value; } },
    navigator: { clipboard: { writeText: async v => page.copied.push(v) } },
    window,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: value => page.revoked.push(value) },
    fetch: async path => {
      page.requests.push(path);
      return {
        ok: true, headers: new Headers({ 'Content-Disposition': 'attachment; filename="dsh-timeline-run.html"' }),
        blob: async () => new Blob(['fixture'], { type: 'text/html' }),
      };
    },
    localStorage: { getItem: k => page.storage.get(k), setItem: (k, v) => page.storage.set(k, v) },
    CSS: { escape: String }, matchMedia: () => media,
    Date: class extends Date { static now() { return page.time; } },
    EventSource: class { static CLOSED = 2; constructor(url) { this.url = url; page.sources.push(this); } close() { this.closed = true; } },
    setInterval: (fn, ms) => page.timers.set(ms, fn), setTimeout: (fn, ms) => page.timeouts.set(ms, fn),
  };
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) runInNewContext(script, scope);
  return Object.assign(page, { scope, id: doc.getElementById, find: k => [...doc.walk()].find(n => n.dataset.focusKey === k) });
}

async function exerciseTimeline(html) {
  const conv = 'timeline + 会话';
  const run = 'old/run';
  const key = encodeURIComponent(conv) + '/' + encodeURIComponent(run);
  const otherKey = encodeURIComponent(conv) + '/latest';
  const baseUrl = 'http://localhost:8888/?t=test&lang=en';
  const hash = (id, runId, step, task) => '#' + new URLSearchParams({
    conv: id, ...(runId ? { run: runId } : {}), ...(step ? { step } : {}), ...(task ? { view: 'task' } : {}),
  });
  const page = dashboardPage(html, { url: baseUrl + hash(conv, run, 2, true), savedSelection: 'elsewhere' });
  const { doc, id, find, scope } = page;
  const click = k => find(k).fire('click');
  const changeHash = value => {
    scope.location.hash = value;
    return scope.window.fire('hashchange');
  };
  const step = (n, k = key) => id('step/' + k + '/' + n);
  const send = () => page.sources[0].onmessage({ data: JSON.stringify(state.view({ alive: () => true })) });
  const state = new LiveState();
  const event = (type, fields) => state.apply(ev(conv, type, { run, ...fields }));
  state.apply(ev('elsewhere', 'conv.open', { title_hint: 'Elsewhere' }));
  event('run.start', { cwd: '/work', prompt_preview: 'first run' });
  event('tool', { tool_call_id: 't', name: 'read', input_preview: '/work/file.txt', status: 'failed', elapsed_ms: 9000 });
  event('interject', { mode: 'queue', text_preview: 'note preview', pending_run: 'latest' });
  event('interrupt', { mode: 'interrupt', text_preview: 'stop preview' });
  event('run.end', { status: 'error' });
  event('run.start', { run: 'latest' });
  event('approval', { run: 'latest', approval_id: 'a', mode: 'ask' });
  event('tool', { run: 'latest', tool_call_id: 't', name: 'exec', status: 'pending' });
  delete state.convs.get(conv).runs[0].items[0].step;
  send();
  const target = (n, k = key) => {
    const row = step(n, k);
    assert.ok(row.classList.contains('step-target'));
    assert.equal(row.attrs['aria-expanded'], 'true');
    assert.ok(row.nextElementSibling.classList.contains('span-detail'));
    assert.ok(find('segment/step/' + k + '/' + n).classList.contains('step-target'));
    return row;
  };
  assert.equal(page.storage.get('dsh-live-sel'), conv);
  assert.equal(doc.querySelectorAll('.turn').length, 1);
  assert.ok(doc.querySelector('.task-view'));
  assert.equal(step(1).querySelector('.step-no').textContent, '#1');
  assert.equal(step(1).dataset.step, '1');
  const note = target(2);
  assert.equal(note.scrolled.behavior, 'smooth');
  assert.equal(note.tag, 'button');
  assert.ok(note.nextElementSibling.textContent.includes('Queued runlatest'));
  assert.equal(note.nextElementSibling.querySelector('pre').textContent, 'note preview');
  assert.equal(doc.querySelector('.tl-head').textContent, '#1–#3 · 3 stepsAt step #2');
  const segments = doc.querySelector('.tl-strip').elements;
  assert.deepEqual(segments.map(n => n.dataset.step), ['1', '2', '3']);
  assert.equal(segments[0].attrs['aria-label'], '#1 · read · 9.0s');
  assert.ok(Number(segments[0].style.flexGrow) > Number(segments[1].style.flexGrow));
  assert.ok(segments[0].classList.contains('fail') && segments[1].classList.contains('note') && segments[2].classList.contains('stop'));
  event('conv.open', { title_hint: 'New title' });
  send();
  target(2);
  assert.deepEqual(page.scrolls, [note.id], 'live frames do not repeat the navigation scroll');
  await click('segment/step/' + key + '/3');
  const stop = target(3);
  assert.equal(stop.parentElement, step(1).parentElement);
  assert.equal(stop.tag, 'button');
  assert.equal(stop.nextElementSibling.querySelector('pre').textContent, 'stop preview');
  assert.equal(scope.location.hash, hash(conv, run, 3, true));
  await click(stop.id + '/link');
  assert.equal(page.copied.at(-1), baseUrl + hash(conv, run, 3, true));
  assert.equal(id('export-status').hidden, false);
  assert.equal(id('export-status').textContent, 'Copied · Copy step link');
  assert.equal(id('live-announce').textContent, 'Copied · Copy step link');
  await click('export/' + key);
  assert.equal(id('live-announce').textContent, 'HTML snapshot downloaded');
  const [requested] = page.requests;
  assert.equal(requested.split('?')[0], '/export');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requested.split('?')[1])), {
    t: 'test', conv, run, lang: 'en', step: '3',
  });
  assert.deepEqual(page.downloads, [{ href: 'blob:test', name: 'dsh-timeline-run.html' }]);
  page.timeouts.get(1000)();
  assert.deepEqual(page.revoked, ['blob:test']);
  await click('export-conv/' + conv);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(page.requests.at(-1).split('?')[1])), { t: 'test', conv, lang: 'en' });
  assert.equal(page.downloads.at(-1).href, 'blob:test');
  await click('all-runs');
  assert.equal(scope.location.hash, hash(conv));
  assert.equal(doc.querySelectorAll('.turn').length, 2);
  assert.equal(doc.querySelector('.task-view'), undefined);
  await click('timeline/' + key);
  assert.equal(scope.location.hash, hash(conv, run, null, true));
  await click('timeline/' + key);
  assert.equal(doc.querySelectorAll('.turn').length, 2);
  await click('link/' + key);
  assert.equal(page.copied.at(-1), baseUrl + hash(conv, run, null, true));
  assert.equal(id('export-status').textContent, 'Copied · Copy link');
  assert.ok(doc.querySelector('.task-view'));

  await click('all-runs');
  await click('expand-all');
  await click('issues');
  await click('tool/read');
  await click('file/file.txt');
  await changeHash(hash(conv, run, 1));
  target(1);
  assert.ok(find('clear/tool') && find('clear/file'), 'matching filters are kept');
  assert.equal(find('issues').attrs['aria-pressed'], 'true');
  assert.equal(find('toggle/' + key).attrs['aria-expanded'], 'true');
  await changeHash(hash(conv, 'latest', 2));
  target(2, otherKey);
  assert.equal(find('clear/tool'), undefined);
  assert.equal(find('clear/file'), undefined);
  assert.equal(find('issues').attrs['aria-pressed'], 'false');
  await click('stat/queued');
  id('q').value = 'hidden from search';
  await id('q').fire('input');
  await changeHash(hash(conv, 'latest', 3));
  assert.equal(id('q').value, '');
  assert.equal(find('stat/all').attrs['aria-pressed'], 'true');
  assert.equal(step(3, otherKey), undefined);
  const before = page.scrolls.length;
  event('interrupt', { run: 'latest' });
  send();
  target(3, otherKey);
  assert.equal(page.scrolls.length, before + 1);
  await changeHash('#step=1');
  assert.ok(target(1, otherKey));
  await changeHash('#step=2');
  assert.ok(target(2, otherKey));

  // Dense run (>40 steps): buckets into 40 segments with severity surfacing, hotspot chips, and #step jump
  const denseRun = 'dense-run';
  const denseKey = encodeURIComponent(conv) + '/' + denseRun;
  event('run.start', { run: denseRun });
  for (let i = 1; i <= 120; i++) {
    if (i === 67) event('tool', { run: denseRun, tool_call_id: 'd-' + i, name: 'pwsh', status: 'failed', elapsed_ms: 8000 });
    else if (i === 102) event('approval', { run: denseRun, approval_id: 'ap-' + i, mode: 'ask', command_preview: 'npm test' });
    else event('tool', { run: denseRun, tool_call_id: 'd-' + i, name: 'read', status: 'completed', elapsed_ms: 20 });
  }
  event('run.end', { run: denseRun, status: 'done' });
  send();
  await changeHash(hash(conv, denseRun, null, true));
  const denseStrip = doc.querySelector('.tl-strip');
  assert.ok(denseStrip.classList.contains('dense'));
  assert.equal(denseStrip.elements.length, 40);
  const failBucket = denseStrip.elements.find(n => n.classList.contains('fail'));
  assert.ok(failBucket && failBucket.dataset.step === '67');
  await failBucket.fire('click');
  assert.ok(step(67, denseKey).classList.contains('step-target'));
  assert.ok(find('mark/step/' + denseKey + '/67'));
  const jumpInput = find('jump/' + denseKey);
  jumpInput.value = '#102';
  await jumpInput.fire('input');
  await jumpInput.fire('keydown', jumpInput, { key: 'Enter' });
  assert.ok(step(102, denseKey).classList.contains('step-target'));
  await find('mark/step/' + denseKey + '/67').fire('click');
  assert.ok(step(67, denseKey).classList.contains('step-target'));
}

async function exerciseDshLocator(html) {
  const conv = 'locate-conv';
  const odd = "custom ' id";
  const page = dashboardPage(html, { savedSelection: conv });
  const { doc, id, find, scope } = page;
  const state = new LiveState();
  const send = (alive = true) => page.sources[0].onmessage({ data: JSON.stringify(state.view({
    alive: () => alive, dshTitles: new Map([[conv, 'Native <DSH> title']]),
  })) });
  const add = (type, fields) => state.apply(ev(conv, type, fields));
  const click = (key) => find(key).fire('click');
  const copy = async (key, value) => {
    assert.ok(find(key).classList.contains('small-btn'));
    await click(key);
    assert.equal(page.copied.at(-1), value);
    assert.match(id('live-announce').textContent, /Copied/);
  };
  const panel = () => doc.querySelector('.dsh-locate');
  const lock = () => panel().querySelector('.dsh-lock');
  const old = 'old';
  const active = 'active';
  const input = 'D:/work/project/src/check.mjs… · extra';
  const longPrompt = 'Check the running session ' + 'x'.repeat(90) + '…';
  add('conv.open', { title_hint: 'Caller hint', cwd: 'D:/work/project/' });
  add('run.start', { run: old, turn: 14, prompt_preview: '  Repair broken test  …  ' });
  add('tool', { run: old, tool_call_id: 'bad', name: 'read', input_preview: input, status: 'failed' });
  add('run.end', { run: old, status: 'error' });
  add('run.start', { run: active, turn: 15, prompt_preview: longPrompt });
  add('run.queued', { run: 'queued' });
  state.apply(ev(odd, 'conv.open', { title_hint: 'Fallback example' }));
  send();
  assert.equal(panel().querySelector('h3').textContent, 'Locate in DSH');
  assert.equal(panel().parentElement.elements[0].querySelector('h3').textContent, 'Overview');
  assert.equal(panel().parentElement.elements[1], panel());
  assert.match(panel().textContent, /Workspaceproject/);
  assert.match(panel().textContent, /Native <DSH> title/);
  assert.match(panel().querySelector('.dsh-title-note').textContent, /sidebar/);
  assert.equal(lock().querySelector('.tag').textContent, 'GUI opens read-only');
  assert.match(lock().textContent, /MCP holds the write lock/);
  await copy('dsh-title/' + conv, 'Native <DSH> title');
  await copy('dsh-search/' + conv, longPrompt.slice(0, 80));
  await copy('dsh-cli/' + conv, 'dsh tui --resume locate-conv');

  await click('timeline/' + conv + '/queued');
  await copy('dsh-search/' + conv, longPrompt.slice(0, 80));
  await click('all-runs');
  await click('timeline/' + conv + '/' + old);
  await copy('dsh-search/' + conv, 'Repair broken test');
  const step = 'step/' + conv + '/' + old + '/1';
  await click(step);
  const drawer = id(step).nextElementSibling;
  assert.match(drawer.querySelector('.metadata').textContent, /DSH TrajectoryTurn 14/);
  assert.equal(find(step + '/filter').textContent, 'Copy filter');
  await copy(step + '/filter', 'src/check.mjs');
  assert.equal(drawer.querySelector('.copy'), find(step + '/input_preview'));
  await drawer.querySelector('.copy').fire('click');
  assert.equal(page.copied.at(-1), input);
  await click('all-runs');

  id('q').value = 'native <dsh> title';
  await id('q').fire('input');
  assert.equal(doc.querySelectorAll('.cv').length, 1);
  assert.equal(doc.querySelector('h1').textContent, 'Caller hint');
  await id('clear-q').fire('click');
  await click('conv/' + odd);
  assert.match(panel().textContent, /Dashboard title \(DSH title unavailable\)Fallback example/);
  assert.equal(panel().querySelector('.dsh-title-note'), undefined);
  await copy('dsh-cli/' + odd, "dsh tui --resume 'custom '\\'' id'");
  scope.navigator.platform = 'Win32';
  await click('conv/' + conv);
  await click('conv/' + odd);
  await copy('dsh-cli/' + odd, "dsh tui --resume 'custom '' id'");
  await click('conv/' + conv);

  add('run.end', { run: active, status: 'done' });
  send();
  assert.equal(lock().querySelector('.tag').textContent, 'GUI opens read-only', 'queued work keeps the read-only status');
  add('run.end', { run: 'queued', status: 'cancelled' });
  send();
  assert.match(lock().textContent, /while MCP still holds the lock.*Idle eviction releases it/);
  send(false);
  assert.match(lock().textContent, /until DSH restarts.*exit TUI to release the lock/);
  assert.ok(lock().querySelector('.tag').classList.contains('warn'));
  add('conv.close');
  send();
  assert.equal(lock().querySelector('.tag').textContent, 'GUI may claim the lock');
}

async function exerciseDashboard(html) {
  const page = dashboardPage(html);
  const { doc, id, find } = page;
  const click = node => node.fire('click');
  const key = (key, target = doc.body) => target.fire('keydown', target, { key });
  const state = new LiveState();
  const conv = 'abcdef123456';
  const run = 'run-one';
  const preview = '/work/code/a.js · <img src=x>';
  const errorPreview = 'permission fingerprint <b>literal text</b>';
  const stamp = delta => new Date(page.time + delta).toISOString();
  const event = (type, fields) => state.apply(ev(conv, type, { run, ...fields }));
  event('run.start', { client: 'old-client', cwd: '/work', prompt_preview: 'needle prompt', ts: stamp(-18000) });
  event('tool', { tool_call_id: 'bad', name: 'read', title: 'read source', input_preview: preview, status: 'failed', error_preview: errorPreview, elapsed_ms: 0, ts: stamp(-11000) });
  event('run.end', { status: 'error', error: 'needle error', stop_reason: 'max_tokens' });
  event('run.start', { run: 'active', client: 'client', ts: stamp(-10000) });
  event('tool', { run: 'active', name: 'exec', tool_call_id: 'cmd', input_preview: 'ls', status: 'in_progress', ts: stamp(-5000) });
  event('approval', { run: 'active', approval_id: 'decided', mode: 'ask', escalation: 'write', command_preview: 'ls' });
  event('approval.decided', { approval_id: 'decided', decision: 'allow', effective: 'selected', by: 'turn_end' });
  event('approval', { run: 'active', approval_id: 'waiting', mode: 'ask' });
  event('interject', { run: 'active', mode: 'queue' });
  event('usage', { tokens: { input: 12345, output: 12 } });
  event('run.queued', { run: 'queued' });
  state.apply(ev('idle-conv', 'conv.open', { title_hint: 'Idle' }));
  const view = state.view({ alive: () => true });
  const c = view.groups.flatMap(g => g.conversations).find(c => c.id === conv);
  const source = page.sources[0];
  const send = () => source.onmessage({ data: JSON.stringify(view) });
  const title = () => doc.querySelector('h1');
  const span = text => doc.querySelectorAll('.span').find(n => n.textContent.includes(text));
  send();
  const original = title();
  send();
  assert.equal(title(), original, 'an identical SSE frame preserves DOM identity');
  assert.equal(doc.title, '(1 awaiting · 1 running) DSH Live');
  const clock = id('turn/' + conv + '/active').querySelector('.card-h').querySelector('[data-live-start]');
  const bar = doc.querySelector('[data-track-run]').firstElementChild;
  const width = bar.style.width;
  page.time += 5000;
  page.timers.get(5000)();
  assert.equal(clock.textContent, '15s');
  assert.notEqual(bar.style.width, width);
  assert.equal(title(), original);
  await key('p');
  page.time += 5000;
  page.timers.get(5000)();
  assert.equal(clock.textContent, '15s', 'pause freezes elapsed time');
  c.title = 'While paused'; send();
  c.title = 'Latest'; send();
  assert.equal(title(), original);
  assert.equal(id('pending-dot').hidden, false);
  page.selection = { type: 'Range', anchorNode: null, focusNode: id('rail').firstElementChild, containsNode: () => false };
  await click(id('pause-btn'));
  assert.equal(title(), original, 'resuming respects a rail selection');
  page.selection = null;
  await doc.fire('selectionchange');
  assert.equal(title().textContent, 'Latest');
  assert.equal(id('pending-dot').hidden, true);
  page.selection = { type: 'Range', anchorNode: title(), focusNode: null };
  c.title = 'Selected'; send();
  await doc.fire('pointerup');
  assert.equal(title().textContent, 'Latest');
  doc.hidden = true;
  const hiddenClock = doc.querySelector('[data-live-start]');
  const beforeHidden = hiddenClock.textContent;
  page.time += 5000;
  page.timers.get(5000)();
  assert.equal(hiddenClock.textContent, beforeHidden, 'hidden tabs skip the clock tick');
  page.selection = null;
  await doc.fire('selectionchange');
  c.title = 'Visible'; send();
  doc.hidden = false;
  await doc.fire('visibilitychange');
  assert.equal(title().textContent, 'Visible');

  await click(span('a.js'));
  const drawer = () => doc.querySelector('.span-detail');
  assert.equal(span('a.js').querySelector('.err-inline').title, errorPreview);
  assert.equal(span('a.js').querySelector('.err-inline').textContent, '→ ' + errorPreview);
  assert.equal(drawer().querySelector('pre').textContent, preview);
  assert.equal(drawer().querySelectorAll('pre').at(-1).textContent, errorPreview);
  assert.equal(drawer().querySelector('img'), undefined);
  assert.ok(drawer().textContent.includes('Elapsed (ms)0'));
  await click(drawer().querySelector('pre'));
  await click(drawer().querySelector('.copy'));
  assert.equal(page.copied.at(-1), preview);
  assert.match(id('live-announce').textContent, /Copied/);
  await click(drawer().querySelectorAll('.copy').at(-1));
  assert.equal(page.copied.at(-1), errorPreview);
  assert.equal(id('live-announce').textContent, 'Copied · Error preview');
  c.title = 'New event'; send();
  assert.equal(drawer().querySelector('pre').textContent, preview, 'expanded details survive a frame');
  await click(span('turn end'));
  assert.ok(doc.querySelectorAll('.span-detail').some(n => ['decided', 'allow', 'selected', 'turn end', 'ask', 'write'].every(v => n.textContent.includes(v))));
  assert.ok(id('main').textContent.includes('allow (turn end)'));
  const runToken = doc.querySelector('.tok-run');
  assert.ok(runToken.title.includes((12345).toLocaleString()));
  assert.ok(id('main').textContent.includes('old-client') && id('main').textContent.includes('token limit'));
  await click(find('mono/copy/' + conv));
  await click(find('mono path/copy/' + conv));
  delete page.scope.navigator.clipboard;
  doc.execCommand = cmd => { assert.equal(cmd, 'copy'); assert.equal(doc.activeElement.readOnly, true); page.copied.push(doc.activeElement.value); return true; };
  await click(find('copy/' + conv + '/' + run));
  assert.deepEqual(page.copied.slice(-3), [conv, '/work', run]);
  assert.equal(find('toggle/' + conv + '/' + run).attrs['aria-expanded'], 'true');

  for (const term of ['needle prompt', 'needle error', 'permission fingerprint', 'read', 'a.js', '/work', 'CLIENT', conv]) {
    id('q').value = term;
    await id('q').fire('input');
    assert.equal(doc.querySelectorAll('.cv').length, 1, term);
  }
  await key('Escape', id('q'));
  await key('/');
  assert.equal(doc.activeElement, id('q'));
  await key('p', id('q'));
  assert.equal(id('pause-btn').attrs['aria-pressed'], 'false');
  await key('Escape', id('q'));
  for (const filter of ['running', 'queued', 'pending', 'escalations']) {
    await click(find('stat/' + filter));
    assert.equal(doc.querySelectorAll('.cv').length, 1, filter);
    assert.equal(find('stat/' + filter).attrs['aria-pressed'], 'true');
    await click(find('stat/' + filter));
    assert.equal(doc.querySelectorAll('.cv').length, 2);
  }
  await key('j'); assert.equal(title().textContent, 'Idle');
  await key('ArrowUp', doc.activeElement); assert.equal(title().textContent, c.title);
  await click(find('issues'));
  assert.equal(doc.querySelectorAll('.span').length, 3);
  await click(find('tool/read'));
  await click(find('file/code/a.js'));
  assert.equal(doc.querySelectorAll('.span').length, 1);
  assert.ok(find('clear/tool') && find('clear/file'));
  await click(find('clear/tool')); await key('Escape');
  assert.equal(doc.querySelectorAll('.span').length, 3);
  await click(find('issues'));
  await click(find('expand-all'));
  assert.equal(doc.querySelectorAll('.collapsed').length, 3);
  await click(find('spark/' + conv + '/' + run));
  const jumped = id('turn/' + conv + '/' + run);
  assert.ok(jumped.classList.contains('highlight') && !jumped.classList.contains('collapsed'));
  assert.equal(jumped.scrolled.behavior, 'smooth');

  const spans = id('turn/' + conv + '/active').querySelector('.spans');
  spans.clientHeight = 60; spans.scrollHeight = 260; spans.scrollTop = 5;
  for (const [i, row] of spans.querySelectorAll('.span').entries()) { row.offsetTop = i * 55; row.offsetHeight = 25; }
  await spans.fire('scroll');
  assert.equal(spans.parentElement.lastElementChild.textContent, '↓ 3 more');
  assert.equal(doc.documentElement.dataset.theme, 'dark');
  await click(id('theme-btn'));
  assert.equal(page.storage.get('dsh-live-theme'), 'light');
  await click(id('lang-btn'));
  assert.equal(doc.title, '(1 待审批 · 1 运行中) DSH Live');
  assert.ok(id('main').textContent.includes('allow（回合结束）'));
  source.onerror();
  assert.equal(id('banner').hidden, false);
  await click(id('reconnect-btn'));
  assert.equal(source.closed, true);
  const replacement = page.sources[1];
  replacement.onopen();
  source.onerror();
  assert.equal(id('banner').hidden, true);
  replacement.readyState = 2; replacement.onerror();
  assert.equal(id('banner-text').textContent, '连接已断开');
  replacement.onmessage({ data: JSON.stringify({ totals: {}, groups: [] }) });
  assert.equal(doc.title, 'DSH Live');
}

async function exerciseAttention(html) {
  const page = dashboardPage(html);
  const { doc, find } = page;
  const state = new LiveState();
  const add = (conv, type, extra = {}) => state.apply(ev(conv, type, { run: 'r', ...extra }));
  const stamp = (ms) => new Date(page.time + ms).toISOString();
  const send = () => page.sources[0].onmessage({ data: JSON.stringify(state.view({ alive: (pid) => pid === process.pid })) });
  const cue = () => doc.querySelector('.stuck-bar');
  const click = (key) => find(key).fire('click');
  add('approval', 'run.start');
  add('approval', 'tool', { tool_call_id: 'slow-too', status: 'pending', ts: stamp(-65_000) });
  add('approval', 'approval', { mode: 'ask', approval_id: 'old', command_preview: 'oldest command', ts: stamp(-20_000) });
  add('approval', 'approval', { mode: 'ask', approval_id: 'new', command_preview: 'newer command', ts: stamp(-10_000) });
  add('slow', 'run.start');
  add('slow', 'tool', { tool_call_id: 'cmd', name: 'exec', status: 'in_progress', ts: stamp(-55_000) });
  add('interrupted', 'run.start', { w: DEAD_W });
  add('stopped', 'run.end', { status: 'error', stop_reason: 'watchdog' });
  add('idle', 'conv.open');
  send();
  assert.equal(find('stat/attention').textContent, '3Attention');
  await click('stat/attention');
  assert.equal(doc.querySelectorAll('.cv').length, 3);
  await click('conv/approval');
  assert.equal(cue().textContent, 'awaiting approval · 20s · oldest command');
  assert.match(find('conv/approval').querySelector('.stuck-badge').textContent, /awaiting approval · 20s/);
  page.time += 5000;
  page.timers.get(5000)();
  assert.equal(find('stat/attention').textContent, '4Attention');
  assert.equal(doc.querySelectorAll('.cv').length, 4);
  await click('conv/slow');
  assert.equal(cue().textContent, 'Slow tool · 1m00s · exec');
  const elapsed = find('conv/slow').querySelector('.stuck-badge').querySelector('[data-live-start]');
  page.time += 5000;
  page.timers.get(5000)();
  assert.equal(elapsed.textContent, '1m05s');
  await click('conv/interrupted');
  assert.equal(cue().textContent, 'Writer exited');
  assert.equal(find('conv/interrupted').querySelector('.stuck-badge').textContent, 'interrupted');
  await click('conv/stopped');
  assert.equal(cue().textContent, 'watchdog timeout');
  add('slow', 'tool', { tool_call_id: 'cmd', status: 'completed' });
  send();
  assert.equal(find('conv/slow'), undefined);
  assert.equal(find('stat/attention').textContent, '3Attention');
}

try {
  console.log('\n[1] 行切分与解析');
  {
    const zh = Buffer.from('{"a":"中文"}\n{"b":1}\n{"c":"半', 'utf8');
    const cut = zh.subarray(0, zh.length - 2); // 把最后一个汉字切成半个
    const { lines, rest } = splitLines(cut);
    check('完整行原样解出，含中文', () => lines.length === 2 && JSON.parse(lines[0]).a === '中文');
    check('半行（含被切开的多字节字符）留在 rest', () => rest.length > 0 && !rest.includes(0x0a));
    check('坏行返回 null', () => parseEvent('{oops') === null && parseEvent('{"type":"x"}') === null);
    check('writerPid 解析', () => writerPid('123:ab') === 123 && writerPid('nope') === null);
  }

  console.log('\n[2] 归并：客户端 → 会话 → 回合 → 工具/审批');
  {
    const s = new LiveState();
    s.apply(ev('c1', 'conv.open', { cwd: 'D:/p', permission: 'workspace-write', client: 'claude-code', title_hint: '修登录' }));
    s.apply(ev('c1', 'run.start', { run: 'r1', turn: 1, via: 'send', client: 'claude-code', prompt_preview: '修登录' }));
    s.apply(ev('c1', 'tool', { run: 'r1', tool_call_id: 't1', name: 'read', status: 'in_progress', input_preview: 'src/a.ts' }));
    s.apply(ev('c1', 'tool', { run: 'r1', tool_call_id: 't1', status: 'completed', elapsed_ms: 12 }));
    s.apply(ev('c1', 'tool', { run: 'r1', tool_call_id: 't2', name: 'pwsh', status: 'in_progress' }));
    s.apply(ev('c1', 'approval', { run: 'r1', tool_call_id: 't2', mode: 'ask', approval_id: 'ap-1', escalation: 'danger-full-access' }));
    let v = s.view({ alive: () => true });
    const c = v.groups[0].conversations[0];
    const r = c.runs[0];
    check('第一层按客户端分组', () => v.groups.length === 1 && v.groups[0].client === 'claude-code' && v.groups[0].pid === process.pid);
    check('会话状态 running、标题取 title_hint', () => c.state === 'running' && c.title === '修登录');
    check('工具原地合并（同一 tool_call_id 一行）', () => r.items.filter((x) => x.kind === 'tool').length === 2 && r.items[0].status === 'completed' && r.items[0].input_preview === 'src/a.ts');
    check('当前工具 = 最后一个未结束的', () => r.current_tool === 'pwsh');
    check('待审批与提权计数', () => r.pending_approvals === 1 && r.escalations === 1 && v.totals.pending_approvals === 1 && v.totals.escalations === 1);
    s.apply(ev('c1', 'approval.decided', { approval_id: 'ap-1', by: 'caller', decision: 'allow', effective: 'selected' }));
    s.apply(ev('c1', 'run.end', { run: 'r1', status: 'done', duration_ms: 1234, tool_count: 2 }));
    v = s.view({ alive: () => true });
    const r2 = v.groups[0].conversations[0].runs[0];
    check('裁决挂回原审批', () => r2.items.find((x) => x.kind === 'approval').decided.decision === 'allow');
    check('回合结束：未结束的工具标为 unfinished，会话回到 idle', () => r2.items.find((x) => x.id === 't2').status === 'unfinished' && v.groups[0].conversations[0].state === 'idle');
    // 写者已退出、回合仍 running → interrupted
    const d = new LiveState();
    d.apply({ ...ev('c2', 'run.start', { run: 'r9' }), w: DEAD_W });
    const dv = d.view();
    check('写者进程已退出的回合显示为 interrupted', () => dv.groups[0].conversations[0].runs[0].status === 'interrupted' && dv.totals.running === 0);
    const q = new LiveState();
    q.apply(ev('c3', 'run.start', { run: 'r1' }));
    q.apply(ev('c3', 'run.queued', { run: 'r2', position: 1 }));
    check('有运行中的回合时会话是 running，即使后面还有排队', () => q.view({ alive: () => true }).groups[0].conversations[0].state === 'running');
    // token：回合增量挂到回合上；会话累计与上下文挂到会话上；总数汇总所有会话
    const u = new LiveState();
    u.apply(ev('c4', 'run.start', { run: 'r1' }));
    u.apply(ev('c4', 'usage', { run: 'r1', tokens: { input: 600, output: 60, cache_read: 4000, cache_write: 10 }, session_tokens: { input: 1600, output: 260, cache_read: 9000, cache_write: 10 }, context: { used: 7000, window: 1000000 } }));
    u.apply(ev('c4', 'run.end', { run: 'r1', status: 'done' }));
    u.apply(ev('c4', 'usage', { run: 'r1', final: true, tokens: { input: 800, output: 100, cache_read: 7000, cache_write: 10 }, session_tokens: { input: 1800, output: 300, cache_read: 12000, cache_write: 10 }, context: { used: 7400, window: 1000000 } }));
    u.apply(ev('c5', 'usage', { run: 'r9', tokens: { input: 5, output: 5, cache_read: 0, cache_write: 0 }, session_tokens: { input: 5, output: 5, cache_read: 0, cache_write: 0 } }));
    const uv = u.view({ alive: () => true });
    const c4 = uv.groups.flatMap((g) => g.conversations).find((x) => x.id === 'c4');
    check('最终 usage 覆盖回合内的中间值', () => c4.runs[0].tokens.input === 800 && c4.runs[0].tokens.output === 100);
    check('会话 token = DSH 累计，上下文取最新', () => c4.tokens.input === 1800 && c4.tokens.cache_read === 12000 && c4.context.used === 7400);
    check('顶部总数汇总所有会话', () => uv.totals.tokens.input === 1805 && uv.totals.tokens.output === 305);
    check('坏的 token 字段不报错、记为 0', () => {
      u.apply(ev('c4', 'usage', { run: 'r1', tokens: { input: 'x', output: -3 } }));
      const t = u.view({ alive: () => true }).groups.flatMap((g) => g.conversations).find((x) => x.id === 'c4').runs[0].tokens;
      return t.input === 0 && t.output === 0;
    });
    u.apply(ev('c4', 'usage', { run: 'r1', context: { used: 'bad', window: 200 } }));
    u.apply(ev('c4', 'usage', { run: 'r1', context: { used: 3, window: -1 } }));
    const ctx = u.convs.get('c4').context;
    check('invalid context windows are ignored and invalid usage becomes zero', () =>
      ctx.window === 200 && ctx.used === 0 && u.convs.get('c4').runs[0].context.used === 0);
    check('fmtTokens / 缓存命中率', () => fmtTokens(950) === '950' && fmtTokens(7256) === '7.3k' && fmtTokens(133451) === '133k' && fmtTokens(2835200) === '2.84M' && Math.abs(cacheHitRate({ input: 100, cache_read: 300, cache_write: 0, output: 1 }) - 0.75) < 1e-9);
    check('未知事件类型不报错', () => {
      d.apply(ev('c2', 'from.the.future', { run: 'r9' }));
      return true;
    });
    check('缺少 run 的事件不会创建回合，也不会阻断后续事件', () => {
      const state = new LiveState();
      for (const type of ['run.queued', 'run.start', 'run.end']) state.apply(ev('c', type));
      state.apply(ev('c', 'run.start', { run: 'valid' }));
      const runs = state.convs.get('c').runs;
      return runs.length === 1 && runs[0].run === 'valid';
    });
    check('step numbers survive tool updates, approval decisions and item eviction', () => {
      const state = new LiveState();
      const add = (type, fields) => state.apply(ev('steps', type, { run: 'target', ...fields }));
      const current = () => state.view({ alive: () => true }).groups[0].conversations[0].runs[0];
      add('run.start');
      assert.equal(current().step_count, 0);
      add('tool', { tool_call_id: 'old', status: 'pending' });
      add('tool', { tool_call_id: 'old', status: 'completed' });
      add('approval', { approval_id: 'a', mode: 'ask' });
      add('approval.decided', { approval_id: 'a', decision: 'allow' });
      assert.deepEqual(current().items.map(it => it.step), [1, 2]);
      assert.equal(current().items[1].decided.decision, 'allow');
      for (let i = 0; i < 298; i++) add('interrupt');
      add('tool', { tool_call_id: 'retained', status: 'in_progress' });
      add('tool', { tool_call_id: 'retained', status: 'completed' });
      const r = current();
      assert.equal(r.step_count, 301);
      assert.equal(r.items.length, 300);
      assert.equal(r.items[0].step, 2);
      assert.equal(r.items.at(-1).step, 301);
      assert.equal(r.items.at(-1).status, 'completed');
      r.items[0].step = 999;
      assert.equal(current().items[0].step, 2, 'view items are cloned');
    });
  }

  console.log('\n[3] 增量 tail：半行、滚动、删除');
  {
    writeEvents('c-tail', [ev('c-tail', 'run.start', { run: 'r1', client: 'codex' })]);
    const half = line(ev('c-tail', 'tool', { run: 'r1', tool_call_id: 't1', name: 'read', status: 'in_progress' }));
    appendFileSync(join(liveDir, 'c-tail', 'events.jsonl'), half.slice(0, 20));
    const tail = new LiveTail(liveDir);
    check('首次 poll 有变化', () => tail.poll() === true);
    check('半行不被当成事件', () => tail.view({ alive: () => true }).groups[0].conversations[0].runs[0].items.length === 0);
    appendFileSync(join(liveDir, 'c-tail', 'events.jsonl'), half.slice(20));
    check('补齐后读到这条工具', () => tail.poll() && tail.view({ alive: () => true }).groups[0].conversations[0].runs[0].items.length === 1);
    check('没有新内容时 poll 返回 false', () => tail.poll() === false);
    // 滚动：旧文件改名为 .1，新文件从头写
    const f = join(liveDir, 'c-tail', 'events.jsonl');
    const before = line(ev('c-tail', 'approval', { run: 'r1', approval_id: 'before' }));
    appendFileSync(f, before.slice(0, 20));
    tail.poll();
    appendFileSync(f, before.slice(20));
    renameSync(f, `${f}.1`);
    writeFileSync(f, line(ev('c-tail', 'approval', { run: 'r1', approval_id: 'after' })));
    tail.poll();
    check('轮转前后的审批各读一次，顺序不变', () =>
      tail.state.convs.get('c-tail').runs[0].items.filter((item) => item.kind === 'approval')
        .map((item) => item.approval_id).join(',') === 'before,after' && !tail.poll());
    appendFileSync(f, line(ev('c-tail', 'run.end', { run: 'r1', status: 'done' })));
    tail.poll();
    check('滚动后继续读新文件', () => tail.view({ alive: () => true }).groups[0].conversations[0].runs[0].status === 'done');
    const fresh = new LiveTail(liveDir);
    const readOld = fs.readSync;
    const partial = mock.method(fs, 'readSync', (fd, buf, off, len, pos) => readOld(fd, buf, off, Math.min(23, len), pos));
    syncBuiltinESMExports();
    try { fresh.poll(); } finally { partial.mock.restore(); syncBuiltinESMExports(); }
    fresh.poll();
    const fr = fresh.view({ alive: () => true }).groups[0].conversations[0].runs[0];
    check('新查看器先读 .1 旧档再读新文件，时间线完整', () => fr.items.length === 3 && fr.status === 'done');
    rmSync(join(liveDir, 'c-tail'), { recursive: true, force: true });
    check('会话目录被删（forget）后从视图移除', () => tail.poll() === true && tail.view().totals.conversations === 0);
    mkdirSync(join(liveDir, 'empty'));
    tail.poll();
    rmSync(join(liveDir, 'empty'), { recursive: true });
    tail.poll();
    check('deleted empty directories release their cursors', () => tail.files.size === 0);
    const none = new LiveTail(join(root, 'missing'));
    check('目录不存在时安静为空', () => none.poll() === false && none.view().totals.conversations === 0);

    writeEvents('c-1', [ev('c-1', 'conv.open', { title_hint: 'first' })]);
    writeEvents('c-10', [ev('c-10', 'approval', { run: 'r', approval_id: 'a' })]);
    const siblings = new LiveTail(liveDir);
    siblings.poll();
    rmSync(join(liveDir, 'c-1'), { recursive: true });
    siblings.poll();
    check('忘记 c-1 后清掉它的标题，且不会重放 c-10 的审批事件', () =>
      !siblings.titles.has('c-1') && siblings.state.convs.get('c-10').runs[0].items.length === 1);

    const short = new LiveTail(liveDir);
    const read = fs.readSync;
    const readLimits = [0, 7];
    const limited = mock.method(fs, 'readSync', (fd, buf, offset, length, pos) =>
      read(fd, buf, offset, Math.min(length, readLimits.shift() ?? length), pos));
    syncBuiltinESMExports();
    try {
      check('零字节与短读后仍能从实际偏移量读出完整事件', () =>
        !short.poll() && !short.poll() && short.poll() && short.state.convs.get('c-10').runs[0].items.length === 1);
    } finally {
      limited.mock.restore();
      syncBuiltinESMExports();
    }
  }

  console.log('\n[4] 终端渲染');
  {
    const s = new LiveState();
    s.apply(ev('abcdef123456', 'run.start', { run: 'run-x', via: 'queue', client: 'claude-code', cwd: 'D:/proj', prompt_preview: '跑测试' }));
    s.apply(ev('abcdef123456', 'tool', { run: 'run-x', tool_call_id: 't', name: 'pwsh', status: 'in_progress', input_preview: 'npm test' }));
    s.apply(ev('abcdef123456', 'approval', { run: 'run-x', mode: 'auto-allow', escalation: 'danger-full-access', command_preview: 'git push' }));
    s.apply(ev('abcdef123456', 'tool', { run: 'run-x', tool_call_id: 'bad', name: 'read', status: 'failed', error_preview: 'missing file' }));
    s.apply(ev('abcdef123456', 'tool', { run: 'run-x', tool_call_id: 'bad', elapsed_ms: 5 }));
    const txt = renderText(s.view({ alive: () => true }));
    check('树里有客户端、会话、回合、工具、审批', () => ['claude-code', 'abcdef12', 'run-x', '[queue]', 'npm test', '⚠ danger-full-access', 'git push'].every((k) => txt.includes(k)));
    check('无颜色时不含 ANSI', () => !txt.includes('\x1b['));
    check('按会话前缀过滤', () => renderText(s.view({ alive: () => true }), { conv: 'zzz' }).includes('没有匹配'));
    check('preserves tool error previews and absolute step numbers when clipping items', () => {
      const run = s.convs.get('abcdef123456').runs[0];
      assert.equal(run.items[0].error_preview, null);
      assert.equal(run.items[2].error_preview, 'missing file');
      delete run.items[2].step;
      const clipped = renderText(s.view({ alive: () => true }), { items: 1 });
      assert.match(clipped, /#3 ✗ read.*→ missing file/);
      assert.doesNotMatch(clipped, /#1|#2/);
    });
  }

  console.log('\n[4b] 原地刷新：列宽、截断、逐行 diff、标题优先级');
  {
    check('中文按 2 列、ASCII 按 1 列、颜色序列不占宽', () => displayWidth('ab中文') === 6 && displayWidth('\x1b[32m✓\x1b[0m ok') === 4);
    check('root and similarly named sibling paths stay intact', () => relToCwd('/etc/hosts', '/') === '/etc/hosts' &&
      relToCwd('/home/u/app-docs/a /home/u/app /home/u/app/a', '/home/u/app') === '/home/u/app-docs/a . a');
    const times = new LiveState();
    times.apply(ev('clock', 'run.end', { run: 'r', status: 'done', duration_ms: 119600 }));
    check('duration rounding carries into minutes', () => renderText(times.view()).includes('2m0s'));
    const clipped = clipLine('\x1b[2m在当前目录做一个简易的页面 index.html\x1b[0m', 12);
    check('截断后可见宽度不超过列数，结尾是 … 且复位颜色', () => displayWidth(clipped) <= 12 && clipped.endsWith('…\x1b[0m') && clipped.startsWith('\x1b[2m'));
    check('短行原样返回', () => clipLine('abc', 10) === 'abc');
    const tall = layoutFrame(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'), { cols: 80, rows: 10 });
    check('超过终端高度：保留 rows-1 行 + 一行说明', () => tall.length === 10 && tall[9].includes('还有 21 行'));
    const a = ['h', 'x', 'y'];
    check('第一帧整屏重画', () => diffFrame(null, a).startsWith('\x1b[H\x1b[2J') && diffFrame(null, a).includes('x'));
    check('无变化时不写任何东西', () => diffFrame(a, ['h', 'x', 'y']) === '');
    const d = diffFrame(a, ['h', 'X', 'y']);
    check('只重写变化的那一行（定位到第 2 行）', () => d === '\x1b[2;1HX\x1b[0m\x1b[K');
    check('新帧更短时清掉多余的旧行', () => diffFrame(a, ['h']).endsWith('\x1b[2;1H\x1b[J'));

    // 标题：调用方的 title_hint 优先于 DSH 原生标题（首条 prompt 的截断前缀）
    const tdir = join(root, 'live-titles');
    mkdirSync(join(tdir, 'c-t'), { recursive: true });
    appendFileSync(join(tdir, 'c-t', 'events.jsonl'), line(ev('c-t', 'conv.open', { title_hint: '简易交互式单页 HTML' })));
    mkdirSync(join(tdir, 'c-u'), { recursive: true });
    appendFileSync(join(tdir, 'c-u', 'events.jsonl'), line(ev('c-u', 'run.start', { run: 'r' })));
    const stateFile = join(root, 'hint-registry.json');
    writeFileSync(stateFile, JSON.stringify({ conversations: [{ id: 'c-t', cwd: root, titleHint: '' }] }));
    let nativeTitle = '在当前目录做一个简易的、可';
    const tt = new LiveTail(tdir, { stateFile, readTitle: () => nativeTitle });
    tt.poll();
    const byId = Object.fromEntries(tt.view({ alive: () => true }).groups.flatMap((g) => g.conversations).map((c) => [c.id, c.title]));
    check('有 title_hint 时用它，不用 DSH 截断标题', () => byId['c-t'] === '简易交互式单页 HTML');
    check('没有 title_hint 时退回 DSH 原生标题', () => byId['c-u'] === '在当前目录做一个简易的、可');
    check('native DSH title refreshes independently of registry and event hints, and is cleared on deletion', () => {
      const conversation = () => tt.view().groups.flatMap(g => g.conversations).find(c => c.id === 'c-t');
      const refresh = () => { tt.titlesAt = 0; return tt.poll(); };
      assert.equal(conversation().dsh_title, nativeTitle);
      writeFileSync(stateFile, JSON.stringify({ conversations: [{ id: 'c-t', cwd: root, titleHint: 'Registry hint' }] }));
      assert.equal(refresh(), true);
      assert.equal(conversation().id, 'c-t');
      assert.equal(conversation().title, 'Registry hint');
      assert.equal(refresh(), false);

      // Remove the conversation that falls back to the native title so the next change only affects dsh_title.
      rmSync(join(tdir, 'c-u'), { recursive: true });
      assert.equal(refresh(), true);
      nativeTitle = 'Updated native title';
      assert.equal(tt.poll(), false, 'projection reads respect the title refresh interval');
      assert.equal(refresh(), true);
      assert.equal(conversation().title, 'Registry hint');
      assert.equal(conversation().dsh_title, nativeTitle);
      assert.equal(refresh(), false);
      nativeTitle = '  ';
      assert.equal(refresh(), false, 'an empty projection read preserves the last known title');
      rmSync(join(tdir, 'c-t'), { recursive: true });
      assert.equal(tt.poll(), true);
      assert.equal(tt.dshTitles.has('c-t'), false);
      assert.equal(conversation(), undefined);
    });
  }

  console.log('\n[4c] 界面语言');
  {
    check('--lang 优先，其次 DSH_MCP_LANG', () => detectLang('en', { DSH_MCP_LANG: 'zh' }) === 'en' && detectLang(null, { DSH_MCP_LANG: 'zh' }) === 'zh');
    check('LANG=zh_CN.UTF-8 → zh；LANG=en_US.UTF-8 → en', () => detectLang(null, { LANG: 'zh_CN.UTF-8' }) === 'zh' && detectLang(null, { LANG: 'en_US.UTF-8' }) === 'en');
    check('LC_ALL 优先于 LANG', () => detectLang(null, { LC_ALL: 'en_US', LANG: 'zh_CN' }) === 'en');
    check('LANG=C / POSIX 不算数，退回系统区域设置', () => detectLang(null, { LANG: 'C' }, 'zh-CN') === 'zh' && detectLang(null, { LANG: 'POSIX' }, 'en-US') === 'en');
    check('什么都没有时按系统区域设置', () => detectLang(null, {}, 'zh-Hans-CN') === 'zh' && detectLang(null, {}, 'fr-FR') === 'en');
    const s = new LiveState();
    s.apply(ev('c-en', 'run.start', { run: 'r1', client: 'codex' }));
    s.apply(ev('c-en', 'approval', { run: 'r1', mode: 'ask', approval_id: 'ap', command_preview: 'pip install x' }));
    const v = s.view({ alive: () => true });
    const en = renderText(v, { lang: 'en' });
    const zh = renderText(v, { lang: 'zh' });
    check('英文渲染没有中文字符', () => !/[一-鿿]/.test(en) && en.includes('1 conversation · 1 running') && en.includes('approval ask → awaiting decision'));
    check('中文渲染保持原样（默认 zh）', () => zh.includes('1 会话 · 1 运行中') && renderText(v) === zh);
    check('英文空状态与截高提示', () =>
      renderText({ totals: { conversations: 0, running: 0 }, groups: [] }, { lang: 'en' }).includes('No events yet') &&
      layoutFrame(Array.from({ length: 30 }, () => 'x').join('\n'), { cols: 200, rows: 10, lang: 'en' })[9].includes('more lines hidden'));
    check('两份文案的键完全一致', () => JSON.stringify(Object.keys(TEXT.zh).sort()) === JSON.stringify(Object.keys(TEXT.en).sort()));
  }

  console.log('\n[4d] ★ 会话内容里的终端控制序列不会原样输出（审计 A06）');
  {
    const s = new LiveState();
    s.apply(ev('c-ctl', 'conv.open', { cwd: 'D:/p', permission: 'workspace-write', client: 'cli\x1b[2J', title_hint: '\x1b]52;c;SGVsbG8=\x07evil' }));
    s.apply(ev('c-ctl', 'run.start', { run: 'r1', client: 'cli\x1b[2J', prompt_preview: 'p\x9b2J' }));
    s.apply(ev('c-ctl', 'approval', { run: 'r1', mode: 'ask', approval_id: 'ap', command_preview: 'rm\x1b]0;t\x07 -rf' }));
    const plain = renderText(s.view({ alive: () => true }), { color: false });
    check('无颜色输出里没有任何 C0/C1 控制字符', () => !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(plain), JSON.stringify(plain));
    check('可见文字保留', () => plain.includes('evil') && plain.includes('rm') && plain.includes('-rf'), plain);
    const colored = renderText(s.view({ alive: () => true }), { color: true });
    check('彩色输出只剩 SGR 颜色序列', () => !/\x1b(?!\[[0-9;]*m)/.test(colored) && !/[\x07\x9b]/.test(colored), JSON.stringify(colored));
  }

  console.log('\n[5] watch --once（真正走 bin 入口，不启动 Hub）');
  {
    writeEvents('c-watch', [ev('c-watch', 'run.start', { run: 'r-watch', client: 'cursor', prompt_preview: 'hello-watch' })]);
    const bin = fileURLToPath(new URL('../bin/dsh-any-agent.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [bin, 'watch', '--once', '--dir=' + liveDir], {
      env: { ...process.env, DSH_MCP_LIVE_DIR: join(root, 'unused') }, encoding: 'utf8', timeout: 30_000,
    });
    check('watch --once 退出码 0', () => r.status === 0, r.stderr);
    check('watch --once 输出调用链', () => r.stdout.includes('cursor') && r.stdout.includes('r-watch') && r.stdout.includes('hello-watch'), r.stdout);
    writeEvents('c-watch-running', [
      ev('c-watch-running', 'run.start', { run: 'active-watch-run' }),
      ev('c-watch-running', 'tool', { run: 'active-watch-run', tool_call_id: 'first', name: 'read', status: 'completed' }),
      ev('c-watch-running', 'tool', { run: 'active-watch-run', tool_call_id: 'second', name: 'exec', status: 'failed', error_preview: 'watch failure' }),
    ]);
    writeEvents('c-watch-idle', [ev('c-watch-idle', 'run.end', { run: 'idle-watch-run', status: 'done' })]);
    writeEvents('c-watch-queued', [ev('c-watch-queued', 'run.queued', { run: 'queued-watch-run' })]);
    const active = spawnSync(process.execPath, [bin, 'watch', '--once', '--items', '1', '--running', 'c-watch', '--lang', 'en'], {
      encoding: 'utf8', timeout: 5000,
    });
    check('watch --running preserves the prefix, covers queued work and keeps step numbers', () => {
      assert.equal(active.status, 0, active.stderr);
      assert.match(active.stdout, /active-watch-run/);
      assert.match(active.stdout, /queued-watch-run/);
      assert.match(active.stdout, /#2 ✗ exec.*→ watch failure/);
      assert.doesNotMatch(active.stdout, /#1|idle-watch-run/);
    });
    for (const command of ['watch', 'dashboard', 'daemon', 'team']) {
      for (const [lang, flag] of [['zh', '--help'], ['en', '-h']]) {
        const help = spawnSync(process.execPath, [bin, command, flag], {
          env: { ...process.env, DSH_MCP_LANG: lang }, encoding: 'utf8', timeout: 5000,
        });
        check(`${command} ${flag} (${lang})`, () => help.status === 0 && help.stderr === '' &&
          help.stdout.toLowerCase().startsWith((lang === 'zh' ? '用法' : 'usage') + ': dsh-any-agent ' + command + ' '));
      }
    }
    const { runWatch, runDashboard } = await import('../src/live-cli.mjs');
    let empty = '';
    await runWatch(['--once', '--running', 'c-watch-idle', '--lang', 'en'], { out: { write(text) { empty += text; } } });
    check('watch --running localizes the empty filter result', () => empty.includes(TEXT.en.noRunning));
    for (const flags of [['--once', 'c-watch'], ['--once', '--no-color', 'c-watch']]) {
      let filtered = '';
      await runWatch(flags, { out: { write(text) { filtered += text; } } });
      check('watch preserves the conversation after ' + flags.join(' '), () =>
        filtered.includes('r-watch') && !filtered.includes('c-10'));
    }
    const settingsFile = join(root, 'settings.json');
    for (const value of ['null', '[]']) {
      writeFileSync(settingsFile, value);
      const team = spawnSync(process.execPath, [bin, 'team', 'on'], { env: { ...process.env, DSH_MCP_SETTINGS: settingsFile } });
      check('team saves an object over ' + value, () => team.status === 0 && JSON.parse(fs.readFileSync(settingsFile, 'utf8')).team === true);
    }
    for (const run of [runWatch, runDashboard]) {
      const signals = ['SIGINT', 'SIGTERM'];
      const before = signals.map((signal) => process.listenerCount(signal));
      const out = { write() { setImmediate(() => process.emit('SIGINT')); } };
      await run([], { out });
      check(run.name + ' 退出时移除两个信号监听器', () =>
        signals.every((signal, i) => process.listenerCount(signal) === before[i]));
    }
  }

  console.log('\n[5b] dashboard --open 的浏览器启动命令');
  {
    const { openInBrowser } = await import('../src/live-cli.mjs');
    const calls = [];
    const fake = (cmd, args, options) => {
      calls.push([cmd, args, options]);
      return { on() {}, unref() {} };
    };
    const url = 'http://127.0.0.1:1234/?t=abc_DEF-123&lang=zh';
    await openInBrowser(url, { platform: 'win32', spawnFn: fake });
    await openInBrowser(url, { platform: 'darwin', spawnFn: fake });
    check('Windows quotes the complete dashboard URL and disables delayed expansion', () =>
      win32.isAbsolute(calls[0][0]) && /\\System32\\cmd\.exe$/i.test(calls[0][0]) &&
      JSON.stringify(calls[0][1]) === JSON.stringify(['/d', '/v:off', '/c', 'start', '""', '"' + url + '"']) && calls[0][2].windowsVerbatimArguments);
    for (const invalid of ['file:///example', url + '"', url + '%', url + '\r', url + '\n']) {
      const started = await openInBrowser(invalid, { platform: 'win32', spawnFn: fake });
      check('reject unsafe browser URL ' + JSON.stringify(invalid), () => !started && calls.length === 2);
    }
    const savedPath = process.env.PATH;
    let launchedLinux;
    try {
      process.env.PATH = '.';
      launchedLinux = await openInBrowser(url, { platform: 'linux', spawnFn: fake });
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
    check('macOS 用系统 open，Linux 忽略相对 PATH', () => calls[1][0] === '/usr/bin/open' && !launchedLinux && calls.length === 2);
    const failing = await openInBrowser(url, { platform: 'darwin', spawnFn: () => { throw new Error('ENOENT'); } });
    check('启动失败不抛错（打印的地址仍可手动打开）', () => failing === false);
  }

  console.log('\n[5c] dashboard CLI links, offline export and detached lifecycle');
  {
    const { runDashboard } = await import('../src/live-cli.mjs');
    const bin = fileURLToPath(new URL('../bin/dsh-any-agent.mjs', import.meta.url));
    const stateFile = join(root, 'dashboard-cli', 'registry.json');
    const dashFile = join(root, 'dashboard-cli', 'dashboard.json');
    const conv = 'c-dashboard-cli';
    const run = 'run/cli';
    const cli = (...flags) => spawnSync(process.execPath, [bin, 'dashboard', '--lang', 'en', ...flags], {
      env: { ...process.env, DSH_MCP_STATE: stateFile }, cwd: root, encoding: 'utf8', timeout: 15_000, windowsHide: true,
    });
    const printedUrl = (text) => new URL(text.match(/http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+/)?.[0]);
    writeEvents(conv, [
      ev(conv, 'run.start', { run, prompt_preview: 'http://127.0.0.1:1234/?t=private_dashboard_token&lang=en' }),
      ev(conv, 'tool', { run, tool_call_id: 't', status: 'failed', error_preview: 'CLI fixture </script>' }),
      ev(conv, 'run.end', { run, status: 'error' }),
    ]);
    writeEvents(conv + '-other', [ev(conv + '-other', 'conv.open')]);
    await check('foreground dashboard prints deep-links and creates no dashboard state', async () => {
      let output = '';
      const code = await runDashboard(['--conv', conv, '--run', run, '--step', '1', '--lang', 'en'], {
        stateFile, out: { write(text) { output += text; setImmediate(() => process.emit('SIGINT')); } },
      });
      assert.equal(code, 0);
      const url = printedUrl(output);
      assert.equal(url.searchParams.get('lang'), 'en');
      assert.deepEqual(Object.fromEntries(new URLSearchParams(url.hash.slice(1))), { conv, run, step: '1', view: 'task' });
      assert.equal(fs.existsSync(dashFile), false);
    });
    check('offline dashboard exports exact IDs, unique prefixes and stdout HTML', () => {
      const exported = cli('--export', conv);
      assert.equal(exported.status, 0, exported.stderr);
      const html = fs.readFileSync(join(root, `dsh-timeline-${conv}.html`), 'utf8');
      assert.equal(JSON.parse(snapshotJson(html)).scope, 'conversation');
      assert.match(html, /connect-src 'none'/);
      assert.doesNotMatch(html, /private_dashboard_token/);
      const stdout = cli('--export', 'c-watch-runn', '--run', 'active-watch-run', '--step', '2', '--out', '-');
      assert.equal(stdout.status, 0, stdout.stderr);
      assert.ok(stdout.stdout.endsWith('</html>\n'));
      assert.deepEqual(JSON.parse(snapshotJson(stdout.stdout)).target, { conv: 'c-watch-running', run: 'active-watch-run', step: 2 });
      const custom = join(root, 'custom export.html');
      const file = cli('--export', conv, '--run', run, '--step', '1', '--out', custom);
      assert.equal(file.status, 0, file.stderr);
      const snapshot = JSON.parse(snapshotJson(fs.readFileSync(custom, 'utf8')));
      assert.deepEqual(snapshot.target, { conv, run, step: 1 });
      assert.equal(snapshot.groups[0].conversations[0].runs[0].items[0].error_preview, 'CLI fixture </script>');
      assert.equal(fs.existsSync(dashFile), false);
    });
    check('offline dashboard reports missing and ambiguous conversations and missing runs', () => {
      for (const [args, message] of [[['no-such-id'], /Conversation not found/],
        [['c-dashboard'], /Ambiguous conversation prefix/], [[conv, '--run', 'no-run'], /Run not found/]]) {
        const result = cli('--export', ...args, '--out', '-');
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, message);
        assert.equal(result.stdout, '');
      }
    });
    await check('detached dashboard is healthy, reuses one PID, reports status and stops', async () => {
      try {
        const start = cli('--detach', '--conv', conv);
        assert.equal(start.status, 0, start.stderr);
        const url = printedUrl(start.stdout);
        assert.equal(url.hash, '#conv=' + conv);
        const state = JSON.parse(fs.readFileSync(dashFile, 'utf8'));
        assert.equal(state.dir, liveDir);
        assert.equal(state.token, url.searchParams.get('t'));
        assert.ok(state.start_time > 0 && Number.isFinite(Date.parse(state.started_at)));
        if (process.platform !== 'win32') assert.equal(fs.statSync(dashFile).mode & 0o777, 0o600);
        const api = '/api/view?' + new URLSearchParams({ t: state.token });
        assert.equal((await httpGet(state.port, api)).status, 200);
        const again = cli('--detach', '--run', run, '--step', '1', '--lang', 'zh');
        assert.equal(again.status, 0, again.stderr);
        const reused = printedUrl(again.stdout);
        assert.equal(reused.host, url.host);
        assert.equal(reused.searchParams.get('t'), state.token);
        assert.equal(reused.searchParams.get('lang'), 'zh');
        assert.deepEqual(Object.fromEntries(new URLSearchParams(reused.hash.slice(1))), { run, step: '1', view: 'task' });
        assert.equal(JSON.parse(fs.readFileSync(dashFile, 'utf8')).pid, state.pid);
        let openedUrl = null;
        let reuseOut = '';
        let reuseErr = '';
        const reuseCode = await runDashboard(['--open', '--dir', liveDir, '--conv', conv, '--step', '1', '--lang', 'en'], {
          out: { write(s) { reuseOut += s; } },
          err: { write(s) { reuseErr += s; } },
          stateFile,
          openUrl: async (target) => { openedUrl = target; return true; },
        });
        assert.equal(reuseCode, 0, reuseErr);
        assert.match(reuseOut, /Reusing detached dashboard/);
        assert.ok(openedUrl);
        const opened = new URL(openedUrl);
        assert.equal(opened.host, url.host);
        assert.equal(opened.searchParams.get('t'), state.token);
        assert.deepEqual(Object.fromEntries(new URLSearchParams(opened.hash.slice(1))), { conv, step: '1', view: 'task' });
        assert.equal(JSON.parse(fs.readFileSync(dashFile, 'utf8')).pid, state.pid);
        const status = cli('status');
        assert.equal(status.status, 0, status.stderr);
        for (const value of ['running', String(state.pid), liveDir, state.started_at, url.href.split('#')[0]]) assert.ok(status.stdout.includes(value));
        const stop = cli('stop');
        assert.equal(stop.status, 0, stop.stderr);
        assert.match(stop.stdout, /stopped/);
        assert.equal(fs.existsSync(dashFile), false);
        await assert.rejects(httpGet(state.port, api));
        writeFileSync(dashFile, JSON.stringify({ ...state, pid: process.pid, start_time: 1 }));
        assert.match(cli('status').stdout, /stopped/);
        assert.equal(fs.existsSync(dashFile), false);
      } finally {
        if (fs.existsSync(dashFile)) cli('stop');
      }
    });
  }

  console.log('\n[6] dashboard：只读、token、Host 校验');
  {
    const tail = new LiveTail(liveDir);
    const polls = mock.method(tail, 'poll');
    let writerAlive = true;
    let generations = 0;
    const viewTail = tail.view.bind(tail);
    mock.method(tail, 'view', () => ({ ...viewTail({ alive: () => writerAlive }), generated_at: new Date(++generations * 1000).toISOString() }));
    const timers = new Map();
    const intervals = mock.method(globalThis, 'setInterval', (fn, ms) => { timers.set(ms, fn); return { unref() {} }; });
    let dash;
    try { dash = await startDashboard({ tail, token: 'test-token-123', pollMs: 40 }); }
    finally { intervals.mock.restore(); }
    const tick = timers.get(40);
    try {
      const p = dash.port;
      check('只监听 127.0.0.1，URL 带 token', () => dash.server.address().address === '127.0.0.1' && dash.url === `http://127.0.0.1:${p}/?t=test-token-123`);
      const okPage = await httpGet(p, '/?t=test-token-123');
      check('authenticated page is self-contained and uses text-only event rendering', () => okPage.status === 200 &&
        okPage.body.includes('<title>DSH Live</title>') && !/<[^>]+\son\w+\s*=|\.innerHTML\b|<script[^>]+\bsrc\s*=|<link[^>]+\bhref\s*=/i.test(okPage.body));
      check('安全响应头齐全', () => okPage.headers['content-security-policy']?.includes("default-src 'none'") && okPage.headers['referrer-policy'] === 'no-referrer' && okPage.headers['x-frame-options'] === 'DENY' &&
        okPage.headers['x-content-type-options'] === 'nosniff' && okPage.headers['cache-control'] === 'no-store');
      const csp = okPage.headers['content-security-policy'].split('; ').find(d => d.startsWith('script-src'));
      const scripts = Array.from(okPage.body.replace(/\r\n?/g, '\n').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), ([, body]) => body);
      check('CSP permits exactly the hashes of the shipped inline scripts', () => scripts.length > 0 && csp === 'script-src ' + scripts.map(body =>
        "'sha256-" + createHash('sha256').update(body).digest('base64') + "'").join(' '));
      await check('shipped UI handles streamed updates, selection, drawers, filters, copy, shortcuts, theme and reconnect', () => exerciseDashboard(okPage.body));
      await check('attention filter tracks approvals, live slow tools, interrupted writers and abnormal stops', () => exerciseAttention(okPage.body));
      await check('timeline links focus runs, reveal numbered steps once, clear blocking filters and export via a blob', () => exerciseTimeline(okPage.body));
      await check('Locate in DSH copies sidebar and trajectory clues and describes the live lock state', () => exerciseDshLocator(okPage.body));
      check('dashboard English and Chinese translation keys match', () => {
        const table = /^  const I18N = ({[\s\S]*?^  });$/m.exec(okPage.body)?.[1];
        assert.ok(table);
        const { zh, en } = runInNewContext('(' + table + ')');
        assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
      });
      tick();
      check('idle dashboard does not poll', () => polls.mock.callCount() === 0);
      const noTok = await httpGet(p, '/');
      const wrongTok = await httpGet(p, '/api/view?t=test-token-124');
      check('缺少或错误 token → 403', () => noTok.status === 403 && wrongTok.status === 403);
      const rebinding = await httpGet(p, '/?t=test-token-123', { host: `evil.example:${p}` });
      check('外部 Host 头（DNS rebinding）→ 421', () => rebinding.status === 421);
      const post = await httpGet(p, '/api/view?t=test-token-123', { method: 'POST' });
      check('非 GET → 405（没有控制面）', () => post.status === 405);
      const nf = await httpGet(p, '/nope?t=test-token-123');
      check('未知路径 → 404', () => nf.status === 404);
      const api = await httpGet(p, '/api/view?t=test-token-123');
      const view = JSON.parse(api.body);
      check('/api/view 返回调用链快照', () => api.status === 200 && view.groups.some((g) => g.client === 'cursor'));
      writeEvents('c-sse', [ev('c-sse', 'run.start', { run: 'r-sse', client: 'zed' })]);
      tick();
      check('requesting a snapshot polls once without starting idle polling', () => polls.mock.callCount() === 1);
      let sseClosed;
      dash.server.once('request', (_req, res) => { sseClosed = once(res, 'close', { signal: AbortSignal.timeout(5000) }); });
      const sse = await httpGet(p, '/events?t=test-token-123', { sse: true });
      await sseClosed;
      check('SSE 推送包含新会话', () => sse.status === 200 && sse.headers['content-type'].startsWith('text/event-stream') && sse.body.includes('r-sse'));
      const streams = [];
      let firstResponse;
      dash.server.once('request', (_req, res) => { firstResponse = res; });
      try {
        for (let i = 0; i < 32; i++) {
          const stream = await new Promise((resolve, reject) => {
            const req = request({ hostname: '127.0.0.1', port: p, path: '/events?t=test-token-123' }, resolve);
            req.on('error', reject);
            req.end();
          });
          streams.push(stream);
        }
        const busy = await httpGet(p, '/events?t=test-token-123', { sse: true });
        check('32 concurrent SSE clients are accepted and the next receives 503', () =>
          streams.every(stream => stream.statusCode === 200) && busy.status === 503);
        await check('forced, changed and idle polls send distinct private snapshots; heartbeats stay separate', async () => {
          const writes = mock.method(firstResponse, 'write');
          writeEvents('c-sse', [ev('c-sse', 'tool', { run: 'r-sse', tool_call_id: 'fresh-tool', name: 'read', reasoning: 'private-test-fixture' })]);
          const latest = await httpGet(p, '/api/view?t=test-token-123');
          const repeated = await httpGet(p, '/api/view?t=test-token-123');
          assert.ok(latest.body.includes('fresh-tool') && !latest.body.includes('private-test-fixture'));
          assert.equal(repeated.body, latest.body);
          assert.deepEqual(writes.mock.calls.map(c => c.arguments[0]), ['data: ' + latest.body + '\n\n']);
          writes.mock.resetCalls();
          const unchanged = mock.method(tail, 'poll', () => true);
          try { tick(); } finally { unchanged.mock.restore(); }
          assert.equal(writes.mock.callCount(), 0, 'changed files can still produce identical views');
          const generation = generations;
          let time = Date.now() + 5000;
          const clock = mock.method(Date, 'now', () => time);
          try {
            tick(); tick();
            assert.equal(generations, generation + 1, 'one idle check per interval');
            assert.equal(writes.mock.callCount(), 0);
            writerAlive = false;
            time += 5000;
            tick(); tick();
            assert.equal(writes.mock.callCount(), 1);
            const frame = writes.mock.calls[0].arguments[0];
            const snapshot = JSON.parse(frame.slice(6));
            assert.equal(snapshot.totals.running, 0);
            assert.ok(snapshot.groups.some(g => g.conversations.some(c => c.runs.some(r => r.status === 'interrupted'))));
            time += 5000;
            tick();
            timers.get(15000)();
            assert.deepEqual(writes.mock.calls.map(c => c.arguments[0]), [frame, ': keepalive\n\n']);
          } finally {
            writerAlive = true;
            clock.mock.restore();
            writes.mock.restore();
          }
        });
        const closed = once(firstResponse, 'close', { signal: AbortSignal.timeout(5000) });
        Object.defineProperty(firstResponse, 'writableLength', { value: 2 * 1024 * 1024 + 1 });
        writeEvents('c-sse', [ev('c-sse', 'run.end', { run: 'r-sse', status: 'done' })]);
        tick();
        await closed;
        const freed = await httpGet(p, '/events?t=test-token-123', { sse: true });
        check('a stalled stream is dropped and frees a slot', () => freed.status === 200);
      } finally { for (const stream of streams) stream.destroy(); }
      console.log('\n[7] dashboard snapshot export');
      const exportUrl = (params, token = dash.token) => '/export?' + new URLSearchParams({ t: token, ...params });
      const conv = 'export-conv';
      const run = 'run/"中文\r\n' + 'x'.repeat(100);
      const other = 'private-sibling-run';
      const writer = '123456789:unique-writer';
      const xss = '</script><script>throw "snapshot breakout"</script>&\u2028\u2029';
      const example = 'fixture ' + xss + ' ' + dash.url;
      const add = (type, fields) => ev(conv, type, { run, w: writer, ...fields });
      writeEvents(conv, [
        add('run.start', { client: 'export-client' }),
        add('tool', { tool_call_id: 'tool', status: 'completed', input_preview: example, reasoning: 'private-thinking' }),
        add('interject', { mode: 'queue', pending_run: other, text_preview: 'second step' }),
        add('usage', { tokens: { input: 7 }, session_tokens: { input: 70 }, context: { used: 77, window: 200 } }),
        add('run.end', { status: 'done' }),
        add('run.start', { run: other, prompt_preview: 'private-sibling-prompt' }),
        add('approval', { run: other, approval_id: 'p', mode: 'ask', escalation: 'write' }),
        add('usage', { run: other, tokens: { input: 63 }, session_tokens: { input: 70 }, context: { used: 190, window: 200 } }),
        add('run.queued', { run: 'other-queued' }),
      ]);
      await check('export enforces token, Host, method and required scope', async () => {
        const results = await Promise.all([
          httpGet(p, exportUrl({ conv }, 'wrong')),
          httpGet(p, exportUrl({ conv }), { host: 'untrusted.example' }),
          httpGet(p, exportUrl({ conv }), { method: 'POST' }),
          httpGet(p, exportUrl({})),
          httpGet(p, exportUrl({ conv: ' ' })),
          httpGet(p, exportUrl({ conv, run: '' })),
          httpGet(p, exportUrl({ conv: 'not-found' })),
          httpGet(p, exportUrl({ conv, run: 'r-sse' })),
        ]);
        assert.deepEqual(results.map(result => result.status), [403, 421, 405, 400, 400, 400, 404, 404]);
      });
      const single = await httpGet(p, exportUrl({ conv, run, step: 2, lang: 'en' }));
      await check('single-run HTML isolates data, strips credentials and process metadata, and safely embeds JSON', async () => {
        assert.equal(single.status, 200);
        assert.equal(single.headers['content-type'], 'text/html; charset=utf-8');
        assert.match(single.headers['content-disposition'], /^attachment; filename="dsh-timeline-[A-Za-z0-9._-]{1,80}\.html"$/);
        assert.ok(single.headers['content-security-policy'].includes("connect-src 'none'"));
        assert.equal(single.headers['content-security-policy'].split('; ').find(d => d.startsWith('script-src')), csp);
        assert.ok(single.body.includes(csp + "; style-src 'unsafe-inline'; connect-src 'none'"));
        for (const value of [dash.token, '123456789', other, 'other-queued', 'private-sibling-prompt', 'private-thinking', 'r-sse', xss]) {
          assert.ok(!single.body.includes(value), value);
        }
        const json = snapshotJson(single.body);
        assert.ok(!/[<>&\u2028\u2029]/.test(json));
        for (const escaped of ['\\u003c', '\\u003e', '\\u0026', '\\u2028', '\\u2029']) assert.ok(json.includes(escaped));
        const data = JSON.parse(json);
        assert.equal(data.scope, 'run');
        assert.equal(data.lang, 'en');
        assert.deepEqual(data.target, { conv, run, step: 2 });
        assert.deepEqual(data.totals, {
          conversations: 1, running: 0, queued: 0, pending_approvals: 0, escalations: 0,
          tokens: { input: 7, output: 0, cache_read: 0, cache_write: 0 },
        });
        assert.equal(data.groups.length, 1);
        const [g] = data.groups;
        assert.equal(g.pid, null);
        assert.equal(g.alive, false);
        assert.equal(g.conversations.length, 1);
        const [c] = g.conversations;
        assert.equal(c.writer, null);
        assert.equal(c.writer_alive, false);
        assert.equal(c.context.used, 77);
        assert.deepEqual(c.runs.map(r => r.run), [run]);
        assert.equal(c.runs[0].writer, null);
        assert.match(c.runs[0].items[0].input_preview, /snapshot breakout/);
        assert.ok(c.runs[0].items[0].input_preview.includes(xss));
        assert.equal(c.runs[0].items[1].pending_run, null);
        assert.equal(snapshotJson(okPage.body), undefined);
        const original = okPage.body.replace('</head>', '<script type="application/json">{}</script></head>');
        const rendered = renderSnapshotHtml(original, data);
        assert.ok(rendered.includes(csp + "; style-src 'unsafe-inline'; connect-src 'none'"));
      });
      await check('conversation export contains only its runs and ignores invalid or absent step references', async () => {
        const result = await httpGet(p, exportUrl({ conv, step: '1e2', lang: 'zh' }));
        assert.equal(result.status, 200);
        const data = JSON.parse(snapshotJson(result.body));
        assert.equal(data.scope, 'conversation');
        assert.deepEqual(data.target, { conv });
        assert.deepEqual(data.groups.flatMap(g => g.conversations.map(c => c.id)), [conv]);
        assert.deepEqual(data.groups[0].conversations[0].runs.map(r => r.run), [run, other, 'other-queued']);
        assert.equal(data.totals.running, 1);
        assert.equal(data.totals.queued, 1);
        assert.equal(data.totals.pending_approvals, 1);
        assert.equal(data.totals.escalations, 1);
        assert.equal(data.totals.tokens.input, 70);
        const page = dashboardPage(result.body, { url: 'file:///conversation.html' });
        assert.equal(page.id('conn-txt').textContent, '静态快照');
        assert.equal(page.doc.querySelectorAll('.turn').length, 3);
        assert.equal(page.id('rail').hidden, true);
        assert.equal(page.sources.length, 0);
        assert.equal(page.find('export-conv/' + conv), undefined);
        const absent = await httpGet(p, exportUrl({ conv, run, step: 999 }));
        assert.deepEqual(JSON.parse(snapshotJson(absent.body)).target, { conv, run });
      });
      await check('downloaded single-task HTML works offline with shorthand links and an embedded fallback', async () => {
        const url = 'file:///timeline.html';
        const page = dashboardPage(single.body, { url: url + '#step=1' });
        const { doc, id, scope, find } = page;
        const key = 'step/' + encodeURIComponent(conv) + '/' + encodeURIComponent(run) + '/';
        assert.equal(page.sources.length, 0);
        assert.equal(page.timers.size, 0);
        assert.equal(id('conn-txt').textContent, 'snapshot');
        assert.match(id('conn').title, /^Exported /);
        assert.equal(id('pause-btn').hidden, true);
        assert.equal(id('banner').hidden, true);
        assert.ok(id('layout').classList.contains('snapshot-single') && id('rail').hidden);
        assert.ok(doc.querySelector('.task-view') && doc.querySelectorAll('.turn').length === 1);
        assert.ok(doc.querySelector('.dsh-locate'));
        assert.equal(doc.querySelector('.dsh-lock'), undefined, 'a snapshot cannot report current lock ownership');
        assert.ok(!id('main').textContent.includes(' · pid '));
        assert.ok(!doc.querySelectorAll('button').some(b => b.textContent === 'Export'));
        assert.ok(id(key + '1').classList.contains('step-target'));
        assert.ok(id(key + '1').nextElementSibling.querySelector('pre').textContent.includes(xss));
        assert.equal(doc.querySelectorAll('script').length, 1);
        scope.location.hash = '#step=2';
        await scope.window.fire('hashchange');
        assert.ok(id(key + '2').classList.contains('step-target'));
        await find(key + '2/link').fire('click');
        assert.equal(page.copied.at(-1), url + '#step=2');
        await find('link/' + encodeURIComponent(conv) + '/' + encodeURIComponent(run)).fire('click');
        assert.equal(page.copied.at(-1), url);
        assert.ok(id(key + '2').classList.contains('step-target'));
        scope.location.hash = '#step=999';
        await scope.window.fire('hashchange');
        assert.match(doc.querySelector('.timeline-notice').textContent, /#999/);
        assert.ok(dashboardPage(single.body, { url }).id(key + '2').classList.contains('step-target'));
        assert.deepEqual(page.requests, []);
      });
    } finally {
      await dash.close();
    }
    check('close 之后端口释放', () => !dash.server.listening);
  }
} catch (e) {
  failed += 1;
  console.log(`  ✗ 未捕获异常: ${e.stack ?? e.message}`);
} finally {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
}

console.log(`\n===== live 查看端：通过 ${passed}，失败 ${failed} =====`);
process.exit(failed ? 1 : 0);
