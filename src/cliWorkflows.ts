import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PLUGIN_ROOT, SERVER_VERSION } from "./config.js";
import type { CommandDefinition } from "./cliDiscovery.js";
import { workflowFlags } from "./cliWorkflowCatalog.js";
import { auditLayers, diffNodes, expectedText, loadLayers, outputFolder, rows, saveReport, visual } from "./cliEvidence.js";
import { RelayProtocolError } from "./relayProtocol.js";
import { isPhotoshopComRegistered } from "./psdImportTask.js";
import { MAX_PSD_UPLOAD_BYTES, PSD_UPLOAD_CHUNK_BYTES } from "./psdUploadLimits.js";
import { isRecord } from "./utils.js";

type Row = Record<string, unknown>;
type Query = (action: string, payload: Row, requestId?: string) => Promise<Row>;
type Control = (action: string, payload?: Row) => Promise<Row>;
type Job = (jobType: string, job: Row, id?: string) => Promise<Row>;
function usage(message: string): never { throw new RelayProtocolError("USAGE", message); }
function reason(error: unknown) { return error instanceof Error ? error.message : String(error); }

async function diagnose(query: Query, projectId?: string, sessionId?: string, fileKey?: string) {
  const report: Row = { cliVersion: SERVER_VERSION, photoshop: { comRegistered: isPhotoshopComRegistered() } };
  const problems: string[] = [];
  try {
    const python = visual(["probe"]);
    report.python = python;
    if (!isRecord(python.packages) || Object.values(python.packages).some(value => !value)) problems.push("Python dependencies missing");
  } catch (error) { problems.push(reason(error)); report.python = { available: false }; }
  const control: Control = (controlAction, controlPayload = {}) => query("relay.control", { controlAction, controlPayload });
  try {
    const relay = await control("relay.status");
    report.relay = { status: relay.status, pending: relay.pending, uptimeSeconds: relay.uptimeSeconds };
    if (!isRecord(relay.gateway) || path.relative(PLUGIN_ROOT, String(relay.gateway.pluginRoot)) !== "") problems.push("CLI and Relay folders differ");
    const localBuild = fs.readFileSync(path.join(PLUGIN_ROOT, ".build_version"), "utf8").trim();
    report.localBuild = localBuild;
    const plugins = [];
    for (const s of rows(isRecord(relay.plugin) && relay.plugin.sessions)) {
      if ((sessionId && s.sessionId !== sessionId) || (fileKey && s.fileKey !== fileKey)) continue;
      const target = { sessionId: s.sessionId, fileKey: s.fileKey };
      try {
        if (!s.sessionId || !s.fileKey) throw new Error("Incomplete registration");
        const status = await query("figma.command", { target, jobType: "QUERY_PLUGIN_STATUS", job: {} });
        plugins.push({ ...target, ...status });
        if (String(status.build) !== localBuild) problems.push("Plugin build mismatch for " + s.fileKey);
      } catch (error) { problems.push(reason(error)); plugins.push({ ...target, ready: false }); }
    }
    report.plugins = plugins;
    if (!plugins.length) problems.push("No Figma plugin connected");
    const projects = rows((await control("unity.projects.list")).projects);
    const unity = [];
    for (const p of projects.filter(p => !projectId || p.id === projectId)) {
      const status = await control("unity.gateway.get", { id: p.id });
      unity.push({ id: p.id, valid: p.valid, connected: status.found === true, version: status.clientVersion, versionMismatch: status.versionMismatch });
    }
    report.unity = unity;
    if (projectId && !unity.some(item => item.connected)) problems.push("Requested Unity project is offline or unknown");
  } catch (error) { problems.push(reason(error)); }
  return { ...report, status: problems.length ? "attention" : "ready", problems };
}

