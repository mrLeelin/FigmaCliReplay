#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { WebSocket } from "ws";

import { DEFAULT_HOST, DEFAULT_PORT, LOCAL_DIR, PLUGIN_ROOT, SERVER_VERSION } from "./config.js";
import { runPluginCommand } from "./cliPlugin.js";
import { workflowCommands, workflowFlags } from "./cliWorkflowCatalog.js";
import { runWorkflow } from "./cliWorkflows.js";
import { getLoggingRuntime } from "./logging/loggingRuntime.js";
import type { OperationScope } from "./logging/operationScope.js";
import { RELAY_CLI_PATH, RELAY_PROTOCOL_VERSION, RelayProtocolError } from "./relayProtocol.js";
import { isRecord } from "./utils.js";
import { commandDefinitions, describeEntry, executionCommandNames, listEntries, renderCatalog, renderDescription, renderHelp } from "./cliDiscovery.js";

function parseNodeTarget(value?: string, fileKey?: string) {
  if (!value) throw new RelayProtocolError("USAGE", "--node requires a node ID or Figma design URL.");
  let nodeId = value;
  if (value.startsWith("https://")) {
    const url = new URL(value);
    const key = /^\/(?:design|file)\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(url.pathname)?.[1];
    if (!key || !["www.figma.com", "figma.com"].includes(url.host) || url.username || url.password || url.searchParams.getAll("node-id").length !== 1) {
      throw new RelayProtocolError("USAGE", "Expected a Figma design URL with one node-id.");
    }
    if (fileKey && key !== fileKey) throw new RelayProtocolError("USAGE", "--file-key conflicts with the Figma URL.");
    fileKey = key;
    nodeId = url.searchParams.get("node-id")!;
  }
  nodeId = nodeId.replace(/(\d+)-(\d+)/g, "$1:$2");
  if (!/^I?-?\d+:\d+(;-?\d+:\d+)*$/.test(nodeId)) throw new RelayProtocolError("USAGE", "Invalid Figma node ID.");
  return { nodeId, fileKey };
}

