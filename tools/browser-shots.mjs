#!/usr/bin/env node
// 控制台各页截图（CDP）：登录后逐个页签截图，输出到 --out 目录。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const consoleUrl = process.env.CONSOLE_URL ?? "http://127.0.0.1:8787";
const port = process.env.CDP_PORT ?? "9222";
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

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await new Promise((resolve) => setTimeout(resolve, 400));

  const login = await evaluate(`(async () => {
    const response = await fetch('/api/v1/session', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: ${JSON.stringify(token)} }),
    });
    const body = await response.json();
    if (response.ok) sessionStorage.setItem('control-plane-csrf', body.csrf);
    return response.status;
  })()`);
  await send("Page.reload", { ignoreCache: true });
  await wait(1200);

  const shots = [];
  for (const tab of ["devices", "tasks", "alerts", "audit"]) {
    await evaluate(`(() => {
      const button = document.querySelector('[data-tab="${tab}"]');
      if (button) button.click();
      return true;
    })()`);
    await wait(700);
    const screenshot = await send("Page.captureScreenshot", { format: "png" });
    const file = path.join(outDir, `${tab}.png`);
    writeFileSync(file, Buffer.from(screenshot.data, "base64"));
    shots.push({ tab, file });
  }

  // 任务报告详情
  await evaluate(`(() => {
    document.querySelector('[data-tab="tasks"]').click();
    const buttons = [...document.querySelectorAll('#task-rows button')].filter((b) => b.textContent.includes('查看报告'));
    if (buttons.length) buttons[0].click();
    return true;
  })()`);
  await wait(900);
  let shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(path.join(outDir, "tasks-detail.png"), Buffer.from(shot.data, "base64"));
  shots.push({ tab: "tasks-detail", file: path.join(outDir, "tasks-detail.png") });

  // 告警明细
  await evaluate(`(() => {
    document.querySelector('[data-tab="alerts"]').click();
    const buttons = [...document.querySelectorAll('#alert-rows button')];
    if (buttons.length) buttons[0].click();
    return true;
  })()`);
  await wait(900);
  shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(path.join(outDir, "alerts-detail.png"), Buffer.from(shot.data, "base64"));
  shots.push({ tab: "alerts-detail", file: path.join(outDir, "alerts-detail.png") });

  const state = await evaluate(`({
    title: document.title,
    tabs: [...document.querySelectorAll('[data-tab]')].map((item) => item.dataset.tab),
    deviceRows: document.querySelectorAll('#device-rows tr').length,
    taskRows: document.querySelectorAll('#task-rows tr').length,
    alertRows: document.querySelectorAll('#alert-rows tr').length,
    auditRows: document.querySelectorAll('#audit-rows tr').length,
    errorVisible: !document.querySelector('#error').hidden,
    errorText: document.querySelector('#error').textContent,
  })`);

  const result = { ok: login === 201 && exceptions.length === 0, login, shots, state, exceptions };
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
} finally {
  socket.close();
  await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
}
