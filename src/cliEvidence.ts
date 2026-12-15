import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DATA_ROOT, PLUGIN_ROOT } from "./config.js";
import { resolvePythonCommand } from "./psdImportTask.js";
import { isRecord } from "./utils.js";

type Row = Record<string, unknown>;
export function rows(input: unknown): Row[] {
  if (!Array.isArray(input) || !input.every(isRecord)) throw new Error("Expected an array of records.");
  return input;
}

export function outputFolder(base?: string) {
  const parent = path.resolve(base || path.join(DATA_ROOT, ".tmp", "cli-exports"));
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, "relay-"));
}

export function saveReport(out: string, result: Row) {
  const reportPath = path.join(out, "report.json");
  fs.writeFileSync(reportPath, JSON.stringify(result, null, 2), { flag: "wx" });
  return { ...result, reportPath };
}

function python(script: string, args: string[]) {
  const python = resolvePythonCommand();
  if (!python) throw new Error("Python not found. Run figma-doctor.");
  const child = spawnSync(python.command, [...python.args, "-X", "utf8", path.join(PLUGIN_ROOT, script), ...args],
    { encoding: "utf8", windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  if (child.status !== 0) throw new Error(child.error?.message || child.stderr.trim().slice(-1000) || "Python check failed.");
  return child.stdout;
}

export function visual(args: string[]): Row {
  const data = JSON.parse(python("scripts/cli_visual.py", args));
  if (!isRecord(data)) throw new Error("Invalid image report.");
  return data;
}

export function loadLayers(psd?: string, manifest?: string): Row[] {
  let file = manifest;
  if (!file && psd) {
    const dir = outputFolder();
    try {
      python("ai/skills/psd-layer-to-figma/scripts/export_psd_layers.py", [path.resolve(psd), "--out", dir, "--summary"]);
      return loadLayers(undefined, path.join(dir, "manifest_summary.json"));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  if (!file) throw new Error("Provide --psd or --manifest.");
  const data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const layers = rows(data.layers).filter(layer => layer.visible !== false);
  if (!layers.length) throw new Error("No visible layers to verify.");
  return layers;
}

export function expectedText(layers: Row[]) {
  const result: Row = Object.create(null);
  for (const layer of layers) {
    const text = isRecord(layer.sourceState) && layer.sourceState.text;
    if (isRecord(text)) result[String(layer.layerId)] = { fontFamily: text.fontFamily, stroke: text.stroke,
      innerShadow: text.innerShadow, dropShadow: text.dropShadow };
  }
  return result;
}

export function auditLayers(layers: Row[], nodes: Row[], tolerance?: number) {
  const byId = new Map<string, Row[]>();
  for (const node of nodes) {
    if (!node.psdLayerId) continue;
    const key = String(node.psdLayerId);
    const items = byId.get(key) || [];
    items.push(node);
    byId.set(key, items);
  }
  const issues: Row[] = [];
  const seen = new Set<string>();
  for (const layer of layers) {
    const layerId = String(layer.layerId ?? "");
    const found = byId.get(layerId) || [];
    const node = found[0];
    const issue = (field: string, expected?: unknown, actual?: unknown) => issues.push({ layerId, name: layer.name, nodeId: node?.id, field, expected, actual });
    if (!layerId || seen.has(layerId)) { issue("unresolvedLayerId"); continue; }
    seen.add(layerId);
    if (found.length !== 1) { issue(found.length ? "duplicateLayer" : "missingLayer", 1, found.length); continue; }
    if (node.visible === false) issue("visible", true, false);
    const text = layer.mode === "text";
    if (text) {
      if (node.type !== "TEXT") issue("type", "TEXT", node.type);
      else {
        if (isRecord(node.fontUsage) && node.fontUsage.missing) issue("missingFont");
        const actual = isRecord(node.text) ? node.text : {};
        const expected = isRecord(layer.sourceState) && isRecord(layer.sourceState.text) ? layer.sourceState.text : {};
        if (actual.characters !== (layer.chars ?? expected.characters)) issue("characters", layer.chars ?? expected.characters, actual.characters);
        const size = Number(layer.effectiveFontSize ?? expected.effectiveFontSize ?? layer.fontSize);
        if (size > 0 && Math.abs(size - Number(actual.fontSize)) > 0.1) issue("fontSize", size, actual.fontSize);
        if (!isRecord(node.matches)) issue("unverifiedTextStyle");
        else for (const field of ["font", "stroke", "innerShadow", "dropShadow"]) {
          if (node.matches[field] !== true) issue(field, expected[field === "font" ? "fontFamily" : field],
            field === "font" ? node.fontUsage : field === "stroke" ? node.strokes : node.effects);
        }
      }
    }
    // PSD text bounds describe glyph ink, while Figma's editable box includes font leading.
    const box = text && isRecord(node.ink) ? node.ink : node.geometry;
    if (!isRecord(box)) { issue("unverifiedGeometry"); continue; }
    for (const axis of ["x", "y"]) {
      const dimension = axis === "x" ? "width" : "height";
      const extent = Number(layer[axis === "x" ? "w" : "h"] ?? layer[dimension]);
      const expected = Number(layer[axis]) + (text ? extent / 2 : 0);
      const actual = Number(box[axis]) + (text ? Number(box[dimension]) / 2 : 0);
      if (!Number.isFinite(expected - actual) || Math.abs(expected - actual) > (tolerance ?? (text ? 3 : 1))) issue(text ? "center." + axis : axis, expected, actual);
      if (!text && Math.abs(extent - Number(box[dimension])) > (tolerance ?? 1)) issue(dimension, extent, box[dimension]);
    }
  }
  for (const [layerId, extras] of byId) if (!seen.has(layerId)) issues.push({ layerId, field: "unexpectedLayer", nodeIds: extras.map(n => n.id) });
  return { passed: !issues.length, layerCount: layers.length, issueCount: issues.length, issues };
}

// Index paths let independently cloned subtrees compare without treating new IDs as visual changes.
export function diffNodes(left: Row[], right: Row[]) {
  function index(nodes: Row[]) {
    const paths: number[] = [];
    const result = new Map<string, Row>();
    for (const row of nodes) {
      const { id, parentId, psdLayerId, level, index, geometry, ink, ...props } = row;
      paths.length = Number(level);
      if (level) paths[Number(level) - 1] = Number(index);
      result.set("root" + paths.map(i => "/" + i).join(""), props);
    }
    return result;
  }
  const a = index(left), b = index(right);
  const differences: Row[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(key), after = b.get(key);
    if (!before || !after) differences.push({ path: key, kind: before ? "removed" : "added", before, after });
    else for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!isDeepStrictEqual(before[field], after[field])) differences.push({ path: key, field, before: before[field], after: after[field] });
    }
  }
  return differences;
}
