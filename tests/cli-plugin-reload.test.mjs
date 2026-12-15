import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runPluginCommand } from "../dist/cliPlugin.js";

function fixture(t) {
  const base = fileURLToPath(new URL("../.tmp/", import.meta.url));
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "reload-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "code.js");
  const body = "// Figma Relay build #22" + String.fromCharCode(10) + "// demo";
  fs.writeFileSync(file, body);
  fs.writeFileSync(path.join(root, ".build_version"), "22");
  fs.utimesSync(file, 123, 123);
  const mtime = () => fs.statSync(file).mtimeMs;
  const original = mtime();
  const session = (fileKey, sessionId) => ({ connected: true, authenticated: true, queueLength: 0, fileKey, sessionId });
  const a = session("A", "a0"), b = session("B", "b0");
  const state = { initial: [a, b], next: [session("B", "b1"), session("A", "a1")], busy: false, root, build: "22", queried: [] };
  const query = async (action, payload) => {
    if (action === "relay.control" && payload.controlAction === "relay.status") {
      return { gateway: { pluginRoot: state.root }, plugin: { sessions: mtime() === original ? state.initial : state.next } };
    }
    if (action === "relay.control" && payload.controlAction === "relay.update.activity") return { busy: state.busy };
    assert.equal(action, "figma.command");
    assert.equal(payload.jobType, "QUERY_PLUGIN_STATUS");
    state.queried.push(payload.target.sessionId);
    return { status: "completed", build: state.build, fileKey: payload.target.fileKey };
  };
  const run = (options = {}) => runPluginCommand({ command: "plugin-reload", root, timeout: 1, ...options }, query);
  return { file, body, state, run, touched: () => original !== mtime() };
}

test("development reload matches every file by key and verifies the build without modifying the bundle", async t => {
  const f = fixture(t);
  const result = await f.run({ all: true });
  assert.equal(f.touched(), true);
  assert.equal(fs.readFileSync(f.file, "utf8"), f.body);
  assert.equal(result.status, "reloaded");
  assert.deepEqual(result.sessions.map(s => [s.previousSessionId, s.sessionId]), [["b0", "b1"], ["a0", "a1"]]);
  assert.deepEqual(f.state.queried, ["b1", "a1"]);
});

test("ambiguous, offline, busy and mismatched roots do not signal a reload", async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ sessionId: "a0" }), { code: "TARGET_AMBIGUOUS" });
  await assert.rejects(f.run({ all: true, fileKey: "A" }), { code: "USAGE" });
  f.state.initial.pop();
  await assert.rejects(f.run({ fileKey: "B" }), { code: "TARGET_OFFLINE" });
  f.state.busy = true;
  await assert.rejects(f.run(), { code: "PLUGIN_BUSY" });
  f.state.busy = false;
  f.state.initial[0].queueLength = 1;
  await assert.rejects(f.run(), { code: "PLUGIN_BUSY" });
  f.state.root = path.join(f.state.root, "different");
  await assert.rejects(f.run(), { code: "PLUGIN_ROOT_MISMATCH" });
  assert.equal(f.touched(), false);
});

test("a partial reconnect, an old session, or a stale build cannot satisfy reload", async t => {
  for (const mode of ["partial", "same", "outdated"]) {
    const f = fixture(t);
    if (mode === "partial") f.state.next.pop();
    if (mode === "same") f.state.next = f.state.initial;
    if (mode === "outdated") f.state.build = "21";
    await assert.rejects(f.run({ all: true, timeout: 0.1 }), { code: "TIMEOUT" });
    assert.equal(f.touched(), true);
  }
});

test("check reports an old build, wait follows the file and neither touches code.js", async t => {
  const f = fixture(t);
  f.state.build = "21";
  const check = await f.run({ command: "plugin-check", all: true });
  assert.equal(check.status, "outdated");
  assert.equal(check.sessions[0].matches, false);
  f.state.initial = [];
  const waiting = f.run({ command: "plugin-wait", fileKey: "A", timeout: 2 });
  f.state.build = "22";
  f.state.initial = f.state.next;
  const ready = await waiting;
  assert.equal(ready.status, "ready");
  assert.equal(ready.sessions[0].sessionId, "a1");
  assert.equal(f.touched(), false);
});
