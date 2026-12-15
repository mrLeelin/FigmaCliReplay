// CLI handlers operate on explicit IDs. The page selection belongs to the user.
async function cliSceneNode(id, currentPageOnly = false) {
  if (!id || typeof id !== "string") throw new Error("A node ID is required.");
  const node = await figma.getNodeByIdAsync(id);
  if (!node || node.type === "DOCUMENT" || node.type === "PAGE") throw new Error("Scene node not found: " + id);
  if (currentPageOnly && findContainingPage(node)?.id !== figma.currentPage.id) throw new Error("Expected a node on the current page: " + id);
  return node;
}

function cliRange(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error("Invalid " + label);
  return value;
}

function cliFontUsage(node) {
  if (node.type !== "TEXT") return undefined;
  const fonts = node.characters.length ? node.getRangeAllFontNames(0, node.characters.length)
    : node.fontName === figma.mixed ? [] : [node.fontName];
  let requested = "";
  try { requested = JSON.parse(readSharedPluginData(node, "psdSourceState") || "{}").text?.fontFamily || ""; } catch (_) {}
  return { fonts, missing: node.hasMissingFont === true, requested,
    substituted: !!requested && fonts.length > 0 && !fonts.some(font => matchesPsdFontName({ family: requested, style: "Regular" }, font)
      || font.family.toLowerCase() === requested.toLowerCase()) };
}

// Flat DFS pages preserve parent IDs and stacking order even with a filter or a deeply nested tree.
export function cliScanNodes(root, job, describe) {
  const offset = job.offset ?? 0, limit = job.limit ?? 500, depth = job.depth ?? Infinity;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500
      || (job.depth != null && (!Number.isInteger(depth) || depth < 0))) throw new Error("Invalid scan page or depth.");
  const includes = (value, needle) => !needle || String(value || "").toLowerCase().includes(String(needle).toLowerCase());
  const stack = [{ node: root, level: 0, index: 0 }];
  const nodes = [];
  let skipped = 0;
  while (stack.length) {
    const { node, level, index } = stack.pop();
    const children = "children" in node ? node.children : [];
    if (level < depth) for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], level: level + 1, index: i });
    if (node.type === "PAGE" || (job.mode === "fonts" && node.type !== "TEXT") || (job.nodeType && node.type !== job.nodeType)
        || !includes(node.name, job.name) || (job.text && (node.type !== "TEXT" || !includes(node.characters, job.text)))
        || (job.layerId && readSharedPluginData(node, "psdLayerId") !== job.layerId)) continue;
    if (skipped++ < offset) continue;
    if (nodes.length === limit) return { nodes, nextOffset: offset + nodes.length };
    nodes.push({ ...describe(node), level, index });
  }
  return { nodes, nextOffset: null };
}

async function cliScan(job) {
  const root = job.nodeId ? await cliSceneNode(job.nodeId) : figma.currentPage;
  const result = cliScanNodes(root, job, node => {
    if (job.mode === "fonts") return { id: node.id, name: node.name, ...cliFontUsage(node) };
    const info = designEditDescribeNode(node, { mixed: figma.mixed });
    if (job.mode === "verify" || job.mode === "diff" || job.mode === "watch") {
      info.geometry = readPsdGeometryInRoot(node, root);
      if (root.absoluteBoundingBox && node.absoluteRenderBounds) {
        const bounds = node.absoluteRenderBounds;
        info.ink = { x: bounds.x - root.absoluteBoundingBox.x, y: bounds.y - root.absoluteBoundingBox.y,
          width: bounds.width, height: bounds.height };
      }
      info.fontUsage = cliFontUsage(node);
      const expected = job.mode === "verify" && info.psdLayerId && job.expected?.[info.psdLayerId];
      if (expected && node.type === "TEXT") {
        info.matches = {
          innerShadow: verifyPsdTextShadow(node, expected.innerShadow, "INNER_SHADOW"),
          dropShadow: verifyPsdTextShadow(node, expected.dropShadow),
          stroke: verifyPsdTextStroke(node, expected.stroke),
          font: !expected.fontFamily || info.fontUsage.fonts.some(font => matchesPsdFontName({ family: expected.fontFamily, style: "Regular" }, font)
            || font.family.toLowerCase() === expected.fontFamily.toLowerCase()),
        };
      }
      if (info.text) info.text.characters = node.characters;
      info.strokeAlign = typeof node.strokeAlign === "string" ? node.strokeAlign : undefined;
      if (Array.isArray(node.fills)) info.imageHashes = node.fills.filter(p => p.type === "IMAGE").map(p => p.imageHash);
      info.blendMode = node.blendMode;
      info.clipsContent = node.clipsContent;
    }
    return info;
  });
  if (job.mode === "fonts" && !job.offset) {
    const available = await figma.listAvailableFontsAsync();
    result.available = available.map(entry => entry.fontName).filter(font => !job.family || font.family.toLowerCase().includes(job.family.toLowerCase()));
  }
  return { status: "completed", rootNodeId: root.id, ...result };
}