async function main(): Promise<void> {
  const logging = getLoggingRuntime();
  const logger = logging.logger("relay-cli");
  const operation = logger.startOperation("cli.command", "Run project CLI command");
  try {
    operation.step("validate", "Validate CLI arguments");
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        ...Object.fromEntries(Object.entries(workflowFlags).map(([flag, schema]) => [flag, { type: schema.type === "boolean" ? "boolean" : "string" }])),
        help: { type: "boolean" }, url: { type: "string" }, timeout: { type: "string" },
        "session-id": { type: "string" }, "file-key": { type: "string" },
        all: { type: "boolean" }, node: { type: "string" }, depth: { type: "string" },
        detach: { type: "boolean" }, "task-id": { type: "string" },
        "request-id": { type: "string" },
        "job-type": { type: "string" }, payload: { type: "string" },
        "payload-file": { type: "string" },
        "assets-file": { type: "string" },
        json: { type: "boolean" }, kind: { type: "string" }, search: { type: "string" },
      },
    });
    const command = positionals[0];
    if (values.help || command === "help" || command === "describe" || command === "commands" || !positionals.length) {
      const isNamedQuery = command === "help" || command === "describe";
      if (positionals.length > (isNamedQuery ? 2 : 1)) throw new RelayProtocolError("USAGE", "Unexpected arguments. Use figma-relay --help.");
      if (command === "describe" && !values.help && !positionals[1]) throw new RelayProtocolError("USAGE", "describe requires a name. Run figma-relay commands to discover operations.");
      let name: string | undefined = isNamedQuery && !values.help ? positionals[1] : command;
      if (command === "help" && !positionals[1]) name = undefined;
      if (values.help && values["job-type"] && ["control", "figma-command"].includes(command)) {
        name = values["job-type"];
        const entry = describeEntry(name);
        if (entry.kind !== (command === "control" ? "control" : "figma")) throw new RelayProtocolError("USAGE", `Operation '${name}' does not belong to ${command}. Use figma-relay describe ${name}.`);
      }
      const catalogQuery = command === "commands" && !values.help;
      const result = catalogQuery
        ? (values.json ? listEntries(values.kind, values.search) : renderCatalog(values.kind, values.search))
        : name ? (values.json ? describeEntry(name) : renderDescription(name))
          : values.json ? listEntries() : renderHelp();
      logger.writeProtocolOutput(result);
      operation.succeed("CLI discovery displayed");
      return;
    }
    if (positionals.length !== 1 || !executionCommandNames.includes(positionals[0])) {
      throw new RelayProtocolError("USAGE", "Expected a supported Relay CLI command. Use --help for options.");
    }
    if (values.kind !== undefined || values.search !== undefined) throw new RelayProtocolError("USAGE", "--kind and --search are discovery options; use commands.");
    const pluginCommand = command.startsWith("plugin-");
    const workflow = workflowCommands.some(entry => entry.name === command);
    const nodeCommand = command === "figma-inspect" || command === "figma-screenshot";
    if ((pluginCommand || nodeCommand || workflow) && [values["session-id"], values["file-key"]].some(id => id !== undefined && !id.trim())) {
      throw new RelayProtocolError("USAGE", "Target IDs cannot be empty.");
    }
    const definition = commandDefinitions.find(entry => entry.name === command)!;
    for (const flag of Object.keys(values)) {
      if ((workflow || pluginCommand || nodeCommand || Object.hasOwn(workflowFlags, flag) || ["all", "node", "depth"].includes(flag)) && flag !== "json" && !definition.options.includes(flag)) {
        throw new RelayProtocolError("USAGE", command + " does not support --" + flag);
      }
    }
    if (nodeCommand) {
      const target = parseNodeTarget(values.node, values["file-key"]);
      values["file-key"] = target.fileKey;
      if (values.depth !== undefined && !/^[0-3]$/.test(values.depth)) throw new RelayProtocolError("USAGE", "--depth must be 0 to 3.");
      values["job-type"] = definition.operation;
      values.payload = JSON.stringify(command === "figma-inspect" ? { nodeIds: [target.nodeId], depth: Number(values.depth ?? 1) }
        : { target: { nodeId: target.nodeId } });
      positionals[0] = "figma-command";
    }
    if (!workflow && (positionals[0].startsWith("task-") || positionals[0].startsWith("psd-")) && !values["task-id"]) throw new RelayProtocolError("USAGE", "--task-id is required.");
    if (!workflow && positionals[0].startsWith("psd-")) {
      if (values.payload || values["payload-file"] || values["job-type"]) throw new RelayProtocolError("USAGE", "PSD status commands use --task-id, not a job payload.");
      values["job-type"] = "psd.import." + (positionals[0] === "psd-status" ? "get" : positionals[0] === "psd-wait" ? "wait" : "cancel");
      values.payload = JSON.stringify({ taskId: values["task-id"] });
      positionals[0] = "control";
    }
    for (const id of [values["task-id"], values["request-id"]]) {
      if (id !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new RelayProtocolError("USAGE", "Invalid task or request ID.");
    }
    const aliases: Record<string, string> = { "figma-status": "QUERY_PLUGIN_STATUS", "figma-children": "QUERY_NODE_CHILDREN", "figma-components": "COLLECT_COMPONENTS", "figma-pages": "QUERY_FIGMA_PAGES" };
    const aliasJobType = aliases[positionals[0]];
    if (values.payload && values["payload-file"]) throw new RelayProtocolError("USAGE", "Choose --payload or --payload-file.");
    if (values["payload-file"]) values.payload = fs.readFileSync(values["payload-file"], "utf8").replace(/^\uFEFF/, "");
    if (positionals[0] === "control" && (!values["job-type"] || !values.payload)) throw new RelayProtocolError("USAGE", "control requires --job-type as control action and --payload JSON.");
    if ((positionals[0] === "figma-command" && (!values["job-type"] || !values.payload)) || (aliasJobType && positionals[0] === "figma-children" && !values.payload)) {
      throw new RelayProtocolError("USAGE", "This command requires --payload JSON.");
    }
    let job: Record<string, unknown> | undefined;
    if (values.payload) {
      try { const parsed = JSON.parse(values.payload); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(); job = parsed; }
      catch { throw new RelayProtocolError("USAGE", "--payload must be a JSON object."); }
    }
    const timeout = Number(values.timeout ?? (workflow ? 120 : 15));
    let assetPaths: Record<string, string> | undefined;
    if (values["assets-file"]) {
      try {
        const parsed = JSON.parse(fs.readFileSync(values["assets-file"], "utf8").replace(/^\uFEFF/, ""));
        if (!isRecord(parsed) || Object.values(parsed).some((value) => typeof value !== "string")) throw new Error();
        assetPaths = parsed as Record<string, string>;
      } catch { throw new RelayProtocolError("USAGE", "--assets-file must contain an asset ID to path JSON object."); }
    }
    if (!Number.isFinite(timeout) || timeout < 0.1 || timeout > 120) throw new RelayProtocolError("USAGE", "--timeout must be between 0.1 and 120 seconds.");
    const url = new URL(values.url ?? `ws://${DEFAULT_HOST}:${DEFAULT_PORT}${RELAY_CLI_PATH}`);
    if (url.protocol !== "ws:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.pathname !== RELAY_CLI_PATH || url.username || url.password || url.search || url.hash) {
      throw new RelayProtocolError("USAGE", "--url must be a local ws:// host with path /relay and no credentials or query.");
    }
    const tokenPath = process.env.FIGMA_RELAY_TOKEN_FILE ?? path.join(LOCAL_DIR, "admin-token.txt");
    const token = process.env.FIGMA_RELAY_TOKEN || (fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, "utf8").trim() : "");
    if (workflow) {
      const result = await runWorkflow(definition, values, job, assetPaths, parseNodeTarget, async (action, payload, requestId: string = randomUUID()) => {
        const request = { type: "relay.request", requestId, operationId: operation.operationId, action, payload: { ...payload, timeout } };
        operation.step("request-workflow", "Execute workflow step", { action, requestId, command });
        const response = await callRelay(url.toString(), token, request, timeout, operation).catch(error => {
          const code = error instanceof RelayProtocolError ? error.code : "CLI_ERROR";
          throw new RelayProtocolError(code, String(error.message || error) + " [requestId=" + requestId + "]", error);
        });
        if (response.ok !== true || !isRecord(response.result)) {
          const error = isRecord(response.error) ? response.error : {};
          throw new RelayProtocolError(String(error.code || "QUERY_FAILED"), String(error.message || "Invalid Relay response") + " [requestId=" + requestId + "]");
        }
        return response.result;
      });
      logger.writeProtocolOutput({ ok: true, operationId: operation.operationId, result });
      operation.succeed("Workflow completed", { command });
      return;
    }
    if (pluginCommand) {
      const result = await runPluginCommand({ command, root: PLUGIN_ROOT, timeout, all: values.all,
        sessionId: values["session-id"], fileKey: values["file-key"] }, async (action, payload, deadline) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new RelayProtocolError("TIMEOUT", "Plugin command deadline reached.");
        const seconds = Math.max(0.1, Math.min(timeout, remaining / 1000));
        const request = { type: "relay.request", operationId: operation.operationId, requestId: randomUUID(),
          action, payload: { ...payload, timeout: seconds } };
        const response = await callRelay(url.toString(), token, request, seconds, operation, remaining);
        if (response.ok !== true || !isRecord(response.result)) {
          const error = isRecord(response.error) ? response.error : {};
          throw new RelayProtocolError(String(error.code || "QUERY_FAILED"), String(error.message || "Invalid plugin response."));
        }
        return response.result;
      });
      logger.writeProtocolOutput({ ok: true, operationId: operation.operationId, result });
      operation.succeed("Plugin command completed", { command, status: result.status });
      return;
    }
    if (positionals[0] === "serve") {
      // 长驻模式：一个进程 + 一条连接处理多轮请求，消除每命令一次进程启动与握手。
      operation.step("serve", "Serve requests from stdin over one Relay connection", { url: url.toString() });
      const served = await runCliServe(url.toString(), token, timeout, (value) => logger.writeProtocolOutput(value));
      operation.succeed("CLI serve loop completed", { requests: served });
      return;
    }
    const action = positionals[0] === "sessions" ? "relay.sessions"
      : positionals[0] === "selection" ? "figma.selection"
        : ["figma-status", "figma-children", "figma-components", "figma-pages", "figma-command"].includes(positionals[0]) ? "figma.command"
          : positionals[0] === "control" ? "relay.control"
          : positionals[0] === "task-status" ? "task.status" : positionals[0] === "task-wait" ? "task.wait" : "task.cancel";
    const request = {
      type: "relay.request", requestId: values["request-id"] ?? randomUUID(), operationId: operation.operationId,
      action,
      payload: {
        timeout,
        detach: values.detach === true,
        taskId: values["task-id"],
        target: { sessionId: values["session-id"], fileKey: values["file-key"] },
        jobType: aliasJobType || values["job-type"], job: job || {},
        assetPaths,
        controlAction: positionals[0] === "control" ? values["job-type"] : undefined,
        controlPayload: positionals[0] === "control" ? job : undefined,
      },
    };
    operation.step("connect", "Connect to local Relay", { action: request.action, requestId: request.requestId });
    const response = await callRelay(url.toString(), token, request, timeout, operation);
    if (response.ok !== true) {
      const error = isRecord(response.error) ? response.error : {};
      throw new RelayProtocolError(String(error.code || "QUERY_FAILED"), String(error.message || "Relay request failed"));
    }
    operation.succeed("CLI command completed", { requestId: request.requestId });
    logger.writeProtocolOutput(response);
  } catch (error) {
    const nativeCode = error instanceof Error && "code" in error ? String(error.code) : "";
    const code = error instanceof RelayProtocolError ? error.code
      : nativeCode.startsWith("ERR_PARSE_ARGS") || nativeCode === "ERR_INVALID_URL" ? "USAGE" : "CLI_ERROR";
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined;
    operation.fail(error, "CLI command failed", {
      code, attempt: 1, maxAttempts: 1,
      ...(cause ? { originalError: { name: cause.name, message: cause.message, code: "code" in cause ? cause.code : undefined, stack: cause.stack } } : {}),
    });
    logger.writeProtocolOutput({ ok: false, operationId: operation.operationId, error: { code, message: error instanceof Error ? error.message : String(error) } });
    process.exitCode = code === "USAGE" ? 2 : 1;
  } finally {
    await logging.close();
  }
}

