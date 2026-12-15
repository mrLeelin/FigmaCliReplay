import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const ui = fs.readFileSync(new URL("../ui.html", import.meta.url), "utf8");
const handlers = fs.readFileSync(new URL("../code/01_handlers.js", import.meta.url), "utf8");
const utils = fs.readFileSync(new URL("../code/05_utils.js", import.meta.url), "utf8");

function readFunction(source, name, indent = "") {
  const code = source.match(new RegExp(`^${indent}(?:async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^${indent}\\}`, "m"))?.[0];
  assert.ok(code, `Function ${name} should exist`);
  return code;
}

const fileKey = "TestFigmaFile";
const docName = "Common Test";
const target = {
  status: "completed",
  fileKey,
  docName,
  pageId: "2:1",
  pageName: "Target page",
  nodes: [{ id: "12:34", urlNodeId: "12-34", name: "EditDialog", type: "FRAME" }],
};
const library = { status: "completed", fileKey, docName, pageId: "3:1", pageName: "Common library" };
const libraryUrl = `https://www.figma.com/design/${fileKey}/Common-Test?node-id=3-1`;

function createPlugin() {
  const messages = [];
  const page = { type: "PAGE", id: library.pageId, name: library.pageName };
  const frame = { type: "FRAME", id: "3:2", parent: page };
  const layer = { type: "COMPONENT", id: "3:3", parent: frame };
  const nodes = new Map([page, frame, layer].map((node) => [node.id, node]));
  const currentPage = { id: target.pageId, name: target.pageName, selection: target.nodes };
  const figma = {
    fileKey,
    root: { name: docName },
    currentPage,
    getNodeByIdAsync: async (id) => nodes.get(id) ?? null,
    setCurrentPageAsync: () => assert.fail("Library resolution must preserve the active page"),
    ui: { postMessage: (message) => messages.push(message) },
  };
  const plugin = vm.createContext({ figma });
  vm.runInContext([
    readFunction(handlers, "handleQueryCleanupLibraryPage"),
    readFunction(utils, "findContainingPage"),
  ].join("\n"), plugin);
  return { figma, plugin, messages, currentPage };
}

test("resolves a Page URL node or a nested component to the same Page without navigating", async () => {
  const { figma, plugin, messages, currentPage } = createPlugin();
  for (const nodeId of ["3:1", "3:3"]) {
    await plugin.handleQueryCleanupLibraryPage({ fileKey, nodeId, requestId: nodeId });
  }
  assert.deepEqual(
    messages.map(({ type, requestId, result }) => [type, requestId, result.status, result.pageId, result.pageName]),
    [
      ["QUERY_CLEANUP_LIBRARY_PAGE_RESULT", "3:1", "completed", "3:1", "Common library"],
      ["QUERY_CLEANUP_LIBRARY_PAGE_RESULT", "3:3", "completed", "3:1", "Common library"],
    ],
  );
  assert.equal(figma.currentPage, currentPage);
  assert.equal(figma.currentPage.selection, target.nodes);
});

test("reports a missing node or foreign file without treating the current page as the library", async () => {
  const { plugin, messages } = createPlugin();
  await plugin.handleQueryCleanupLibraryPage({ fileKey, nodeId: "9:99", requestId: "missing" });
  await plugin.handleQueryCleanupLibraryPage({ fileKey: "OtherFile", nodeId: "3:1", requestId: "foreign" });
  assert.deepEqual(messages.map(({ requestId, result }) => [requestId, result.status]), [
    ["missing", "error"], ["foreign", "error"],
  ]);
  assert.ok(messages.every(({ result }) => !result.pageId));
});

function createUi(functionNames) {
  const messages = [];
  const timers = new Map();
  const inputAttributes = new Map();
  let timerId = 0;
  const context = vm.createContext({
    URL,
    cleanupCommonLibrary: null,
    cleanupPromptStale: false,
    cleanupLibraryLookupTimer: null,
    cleanupLibraryRequestSequence: 0,
    pendingCleanupLibraryRequestId: "",
    lastSelectionData: target,
    aiPromptCommonLibraryUrl: {
      value: "",
      setAttribute: (name, value) => inputAttributes.set(name, value),
      removeAttribute: (name) => inputAttributes.delete(name),
    },
    aiPromptCommonLibraryStatus: {
      textContent: "",
      classList: { toggle(name, enabled) { context.libraryStatusClass = enabled ? name : ""; } },
    },
    parent: { postMessage: ({ pluginMessage }) => messages.push(pluginMessage) },
    pendingAiPromptRequestId: "",
    aiPromptTemplateSelect: { value: "cleanup" },
    aiPromptPreviewEl: { value: "" },
    aiPromptNodeListEl: { textContent: "" },
    aiPromptFigmaKeyInput: { value: "" },
    relayRuntimePaths: null,
    selectedAiPromptPsdFile: null,
    selectedUnityFolder: "",
    selectedUnityProject: null,
    selectedUnityPrefabPath: null,
    generatingAiPrompt: false,
    clearAiPromptTimeout() {},
    refreshAiPromptControls() {},
    appendLog() {},
    setAiPromptStatus(text) { context.status = text; },
    buildUnitySelectedPrefabBlock() { return ""; },
    setTimeout(callback) {
      timers.set(++timerId, callback);
      return timerId;
    },
    clearTimeout(id) { timers.delete(id); },
  });
  const templates = ui.slice(ui.indexOf("const AiPromptTemplates = {"), ui.indexOf("// END_AI_PROMPT_TEMPLATES"));
  vm.runInContext([templates, ...functionNames.map((name) => readFunction(ui, name, "    "))].join("\n"), context);
  function runNextTimer() {
    const [id, callback] = timers.entries().next().value;
    timers.delete(id);
    callback();
  }
  return { context, messages, inputAttributes, runNextTimer };
}