export function cliEditEffects(node, job, summarize) {
  if (!Array.isArray(node.effects)) throw new Error("This node has no editable effects list.");
  const before = node.effects.slice();
  const after = before.slice();
  const action = job.action || "list";
  if (action === "list") return { status: "completed", nodeId: node.id, effects: before.map(summarize) };
  if (!["add", "update", "remove"].includes(action)) throw new Error("Unknown effect action.");
  const index = action === "add" ? (job.index ?? before.length) : job.index;
  if (!Number.isInteger(index) || index < 0 || index >= before.length + (action === "add" ? 1 : 0)) throw new Error("Invalid effect index.");
  if (action === "remove") after.splice(index, 1);
  else {
    const patch = job.effect;
    const old = action === "update" ? before[index] : {};
    if (!patch || typeof patch !== "object" || !Object.keys(patch).length) throw new Error("An effect object is required.");
    const type = patch.type || old.type;
    const shadow = ["DROP_SHADOW", "INNER_SHADOW"].includes(type);
    if ((!shadow && !["LAYER_BLUR", "BACKGROUND_BLUR"].includes(type)) || (old.type && old.type !== type)) throw new Error("Unsupported effect type or type change.");
    const fields = ["type", "visible", "radius"];
    if (shadow) fields.push("color", "opacity", "offset", "spread", "blendMode");
    if (Object.keys(patch).some(key => !fields.includes(key))) throw new Error("Unexpected field for " + type);
    const next = { ...old, type, radius: cliRange(patch.radius ?? old.radius ?? 4, 0, 10000, "radius"), visible: patch.visible ?? old.visible ?? true };
    if (typeof next.visible !== "boolean") throw new Error("visible must be boolean");
    if (shadow) {
      if (patch.color !== undefined && !/^#[\da-f]{6}$/i.test(patch.color)) throw new Error("Use #RRGGBB for shadow colors.");
      const rgb = patch.color ? [1, 3, 5].map(i => parseInt(patch.color.slice(i, i + 2), 16) / 255) : null;
      next.color = { ...(rgb ? { r: rgb[0], g: rgb[1], b: rgb[2] } : old.color || { r: 0, g: 0, b: 0 }),
        a: cliRange(patch.opacity ?? old.color?.a ?? 0.25, 0, 1, "opacity") };
      const offset = patch.offset ?? old.offset ?? { x: 0, y: 4 };
      next.offset = { x: cliRange(offset.x, -10000, 10000, "offset.x"), y: cliRange(offset.y, -10000, 10000, "offset.y") };
      next.spread = cliRange(patch.spread ?? old.spread ?? 0, -10000, 10000, "spread");
      if (node.type === "TEXT" && next.spread !== 0) throw new Error("Text shadow spread must be zero.");
      next.blendMode = patch.blendMode ?? old.blendMode ?? "NORMAL";
      if (!["NORMAL", "DARKEN", "MULTIPLY", "COLOR_BURN", "LIGHTEN", "SCREEN", "COLOR_DODGE", "OVERLAY", "SOFT_LIGHT", "HARD_LIGHT", "DIFFERENCE", "EXCLUSION", "HUE", "SATURATION", "COLOR", "LUMINOSITY"].includes(next.blendMode)) throw new Error("Invalid shadow blendMode.");
    }
    after.splice(index, action === "add" ? 0 : 1, next);
  }
  const effects = after.map(summarize);
  if (job.apply === true) {
    try {
      node.effects = after;
      if (JSON.stringify(node.effects.map(summarize)) !== JSON.stringify(effects)) throw new Error("Effects failed readback.");
    } catch (error) {
      node.effects = before;
      throw error;
    }
  }
  return { status: "completed", nodeId: node.id, dryRun: job.apply !== true, before: before.map(summarize), effects };
}

async function cliNodeCollection(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length) throw new Error("Expected 1 to 100 distinct node IDs.");
  const nodes = [];
  for (const id of ids) nodes.push(await cliSceneNode(id, true));
  return nodes;
}