// The 4 MiB staging protocol also avoids the 16 MiB CLI message limit for mid-sized files.
export async function submitLocalPsd(file: string, taskId: string, preview: boolean, target: Row, control: Control, detach: boolean) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(taskId) || !/\.psd$/i.test(file)) usage("Expected a .psd file and an alphanumeric, dash or underscore request ID.");
  const fd = fs.openSync(file, "r");
  const fileName = path.basename(file);
  const info = fs.fstatSync(fd);
  const totalBytes = info.size;
  const chunkCount = Math.ceil(totalBytes / PSD_UPLOAD_CHUNK_BYTES);
  let fileBase64: string | undefined;
  try {
    if (!info.isFile() || totalBytes < 26 || totalBytes > MAX_PSD_UPLOAD_BYTES) usage("Expected a PSD file up to 1 GiB.");
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex++) {
      const chunk = Buffer.allocUnsafe(Math.min(PSD_UPLOAD_CHUNK_BYTES, totalBytes - chunkIndex * PSD_UPLOAD_CHUNK_BYTES));
      if (fs.readSync(fd, chunk) !== chunk.length) throw new Error("Incomplete PSD read. Nothing submitted.");
      if (!chunkIndex && chunk.toString("ascii", 0, 4) !== "8BPS") usage("Invalid PSD signature.");
      const chunkBase64 = chunk.toString("base64");
      if (chunkCount === 1) fileBase64 = chunkBase64;
      else {
        const result = await control("psd.import.upload-chunk", { clientRequestId: taskId, fileName, totalBytes, chunkIndex, chunkCount, chunkBase64 });
        if (!isRecord(result.upload) || result.upload.uploadId !== taskId) throw new Error("Chunk not acknowledged for " + taskId);
      }
    }
    const after = fs.fstatSync(fd);
    if (after.size !== totalBytes || after.mtimeMs !== info.mtimeMs) throw new Error("PSD changed during upload. Nothing submitted.");
  } finally { fs.closeSync(fd); }
  try {
    const started = await control("psd.import.start", { clientRequestId: taskId, fileName, mode: preview ? "incremental-preview" : "initial",
      target, sourceFile: { size: totalBytes, lastModified: Math.floor(info.mtimeMs) }, ...(fileBase64 ? { fileBase64 } : { uploadId: taskId }) });
    if (!isRecord(started.task) || started.task.taskId !== taskId) throw new Error("Missing task acknowledgement.");
    const result = detach ? started : await control("psd.import.wait", { taskId });
    if (!isRecord(result.task) || result.task.taskId !== taskId || ["cancelled", "error"].includes(String(result.task.status))) {
      throw new Error(String(isRecord(result.task) && (result.task.error || result.task.status) || "Missing task result"));
    }
    return result;
  } catch (error) { throw new RelayProtocolError("PSD_TASK", reason(error) + ". Check psd-status --task-id " + taskId + " before resubmitting."); }
}

export async function readScan(job: Job, args: Row, limit: number, offset = 0) {
  const nodes: Row[] = [];
  let rootNodeId: unknown, available: unknown, nextOffset: number | null = offset;
  while (nextOffset !== null && nodes.length < limit) {
    const page = await job("FIGMA_NODE_SCAN", { ...args, offset: nextOffset, limit: Math.min(500, limit - nodes.length) });
    if (rootNodeId && rootNodeId !== page.rootNodeId) throw new Error("Scan root changed between pages.");
    rootNodeId = page.rootNodeId;
    if (page.available) available = page.available;
    const items = rows(page.nodes);
    nodes.push(...items);
    if (page.nextOffset !== null && (!items.length || page.nextOffset !== nextOffset + items.length)) throw new Error("Invalid scan pagination.");
    nextOffset = page.nextOffset as number | null;
  }
  return { rootNodeId, nodes, nextOffset, available, count: nodes.length };
}

