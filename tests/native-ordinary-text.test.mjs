import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import * as incremental from "../code/06_psd_incremental.mjs";

const source = fs.readFileSync(new URL("../code/05_utils.js", import.meta.url), "utf8");

function functionSource(name) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(source);
  assert.ok(match, `missing runtime function ${name}`);
  const remainder = source.slice(match.index + match[0].length);
  const next = /\n(?:async )?function [A-Za-z]/.exec(remainder);
  return source.slice(match.index, next ? match.index + match[0].length + next.index : undefined);
}

function textNode() {
  let characters = "";
  let fontSize = 12;
  const node = {
    type: "TEXT", width: 0, height: 0, x: 0, y: 0, rotation: 0,
    textAutoResize: "WIDTH_AND_HEIGHT", constraints: {}, effects: [],
    fontName: { family: "Inter", style: "Regular" },
  };
  const reflow = () => {
    if (node.textAutoResize !== "WIDTH_AND_HEIGHT") return;
    node.width = Array.from(characters).length * fontSize * 0.6;
    node.height = fontSize * 1.4;
  };
  Object.defineProperties(node, {
    characters: { get: () => characters, set: value => { characters = value; reflow(); } },
    fontSize: { get: () => fontSize, set: value => { fontSize = value; reflow(); } },
  });
  return node;
}

function fixture({ fontFailure = false } = {}) {
  const calls = [];
  const root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; } };
  const context = {
    manifest: { canvas: { width: 800, height: 1200 } },
    assetBytes: new Map(), stats: { text: 0, image: 0 },
    textReports: [], warnings: [],
  };
  const sandbox = {
    ...incremental,
    figma: {
      createText() { calls.push("createText"); return textNode(); },
      createRectangle() {
        calls.push("createRectangle");
        return { type: "RECTANGLE", resize(w, h) { this.width = w; this.height = h; } };
      },
    },
    async loadBestFont(layer) {
      calls.push("loadFont");
      if (fontFailure) throw new Error("font unavailable");
      return layer.fontFallback[0];
    },
    async createImagePaint() { return { type: "IMAGE", imageHash: "retained-artwork" }; },
    buildTextLayerName: layer => layer.name + "__text",
    buildImageLayerName: layer => layer.name,
    writePluginData(node, metadata) { node.metadata = metadata; },
    readSharedPluginData(node, key) { return node && node.metadata && node.metadata[key] || ""; },
    applyLayerGeometry(node, layer) { node.x = layer.x; node.y = layer.y; node.resize(layer.w, layer.h); },
    refreshPsdIncrementalDiffStatus(diff) { diff.status = diff.conflicts.length ? "preview-blocked" : "preview-ready"; },
    normalizedPsdSourceFileName: () => "fixture.psd",
    Date,
  };
  const names = [
    "numericOr", "firstDefined", "positiveOr", "clamp01", "cloneObject", "clonePsdValue",
    "isOrdinaryTextLayer", "assertOrdinaryTextLayer", "normalizeManifest", "normalizeLayer",
    "applyNestedManifestCompatibility", "extractTextFontFallback", "normalizeTextStroke",
    "normalizeConstraint", "normalizeTextAlign", "solidPaintFromManifest", "applyLayerCommonState",
    "applyPsdTextFill", "createPsdTextFillPaint", "createPsdTextGradientPaint", "psdTextFillMatches",
    "psdTextPaintMatches", "closeNumber", "validateTextAgainstLayer",
    "applyPsdTextStroke", "psdTextLayerStroke", "verifyPsdTextStroke", "psdSolidPaintMatches", "psdNumberMatches",
    "isValidPsdTextGradient", "isValidPsdTextFillRuns", "isPsdTextFillPath", "isPsdTextAppearancePath", "psdTextFillAffected",
    "appendPsdMutationPreflightConflicts",
    "applyPsdGeometryPlan", "applyPsdMutationPlans",
    "centerNodeOnLayer", "roundNumber", "psdTextShadowOffset", "psdTextShadowEffects", "psdTextShadowEffect",
    "expandPsdHardTextShadows",
    "applyPsdTextShadow", "verifyPsdTextShadow", "clonePsdValue",
    "buildPsdLiveTextShadow", "writeLayerMetadata", "capturePsdLayerMetadata",
    "capturePsdTextLayout", "readPsdGeometryInRoot",
    "createTextLayer", "createImageLayer", "createLayerNode", "importPsdJob",
    "appendPsdIncrementalRuntimeConflicts", "applyPsdTextPlan",
    "isMultilinePsdText", "applyPsdFontRuns", "normalizeFontCandidates", "isTextClipRisk",
    "loadPsdSourceFontAlias",
    "readPsdTextFontRunState", "normalizePsdTextFontRunState",
  ];
  vm.createContext(sandbox);
  vm.runInContext(names.map(functionSource).join("\n"), sandbox);
  return { api: sandbox, root, context, calls };
}

