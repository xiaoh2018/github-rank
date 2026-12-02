import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const PORT = 10180 + Math.floor(Math.random() * 50);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-article-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', 'about:blank'
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;
let seq = 0;
const pending = new Map();
const events = [];

async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((item) => item.type === 'page');
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.onopen = resolve;
          ws.onerror = reject;
        });
        ws.onmessage = (event) => {
          const message = JSON.parse(event.data);
          if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message);
            pending.delete(message.id);
          } else if (
            message.method === 'Runtime.exceptionThrown' ||
            message.method === 'Runtime.consoleAPICalled' ||
            message.method === 'Log.entryAdded'
          ) {
            events.push(message);
          }
        };
        return;
      }
    } catch (error) {}
    await sleep(200);
  }
  throw new Error('CDP 连不上');
}

function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, (message) => {
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result.exceptionDetails) {
    throw new Error(
      (result.exceptionDetails.exception && result.exceptionDetails.exception.description) ||
      result.exceptionDetails.text
    );
  }
  return result.result && result.result.value;
}

(async () => {
  await connect();
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 950, deviceScaleFactor: 1, mobile: false
  });
  await send('Page.navigate', {
    url: BASE + '/?page=articles&post=tech%2F1&probe=' + Date.now()
  });
  await sleep(5000);
  const state = await evaluate(`(function(){
    return {
      url: location.href,
      page: document.body.getAttribute('data-page'),
      dialog: !!document.getElementById('artDlg'),
      dialogOpen: document.getElementById('artDlg') && document.getElementById('artDlg').open,
      articleCount: window.__artv ? window.__artv.list.length : -1,
      articles: (window.__artv && window.__artv.list || []).map(function(x){return x.slug;}),
      hooks: typeof window.__ghrankOpenArticleForTest
    };
  })()`);
  console.log(JSON.stringify(state, null, 2));
  for (const item of events) {
    if (item.method === 'Runtime.exceptionThrown') {
      console.log('EXCEPTION ' + JSON.stringify(item.params.exceptionDetails));
    } else if (item.method === 'Runtime.consoleAPICalled') {
      console.log('CONSOLE ' + item.params.type + ' ' +
        item.params.args.map((arg) => arg.value || arg.description || '').join(' '));
    } else if (item.method === 'Log.entryAdded') {
      console.log('LOG ' + item.params.entry.level + ' ' + item.params.entry.text);
    }
  }
  try { ws.close(); } catch (error) {}
  chrome.kill();
})().catch((error) => {
  console.error('ERROR ' + error.message);
  try { chrome.kill(); } catch (killError) {}
  process.exit(1);
});
