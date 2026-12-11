#!/usr/bin/env node
// 浏览器冒烟（可选）：通过 Edge/Chrome 的 CDP 在真实浏览器里验证登录、cookie 会话与 CSRF。
// 需要外部先启动带 --remote-debugging-port 的浏览器；本脚本只做同源 fetch 与 DOM 检查。
import { readFileSync } from "node:fs";

const consoleUrl = process.env.CONSOLE_URL ?? "http://127.0.0.1:8787";
const port = process.env.CDP_PORT ?? "9222";
const tokenFile = process.env.TOKEN_FILE;

if (!tokenFile) {
  console.error(JSON.stringify({ ok: false, error: "缺少 TOKEN_FILE" }));
  process.exit(2);
}
const token = JSON.parse(readFileSync(tokenFile, "utf8"))[0].token;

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
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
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

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await new Promise((resolve) => setTimeout(resolve, 500));

  const dom = await evaluate(`(() => ({
    title: document.title,
    tabs: [...document.querySelectorAll("[data-tab]")].map((item) => item.dataset.tab),
    hasLogin: Boolean(document.querySelector("#login-form")),
    hasTokenField: Boolean(document.querySelector("#token")),
  }))()`);

  const login = await evaluate(`(async () => {
    const response = await fetch('/api/v1/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: ${JSON.stringify(token)} }),
    });
    const body = await response.json();
    window.__csrf = body.csrf;
    return { status: response.status, csrf: typeof body.csrf === 'string' && body.csrf.length > 0 };
  })()`);

  const read = await evaluate(`fetch('/api/v1/devices').then((r) => r.status)`);
  const writeWithoutCsrf = await evaluate(`fetch('/api/v1/devices/request', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostId: 'browser-smoke', platform: 'ubuntu', agentVersion: '0.4.0' }),
  }).then((r) => r.status)`);
  const writeWithCsrf = await evaluate(`fetch('/api/v1/devices/request', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': window.__csrf },
    body: JSON.stringify({ hostId: 'browser-smoke', platform: 'ubuntu', agentVersion: '0.4.0' }),
  }).then((r) => r.status)`);

  const result = { ok: true, dom, login, read, writeWithoutCsrf, writeWithCsrf };
  const checks = {
    tabs: dom.tabs.includes("devices") && dom.tabs.includes("audit") && dom.tabs.includes("alerts"),
    login: dom.hasLogin && dom.hasTokenField,
    session: login.status === 201 && login.csrf === true,
    read: read === 200,
    csrfBlocked: writeWithoutCsrf === 403,
    csrfAccepted: [201, 409].includes(writeWithCsrf),
  };
  result.checks = checks;
  result.ok = Object.values(checks).every(Boolean);
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
} finally {
  socket.close();
  await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
}