test("Figma links normalize node-id and reject links that cannot identify a node", () => {
  const { context } = createUi(["parseCleanupLibraryUrl"]);
  const parse = context.parseCleanupLibraryUrl;
  assert.equal(parse(`  ${libraryUrl}&t=preview  `).fileKey, fileKey);
  assert.equal(parse(libraryUrl).nodeId, "3:1");
  assert.equal(parse(libraryUrl.replace("3-1", "3%3A1")).nodeId, "3:1");
  assert.throws(() => parse(libraryUrl.replace("www.figma.com", "www.figma.com.example")));
  assert.throws(() => parse(libraryUrl.split("?")[0]));
  assert.throws(() => parse(libraryUrl.replace("3-1", "malformed")));
});

test("pasting a URL performs the lookup and reports a missing page without accepting stale replies", () => {
  const { context, messages, inputAttributes, runNextTimer } = createUi([
    "parseCleanupLibraryUrl", "showCleanupLibraryStatus", "requestCleanupLibraryPage", "handleCleanupLibraryPageResult",
  ]);
  context.aiPromptCommonLibraryUrl.value = libraryUrl;
  context.requestCleanupLibraryPage();
  runNextTimer();
  const first = messages[0];
  assert.equal(first.type, "QUERY_CLEANUP_LIBRARY_PAGE");
  assert.equal(first.fileKey, fileKey);
  assert.equal(first.nodeId, "3:1");

  context.aiPromptCommonLibraryUrl.value = libraryUrl.replace("3-1", "9-99");
  context.requestCleanupLibraryPage();
  runNextTimer();
  const second = messages[1];
  assert.notEqual(first.requestId, second.requestId);
  context.handleCleanupLibraryPageResult({ requestId: first.requestId, result: library });
  assert.equal(context.cleanupCommonLibrary, null);
  assert.equal(context.pendingCleanupLibraryRequestId, second.requestId);

  context.handleCleanupLibraryPageResult({ requestId: second.requestId, result: { status: "error", error: "找不到页面" } });
  assert.equal(context.aiPromptCommonLibraryStatus.textContent, "找不到页面");
  assert.equal(context.libraryStatusClass, "missing");
  assert.equal(inputAttributes.get("aria-invalid"), "true");

  context.aiPromptCommonLibraryUrl.value = libraryUrl;
  context.requestCleanupLibraryPage();
  runNextTimer();
  context.handleCleanupLibraryPageResult({ requestId: messages[2].requestId, result: library });
  assert.equal(context.cleanupCommonLibrary.pageId, "3:1");
  assert.match(context.aiPromptCommonLibraryStatus.textContent, /Common library/);
  assert.equal(inputAttributes.has("aria-invalid"), false);
});

function renderCleanupPrompt(context, selection = target) {
  context.pendingAiPromptRequestId = "test-prompt";
  context.handleAiPromptSelectionResult({ requestId: "test-prompt", result: selection });
  return context.aiPromptPreviewEl.value;
}

test("a resolved URL adds the library Page link alongside the current target selection", () => {
  const { context } = createUi([
    "handleAiPromptSelectionResult", "buildAiPrompt", "buildFigmaShareUrl", "getAiPromptFigmaKey",
    "renderAiPromptTemplate", "readAiPromptTemplate", "formatFileSize",
  ]);
  assert.match(renderCleanupPrompt(context), /EditDialog/);
  assert.doesNotMatch(context.aiPromptPreviewEl.value, /figma-components/);

  context.cleanupCommonLibrary = library;
  const prompt = renderCleanupPrompt(context);
  assert.match(prompt, /EditDialog/);
  assert.match(prompt, /12:34/);
  assert.match(prompt, /Common library/);
  assert.match(prompt, /node-id=3-1/);
  assert.match(prompt, /figma-components/);
  assert.doesNotMatch(prompt, /\{\{commonLibraryBlock\}\}/);
});