async function cliWorkflowResult(message) {
  const job = message.job || {};
  switch (message.type) {
    case "FIGMA_NODE_SCAN": return cliScan(job);
    case "FIGMA_EFFECTS": return cliEditEffects(await cliSceneNode(job.nodeId), job, designEditDescribeEffect);
    case "FIGMA_EXPORT_ASSET": {
      const node = await cliSceneNode(job.nodeId);
      const format = job.format || "PNG";
      if (!["PNG", "JPG", "PDF", "SVG"].includes(format)) throw new Error("Unsupported export format.");
      const options = { format };
      if (format === "PNG" || format === "JPG") options.constraint = { type: "SCALE", value: cliRange(job.scale ?? 1, 0.1, 8, "scale") };
      const bytes = await node.exportAsync(options);
      if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error("Empty export or output above 32 MiB. Reduce the export scale.");
      return { status: "completed", nodeId: node.id, format, byteLength: bytes.length, data: figma.base64Encode(bytes) };
    }
    case "FIGMA_EXPORT_LAYERED": {
      if (!["PSD", "HTML"].includes(job.format)) throw new Error("Expected PSD or HTML.");
      const roots = await cliNodeCollection(job.nodeIds);
      const collected = await handleExportPsdCollect({ requestId: message.requestId, scale: job.scale,
        type: job.format === "PSD" ? "EXPORT_PSD_COLLECT" : "EXPORT_HTML_COLLECT" }, roots);
      return { format: job.format, collected };
    }
    case "FIGMA_EXPORT_UNITY_TEXT": return handleExportSelectedTextStyleToUnity(message, await cliSceneNode(job.nodeId, true));
    case "FIGMA_MERGE_IMAGES": {
      const nodes = await cliNodeCollection(job.nodeIds);
      if (nodes.length < 2) throw new Error("Select at least two distinct image nodes.");
      if (job.apply !== true) {
        const layers = collectMergeImageLayers(figma.currentPage, nodes);
        return { status: "completed", dryRun: true, order: layers.map(layer => layer.node.id) };
      }
      return handleMergeImageLayers(message, nodes);
    }
    case "FIGMA_NINE_SLICE": {
      const source = await cliSceneNode(job.nodeId, true);
      const inferred = job.border ? null : await suggestNineSliceFromCurrentSelection(source);
      if (inferred) delete inferred.imageBase64;
      const bounds = getNodeBounds(findManualNineSliceWrapperForHiddenSource(source) || source);
      getSingleSelectedImageNodeForNineSlice(source);
      const border = normalizeManualNineSliceBorder(job.border || inferred.border, bounds.width, bounds.height);
      const sliceKind = decideManualNineSliceKind(bounds.width, bounds.height, border);
      if (sliceKind === "image") throw new Error("Image is not suitable for slicing.");
      if (job.apply !== true) return { ...inferred, status: "completed", dryRun: true, nodeId: source.id,
        sliceKind, border: buildEffectiveNineSliceBorder(border, sliceKind) };
      return createNineSliceFromCurrentSelection({ border }, source);
    }
    case "FIGMA_BACKUPS": {
      const backups = listCleanupRecoveryBackups(figma.currentPage);
      if (!job.action || job.action === "list") return { status: "completed", backups };
      if (!["delete", "restore"].includes(job.action) || !backups.some(b => b.nodeId === job.backupId)) throw new Error("Expected a current-page recovery backup and restore or delete.");
      const backup = await cliSceneNode(job.backupId, true);
      const target = job.action === "restore" ? await cliSceneNode(job.nodeId, true) : null;
      if (target && (cleanupIsRecoveryNode(target) || target.type !== backup.type)) throw new Error("Invalid recovery target.");
      if (job.apply !== true) return { status: "completed", dryRun: true, backupId: backup.id, targetId: target?.id };
      const result = target ? restoreCleanupRecoveryBackup(backup, target) : deleteCleanupRecoveryBackup(backup);
      return { status: "completed", ...result };
    }
    default: throw new Error("Unknown workflow.");
  }
}

async function handleCliWorkflow(message) {
  let result;
  try { result = await cliWorkflowResult(message); }
  catch (error) { result = { status: "error", errors: [String(error.message || error)] }; }
  figma.ui.postMessage({ type: message.type + "_RESULT", requestId: message.requestId, result });
}