function layer(overrides = {}) {
  return {
    idx: 1, layerId: "101", name: "Reward quantity", mode: "text", semanticMode: "text",
    textRole: "ordinary", chars: "×50", x: 100.25, y: 200.5, w: 55.02, h: 24.91,
    fontSize: 28, fontFallback: [{ family: "Arial", style: "Bold" }],
    fillColor: { r: 0.02, g: 0.03, b: 0.04 },
    stroke: { enabled: true, size: 1, r: 0.94, g: 0.95, b: 0.96 },
    opacity: 1, visible: true,
    constraints: { horizontal: "MIN", vertical: "MIN" },
    sourceState: { text: { lineHeightMode: "PIXELS", leading: 90 }, geometry: {}, display: {} },
    ...overrides,
  };
}

test("ordinary Unicode text imports without PNG bytes, stays automatic and keeps the source center", async () => {
  const { api, root, context, calls } = fixture();
  const input = layer({ chars: "剩余21天 ×50 / 100%" });
  const node = await api.createLayerNode(root, input, context);

  assert.equal(node.type, "TEXT");
  assert.equal(node.characters, input.chars);
  assert.equal(node.textAutoResize, "WIDTH_AND_HEIGHT");
  assert.equal(node.lineHeight.unit, "AUTO");
  assert.equal(node.fills[0].type, "SOLID");
  assert.equal(node.fills[0].color.g, input.fillColor.g);
  assert.equal(node.strokes[0].color.r, input.stroke.r);
  assert.equal(node.strokeWeight, 1);
  assert.equal(node.x + node.width / 2, input.x + input.w / 2);
  assert.equal(node.y + node.height / 2, input.y + input.h / 2);
  assert.equal(node.metadata.textRole, "ordinary");
  assert.equal(context.stats.text, 1);
  assert.deepEqual(calls, ["loadFont", "createText"]);
  assert.equal(root.children.length, 1);
});

