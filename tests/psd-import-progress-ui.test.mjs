import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { MAX_PSD_UPLOAD_BYTES } from "../dist/psdUploadLimits.js";

const ui = fs.readFileSync(new URL("../ui.html", import.meta.url), "utf8");
function functionSource(name) {
  const start = ui.search(new RegExp(`    (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `missing function ${name}`);
  const end = ui.indexOf("\n    }", start) + "\n    }".length;
  return ui.slice(start, end);
}

function harness(overrides = {}) {
  const element = () => {
    const classes = new Set();
    return {
      hidden: true, textContent: "", style: {}, attributes: {}, inert: false, isConnected: true,
      focus() { this.focused = true; },
      setAttribute(key, value) { this.attributes[key] = value; },
      classList: {
        toggle(name, active) { if (active) classes.add(name); else classes.delete(name); },
        add(name) { classes.add(name); }, remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
    };
  };
  const background = [element(), element()];
  background[1].inert = true;
  const priorFocus = element();
  const sandbox = vm.createContext({
    psdImportProgressOverlay: element(), psdImportProgressTitle: element(), psdImportProgressFile: element(),
    psdImportProgressStage: element(), psdImportProgressPercent: element(),
    psdImportProgressTrack: element(), psdImportProgressBar: element(),
    pluginMiniBar: element(), miniPsdProgress: element(), miniPsdProgressStage: element(),
    miniPsdProgressPercent: element(), miniPsdProgressTrack: element(), miniPsdProgressBar: element(),
    psdImportProgressBackground: [], psdImportProgressPreviousFocus: null,
    psdImportBusy: false, psdImportQueueActive: false, psdImportCurrentContext: null,
    prefabImportBusy: false,
    aiPromptPsdDragDepth: 0, aiPromptTemplateSelect: {},
    ...Object.fromEntries(["PSD_IMPORT_MAX_FILE_BYTES", "PSD_IMPORT_INLINE_MAX_FILE_BYTES", "PSD_IMPORT_CHUNK_BYTES"].map(name => [
      name, vm.runInNewContext(ui.match(new RegExp(`const ${name} = ([^;]+);`))[1]),
    ])),
    psdImportTaskId: "", psdImportLastRenderedLog: "",
    psdImportCompletionResolve: null, psdImportCompletionReject: null,
    aiPromptPsdDropZone: element(), psdWindowDropOverlay: element(),
    document: { activeElement: priorFocus, querySelectorAll: () => background, body: element() },
    PSD_PREVIEW_TERMINAL_STATUSES: new Set(["preview-ready", "preview-blocked", "preview-no-changes", "preview-baseline-required"]),
    setAiPromptStatus(text) { sandbox.status = text; }, appendLog() {},
    formatPsdImportContext: (context) => context.fileName,
    querySelectionForPsdImport: async () => ({ fileKey: "file" }),
    resolvePsdDropMode: () => ({ mode: "initial" }),
    buildPsdImportTarget: () => ({ fileKey: "file" }),
    clearPsdImportPollTimer() {}, finishPsdImportTaskPromise() {},
    ...overrides,
  });
  vm.runInContext([
    "updatePsdImportProgress", "showImportProgress", "hideImportProgress", "setImportProgressMessage",
    "setAiPromptPsdDropDragging", "startPsdImportQueue", "renderPsdImportTaskStatus",
    "getPsdImportWarnings", "formatPsdImportWarnings",
    "isAiPromptPsdDropAvailable", "isFileDragEvent", "handleAiPromptPsdWindowDragEnter",
    "handleAiPromptPsdWindowDragOver", "handleAiPromptPsdWindowDragLeave",
    "handleAiPromptPsdWindowDrop", "resetAiPromptPsdDropDragging", "getDraggedFiles",
  ].map(functionSource).join("\n"), sandbox);
  return { sandbox, background, priorFocus };
}

function prefabDropHarness(overrides = {}) {
  const { sandbox: s } = harness({
    selectedUnityProject: { id: "project", path: "C:/UnityProject" },
    unityConnected: false, prefabImportTaskId: "", prefabImportSubscriptionId: "",
    prefabImportComponentModeSelect: null, prefabImportNestedComponentModeSelect: null,
    normalizeUnityPrefabPaths: paths => paths,
    setUnityPrefabPath() {}, refreshPrefabImportControls() {},
    getPrefabImportFigmaKey: () => "file", buildPrefabImportFigmaUrl: () => "https://www.figma.com/design/file",
    setPrefabImportStatus(message) { s.prefabStatus = message; },
    ...overrides,
  });
  vm.runInContext([
    "handleDroppedFiles", "handlePrefabDroppedFiles", "readDroppedPrefabFiles", "readDroppedTextFile",
    "resolveDroppedPrefabPaths", "startPrefabImportToFigma", "subscribePrefabImportTask",
    "handlePrefabImportEvent", "renderPrefabImportTaskStatus", "finishPrefabImport",
  ].map(functionSource).join("\n"), s);
  return s;
}

function dropPrefab(s, text) {
  s.handleAiPromptPsdWindowDrop({
    preventDefault() {},
    dataTransfer: { types: ["Files"], files: [{ name: "Panel.prefab", text }] },
  });
}

test("dropping a Prefab shows progress during file reading and follows the Relay task in both window sizes", async () => {
  const actions = [];
  const s = prefabDropHarness({
    relaySocketRegistered: true,
    sendRelaySocketRequest: async (action) => {
      actions.push(action);
      if (action === "prefab.resolve-dropped") return { prefabPaths: ["Assets/Panel.prefab"] };
      if (action === "prefab.import.start") return { taskId: "task" };
      return { ok: true };
    },
  });
  s.document.body.classList.add("is-minimized");
  let finishReading;
  dropPrefab(s, () => new Promise(resolve => { finishReading = resolve; }));
  assert.equal(s.psdImportProgressOverlay.hidden, false, "progress must open before the file has been read");
  assert.equal(s.psdImportProgressOverlay.focused, undefined, "the hidden overlay must not take focus");
  assert.equal(s.miniPsdProgress.hidden, false);
  assert.match(s.psdImportProgressTitle.textContent, /Prefab/);
  assert.match(s.miniPsdProgress.title, /Panel\.prefab/);
  assert.match(s.miniPsdProgressStage.textContent, /读取/);
  dropPrefab(s, () => assert.fail("a second drop must not start a competing import"));
  finishReading("%YAML 1.1");
  await new Promise(setImmediate);
  assert.deepEqual(actions, ["prefab.resolve-dropped", "prefab.import.start", "prefab.import.subscribe"]);

  const event = { taskId: "task", subscriptionId: s.prefabImportSubscriptionId };
  s.handlePrefabImportEvent({
    ...event, result: { status: "running", stage: "write:Panel", percent: 60, currentIndex: 1, total: 1 },
  });
  assert.match(s.psdImportProgressStage.textContent, /写入 Figma/);
  assert.equal(s.miniPsdProgressStage.textContent, s.psdImportProgressStage.textContent);
  assert.equal(s.miniPsdProgressPercent.textContent, s.psdImportProgressPercent.textContent);
  assert.equal(s.miniPsdProgressPercent.textContent, "60%");

  s.handlePrefabImportEvent({ ...event, result: { status: "completed", stage: "completed", percent: 100 } });
  assert.equal(s.psdImportProgressOverlay.hidden, true);
  assert.equal(s.miniPsdProgress.hidden, true);
  assert.equal(s.prefabImportBusy, false);
  assert.equal(actions.at(-1), "prefab.import.unsubscribe");
});

test("a Prefab import that was never submitted releases the progress UI", async () => {
  const error = Object.assign(new Error("offline"), { relayTransportFailure: true, relayRequestSent: false });
  const s = prefabDropHarness({
    relaySocketRegistered: false,
    sendRelaySocketRequest: async (action) => {
      if (action === "prefab.resolve-dropped") return { prefabPaths: ["Assets/Panel.prefab"] };
      assert.equal(action, "prefab.import.start");
      throw error;
    },
  });
  dropPrefab(s, async () => "%YAML 1.1");
  assert.equal(s.psdImportProgressOverlay.hidden, false);
  await new Promise(setImmediate);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
  assert.equal(s.miniPsdProgress.hidden, true);
  assert.equal(s.prefabImportBusy, false);
  assert.match(s.prefabStatus, /offline/);
});

test("a rejected Prefab status lookup closes the overlay while keeping the original task for reconciliation", async () => {
  const submissions = [];
  const s = prefabDropHarness({
    relaySocketRegistered: true,
    sendRelaySocketRequest: async (action, payload) => {
      if (action === "prefab.resolve-dropped") return { prefabPaths: ["Assets/Panel.prefab"] };
      if (action === "prefab.import.start") {
        submissions.push(payload.clientRequestId);
        throw Object.assign(new Error("submit response lost"), { relayTransportFailure: true });
      }
      assert.equal(action, "prefab.import.subscribe");
      assert.equal(payload.taskId, submissions[0]);
      throw Object.assign(new Error("Unknown or expired import task"), { relayTransportFailure: false });
    },
  });
  dropPrefab(s, async () => "%YAML 1.1");
  await new Promise(setImmediate);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
  assert.equal(s.miniPsdProgress.hidden, true);
  assert.equal(s.prefabImportBusy, true);
  assert.equal(s.prefabImportTaskId, submissions[0]);
  dropPrefab(s, () => assert.fail("an uncertain import must not be resubmitted"));
  assert.equal(submissions.length, 1);
});

test("minimized file hover highlights the bar without flickering across child elements", () => {
  const { sandbox: s } = harness();
  const event = { dataTransfer: { types: ["Files"] }, preventDefault() {} };
  s.handleAiPromptPsdWindowDragEnter(event);
  assert.equal(s.pluginMiniBar.classList.contains("is-file-dragging"), true);
  s.handleAiPromptPsdWindowDragEnter(event);
  s.handleAiPromptPsdWindowDragLeave(event);
  assert.equal(s.pluginMiniBar.classList.contains("is-file-dragging"), true);
  s.handleAiPromptPsdWindowDragLeave(event);
  assert.equal(s.pluginMiniBar.classList.contains("is-file-dragging"), false);
});

test("drop clears minimized hover before passing files to the import handler", () => {
  const { sandbox: s } = harness();
  const file = { name: "输入.psd" };
  const event = { dataTransfer: { types: ["Files"], files: [file] }, preventDefault() {} };
  s.handleAiPromptPsdWindowDragEnter(event);
  let received;
  s.handleDroppedFiles = (files) => {
    assert.equal(s.pluginMiniBar.classList.contains("is-file-dragging"), false);
    assert.equal(s.aiPromptPsdDragDepth, 0);
    received = files[0];
  };
  s.handleAiPromptPsdWindowDrop(event);
  assert.equal(received, file);
});

test("cancelled file drags clear feedback and busy imports retain their progress", () => {
  const { sandbox: s } = harness();
  const event = { dataTransfer: { types: ["Files"] }, preventDefault() {} };
  s.handleAiPromptPsdWindowDragEnter(event);
  s.resetAiPromptPsdDropDragging();
  assert.equal(s.pluginMiniBar.classList.contains("is-file-dragging"), false);
  assert.equal(s.aiPromptPsdDragDepth, 0);
  s.psdImportBusy = true;
  s.handleAiPromptPsdWindowDragOver(event);
  assert.equal(s.pluginMiniBar.classList.contains("is-file-dragging"), false);
  s.psdImportBusy = false;
  s.handleAiPromptPsdWindowDragEnter({ dataTransfer: { types: ["text/plain"] }, preventDefault() {} });
  assert.equal(s.pluginMiniBar.classList.contains("is-file-dragging"), false);
});

test("PSD progress covers the viewport above plugin resize controls and starts hidden", () => {
  assert.match(ui, /\.psd-import-progress-overlay\s*\{[^}]*position: fixed;[^}]*inset: 0;[^}]*z-index: 10060;/);
  assert.match(ui, /id="psdImportProgressOverlay"[^>]*aria-modal="true"[^>]*hidden/);
  assert.match(ui, /id="psdImportProgressTrack"[^>]*role="progressbar"/);
});

test("opening blocks background interaction; closing restores prior inert state and focus", () => {
  const { sandbox: s, background, priorFocus } = harness();
  s.updatePsdImportProgress(30, "解析图层", { index: 1, total: 1, fileName: "中文.psd" });
  assert.equal(s.psdImportProgressOverlay.hidden, false);
  assert.equal(s.psdImportProgressOverlay.focused, true);
  assert.ok(background.every((item) => item.inert));
  s.updatePsdImportProgress(55, "导入 Figma");
  s.hideImportProgress();
  assert.equal(s.psdImportProgressOverlay.hidden, true);
  assert.equal(background[0].inert, false);
  assert.equal(background[1].inert, true);
  assert.equal(priorFocus.focused, true);
});

test("batch percentage includes completed files and matches accessible progress", () => {
  const { sandbox: s } = harness();
  s.updatePsdImportProgress(50, "导入图层", { index: 2, total: 3, fileName: "第二个.psd" });
  assert.equal(s.psdImportProgressPercent.textContent, "50%");
  assert.equal(s.psdImportProgressBar.style.width, "50%");
  assert.equal(s.psdImportProgressTrack.attributes["aria-valuenow"], "50");
  assert.equal(s.psdImportProgressFile.textContent, "[2/3] 第二个.psd");
  s.updatePsdImportProgress(900, "完成", { index: 3, total: 3 });
  assert.equal(s.psdImportProgressPercent.textContent, "100%");
});

test("minimized import shows the same batch progress and keeps restore controls interactive", () => {
  const { sandbox: s } = harness();
  s.document.body.classList.contains = (name) => name === "is-minimized";
  s.document.querySelectorAll = (selector) => {
    assert.doesNotMatch(selector, /plugin-mini-bar/);
    return [];
  };
  s.updatePsdImportProgress(50, "正在导入图层…", { index: 2, total: 3, fileName: "任务.psd" });
  assert.equal(s.miniPsdProgress.hidden, false);
  assert.equal(s.miniPsdProgressPercent.textContent, "50%");
  assert.equal(s.miniPsdProgressBar.style.width, "50%");
  assert.equal(s.miniPsdProgressTrack.attributes["aria-valuenow"], "50");
  assert.match(s.miniPsdProgress.title, /\[2\/3\] 任务.psd/);
  assert.equal(s.psdImportProgressOverlay.focused, undefined);
  assert.equal(s.pluginMiniBar.inert, false);
  s.setImportProgressMessage("等待 Relay 重连…");
  assert.equal(s.miniPsdProgressStage.textContent, "等待 Relay 重连…");
  assert.equal(s.miniPsdProgressPercent.textContent, "50%");
  s.hideImportProgress();
  assert.equal(s.miniPsdProgress.hidden, true);
});

test("overlay opens before selection resolves and always closes on selection failure", async () => {
  let rejectSelection;
  const { sandbox: s } = harness({ querySelectionForPsdImport: () => new Promise((_resolve, reject) => { rejectSelection = reject; }) });
  const pending = s.startPsdImportQueue([{ name: "输入.psd" }]);
  assert.equal(s.psdImportProgressOverlay.hidden, false);
  assert.match(s.psdImportProgressStage.textContent, /Figma 目标/);
  rejectSelection(new Error("selection timeout"));
  await assert.rejects(pending, /selection timeout/);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
  assert.equal(s.psdImportQueueActive, false);
});

test("batch stays covered between files and closes after mixed success and failure", async () => {
  const { sandbox: s } = harness();
  let count = 0;
  s.startPsdImportFromDroppedFile = async (_file, context) => {
    assert.equal(s.psdImportProgressOverlay.hidden, false);
    s.updatePsdImportProgress(0, "读取", context);
    assert.equal(s.psdImportProgressPercent.textContent, count === 0 ? "0%" : "50%");
    if (++count === 1) throw new Error("bad PSD");
    return { status: "completed" };
  };
  await s.startPsdImportQueue([{ name: "bad.psd" }, { name: "good.psd" }]);
  assert.equal(count, 2);
  assert.match(s.status, /失败 1\/2/);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
});

test("batch completion keeps the successful file's font replacement warning visible", async () => {
  const { sandbox: s } = harness();
  const warning = "14:Combo: PSD 原字体 PoetsenOne-Regular 加载失败，已使用备选字体 Lilita One Regular。";
  s.startPsdImportFromDroppedFile = async file => {
    if (file.name === "bad.psd") throw new Error("bad PSD");
    return { status: "completed", summary: { warnings: [warning] } };
  };
  await s.startPsdImportQueue([{ name: "affected.psd" }, { name: "bad.psd" }]);
  assert.match(s.status, /失败 1\/2/);
  assert.ok(s.status.includes("affected.psd"));
  assert.ok(s.status.includes(warning));
});

test("standalone completion shows the affected text layer and its replacement font", () => {
  const { sandbox: s } = harness();
  const warning = "14:Combo: PSD 原字体 PoetsenOne-Regular 加载失败，已使用备选字体 Lilita One Regular。";
  s.renderPsdImportTaskStatus({ status: "completed", percent: 100, summary: { warnings: [warning] } });
  assert.ok(s.status.includes(warning));
});

test("server stages drive progress and preview releases overlay for confirmation", () => {
  const { sandbox: s } = harness();
  s.psdImportQueueActive = true;
  s.renderPsdImportTaskStatus({ status: "running", stage: "exporting_psd_layers", percent: 10 });
  assert.match(s.psdImportProgressStage.textContent, /解析 PSD/);
  assert.equal(s.psdImportProgressPercent.textContent, "15%");
  s.renderPsdImportTaskStatus({ status: "running", stage: "rendering_psd_tools", percent: 25 });
  assert.match(s.psdImportProgressStage.textContent, /psd-tools/);
  s.renderPsdImportTaskStatus({ status: "running", stage: "closing_psd_photoshop", percent: 98 });
  assert.match(s.psdImportProgressStage.textContent, /关闭本次导入启动的 Photoshop/);
  s.renderPsdImportTaskStatus({ status: "running", stage: "submitting_figma_import", percent: 55 });
  assert.match(s.psdImportProgressStage.textContent, /导入 Figma/);
  for (const status of s.PSD_PREVIEW_TERMINAL_STATUSES) {
    s.updatePsdImportProgress(80, "处理中");
    s.renderPsdImportTaskStatus({ status, percent: 100 });
    assert.equal(s.psdImportProgressOverlay.hidden, true, status);
  }
});

test("standalone completion, failure and cancellation all release the overlay", () => {
  const { sandbox: s } = harness();
  for (const status of ["completed", "error", "cancelled", "baseline-adopted"]) {
    s.renderPsdImportTaskStatus({ status, percent: 100 });
    assert.equal(s.psdImportProgressOverlay.hidden, true, status);
  }
});

test("disconnect message retains known progress while waiting for reconnection", () => {
  const { sandbox: s } = harness();
  s.updatePsdImportProgress(55, "导入图层");
  s.setImportProgressMessage("Relay 连接已断开，等待重连后继续查询进度…");
  assert.equal(s.psdImportProgressPercent.textContent, "55%");
  assert.equal(s.psdImportProgressOverlay.hidden, false);
  assert.match(s.psdImportProgressStage.textContent, /等待重连/);
});

test("file reading reports bytes and rejects aborts", async () => {
  let reader;
  const { sandbox: s } = harness({ FileReader: class { constructor() { reader = this; } readAsDataURL() {} } });
  vm.runInContext(functionSource("readFileAsBase64"), s);
  const progress = [];
  const pending = s.readFileAsBase64({}, (...values) => progress.push(values));
  reader.onprogress({ loaded: 40, total: 80, lengthComputable: true });
  reader.result = "data:application/octet-stream;base64,YWJj";
  reader.onload();
  assert.equal(await pending, "YWJj");
  assert.deepEqual(progress, [[40, 80]]);
  const aborted = s.readFileAsBase64({});
  reader.onabort();
  await assert.rejects(aborted, /已中止/);
});

test("failed file reads release standalone busy state and overlay", async () => {
  const { sandbox: s } = harness({ readFileAsBase64: async () => { throw new Error("read failed"); } });
  vm.runInContext(functionSource("startPsdImportFromDroppedFile"), s);
  await assert.rejects(s.startPsdImportFromDroppedFile({ name: "bad.psd" }), /read failed/);
  assert.equal(s.psdImportBusy, false);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
});

test("oversized PSD fails before selection, file reading or submission and releases the UI", async () => {
  const unexpected = () => { throw new Error("Oversized PSD must not be read or submitted"); };
  const { sandbox: s } = harness({ querySelectionForPsdImport: unexpected, readFileAsBase64: unexpected, sendRelaySocketRequest: unexpected });
  assert.equal(s.PSD_IMPORT_MAX_FILE_BYTES, MAX_PSD_UPLOAD_BYTES);
  vm.runInContext(functionSource("startPsdImportFromDroppedFile"), s);
  await assert.rejects(s.startPsdImportFromDroppedFile({ name: "large.psd", size: MAX_PSD_UPLOAD_BYTES + 1 }), /1 GiB/);
  assert.equal(s.psdImportBusy, false);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
});

test("an offline request that was never sent releases the queue and overlay", async () => {
  const offline = Object.assign(new Error("Relay WebSocket is not registered"), {
    relayTransportFailure: true, relayRequestSent: false,
  });
  const { sandbox: s } = harness({
    readFileAsBase64: async () => "YWJj",
    sendRelaySocketRequest: async () => { throw offline; },
    waitForPsdImportTaskCompletion() { throw new Error("An unsent task must not wait for completion"); },
    relaySocketRegistered: false,
  });
  vm.runInContext(functionSource("startPsdImportFromDroppedFile"), s);
  await s.startPsdImportQueue([{ name: "offline.psd" }]);
  assert.match(s.status, /失败 1\/1/);
  assert.equal(s.psdImportBusy, false);
  assert.equal(s.psdImportQueueActive, false);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
  assert.equal(s.psdImportProgressBackground.length, 0);
});

test("a 1 GiB PSD is staged without reading the entire file as one base64 string", async () => {
  let staged = false;
  let submitted;
  const { sandbox: s } = harness({
    PSD_IMPORT_INLINE_MAX_FILE_BYTES: 256 * 1024 * 1024,
    readFileAsBase64: async () => { throw new Error("Must not read the entire 1 GiB PSD"); },
    stagePsdImportFile: async file => { assert.equal(file.size, 1024 * 1024 * 1024); staged = true; return "staged-upload"; },
    sendRelaySocketRequest: async (_action, payload) => { submitted = payload; return { ok: true, task: { taskId: "task", status: "queued" } }; },
    waitForPsdImportTaskCompletion: async () => ({ status: "completed" }),
    pollPsdImportTaskStatus() {},
  });
  vm.runInContext(functionSource("startPsdImportFromDroppedFile"), s);
  await s.startPsdImportFromDroppedFile({ name: "one-gib.psd", size: 1024 * 1024 * 1024 });
  assert.equal(staged, true);
  assert.equal(submitted.uploadId, "staged-upload");
  assert.equal(submitted.fileBase64, undefined);
});

test("large file staging reads bounded slices sequentially before starting the task", async () => {
  const slices = [];
  const calls = [];
  const size = 256 * 1024 * 1024 + 31;
  const { sandbox: s } = harness({
    readFileAsBase64: async slice => { assert.ok(slice.size <= 4 * 1024 * 1024); slices.push(slice); return "YWJj"; },
    sendRelaySocketRequest: async (action, payload) => {
      calls.push({ action, payload });
      return action === "psd.import.upload-chunk"
        ? { ok: true, upload: { uploadId: payload.clientRequestId } }
        : { ok: true, task: { taskId: payload.clientRequestId, status: "queued" } };
    },
    waitForPsdImportTaskCompletion: async () => ({ status: "completed" }), pollPsdImportTaskStatus() {},
  });
  vm.runInContext(["stagePsdImportFile", "startPsdImportFromDroppedFile"].map(functionSource).join("\n"), s);
  await s.startPsdImportFromDroppedFile({ name: "large.psd", size, slice: (start, end) => ({ start, end, size: end - start }) });
  assert.equal(slices.length, 65);
  for (let index = 0; index < slices.length; index++) {
    assert.equal(slices[index].start, index * 4 * 1024 * 1024);
    assert.equal(calls[index].action, "psd.import.upload-chunk");
    assert.equal(calls[index].payload.chunkIndex, index);
    assert.equal(calls[index].payload.chunkCount, 65);
    assert.equal(calls[index].payload.totalBytes, size);
  }
  assert.equal(slices.at(-1).size, 31);
  assert.equal(calls.at(-1).action, "psd.import.start");
  assert.equal(calls.at(-1).payload.uploadId, calls[0].payload.clientRequestId);
  assert.equal(calls.at(-1).payload.fileBase64, undefined);
});

test("a chunk transport failure releases the UI without waiting for a nonexistent import task", async () => {
  const { sandbox: s } = harness({
    stagePsdImportFile: async () => { throw Object.assign(new Error("Chunk upload disconnected"), { relayTransportFailure: true }); },
    waitForPsdImportTaskCompletion: () => { throw new Error("Staging must not wait for an import task"); },
  });
  vm.runInContext(functionSource("startPsdImportFromDroppedFile"), s);
  await assert.rejects(s.startPsdImportFromDroppedFile({ name: "large.psd", size: 1024 * 1024 * 1024 }), /Chunk upload disconnected/);
  assert.equal(s.psdImportBusy, false);
  assert.equal(s.psdImportProgressOverlay.hidden, true);
});
