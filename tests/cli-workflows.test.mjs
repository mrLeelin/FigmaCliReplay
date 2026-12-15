import "./fixtures/isolated-data-root.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { workflowCommands } from "../dist/cliWorkflowCatalog.js";
import { describeEntry } from "../dist/cliDiscovery.js";
import { runWorkflow, readScan, submitLocalPsd } from "../dist/cliWorkflows.js";
import { auditLayers, diffNodes } from "../dist/cliEvidence.js";
import { cliEditEffects, cliScanNodes } from "../code/12_cli_workflows.mjs";

function folder(t) {
  const dir = fileURLToPath(new URL("../.tmp/", import.meta.url));
  fs.mkdirSync(dir, { recursive: true });
  const temp = fs.mkdtempSync(path.join(dir, "test-workflows-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  return temp;
}

const live = { sessionId: "test-session", fileKey: "design", connected: true, authenticated: true };
function invoke(command, flags, respond, payload) {
  return runWorkflow(workflowCommands.find(c => c.name === command), flags, payload, undefined,
    (nodeId, fileKey) => ({ nodeId, fileKey }), async (action, request, id) => {
      if (action === "relay.sessions") return { sessions: [live] };
      if (action === "figma.command") assert.deepEqual(request.target, { sessionId: live.sessionId, fileKey: live.fileKey });
      return respond(request, id);
    });
}

test("all 19 commands expose their flags, defaults and examples", () => {
  assert.equal(workflowCommands.length, 19);
  for (const entry of workflowCommands) {
    const { optionsSchema, examples } = describeEntry(entry.name);
    assert.equal(optionsSchema.properties.timeout.default, 120);
    assert.ok(examples[0].includes(entry.name));
    for (const flag of entry.options) assert.ok(optionsSchema.properties[flag]?.type, entry.name + " --" + flag);
  }
});

test("tree filters preserve depth, sibling index, page boundaries and case-insensitive text", async () => {
  const nodes = Array.from({ length: 507 }, (_, index) => ({ type: "TEXT", id: String(index), name: "Label", characters: "AuTo" }));
  const page = { type: "PAGE", children: [{ type: "FRAME", children: nodes }] };
  const scan = async (_, job) => ({ rootNodeId: "page", ...cliScanNodes(page, job, node => ({ id: node.id })) });
  const full = await readScan(scan, { text: "auto", name: "labe", nodeType: "TEXT" }, 1000);
  assert.equal(full.count, 507);
  assert.deepEqual(full.nodes[505], { id: "505", index: 505, level: 2 });
  const part = await readScan(scan, { text: "auto" }, 2, 100);
  assert.equal(part.nextOffset, 102);
  assert.equal((await readScan(scan, { depth: 1, nodeType: "TEXT" }, 20)).count, 0);
  await assert.rejects(readScan(async () => ({ nodes: [], nextOffset: 0 }), {}, 10), /pagination/);
});

test("effect edit only modifies the requested entry, supports preview and restores rejected readback", () => {
  const original = { type: "BACKGROUND_BLUR", radius: 5, visible: true };
  const node = { type: "TEXT", effects: [original] };
  const add = { action: "add", index: 0, effect: { type: "INNER_SHADOW", radius: 3, color: "#FF0000", opacity: 0.49 } };
  const describe = item => item;
  assert.equal(cliEditEffects(node, add, describe).dryRun, true);
  assert.equal(node.effects.length, 1);
  cliEditEffects(node, { ...add, apply: true }, describe);
  assert.equal(node.effects[0].color.a, 0.49);
  assert.equal(node.effects[1], original);
  assert.throws(() => cliEditEffects(node, { action: "update", index: 0, effect: { spread: 1 }, apply: true }, describe), /spread/);
  cliEditEffects(node, { action: "update", index: 0, effect: { radius: 6 }, apply: true }, describe);
  assert.equal(node.effects[0].radius, 6);
  cliEditEffects(node, { action: "remove", index: 0, apply: true }, describe);
  assert.deepEqual(node.effects, [original]);
  let storage = [original];
  Object.defineProperty(node, "effects", { get: () => storage, set: value => { storage = value.slice(-1); } });
  assert.throws(() => cliEditEffects(node, { ...add, apply: true }, describe), /readback/);
  assert.deepEqual(storage, [original]);
});

test("diff compares hierarchy by sibling path and retains individual style changes", () => {
  const a = [{ level: 0, id: "old", type: "FRAME" }, { level: 1, index: 0, id: "a", name: "A" }];
  const b = [{ level: 0, id: "new", type: "FRAME" }, { level: 1, index: 0, id: "b", name: "B" }, { level: 1, index: 1 }];
  assert.deepEqual(diffNodes(a, b).map(d => [d.path, d.field || d.kind]), [["root/0", "name"], ["root/1", "added"]]);
});

test("audit reports one lost shadow then detects missing, duplicate, stroke, font and geometry errors", () => {
  const layer = { mode: "text", layerId: 2, chars: "AUTO", x: 10, y: 20, w: 100, h: 30 };
  const actual = { psdLayerId: "2", type: "TEXT", text: { characters: "AUTO" },
    ink: { x: 10, y: 20, width: 100, height: 30 }, matches: { font: true, stroke: true, innerShadow: false, dropShadow: true } };
  const issues = (nodes) => auditLayers([layer], nodes).issues.map(issue => issue.field);
  assert.deepEqual(issues([actual]), ["innerShadow"]);
  actual.matches.innerShadow = true;
  assert.deepEqual(issues([actual]), []);
  assert.deepEqual(issues([]), ["missingLayer"]);
  assert.deepEqual(issues([actual, actual]), ["duplicateLayer"]);
  actual.matches.stroke = actual.matches.font = false;
  actual.ink.x += 10;
  assert.deepEqual(issues([actual]), ["font", "stroke", "center.x"]);
});

test("PSD chunked upload pins one task and never replays a start on uncertain submission", async t => {
  const file = path.join(folder(t), "file.psd");
  const data = Buffer.alloc(4194321);
  data.write("8BPS");
  fs.writeFileSync(file, data);
  const calls = [];
  await assert.rejects(submitLocalPsd(file, "upload01", true, { targetNodeId: "1:2" }, async (action, body) => {
    calls.push(action);
    assert.equal(body.clientRequestId, "upload01");
    if (action === "psd.import.start") {
      assert.equal(body.uploadId, "upload01");
      assert.equal(body.mode, "incremental-preview");
      assert.ok(!body.fileBase64);
      throw new Error("timeout");
    }
    assert.equal(Buffer.from(body.chunkBase64, "base64").length, body.chunkIndex ? 17 : 4194304);
    return { upload: { uploadId: "upload01" } };
  }, false), /psd-status --task-id upload01/);
  assert.deepEqual(calls, ["psd.import.upload-chunk", "psd.import.upload-chunk", "psd.import.start"]);
});

test("batch preserves the session, requires explicit apply and rejects contradictory flags", async () => {
  const data = { dryRun: false, edits: [{ op: "rename", nodeId: "1:2", name: "test" }] };
  for (const apply of [false, true]) {
    const result = await invoke("figma-batch", { apply, "request-id": "batch0" }, (req, id) => {
      assert.equal(id, "batch0");
      assert.equal(req.jobType, "FIGMA_APPLY_EDITS");
      return req.job;
    }, data);
    assert.equal(result.dryRun, !apply);
  }
  await assert.rejects(invoke("figma-batch", { apply: true, "dry-run": true }, assert.fail, data), /Choose/);
  await assert.rejects(invoke("figma-effects", { node: "1:2" }, assert.fail, { action: "remove", apply: true }), /only/);
});

test("Unity style export defaults to local JSON and passes the explicit project, stable ID and color options", async t => {
  const out = folder(t), sent = [];
  const send = req => {
    if (req.jobType === "FIGMA_EXPORT_UNITY_TEXT") return { style: { nodeId: "2:3" }, syncColor: false };
    sent.push(req);
    return { result: { ok: true } };
  };
  const options = { out, node: "2:3", "request-id": "sync-1" };
  const result = await invoke("figma-export-unity-text", options, send);
  assert.ok(fs.existsSync(result.reportPath));
  assert.equal(sent.length, 0);
  await assert.rejects(invoke("figma-export-unity-text", { ...options, apply: true }, send), /project-id/);
  await invoke("figma-export-unity-text", { ...options, "project-id": "unity1", apply: true }, send);
  assert.deepEqual(sent, [{ controlAction: "unity.command", controlPayload: { id: "unity1", requestId: "sync-1",
    action: "unity.sync-selected-text-style", body: { style: { nodeId: "2:3" }, syncColor: false, syncFontSize: true } } }]);
});

test("backup writes resolve explicitly named nodes and cannot act on selection or an unrelated ID", async () => {
  const code = fs.readFileSync(new URL("../code/12_cli_workflows.mjs", import.meta.url), "utf8").replace(/^export /gm, "");
  const page = { id: "page", selection: [{ id: "unrelated" }] };
  const calls = [];
  const ctx = vm.createContext({
    figma: { currentPage: page, getNodeByIdAsync: async id => ({ id, type: "FRAME" }) },
    listCleanupRecoveryBackups: () => [{ nodeId: "backup" }], findContainingPage: () => page,
    cleanupIsRecoveryNode: () => false,
    restoreCleanupRecoveryBackup: (b, t) => { calls.push([b.id, t.id]); return { restoredNodeId: "new" }; },
    deleteCleanupRecoveryBackup: b => { calls.push([b.id]); return { deletedNodeId: b.id }; },
  });
  vm.runInContext(code, ctx);
  const send = job => ctx.cliWorkflowResult({ type: "FIGMA_BACKUPS", job });
  const restore = { action: "restore", backupId: "backup", nodeId: "old" };
  assert.equal((await send(restore)).dryRun, true);
  await assert.rejects(send({ action: "delete", backupId: "other", apply: true }), /current-page/);
  assert.equal(calls.length, 0);
  assert.equal((await send({ ...restore, apply: true })).restoredNodeId, "new");
  await send({ action: "delete", backupId: "backup", apply: true });
  assert.deepEqual(calls, [["backup", "old"], ["backup"]]);
});

test("watch exports only when the observed content changes", async t => {
  const out = folder(t);
  let samples = 0;
  const result = await invoke("figma-watch", { node: "1:2", count: "2", interval: "0.5", "on-change": "export", out }, req => {
    if (req.jobType === "FIGMA_NODE_SCAN") return { rootNodeId: "1:2", nodes: [{ level: 0, name: String(samples++) }], nextOffset: null };
    assert.equal(req.jobType, "FIGMA_EXPORT_ASSET");
    return { nodeId: "1:2", format: "PNG", data: "YWJj", byteLength: 3 };
  });
  assert.equal(result.changes, 1);
  assert.equal(fs.readFileSync(result.events[0].result[0].path, "utf8"), "abc");
});

test("bounded workflow inputs are checked before dispatch", async () => {
  for (const [name, options] of [
    ["figma-watch", { node: "1:2", interval: "0" }], ["figma-export", { nodes: "1:2,1:2" }],
    ["figma-backups", { action: "restore", "backup-id": "1:2" }], ["figma-export", { node: "1:2", format: "BMP" }],
    ["psd-preview", { psd: "test.psd" }], ["psd-verify", { node: "1:2" }], ["figma-tree", { limit: "0" }],
  ]) await assert.rejects(invoke(name, options, assert.fail), { code: "USAGE" });
});
