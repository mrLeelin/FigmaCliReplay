import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RelayProtocolError } from "./relayProtocol.js";
import { isRecord } from "./utils.js";

type Session = { sessionId: string; fileKey: string; fileName?: string; queueLength: number };
type Query = (action: string, payload: Record<string, unknown>, deadline: number) => Promise<Record<string, unknown>>;
interface Options {
  command: string;
  root: string;
  fileKey?: string;
  sessionId?: string;
  all?: boolean;
  timeout: number;
}

// Figma watches the development bundle. Only touch the CLI's own build, never a path from the wire.
function localBuild(root: string, trigger?: string): string {
  const file = path.join(root, "code.js");
  if (!fs.lstatSync(file).isFile()) throw new RelayProtocolError("INVALID_BUILD", "Expected a regular plugin code.js file.");
  const fd = fs.openSync(file, trigger ? "r+" : "r");
  try {
    const header = Buffer.alloc(80);
    fs.readSync(fd, header, 0, header.length, 0);
    const build = /^\/\/ Figma Relay build #(\d+)\r?\n/.exec(header.toString("utf8"))?.[1];
    if (!build || build !== fs.readFileSync(path.join(root, ".build_version"), "utf8").trim() || (trigger && build !== trigger)) {
      throw new RelayProtocolError("INVALID_BUILD", "Plugin build changed or is incomplete. Finish building before checking again.");
    }
    if (trigger) fs.futimesSync(fd, fs.fstatSync(fd).atime, new Date());
    return build;
  } finally { fs.closeSync(fd); }
}

export async function runPluginCommand(options: Options, query: Query) {
  const { command, root, all, fileKey, sessionId } = options;
  const reload = command === "plugin-reload";
  const check = command === "plugin-check";
  if (all && (sessionId || fileKey)) throw new RelayProtocolError("USAGE", "Choose --all or a single target.");
  const deadline = Date.now() + options.timeout * 1000;
  const build = localBuild(root);
  const control = (controlAction: string) => query("relay.control", { controlAction, controlPayload: {} }, deadline);
  async function list() {
    const status = await control("relay.status");
    if (!isRecord(status.gateway) || typeof status.gateway.pluginRoot !== "string" || path.relative(root, status.gateway.pluginRoot) !== "") {
      throw new RelayProtocolError("PLUGIN_ROOT_MISMATCH", "Use the CLI from the same installation as the running Relay.");
    }
    if (!isRecord(status.plugin) || !Array.isArray(status.plugin.sessions)) throw new RelayProtocolError("INVALID_RESPONSE", "Missing plugin session list.");
    return status.plugin.sessions.filter(s => s.connected && s.authenticated) as Session[];
  }
  const matches = (s: Session) => (!sessionId || sessionId === s.sessionId) && (!fileKey || fileKey === s.fileKey);
  async function inspect(s: Session) {
    const result = await query("figma.command", {
      target: { sessionId: s.sessionId, fileKey: s.fileKey }, jobType: "QUERY_PLUGIN_STATUS", job: {},
    }, deadline);
    if (result.status !== "completed" || result.fileKey !== s.fileKey || !result.build) {
      throw new RelayProtocolError("INVALID_RESPONSE", "Unexpected plugin status for " + s.sessionId);
    }
    return { sessionId: s.sessionId, fileKey: s.fileKey, fileName: s.fileName, pageName: result.pageName,
      build: String(result.build), matches: String(result.build) === build };
  }
  let sessions = reload || check ? await list() : [];
  const initial = sessions.filter(matches);
  if (reload && sessions.length > 1 && !all) {
    throw new RelayProtocolError("TARGET_AMBIGUOUS", "Reload affects the shared development bundle. Check sessions and use --all to reload every file.");
  }
  if (!initial.length && (reload || check)) throw new RelayProtocolError("TARGET_OFFLINE", "No matching session. Check sessions or wait by --file-key.");
  if (reload) {
    if (initial.some(s => !s.fileKey || !s.sessionId) || new Set(initial.map(s => s.fileKey)).size !== initial.length) {
      throw new RelayProtocolError("TARGET_AMBIGUOUS", "Reload needs one fully registered session per file. Check sessions.");
    }
    const activity = await control("relay.update.activity");
    if (activity.busy !== false || initial.some(s => s.queueLength !== 0)) {
      throw new RelayProtocolError("PLUGIN_BUSY", "Relay is busy. Wait for active work to finish before reloading.");
    }
    if (Date.now() >= deadline) throw new RelayProtocolError("TIMEOUT", "Preflight timed out before reload.");
    localBuild(root, build);
  }

  // Match replacements by file key. A transport reconnect alone preserves the original session ID.
  const oldIds = new Set(initial.map(s => s.sessionId));
  let reason = "waiting for plugin registration";
  do {
    try {
      if (!check) sessions = await list();
      const selected = reload ? sessions.filter(s => initial.some(old => old.fileKey === s.fileKey)) : sessions.filter(matches);
      if (!reload && !all && selected.length > 1) throw new RelayProtocolError("TARGET_AMBIGUOUS", "Multiple matches. Select one file or run plugin-check --all.");
      const replaced = !reload || (!sessions.some(s => oldIds.has(s.sessionId)) && initial.every(old =>
        selected.filter(s => s.fileKey === old.fileKey).length === 1));
      if (replaced && selected.length && selected.every(s => s.fileKey && s.sessionId)) {
        const results = [];
        for (const session of selected) {
          const row = await inspect(session);
          const previousSessionId = reload ? initial.find(old => old.fileKey === row.fileKey)?.sessionId : undefined;
          results.push({ ...row, previousSessionId });
        }
        const ready = results.every(row => row.matches);
        if (check || ready) {
          if (localBuild(root) !== build) throw new RelayProtocolError("INVALID_BUILD", "The build changed during verification. Run plugin-check again.");
          return { status: ready ? (reload ? "reloaded" : "ready") : "outdated", localBuild: build, sessions: results };
        }
        reason = "expected build " + build + ", observed " + results.map(row => row.build).join(", ");
      } else if (check) {
        throw new RelayProtocolError("TARGET_OFFLINE", "File identity is not registered yet. Try plugin-wait --file-key <key>.");
      } else if (reload) {
        reason = "waiting for new session IDs for " + initial.map(s => s.fileKey).join(", ");
      }
    } catch (error) {
      if (check || !(error instanceof RelayProtocolError) || !["TARGET_OFFLINE", "CONNECTION_FAILED", "CONNECTION_CLOSED", "TIMEOUT"].includes(error.code)) throw error;
      reason = error.message;
    }
    await delay(Math.min(400, Math.max(0, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new RelayProtocolError("TIMEOUT", (reload ? "Reload signalled once but unverified. " : "Plugin not ready. ") + reason + ". Check sessions and plugin-check before retrying.");
}