interface ServePending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * 长驻模式：stdin 每行一个请求，stdout 每行一个响应，全程复用同一条 Relay 连接。
 * 调用方（AI 包装脚本/批处理）因此不必为每条命令付一次进程启动 + 一次 WS 握手。
 */
async function runCliServe(
  url: string, token: string, defaultTimeout: number, emit: (value: unknown) => void,
): Promise<number> {
  const socket = new WebSocket(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, handshakeTimeout: 5_000 });
  const pending = new Map<string, ServePending>();
  const failAll = (error: Error): void => {
    for (const [requestId, entry] of pending) {
      pending.delete(requestId);
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  };
  socket.on("message", (raw) => {
    let message: unknown;
    try { message = JSON.parse(String(raw)); } catch { return; }
    if (!isRecord(message) || message.type !== "relay.response") return;
    const requestId = String(message.requestId || "");
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.resolve(message);
  });
  socket.on("close", () => failAll(new RelayProtocolError("CONNECTION_CLOSED", "Relay connection closed.")));
  socket.on("error", (error) => failAll(new RelayProtocolError("CONNECTION_FAILED", error.message, error)));

  await awaitCliHandshake(socket);
  emit({ type: "serve.ready", url });

  const reader = createInterface({ input: process.stdin });
  let served = 0;
  try {
    for await (const rawLine of reader) {
      const line = rawLine.trim();
      if (!line) continue;
      // 顺序处理：stdout 的顺序与 stdin 一致，调用方无需自行配对。
      emit(await serveOneLine(socket, pending, line, defaultTimeout));
      served += 1;
    }
  } finally {
    reader.close();
    socket.terminate();
  }
  emit({ type: "serve.closed", requests: served });
  return served;
}