test("PSD fill ranges stay editable and are verified independently of font runs", async () => {
  const { api, root, context } = fixture();
  const createText = api.figma.createText;
  const paints = new Map();
  api.figma.createText = () => {
    const node = createText();
    node.setRangeFills = (start, end, fills) => paints.set(`${start}:${end}`, fills);
    node.getRangeFills = (start, end) => paints.get(`${start}:${end}`);
    return node;
  };
  const fillRuns = [
    { start: 0, end: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
    { start: 1, end: 4, color: { r: 0.55, g: 0.98, b: 1, a: 0.9 } },
  ];
  const input = api.normalizeLayer(layer({ chars: "A😀B", fillRuns }));
  const node = await api.createLayerNode(root, input, context);

  assert.equal(node.characters, "A😀B");
  assert.equal(node.getRangeFills(1, 4)[0].opacity, 0.9);
  assert.equal(api.validateTextAgainstLayer(node, input).fillMismatch, false);
  assert.equal(incremental.diffPsdSourceStates({ text: {} }, input.sourceState).changes
    .find(change => change.path === "text.fillRuns")?.category, "textStyle");
  paints.delete("1:4");
  assert.equal(api.validateTextAgainstLayer(node, input).fillMismatch, true);
  assert.throws(() => api.normalizeLayer(layer({ chars: "A😀B", fillRuns: [{ ...fillRuns[0], start: 1 }, fillRuns[1]] })),
    /Invalid PSD text fill ranges/);
});

test("a Photoshop text stroke keeps its rounded corners and paint opacity", async () => {
  const { api, root, context } = fixture();
  const input = api.normalizeLayer(layer({
    stroke: { enabled: true, r: 0.25, g: 0.17, b: 0.17, size: 5, opacity: 0.5, join: "ROUND" },
  }));
  const node = await api.createLayerNode(root, input, context);
  assert.equal(node.strokeWeight, 5);
  assert.equal(node.strokeAlign, "OUTSIDE");
  assert.equal(node.strokeJoin, "ROUND");
  assert.equal(node.strokes[0].opacity, 0.5);
  assert.equal(api.validateTextAgainstLayer(node, input).strokeMismatch, false);
  node.strokeJoin = "MITER";
  assert.equal(api.validateTextAgainstLayer(node, input).strokeMismatch, true);
});

test("native text projects Photoshop light angles away from the light source", async () => {
  const { api, root, context } = fixture();
  for (const [angle, expectedX, expectedY] of [[0, -6, 0], [90, 0, 6], [99, 0.938607, 5.926130]]) {
    const shadow = { enabled: true, angle, distance: 6, opacity: 0.8, blur: 2, spread: 100 };
    const input = api.normalizeLayer(layer({ sourceState: { text: { dropShadow: shadow }, geometry: {}, display: {} } }));
    const node = await api.createLayerNode(root, input, context);
    const [effect] = node.effects;

    assert.equal(effect.type, "DROP_SHADOW");
    assert.ok(Math.abs(effect.offset.x - expectedX) < 1e-5);
    assert.ok(Math.abs(effect.offset.y - expectedY) < 1e-5);
    assert.equal(effect.spread, 0);
    assert.equal(api.verifyPsdTextShadow(node, shadow), true);
    const live = api.buildPsdLiveTextShadow(node, shadow);
    assert.ok(Math.abs(live.angle - angle) < 1e-5);
    assert.equal(live.spread, 100);
  }
});

test("AUTO imports with an editable inner shadow and updates it independently of drop shadows", async () => {
  const { api, root, context } = fixture();
  const innerShadow = { enabled: true, angle: 90, distance: 6, opacity: 0.49, blur: 3, color: { r: 0, g: 0, b: 0 } };
  const dropShadow = { enabled: true, angle: 0, distance: 2, blur: 4 };
  const sourceState = { text: { innerShadow, dropShadow }, geometry: {}, display: {} };
  const input = api.normalizeLayer(layer({ chars: "AUTO", sourceState }));
  const node = await api.createLayerNode(root, input, context);
  assert.equal(node.type, "TEXT");
  assert.deepEqual(Array.from(node.effects, effect => effect.type), ["INNER_SHADOW", "DROP_SHADOW"]);
  const [inner, drop] = node.effects;
  assert.ok(Math.abs(inner.offset.x) < 1e-5);
  assert.equal(inner.offset.y, 6);
  assert.equal(inner.color.a, 0.49);
  assert.equal(inner.radius, 3);
  assert.equal(api.verifyPsdTextShadow(node, innerShadow, "INNER_SHADOW"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(api.buildPsdLiveTextShadow(node, innerShadow, "INNER_SHADOW"))), innerShadow);
  inner.color.a = 0.2;
  assert.equal(api.validateTextAgainstLayer(node, input).innerShadowMismatch, true);
  assert.notDeepEqual(JSON.parse(JSON.stringify(api.buildPsdLiveTextShadow(node, innerShadow, "INNER_SHADOW"))), innerShadow);
  const update = async value => {
    const incoming = { text: { dropShadow, ...(value ? { innerShadow: value } : {}) } };
    const { changes } = incremental.diffPsdSourceStates(sourceState, incoming);
    assert.deepEqual(changes.map(c => c.path), ["text.innerShadow"]);
    await api.applyPsdMutationPlans({ plans: [{ source: input, target: { node }, incoming,
      categories: ["textStyle"], changedPaths: changes.map(c => c.path) }] });
  };
  await update([innerShadow, { ...innerShadow, blendMode: "MULTIPLY" }]);
  assert.deepEqual(Array.from(node.effects, e => e.blendMode), ["NORMAL", "MULTIPLY", "NORMAL"]);
  await update(undefined);
  assert.equal(node.effects.length, 1);
  assert.equal(node.effects[0], drop);
});

test("PSD text creates and validates the full ordered shadow stack", async () => {
  const { api, root, context } = fixture();
  const shadows = [
    { enabled: true, color: { r: 0.6, g: 0.25, b: 0.1 }, angle: 90, distance: 3, blur: 1, spread: 100 },
    { enabled: true, color: { r: 0, g: 0, b: 0 }, angle: 90, distance: 3, blur: 4, spread: 100 },
  ];
  const input = api.normalizeLayer(layer({ sourceState: { text: { dropShadow: shadows }, geometry: {}, display: {} } }));
  const node = await api.createLayerNode(root, input, context);

  assert.deepEqual(Array.from(node.effects, effect => effect.radius), [1, 4]);
  assert.equal(api.verifyPsdTextShadow(node, shadows), true);
  assert.deepEqual(JSON.parse(JSON.stringify(api.buildPsdLiveTextShadow(node, shadows))), shadows);
  node.effects = node.effects.slice(0, 1);
  assert.equal(api.verifyPsdTextShadow(node, shadows), false);
  assert.notEqual(JSON.stringify(api.buildPsdLiveTextShadow(node, shadows)), JSON.stringify(shadows));
});

test("an outside text stroke carries matching PSD hard spread at the original shadow opacity", async () => {
  const { api, root, context } = fixture();
  const stroke = { enabled: true, position: "OUTSIDE", size: 4, opacity: 1, color: { r: 0.07, g: 0.17, b: 0.07 } };
  const dropShadow = {
    enabled: true, color: { r: 0, g: 0, b: 0 }, opacity: 0.47,
    angle: 92, distance: 4, blur: 4, spread: 100, hardSpreadWithStroke: true,
  };
  const input = api.normalizeLayer(layer({ stroke, sourceState: { text: { stroke, dropShadow } } }));
  const node = await api.createLayerNode(root, input, context);
  const [effect] = node.effects;

  assert.equal(node.type, "TEXT");
  assert.equal(node.strokeWeight, 4);
  assert.equal(node.strokeAlign, "OUTSIDE");
  assert.equal(node.effects.length, 1);
  assert.equal(effect.color.a, 0.47);
  assert.ok(Math.abs(effect.offset.x - 0.139598) < 1e-6);
  assert.ok(Math.abs(effect.offset.y - 3.997563) < 1e-6);
  assert.equal(effect.radius, 0);
  assert.equal(effect.spread, 0);
  assert.equal(api.verifyPsdTextShadow(node, dropShadow), true);
  assert.deepEqual(JSON.parse(JSON.stringify(api.buildPsdLiveTextShadow(node, dropShadow))), dropShadow);

  node.effects = [{ ...effect, radius: 4 }];
  assert.equal(api.verifyPsdTextShadow(node, dropShadow), false);
  assert.equal(api.buildPsdLiveTextShadow(node, dropShadow).figmaDrift, "changed-drop-shadows");
});

test("PSD text expands hard shadows as editable glyph effects underneath the face", async () => {
  const { api, root, context } = fixture();
  const dropShadow = { enabled: true, angle: 90, distance: 3, blur: 2, hardSpread: true };
  const input = api.normalizeLayer(layer({ sourceState: { text: { dropShadow } } }));
  const node = await api.createLayerNode(root, input, context);

  assert.equal(node.type, "TEXT");
  assert.ok(node.effects.length > 1);
  assert.ok(node.effects.every(effect => effect.type === "DROP_SHADOW" && effect.radius === 0));
  assert.ok(node.effects.some(effect => Math.abs(effect.offset.x - 2) < 1e-6 && effect.offset.y === 3));
  assert.equal(api.verifyPsdTextShadow(node, dropShadow), true);
  const brown = { ...dropShadow, blur: 1, color: { r: 0.61, g: 0.25, b: 0.11 } };
  api.applyPsdTextShadow(node, [brown, { ...dropShadow, blur: 4 }, { ...dropShadow, distance: 0 }]);
  assert.equal(node.effects.length, 8);
  assert.equal(node.effects[0].color.r, 0);
  assert.equal(node.effects[7].color.r, 0.61);
});

test("PSD title gradient is written as native text and validated with the Photoshop layer bounds", async () => {
  const { api, root, context } = fixture();
  const gradient = { angle: 90, scale: 0.87, stops: [
    { position: 0, color: { r: 248 / 255, g: 240 / 255, b: 85 / 255, a: 1 } },
    { position: 1935 / 4096, color: { r: 248 / 255, g: 212 / 255, b: 85 / 255, a: 1 } },
    { position: 1986 / 4096, color: { r: 1, g: 1, b: 1, a: 1 } },
    { position: 1, color: { r: 1, g: 207 / 255, b: 41 / 255, a: 1 } },
  ] };
  const input = api.normalizeLayer(layer({ chars: "LEVEL UP!", fillGradient: gradient, w: 832, h: 167 }));
  const node = await api.createLayerNode(root, input, context);

  assert.equal(node.type, "TEXT");
  assert.equal(node.fills[0].type, "GRADIENT_LINEAR");
  assert.equal(node.fills[0].gradientStops[2].position, 1986 / 4096);
  const [columnX, columnY, translation] = node.fills[0].gradientTransform[0];
  assert.ok(Math.abs(columnX) < 1e-12);
  assert.ok(Math.abs(columnY + node.height / (167 * 0.87)) < 1e-10);
  assert.ok(Math.abs(0.5 * columnY + translation - 0.5) < 1e-10);
  assert.equal(api.validateTextAgainstLayer(node, input).fillMismatch, false);
  node.fills[0].gradientStops[2].color.g = 0;
  assert.equal(api.validateTextAgainstLayer(node, input).fillMismatch, true);
  assert.equal(incremental.diffPsdSourceStates(
    { text: { fillColor: input.fillColor } },
    { text: { fillColor: input.fillColor, fillGradient: gradient } },
  ).changes[0]?.path, "text.fillGradient");
});

test("malformed PSD text gradient fails before the initial import creates any node", async () => {
  const { api, root, calls } = fixture();
  const input = layer({ fillGradient: { angle: 90, scale: 0, stops: [] } });
  await assert.rejects(() => api.importPsdJob({ manifest: { layers: [input] } }, []), /Invalid PSD text gradient/);
  assert.deepEqual(calls, []);
  assert.equal(root.children.length, 0);
});

test("incremental rotation recomputes the PSD gradient and refuses to replace a user-edited fill", async () => {
  const { api } = fixture();
  const gradient = { angle: 90, scale: 0.87, stops: [
    { position: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
    { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
  ] };
  const node = { type: "TEXT", width: 80, height: 40, rotation: 0, fills: [] };
  const source = { width: 100, height: 50 };
  const text = { fillGradient: gradient };
  node.fills = [api.createPsdTextFillPaint(text, node, source.width, source.height)];
  const plan = {
    target: { node }, nodeId: "1:1", layerId: "101",
    baseline: { text, geometry: source }, incoming: { mode: "text", text, geometry: source },
    categories: ["rotation"], changedPaths: ["geometry.rotation"], expectedGeometry: { rotation: 15 },
  };
  await api.applyPsdMutationPlans({ plans: [plan] });
  assert.equal(node.rotation, 15);
  assert.ok(Math.abs(node.fills[0].gradientTransform[0][0]) > 0.4);
  assert.equal(api.psdTextFillMatches(node, text, source.width, source.height), true);

  node.fills = [api.solidPaintFromManifest({ r: 0, g: 0, b: 1 }, 1)];
  const diff = { conflicts: [] };
  api.appendPsdMutationPreflightConflicts(diff, [plan], null);
  assert.equal(diff.conflicts[0]?.kind, "unsafe-text-gradient-override");
  assert.equal(node.fills[0].type, "SOLID");
});

test("mixed native text and decorative raster retain their respective node types", async () => {
  const { api, root, context } = fixture();
  const text = await api.createLayerNode(root, layer(), context);
  const art = await api.createLayerNode(root, layer({
    idx: 2, layerId: "102", name: "Illustrated title", textRole: "decorative", mode: "image",
  }), context);

  assert.equal(text.type, "TEXT");
  assert.equal(art.type, "RECTANGLE");
  assert.equal(art.fills[0].imageHash, "retained-artwork");
  assert.equal(art.metadata.textRole, "decorative");
  assert.deepEqual(root.children.map(node => node.type), ["TEXT", "RECTANGLE"]);
  assert.equal(context.stats.image, 1);
});

test("ordinary text font failure creates neither an orphan node nor a raster fallback", async () => {
  const { api, root, context, calls } = fixture({ fontFailure: true });
  await assert.rejects(() => api.createLayerNode(root, layer(), context), /font unavailable/);
  assert.deepEqual(calls, ["loadFont"]);
  assert.equal(root.children.length, 0);
  assert.equal(context.stats.image, 0);
  assert.equal(context.stats.text, 0);
});

test("ordinary text only tries declared font candidates and never silently uses Inter or fuzzy matches", async () => {
  const { api, root, context, calls } = fixture();
  const attempted = [];
  api.figma.loadFontAsync = async font => { attempted.push(`${font.family}/${font.style}`); throw new Error("not installed"); };
  api.getAvailableFonts = async () => { throw new Error("ordinary text must not discover a substitute"); };
  vm.runInContext(functionSource("normalizeFontCandidates") + "\n" + functionSource("loadBestFont"), api);
  const input = layer({
    chars: "领取 ×50",
    fontFallback: [{ family: "Observed CJK Font", style: "Bold" }, { family: "Explicit Backup", style: "Medium" }],
  });
  await assert.rejects(() => api.createLayerNode(root, input, context), /ordinary-text-font-unavailable/);
  assert.deepEqual(attempted, ["Observed CJK Font/Bold", "Explicit Backup/Medium"]);
  assert.deepEqual(calls, []);
  assert.equal(root.children.length, 0);
  assert.equal(context.stats.image, 0);
});

test("ordinary text can use an explicitly supplied fallback with its actual style", async () => {
  const { api, root, context } = fixture();
  const attempted = [];
  api.figma.loadFontAsync = async font => {
    attempted.push(`${font.family}/${font.style}`);
    if (font.family !== "Explicit Backup") throw new Error("not installed");
  };
  vm.runInContext(functionSource("normalizeFontCandidates") + "\n" + functionSource("loadBestFont"), api);
  const input = layer({ fontFallback: [{ family: "Unavailable", style: "Bold" }, { family: "Explicit Backup", style: "Medium" }] });
  const node = await api.createLayerNode(root, input, context);
  assert.deepEqual(attempted, ["Unavailable/Bold", "Explicit Backup/Medium"]);
  assert.equal(node.fontName.family, "Explicit Backup");
  assert.equal(node.fontName.style, "Medium");
  assert.equal(node.textAutoResize, "WIDTH_AND_HEIGHT");
});

test("ordinary PSD text loads Poetsen One when the font catalog does not list it", async () => {
  const { api, root, context } = fixture();
  const attempted = [];
  const source = { family: "PoetsenOne-Regular", style: "Regular" };
  const original = { family: "Poetsen One", style: "Regular" };
  const fallback = { family: "Lilita One", style: "Regular" };
  api.getAvailableFonts = async () => [{ fontName: fallback }];
  api.figma.loadFontAsync = async font => {
    attempted.push([font.family, font.style]);
    if (font.family === source.family) throw new Error("font unavailable");
  };
  vm.runInContext(functionSource("loadBestFont"), api);
  const node = await api.createLayerNode(root, layer({
    chars: "Steal all cach for X2 Rewards ",
    fontSize: 36,
    fontFallback: [source, fallback],
    sourceState: { text: { fontFamily: source.family } },
  }), context);
  assert.deepEqual(attempted, [[source.family, source.style], [original.family, original.style]]);
  assert.equal(node.fontName.family, original.family);
  assert.equal(node.fontName.style, original.style);
  assert.equal(node.fontSize, 36);
  assert.deepEqual(context.warnings, []);
});

test("ordinary PSD text tries the catalog's PoetsenOne Regular after the spaced alias fails", async () => {
  const { api, root, context } = fixture();
  const attempted = [];
  const source = { family: "PoetsenOne-Regular", style: "Regular" };
  const spaced = { family: "Poetsen One", style: "Regular" };
  const unspaced = { family: "PoetsenOne", style: "Regular" };
  const fallback = { family: "Lilita One", style: "Regular" };
  api.getAvailableFonts = async () => [spaced, unspaced, { family: unspaced.family, style: "Bold" }, fallback]
    .map(fontName => ({ fontName }));
  api.figma.loadFontAsync = async font => {
    attempted.push([font.family, font.style]);
    if (font.family !== unspaced.family && font.family !== fallback.family) throw new Error("font unavailable");
  };
  vm.runInContext(functionSource("loadBestFont"), api);
  const node = await api.createLayerNode(root, layer({
    chars: "targeted you 1d ago",
    fontFallback: [source, fallback],
    sourceState: { text: { fontFamily: source.family } },
  }), context);

  assert.deepEqual(attempted, [[source.family, source.style], [spaced.family, spaced.style], [unspaced.family, unspaced.style]]);
  assert.equal(node.fontName.family, unspaced.family);
  assert.equal(node.fontName.style, unspaced.style);
  assert.deepEqual(context.warnings, []);
});

test("ordinary PSD text reports the replacement when neither Poetsen regular alias is available", async () => {
  const { api, root, context } = fixture();
  const attempted = [];
  const source = { family: "PoetsenOne-Regular", style: "Regular" };
  const fallback = { family: "Lilita One", style: "Regular" };
  api.getAvailableFonts = async () => [{ fontName: { family: "PoetsenOne", style: "Bold" } }, { fontName: fallback }];
  api.figma.loadFontAsync = async font => {
    attempted.push([font.family, font.style]);
    if (font.family !== fallback.family) throw new Error("font unavailable");
  };
  vm.runInContext(functionSource("loadBestFont"), api);
  const node = await api.createLayerNode(root, layer({
    name: "Combo",
    fontFallback: [source, fallback],
    sourceState: { text: { fontFamily: source.family } },
  }), context);

  assert.deepEqual(attempted, [[source.family, source.style], ["Poetsen One", "Regular"], [fallback.family, fallback.style]]);
  assert.equal(node.fontName.family, fallback.family);
  assert.match(context.warnings.join("\n"), /Combo.*PoetsenOne-Regular.*Lilita One Regular/);
});

test("ordinary PSD text recognizes a unique PostScript font from the catalog", async () => {
  const { api, root, context } = fixture();
  const attempted = [];
  const source = { family: "ExampleSans-Bold", style: "Regular" };
  const original = { family: "Example Sans", style: "Bold" };
  const fallback = { family: "Lilita One", style: "Regular" };
  api.getAvailableFonts = async () => [
    { fontName: fallback },
    { fontName: { family: original.family, style: "Regular" } },
    { fontName: original },
    { fontName: original },
  ];
  api.figma.loadFontAsync = async font => {
    attempted.push([font.family, font.style]);
    if (font.family === source.family) throw new Error("font unavailable");
  };
  vm.runInContext(functionSource("loadBestFont"), api);
  const node = await api.createLayerNode(root, layer({
    fontFallback: [source, fallback],
    sourceState: { text: { fontFamily: source.family } },
  }), context);
  assert.deepEqual(attempted, [[source.family, source.style], [original.family, original.style]]);
  assert.equal(node.fontName.family, original.family);
  assert.equal(node.fontName.style, original.style);
  assert.deepEqual(context.warnings, []);
});

test("an ambiguous or unavailable PostScript match uses the declared fallback and reports the replacement", async () => {
  for (const ambiguous of [true, false]) {
    const { api, root, context } = fixture();
    const attempted = [];
    const source = { family: "ExampleSans-Regular", style: "Regular" };
    const original = { family: "Example Sans", style: "Regular" };
    const fallback = { family: "Lilita One", style: "Regular" };
    const fonts = [original, fallback];
    if (ambiguous) fonts.push({ family: "ExampleSans", style: "Regular" });
    api.getAvailableFonts = async () => fonts.map(fontName => ({ fontName }));
    api.figma.loadFontAsync = async font => {
      attempted.push(font.family);
      if (font.family !== fallback.family) throw new Error("font unavailable");
    };
    vm.runInContext(functionSource("loadBestFont"), api);
    const node = await api.createLayerNode(root, layer({
      fontFallback: [source, fallback],
      sourceState: { text: { fontFamily: source.family } },
    }), context);
    assert.deepEqual(attempted, ambiguous
      ? [source.family, fallback.family]
      : [source.family, original.family, fallback.family]);
    assert.equal(node.fontName.family, fallback.family);
    assert.match(context.warnings.join("\n"), /ExampleSans-Regular[^\n]*Lilita One/);
  }
});

test("ordinary image and missing characters are rejected before any Figma creation", async () => {
  const { api, root, context, calls } = fixture();
  await assert.rejects(() => api.createLayerNode(root, layer({ mode: "common-component" }), context), /ordinary-text-requires-native-text/);
  await assert.rejects(() => api.createLayerNode(root, layer({ chars: " " }), context), /ordinary-text-missing-characters/);
  await assert.rejects(() => api.importPsdJob({ manifest: { layers: [layer({ mode: "image" })] } }, []), /ordinary-text-requires-native-text/);
  assert.equal(root.children.length, 0);
  assert.deepEqual(calls, []);
});

test("normalization preserves the text role and makes its stored line-height baseline automatic", () => {
  const { api } = fixture();
  const input = layer({
    chars: undefined,
    text: { characters: "×50", fontSize: 28, fillColor: { r: 0.1, g: 0.2, b: 0.3 } },
  });
  const normalized = api.normalizeLayer(input);
  assert.equal(normalized.textRole, "ordinary");
  assert.equal(normalized.chars, "×50");
  assert.equal(normalized.sourceState.text.lineHeightMode, "AUTO");
  assert.equal(normalized.sourceState.text.leading, 0);
  assert.equal(input.sourceState.text.leading, 90);
});

test("legacy unmarked PSD text retains its existing fixed-size incremental contract", async () => {
  const { api, root, context } = fixture();
  const node = await api.createLayerNode(root, layer({ textRole: undefined }), context);
  assert.equal(node.textAutoResize, "NONE");
  assert.equal(node.lineHeight.unit, "PIXELS");
  assert.equal(node.lineHeight.value, 90);
});

test("ordinary incremental edits are blocked using incoming or persisted role before mutation", async () => {
  for (const persistedRole of [false, true]) {
    const { api } = fixture();
    const node = {
      type: "TEXT", characters: "×50", textAutoResize: "WIDTH_AND_HEIGHT",
      metadata: persistedRole ? { textRole: "ordinary" } : {},
    };
    const input = layer({ textRole: persistedRole ? undefined : "ordinary" });
    const pair = { source: input, target: { node, nodeId: "1:5" }, changes: [{ path: "text.characters" }] };
    const diff = { changed: [pair], conflicts: [] };
    const target = { metadata: { psdImportSchemaVersion: "3", psdCanvasWidth: "800", psdCanvasHeight: "1200" } };
    api.appendPsdIncrementalRuntimeConflicts(diff, target, [{ layerId: "101" }], {}, { canvas: { width: 800, height: 1200 }, layers: [input] });
    assert.equal(diff.conflicts.length, 1);
    assert.equal(diff.conflicts[0].kind, "ordinary-text-requires-native-replacement");
    assert.equal(diff.status, "preview-blocked");
    await assert.rejects(() => api.applyPsdTextPlan({ source: input, incoming: { text: { characters: "×75" } }, changedPaths: ["text.characters"] }, pair, {}), /ordinary-text-requires-native-replacement/);
    assert.equal(node.characters, "×50");
    assert.equal(node.textAutoResize, "WIDTH_AND_HEIGHT");
  }
});

test("appearance-only incremental changes preserve editable mixed-font text sizing", async () => {
  const { api } = fixture();
  const input = layer();
  const node = { type: "TEXT", characters: input.chars, textAutoResize: "WIDTH_AND_HEIGHT", fontName: Symbol() };
  const target = { metadata: { psdImportSchemaVersion: "3", psdCanvasWidth: "800", psdCanvasHeight: "1200" } };
  const changedPaths = ["text.fillColor", "text.stroke", "text.dropShadow"];
  const shadow = { enabled: true, distance: 3, blur: 4, angle: 90, spread: 100 };
  const pair = { source: input, target: { node, nodeId: "1:5", ownership: "text-content" }, changes: changedPaths.map(path => ({ path })) };
  const diff = { changed: [pair], conflicts: [] };
  api.appendPsdIncrementalRuntimeConflicts(diff, target, [{ layerId: "101" }], {}, { canvas: { width: 800, height: 1200 }, layers: [input] });
  assert.equal(diff.conflicts.length, 0);
  await api.applyPsdMutationPlans({ plans: [{
    layerId: "101", source: input, target: pair.target,
    incoming: {
      text: {
        fillColor: { r: 0.55, g: 0.55, b: 0.59, a: 1 },
        stroke: { ...input.stroke, join: "ROUND" },
        dropShadow: [shadow, { ...shadow, blur: 2 }],
      },
      geometry: {},
    },
    categories: ["textStyle"], changedPaths,
  }] });
  assert.equal(node.fills[0].color.b, 0.59);
  assert.equal(node.strokeJoin, "ROUND");
  assert.deepEqual(Array.from(node.effects, effect => effect.radius), [4, 2]);
  assert.equal(node.textAutoResize, "WIDTH_AND_HEIGHT");
  assert.equal(typeof node.fontName, "symbol");
});

test("rollback metadata snapshots preserve ordinary text ownership annotation", () => {
  const { api } = fixture();
  const snapshot = api.capturePsdLayerMetadata({ metadata: { textRole: "ordinary", psdOwnership: "text-content" } });
  assert.equal(snapshot.textRole, "ordinary");
  assert.equal(snapshot.psdOwnership, "text-content");
});

function withFontRuntime(api, available) {
  const ranges = [];
  const createText = api.figma.createText;
  api.figma.createText = () => {
    const node = createText();
    node.setRangeFontName = (start, end, font) => ranges.push({ start, end, font });
    return node;
  };
  api.figma.loadFontAsync = async font => {
    if (!available.includes(font.family)) throw new Error(`missing ${font.family}`);
  };
  return ranges;
}

test("multi-line ordinary text keeps the PSD paragraph leading while single-line text stays automatic", async () => {
  const { api, root, context } = fixture();
  const multi = api.normalizeLayer(layer({ chars: "第一行\n第二行", sourceState: { text: { lineHeightMode: "PIXELS", leading: 52 }, geometry: {}, display: {} } }));
  assert.equal(multi.sourceState.text.lineHeightMode, "PIXELS");
  assert.equal(multi.sourceState.text.leading, 52);
  const node = await api.createLayerNode(root, multi, context);
  assert.equal(node.textAutoResize, "WIDTH_AND_HEIGHT");
  assert.deepEqual({ ...node.lineHeight }, { unit: "PIXELS", value: 52 });

  const single = await api.createLayerNode(root, layer(), context);
  assert.equal(single.lineHeight.unit, "AUTO");
});

test("auto-sizing text is a clip risk only when fixed leading is smaller than the font size", () => {
  const { api } = fixture();
  const base = { textAutoResize: "WIDTH_AND_HEIGHT", fontSize: 40 };
  assert.equal(api.isTextClipRisk({ ...base, lineHeight: { unit: "AUTO" } }), false);
  assert.equal(api.isTextClipRisk({ ...base, lineHeight: { unit: "PIXELS", value: 52 } }), false);
  assert.equal(api.isTextClipRisk({ ...base, lineHeight: { unit: "PIXELS", value: 30 } }), true);
  assert.equal(api.isTextClipRisk({ ...base, textAutoResize: "NONE", lineHeight: { unit: "AUTO" } }), true);
});

test("font runs apply the first loadable declared font per range and warn when none loads", async () => {
  const { api, root, context } = fixture();
  const ranges = withFontRuntime(api, ["GROBOLD", "Noto Sans SC"]);
  const input = layer({
    chars: "44 FFFFFF 描边4%",
    fontFallback: [{ family: "GROBOLD", style: "Regular" }],
    fontRuns: [
      { start: 0, end: 10, fontFallback: [{ family: "GROBOLD", style: "Regular" }] },
      { start: 10, end: 13, fontFallback: [{ family: "Adobe Heiti Std", style: "R" }, { family: "Noto Sans SC", style: "Regular" }] },
      { start: 13, end: 14, fontFallback: [{ family: "Missing", style: "Regular" }] },
    ],
  });
  await api.createLayerNode(root, input, context);
  assert.deepEqual(ranges.map(r => [r.start, r.end, r.font.family]), [[0, 10, "GROBOLD"], [10, 13, "Noto Sans SC"]]);
  assert.equal(context.warnings.filter(w => w.includes("13-14")).length, 1);
});