function formatsFor(value: string) {
  const formats = [...new Set(value.toUpperCase().split(/,|\s+/).filter(Boolean).map(f => f.replace(/^JPEG$/, "JPG")))];
  if (!formats.length || formats.some(f => !["PNG", "JPG", "SVG", "PDF"].includes(f))) usage("Supported formats are PNG, JPG, SVG and PDF.");
  return formats;
}
async function exportAssets(job: Job, ids: string[], formats: string[], scale: number, out: string) {
  const files = [];
  for (const nodeId of ids) for (const format of formats) {
    const result = await job("FIGMA_EXPORT_ASSET", { nodeId, format, scale });
    if (result.nodeId !== nodeId || result.format !== format || typeof result.data !== "string") throw new Error("Mismatched export response.");
    const bytes = Buffer.from(result.data, "base64");
    if (!bytes.length || bytes.length !== result.byteLength) throw new Error("Incomplete export: " + nodeId);
    const destination = path.join(out, nodeId.replace(/:/g, "-") + "." + format.toLowerCase());
    fs.writeFileSync(destination, bytes, { flag: "wx" });
    files.push({ nodeId, format, path: destination, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return files;
}

export async function runWorkflow(definition: CommandDefinition, values: Record<string, string | boolean | undefined>,
  payload: Row | undefined, assetPaths: Record<string, string> | undefined,
  parseNode: (value?: string, fileKey?: string) => { nodeId: string; fileKey?: string }, query: Query) {
  const command = definition.name;
  const flag = (key: string) => typeof values[key] === "string" ? values[key] as string : undefined;
  for (const key of definition.required || []) if (!flag(key)) usage("Missing --" + key);
  for (const key of definition.options) {
    const field = key === "depth" ? { type: "integer", minimum: 0 } : workflowFlags[key];
    const value = flag(key);
    if (!field || value === undefined) continue;
    const number = Number(value);
    if (!value.trim() || (Array.isArray(field.enum) && !field.enum.includes(value)) ||
        (field.type === "integer" && !Number.isSafeInteger(number)) ||
        (["integer", "number"].includes(String(field.type)) && (!Number.isFinite(number) || number < Number(field.minimum ?? -Infinity) || number > Number(field.maximum ?? Infinity)))) {
      usage("Invalid --" + key + ". See figma-relay describe " + command);
    }
  }
  if (command === "figma-doctor") return diagnose(query, flag("project-id"), flag("session-id"), flag("file-key"));
  const apply = values.apply === true;
  if (values["dry-run"] && apply) usage("Choose either --dry-run or --apply.");
  if (flag("node") && flag("nodes")) usage("Choose --node or --nodes.");
  if (flag("psd") && flag("manifest")) usage("Choose --psd or --manifest.");
  if ((command === "psd-verify" || values["on-change"] === "verify") && !values.psd && !values.manifest) usage("Supply --psd or --manifest.");
  if (command === "figma-export-unity-text" && apply && !flag("project-id")) usage("Unity sync requires --project-id.");
  if (command === "figma-batch" && (!payload || !Array.isArray(payload.edits))) usage("Provide --payload-file with an edits array.");
  if (apply && payload?.dryRun === true) usage("Remove dryRun:true from the payload before --apply.");
  if (command === "figma-effects" && payload && (!payload.action || Object.keys(payload).some(k => !["action", "index", "effect"].includes(k)))) usage("Use action, index and effect only. Specify the target with --node.");
  if (command === "figma-nine-slice" && payload && Object.keys(payload).some(k => k !== "border")) usage("Only border is accepted in the payload.");
  const action = flag("action") || "list";
  if (command === "figma-backups" && action !== "list" && (!flag("backup-id") || (action === "restore" && !flag("node")))) usage("Provide --backup-id, and --node for restore.");
  const id = flag("request-id") || randomUUID();
  if ((command.startsWith("psd-") || command === "figma-export-unity-text") && !/^[A-Za-z0-9_-]{1,128}$/.test(id)) usage("Use letters, digits, dash or underscore for this request ID.");
  const out = flag("out");
  const scale = Number(flag("scale") ?? 1);
  const formats = formatsFor(flag("format") ?? "PNG");
  let fileKey = flag("file-key");
  const resolve = (value: string) => {
    const node = parseNode(value.trim(), fileKey);
    fileKey = node.fileKey;
    return node.nodeId;
  };
  const nodeId = values.node ? resolve(String(values.node)) : undefined;
  const other = values.other ? resolve(String(values.other)) : undefined;
  const backupId = values["backup-id"] ? resolve(String(values["backup-id"])) : undefined;
  const ids = values.nodes ? String(values.nodes).split(/\s*,\s*|\s+/).map(resolve) : nodeId ? [nodeId] : [];
  if (definition.options.includes("nodes") && (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length)) usage("Provide 1 to 100 distinct IDs via --node or --nodes.");
  if (command === "figma-merge-images" && ids.length < 2) usage("Provide at least two images.");
  const sessions = rows((await query("relay.sessions", {})).sessions).filter(s => s.connected && s.authenticated &&
    (!fileKey || fileKey === s.fileKey) && (!values["session-id"] || values["session-id"] === s.sessionId));
  if (sessions.length !== 1 || !sessions[0].sessionId || !sessions[0].fileKey) throw new RelayProtocolError(sessions.length > 1 ? "TARGET_AMBIGUOUS" : "TARGET_OFFLINE", "Select one registered file using --session-id or --file-key.");
  const target = { sessionId: sessions[0].sessionId, fileKey: sessions[0].fileKey };
  const job: Job = (jobType, job, requestId) => query("figma.command", { target, jobType, job, assetPaths }, requestId);
  const control: Control = (controlAction, controlPayload = {}) => query("relay.control", { target, controlAction, controlPayload });
  const snapshot = async (mode: string, nodeId: string, expected?: Row) => {
    const data = await readScan(job, { mode, nodeId, expected }, 50000);
    if (data.nextOffset !== null) throw new Error("More than 50000 nodes. Select a smaller subtree.");
    return data.nodes;
  };
  const verify = async () => {
    const layers = loadLayers(flag("psd"), flag("manifest"));
    const nodes = await snapshot("verify", nodeId!, expectedText(layers));
    return auditLayers(layers, nodes, values.tolerance === undefined ? undefined : Number(values.tolerance));
  };
  switch (command) {
    case "figma-search": case "figma-tree": case "figma-fonts": {
      const data = await readScan(job, { mode: command.slice(6), nodeId, name: flag("name"), text: flag("text"),
        nodeType: flag("type")?.toUpperCase(), family: flag("family"), layerId: flag("layer-id"), depth: values.depth === undefined ? undefined : Number(values.depth) },
        Number(values.limit ?? (command === "figma-search" ? 100 : 50000)), Number(values.offset ?? 0));
      if (command === "figma-fonts") return { ...data, missing: data.nodes.filter(n => n.missing).map(n => n.id), substituted: data.nodes.filter(n => n.substituted).map(n => n.id) };
      return data;
    }
    case "figma-effects": return job("FIGMA_EFFECTS", { ...payload, nodeId, apply }, id);
    case "figma-nine-slice": return job("FIGMA_NINE_SLICE", { ...payload, nodeId, apply }, id);
    case "figma-backups": return job("FIGMA_BACKUPS", { nodeId, backupId, action, apply }, id);
    case "figma-merge-images": return job("FIGMA_MERGE_IMAGES", { nodeIds: ids, apply }, id);
    case "figma-batch": return job("FIGMA_APPLY_EDITS", { ...payload, dryRun: !apply }, id);
    case "psd-import": case "psd-preview": {
      const preview = command === "psd-preview";
      const placement: Row = {};
      if (nodeId) {
        const [node] = rows((await job("FIGMA_INSPECT_NODES", { nodeIds: [nodeId], depth: 0, includeText: false })).nodes);
        if (!node || node.id !== nodeId || !["FRAME", "COMPONENT"].includes(String(node.type))) usage("Target a frame or main component.");
        Object.assign(placement, { targetNodeId: nodeId, targetType: node.type, targetName: node.name });
      }
      return submitLocalPsd(String(values.psd), id, preview, placement, control, !!values.detach);
    }
    case "psd-verify": return saveReport(outputFolder(out), await verify());
    case "figma-export": {
      const directory = outputFolder(out);
      return saveReport(directory, { files: await exportAssets(job, ids, formats, scale, directory) });
    }
    case "figma-export-psd": case "figma-export-html": {
      const format = command === "figma-export-psd" ? "PSD" : "HTML";
      const { html, ...result } = await job("FIGMA_EXPORT_LAYERED", { nodeIds: ids, format, scale });
      if (format === "HTML") {
        if (typeof html !== "string" || !html.length) throw new Error("Missing HTML result.");
        const htmlPath = path.join(outputFolder(out), "layers.html");
        fs.writeFileSync(htmlPath, html, { flag: "wx" });
        return { ...result, htmlPath };
      }
      if (typeof result.psdPath !== "string" || !fs.statSync(result.psdPath).size) throw new Error("Relay did not write a PSD.");
      if (out) {
        const directory = outputFolder(out);
        for (const key of ["psdPath", "indexPath"]) {
          const original = result[key];
          if (typeof original !== "string" || !original) continue;
          const destination = path.join(directory, path.basename(original));
          fs.copyFileSync(original, destination, fs.constants.COPYFILE_EXCL);
          result[key] = destination;
        }
      }
      return result;
    }
    case "figma-export-unity-text": {
      const style = await job("FIGMA_EXPORT_UNITY_TEXT", { nodeId });
      if (!isRecord(style.style) || style.style.nodeId !== nodeId) throw new Error("No text style returned for this node.");
      const saved = saveReport(outputFolder(out), style);
      if (!apply) return saved;
      try {
        const unity = await query("relay.control", { controlAction: "unity.command", controlPayload: { id: values["project-id"], requestId: id,
          action: "unity.sync-selected-text-style", body: { style: style.style, syncColor: style.syncColor, syncFontSize: true } } });
        if (!isRecord(unity.result) || unity.result.ok === false) throw new Error(String(isRecord(unity.result) && unity.result.error || "Unity rejected sync"));
        return { ...saved, unity };
      } catch (error) { throw new RelayProtocolError("UNITY_SYNC", reason(error) + ". Check unity.command-status with requestId=" + id + ". Style: " + saved.reportPath); }
    }
    case "figma-compare": case "figma-diff": {
      const directory = outputFolder(out);
      const shot = async (nodeId: string) => {
        const { screenshot } = await job("FIGMA_EXPORT_NODE_SCREENSHOT", { target: { nodeId } });
        if (!isRecord(screenshot) || !screenshot.fileValid || typeof screenshot.path !== "string") throw new Error("Screenshot unavailable: " + nodeId);
        return screenshot.path;
      };
      const left = other ? await shot(nodeId!) : path.resolve(String(values.psd));
      const right = await shot(other || nodeId!);
      const image = visual([left, right, directory]);
      const differences = other ? diffNodes(await snapshot("diff", nodeId!), await snapshot("diff", other)) : undefined;
      return saveReport(directory, { left, right, image, differenceCount: differences?.length, differences });
    }
    case "figma-watch": {
      const count = Number(values.count ?? 10);
      const events = [];
      let prior = await snapshot("watch", nodeId!);
      for (let sample = 2; sample <= count; sample++) {
        await delay(Number(values.interval ?? 2) * 1000);
        const next = await snapshot("watch", nodeId!);
        const differences = diffNodes(prior, next);
        if (differences.length) {
          const result = values["on-change"] === "export" ? await exportAssets(job, ids, formats, scale, outputFolder(out))
            : values["on-change"] === "verify" ? await verify() : undefined;
          events.push({ sample, at: new Date().toISOString(), differences, result });
        }
        prior = next;
      }
      return saveReport(outputFolder(out), { nodeId, samples: count, changes: events.length, events });
    }
    default: return usage("Unrecognized workflow.");
  }
}