function awaitCliHandshake(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new RelayProtocolError("TIMEOUT", "Relay handshake timed out.")), 10_000);
    const onMessage = (raw: unknown): void => {
      let message: unknown;
      try { message = JSON.parse(String(raw)); } catch { return; }
      if (!isRecord(message)) return;
      if (message.type === "relay.error") {
        clearTimeout(timer);
        socket.off("message", onMessage);
        const error = isRecord(message.error) ? message.error : {};
        reject(new RelayProtocolError(String(error.code || "PROTOCOL_ERROR"), String(error.message || "Relay rejected connection")));
        return;
      }
      if (message.type !== "relay.ready") return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      if (message.protocolVersion !== RELAY_PROTOCOL_VERSION || message.serverVersion !== SERVER_VERSION) {
        reject(new RelayProtocolError("UPGRADE_REQUIRED", "Upgrade the CLI and Relay together to matching versions."));
        return;
      }
      resolve();
    };
    socket.on("message", onMessage);
    socket.once("open", () => socket.send(JSON.stringify({
      type: "relay.hello", role: "cli", protocolVersion: RELAY_PROTOCOL_VERSION, clientVersion: SERVER_VERSION,
    })));
    socket.once("error", (error) => { clearTimeout(timer); reject(new RelayProtocolError("CONNECTION_FAILED", error.message, error)); });
    socket.once("close", () => { clearTimeout(timer); reject(new RelayProtocolError("CONNECTION_CLOSED", "Relay closed the CLI connection during handshake.")); });
  });
}

