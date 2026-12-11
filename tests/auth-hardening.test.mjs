import assert from "node:assert/strict";
import test from "node:test";

import { AuthError, TokenDirectory } from "../server/auth.mjs";

const TOKEN = "operator-token-0001";

test("令牌目录拒绝重复令牌", () => {
  assert.throws(
    () => new TokenDirectory([{ token: TOKEN, role: "operator" }, { token: TOKEN, role: "viewer" }]),
    (error) => error instanceof AuthError && error.kind === "configuration" && /重复/.test(error.message)
  );
});

test("令牌目录拒绝非法 hosts 与空列表", () => {
  for (const hosts of ["lab-a", [""], [1]]) {
    assert.throws(
      () => new TokenDirectory([{ token: TOKEN, role: "operator", hosts }]),
      (error) => error.kind === "configuration" && /hosts/.test(error.message),
      JSON.stringify(hosts)
    );
  }
  assert.throws(() => new TokenDirectory([]), (error) => /至少需要一条令牌/.test(error.message));
});

test("hosts 限制只允许覆盖的主机", () => {
  const directory = new TokenDirectory([{ token: TOKEN, role: "operator", hosts: ["lab-a"] }]);
  const identity = directory.identify(TOKEN);
  directory.authorize(identity, "task:create", ["lab-a"]);
  assert.throws(() => directory.authorize(identity, "task:create", ["lab-a", "lab-b"]), (error) => error.kind === "forbidden");
});

test("无 hosts 表示全部主机，viewer 无写权限", () => {
  const directory = new TokenDirectory([{ token: TOKEN, role: "viewer" }]);
  const identity = directory.identify(TOKEN);
  directory.authorize(identity, "task:read", ["any-host"]);
  assert.throws(() => directory.authorize(identity, "task:create", ["any-host"]), (error) => error.kind === "forbidden");
});
