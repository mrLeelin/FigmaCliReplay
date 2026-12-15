---
name: figma-relay
description: Operate the local Figma Relay plugin through the figma-relay CLI. Use for Figma Relay requests, reading the current Figma selection, inspecting or editing local Figma nodes, hierarchy cleanup, and PSD or Unity Prefab transfers through the connected plugin. 通过本机插件读取或修改 Figma 时使用。
---

# Figma Relay

Use the installed `figma-relay` command from any working directory. If the command is unavailable or project workflow paths are needed, read [installation details](references/installation.md) for this installation's CLI path and repository root.

1. Run `figma-relay --help`, then `figma-relay commands --search <topic> --json` to locate the operation. Use `--kind figma` or `--kind control` to narrow the catalog.
2. Read `figma-relay describe <operation> --json`. It supplies the entry point, payload JSON Schema, example arguments, constraints and implementation source. Keep schemas in the CLI rather than memorizing operation names or guessing payload fields.
3. Run `figma-relay sessions` for Figma operations. Match the user's file/node target and pass the resolved `--session-id`; use `selection` only when the user intends the current selection. Multiple sessions require explicit disambiguation.
4. Execute the authorized operation. In PowerShell, save the payload as UTF-8 JSON and use `--payload-file`; pass Figma routing with `--session-id` / `--file-key`, outside the payload. Follow the specialized project workflow referenced by the operation's notes for cleanup, PSD or Prefab work.
5. Inspect the JSON result and task status. Successful submission is not completion. After a timeout or uncertain write result, query the original task ID before resubmitting. Report returned artifacts and verification evidence.

For one node, discover `figma-inspect --node <id-or-url>` and `figma-screenshot --node <id-or-url>`. Inspect reports shadow effects. After a development build, use `plugin-wait --file-key <key>` and reuse its new session ID. Use `plugin-check --all` to compare live and local builds. When a reload is needed, use `plugin-reload` before considering desktop automation. It touches the shared bundle timestamp and requires development auto-reload. Multiple sessions require explicit `--all` and all watching instances can restart. Check sessions and task activity first. If verification times out, reconcile with `sessions` and `plugin-check --all` before retrying.

Use `figma-search`, `figma-tree` and `figma-fonts` to locate and audit nodes, `figma-diff` for a pair of nodes, and `figma-watch` for bounded change monitoring. For PSD files, `psd-import` creates a new root, `psd-preview` shows pending changes, `psd-verify` checks imported layers against the final manifest or PSD, and `figma-compare` outputs pixel differences. Check both task status and report fields. Use `figma-doctor` for read-only connection diagnostics.

Discover `figma-export`, `figma-export-psd`, `figma-export-html` and `figma-export-unity-text` for explicit node exports. Unity writes need both a target project and `--apply`. For `figma-effects`, `figma-nine-slice`, `figma-merge-images`, `figma-batch` and `figma-backups`, review the preview before using `--apply` within the user's authorized scope. Restoring a backup replaces the specified root. After a timeout, inspect the original request or task ID before retrying.

Help and discovery are offline. Business commands require an independently running Relay and the relevant plugin/Editor connection. A connection error should include the exact failed command and error; service lifecycle is managed outside this skill. Workflow gates and the user's requested scope still apply.
