#!/usr/bin/env node
// BFF 浏览器验收：登录、概览、运行触发、报告筛选/下载；输出截图与断言。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const consoleUrl = process.env.CONSOLE_URL ?? "https://127.0.0.1:46443";
const port = process.env.CDP_PORT ?? "9223";
const tokenFile = process.env.TOKEN_FILE;
const outDir = process.env.OUT_DIR ?? "docs/evidence/ui";

if (!tokenFile) {
  console.error(JSON.stringify({ ok: false, error: "缺少 TOKEN_FILE" }));
  process.exit(2);
}
const token = JSON.parse(readFileSync(tokenFile, "utf8"))[0].token;
mkdirSync(outDir, { recursive: true });

const targetResponse = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(`${consoleUrl}/`)}`, {
  method: "PUT",
});
if (!targetResponse.ok) {
  console.error(JSON.stringify({ ok: false, error: `无法创建页面: ${targetResponse.status}` }));
  process.exit(2);
}
const target = await targetResponse.json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let nextId = 0;
const pending = new Map();
const exceptions = [];
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.exceptionThrown") {
    exceptions.push(message.params.exceptionDetails?.text ?? "exception");
  }
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  }
};

function send(method, params = {}) {
  const id = ++nextId;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "evaluate failed");
  return result.result.value;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function shot(name) {
  const data = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, name);
  writeFileSync(file, Buffer.from(data.data, "base64"));
  return file;
}

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await wait(1200);
  const login = await evaluate(`(async () => {
    const response = await fetch('/api/v1/session', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: ${JSON.stringify(token)} }),
    });
    const body = await response.json();
    if (response.ok) sessionStorage.setItem('bff-csrf', body.csrf);
    return { status: response.status, csrf: Boolean(body.csrf), role: body.role };
  })()`);
  await send("Page.reload", { ignoreCache: true });
  await wait(2000);
  const dom = await evaluate(`({
    title: document.title,
    appVisible: !document.getElementById('app').hidden,
    overview: document.getElementById('overview').textContent.trim(),
    runs: document.querySelectorAll('#runs tbody tr').length,
    reports: document.querySelectorAll('#reports tbody tr').length,
    hasDownload: [...document.querySelectorAll('#reports a')].some((a) => a.textContent.includes('下载')),
  })`);
  const screenshotDashboard = await shot("bff-dashboard.png");

  const runHost = process.env.RUN_HOST;
  if (runHost) {
    await evaluate(`(() => { const el = document.getElementById('run-host'); el.value = ${JSON.stringify(runHost)}; el.dispatchEvent(new Event('change')); })()`);
  }
  const beforeFirst = await evaluate(`document.querySelector('#runs tbody tr')?.textContent ?? ''`);
  await evaluate(`document.getElementById('run-baseline').click()`);
  let afterFirst = beforeFirst;
  for (let i = 0; i < 15; i += 1) {
    await wait(1000);
    afterFirst = await evaluate(`document.querySelector('#runs tbody tr')?.textContent ?? ''`);
    if (afterFirst !== beforeFirst) break;
  }
  const after = await evaluate(`document.querySelectorAll('#runs tbody tr').length`);
  const screenshotAfterRun = await shot("bff-run-triggered.png");

  await evaluate(`(() => { const el = document.getElementById('report-q'); el.value = 'host-baseline'; })()`);
  await evaluate(`document.getElementById('refresh-reports').click()`);
  await wait(800);
  const filtered = await evaluate(`({
    rows: document.querySelectorAll('#reports tbody tr').length,
    names: [...document.querySelectorAll('#reports tbody tr')].slice(0, 3).map((tr) => tr.cells[0].textContent),
    downloadHref: document.querySelector('#reports tbody a')?.getAttribute('href') ?? null,
  })`);
  let downloadStatus = null;
  if (filtered.downloadHref) {
    downloadStatus = await evaluate(`fetch(${JSON.stringify(filtered.downloadHref)}).then((r) => r.status)`);
  }
  await evaluate(`document.querySelector('#reports tbody button').click()`);
  await wait(500);
  const reportShown = await evaluate(`!document.getElementById('report-view').hidden && document.getElementById('report-view').textContent.length > 100`);
  const screenshotReport = await shot("bff-report-view.png");

  const result = {
    ok: login.status === 201 && dom.appVisible && dom.overview.length > 0 && afterFirst !== beforeFirst && filtered.rows > 0 && reportShown && downloadStatus === 200 && exceptions.length === 0,
    login,
    dom,
    runTriggered: afterFirst !== beforeFirst,
    filtered,
    downloadStatus,
    reportShown,
    screenshots: { dashboard: screenshotDashboard, run: screenshotAfterRun, report: screenshotReport },
    exceptions,
  };
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
} finally {
  socket.close();
}