async function serveOneLine(
  socket: WebSocket, pending: Map<string, ServePending>, line: string, defaultTimeout: number,
): Promise<Record<string, unknown>> {
  let spec: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed)) throw new Error("line must be a JSON object");
    spec = parsed;
  } catch (error) {
    return { ok: false, error: { code: "USAGE", message: "Invalid request line: " + (error instanceof Error ? error.message : String(error)) } };
  }
  const action = typeof spec.action === "string" ? spec.action : "";
  if (!action) return { ok: false, error: { code: "USAGE", message: "Request line requires an action." } };
  const requestId = typeof spec.requestId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(spec.requestId) ? spec.requestId : randomUUID();
  const timeout = typeof spec.timeout === "number" && spec.timeout >= 0.1 && spec.timeout <= 120 ? spec.timeout : defaultTimeout;
  const payload: Record<string, unknown> = isRecord(spec.payload) ? { ...spec.payload } : {};
  if (payload.timeout === undefined) payload.timeout = timeout;
  try {
    const response = await sendServeRequest(socket, pending, {
      type: "relay.request", requestId, operationId: randomUUID(), action, payload,
    }, timeout);
    if (response.ok !== true) {
      const error = isRecord(response.error) ? response.error : {};
      return { requestId, ok: false, error: { code: String(error.code || "QUERY_FAILED"), message: String(error.message || "Relay request failed") } };
    }
    return { requestId, ok: true, result: response.result };
  } catch (error) {
    return {
      requestId, ok: false,
      error: {
        code: error instanceof RelayProtocolError ? error.code : "CLI_ERROR",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

function sendServeRequest(
  socket: WebSocket, pending: Map<string, ServePending>, request: Record<string, unknown>, timeout: number,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const requestId = String(request.requestId);
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new RelayProtocolError("TIMEOUT", "Relay response timed out."));
    }, timeout * 1000 + 5_000);
    pending.set(requestId, { resolve, reject, timer });
    try {
      socket.send(JSON.stringify(request));
    } catch (error) {
      pending.delete(requestId);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function callRelay(
  url: string, token: string, request: { requestId: string; operationId: string }, timeout: number, operation: OperationScope,
  timeoutMs = timeout * 1000 + 5_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, handshakeTimeout: 5_000 });
    let settled = false;
    let ready = false;
    const timer = setTimeout(() => finish(new RelayProtocolError("TIMEOUT", "Relay response timed out.")), timeoutMs);
    function finish(error?: Error, result?: Record<string, unknown>): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.terminate();
      if (error) reject(error);
      else resolve(result!);
    }
    socket.on("open", () => {
      operation.step("handshake", "Negotiate CLI protocol");
      socket.send(JSON.stringify({ type: "relay.hello", role: "cli", protocolVersion: RELAY_PROTOCOL_VERSION, clientVersion: SERVER_VERSION }));
    });
    socket.on("message", (raw) => {
      let message: unknown;
      try { message = JSON.parse(String(raw)); } catch { finish(new RelayProtocolError("INVALID_RESPONSE", "Relay returned invalid JSON.")); return; }
      if (!isRecord(message)) { finish(new RelayProtocolError("INVALID_RESPONSE", "Relay returned an invalid message.")); return; }
      if (message.type === "relay.error") {
        const error = isRecord(message.error) ? message.error : {};
        finish(new RelayProtocolError(String(error.code || "PROTOCOL_ERROR"), String(error.message || "Relay rejected connection")));
      } else if (message.type === "relay.ready" && !ready) {
        if (message.protocolVersion !== RELAY_PROTOCOL_VERSION || message.serverVersion !== SERVER_VERSION) {
          finish(new RelayProtocolError("UPGRADE_REQUIRED", "Upgrade the CLI and Relay together to matching versions."));
          return;
        }
        ready = true;
        operation.step("request", "Send CLI request", { requestId: request.requestId });
        socket.send(JSON.stringify(request));
      } else if (ready && message.type === "relay.event" && message.requestId === request.requestId && message.operationId === request.operationId) {
        const status = isRecord(message.result) ? message.result : {};
        operation.step("task-status", "Task state updated", { taskId: status.requestId, status: status.status, sequence: message.sequence });
      } else if (ready && message.type === "relay.response" && message.requestId === request.requestId && message.operationId === request.operationId) {
        finish(undefined, message);
      } else {
        finish(new RelayProtocolError("INVALID_RESPONSE", "Relay response does not match the active request."));
      }
    });
    socket.on("error", (error) => {
      const code = "code" in error ? String(error.code) : "";
      const pressure = ["ENOBUFS", "EADDRINUSE", "10055", "10048"].includes(code);
      finish(new RelayProtocolError("CONNECTION_FAILED", pressure
        ? `Local TCP resource pressure prevented the client connection: ${error.message}` : error.message, error));
    });
    socket.on("close", () => finish(new RelayProtocolError("CONNECTION_CLOSED", "Relay connection closed before the result arrived.")));
    socket.on("unexpected-response", (_request, response) => {
      response.resume();
      finish(new RelayProtocolError(response.statusCode === 403 ? "FORBIDDEN" : "UPGRADE_REQUIRED", `Relay rejected the CLI endpoint (HTTP ${response.statusCode}). Check credentials and matching versions.`));
    });
  });
}

void main();
