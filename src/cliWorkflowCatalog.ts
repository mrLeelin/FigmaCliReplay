import type { CommandDefinition } from "./cliDiscovery.js";
import type { JsonSchema } from "./cliSchema.js";

export const workflowFlags: Record<string, JsonSchema> = {
  name: { type: "string", description: "Case-insensitive substring in the layer name." },
  text: { type: "string", description: "Case-insensitive substring in TEXT content." },
  type: { type: "string", description: "Figma node type such as TEXT or FRAME." },
  "layer-id": { type: "string", description: "Exact PSD layer ID." },
  family: { type: "string", description: "Substring filter on available font families." },
  other: { type: "string", description: "Second node ID or link in the same file." },
  nodes: { type: "string", description: "Comma-separated distinct node IDs in one file (maximum 100)." },
  format: { type: "string", description: "Comma-separated PNG,JPG,SVG,PDF formats. Default PNG." },
  out: { type: "string", description: "Output directory. Existing files will not be overwritten." },
  scale: { type: "number", minimum: 0.1, maximum: 8, default: 1, description: "Raster export scale." },
  limit: { type: "integer", minimum: 1, maximum: 50000, description: "Maximum matching nodes to return." },
  offset: { type: "integer", minimum: 0, description: "Number of matching nodes to skip." },
  apply: { type: "boolean", description: "Perform the requested write. Omit for a preview." },
  "dry-run": { type: "boolean", description: "Validate without applying." },
  action: { type: "string", description: "Recovery backup action.", enum: ["list", "restore", "delete"] },
  "backup-id": { type: "string", description: "Explicit recovery backup node ID." },
  "project-id": { type: "string", description: "Registered Unity project ID." },
  psd: { type: "string", description: "Local PSD path." },
  manifest: { type: "string", description: "Existing manifest_summary.json (prefer the renderer's final manifest)." },
  tolerance: { type: "number", minimum: 0, description: "Position tolerance in pixels. Defaults to 1 for images and 3 for text centers." },
  count: { type: "integer", minimum: 1, description: "Number of samples including the initial observation. Default 10." },
  interval: { type: "number", minimum: 0.5, maximum: 3600, description: "Seconds between samples. Default 2." },
  "on-change": { type: "string", enum: ["inspect", "export", "verify"], description: "Action on change. Default inspect." },
};

const scope = ["session-id", "file-key", "url", "timeout"];
const filter = ["node", "name", "type", "text", "layer-id", "depth", "limit", "offset"];
const file = ["node", "nodes", "out"];
const write = ["apply", "request-id"];
const body = ["payload-file", "payload"];
const node = ["node"];
const live = "Use sessions to choose a file. Multi-step commands pin that session. Node URLs select their file key.";
function entry(name: string, summary: string, options: string[], required: string[], sample: string, note: string): CommandDefinition {
  const example = (name + " " + sample).trim().replace(/(--(?:nodes|format) )([^ ]+)/g, "$1'$2'");
  return { name, summary, options: [...options, ...scope], required, usage: example + " [options]",
    examples: [example], notes: [note, live] };
}
export const workflowCommands = [
  entry("figma-search", "Search name, text, type or PSD layer ID", filter, [], "--name AUTO --type TEXT", "Filters are combined. Scope defaults to the current page. Default limit 100. Use nextOffset to continue."),
  entry("figma-tree", "Read the full hierarchy with optional filters", filter, [], "--node 12:34 --depth 6", "Flat depth-first rows include parentId, index and level. Unlimited depth by default, up to 50000 rows per command."),
  entry("figma-fonts", "List available, used, missing and substituted fonts", ["node", "family", "limit", "offset"], [], "--node 12:34", "Checks all ranges of TEXT nodes. Substitution is inferred only where PSD source metadata is present."),
  entry("figma-effects", "List or edit shadows and blur effects", [...node, ...body, ...write], node, "--node 12:34", 'Optional payload: {"action":"add","effect":{"type":"INNER_SHADOW","color":"#000000","opacity":0.49,"offset":{"x":0,"y":6},"radius":3}}. update/remove require a zero-based index. Add --apply to write.'),
  entry("figma-diff", "Compare node properties, hierarchy and rendered pixels", ["node", "other", "out"], ["node", "other"], "--node 12:34 --other 12:35", "Matches descendants by sibling index path. Exports a PNG difference and JSON report."),
  entry("figma-compare", "Compare PSD composite or reference image with a Figma node", ["node", "psd", "out"], ["node", "psd"], "--node 12:34 --psd panel.psd", "Uses the Photoshop saved composite or a PNG reference. Reports size differences without rescaling."),
  entry("figma-export", "Batch export PNG, JPG, SVG and PDF", [...file, "format", "scale"], [], "--nodes 12:34,12:35 --format PNG,SVG --out exports", "Choose --node or --nodes. Scale applies to PNG/JPG. Each output is limited to 32 MiB."),
  entry("figma-nine-slice", "Infer borders and create nine or three slices", [...node, ...body, ...write], node, "--node 12:34", 'Current page. Optional {"border":{"left":8,"right":8,"top":8,"bottom":8}}. --apply wraps or updates the source in place.'),
  entry("figma-merge-images", "Merge ordered image layers into a new image", ["nodes", ...write], ["nodes"], "--nodes 12:34,12:35", "Current page. Previews stacking order. --apply adds a merged image beside the originals."),
  entry("figma-export-psd", "Export explicit Figma layers to a PSD file", [...file, "scale"], [], "--node 12:34 --out exports", "Current page. Choose --node or --nodes. Reuses staged PSD assembly. Optional --out also copies the PSD and index."),
  entry("figma-export-html", "Export a standalone layered HTML file", file, [], "--node 12:34 --out exports", "Current page. Choose --node or --nodes. Uses the export panel's HTML motion template."),
  entry("figma-export-unity-text", "Export a TextMeshPro style or sync it to Unity selection", ["node", "out", "project-id", ...write], node, "--node 12:34", "Current page. Exports style JSON. To update Unity's selected text, explicitly pass --project-id and --apply."),
  entry("figma-backups", "List, restore or delete cleanup recovery backups", ["node", "action", "backup-id", ...write], [], "--action list", "Current page. restore replaces --node from --backup-id. delete removes --backup-id. Writes require --apply."),
  entry("psd-import", "Import a local PSD with chunked transfer", ["psd", "node", "request-id", "detach"], ["psd"], "--psd panel.psd --node 12:34", "Writes a new root in the specified frame or the current page. Up to 1 GiB. --detach returns the task ID. Never repeat an uncertain submission."),
  entry("psd-preview", "Preview an incremental update from a local PSD", ["psd", "node", "request-id", "detach"], ["psd", "node"], "--psd panel.psd --node 12:34", "Target a FRAME or COMPONENT from an earlier import. Does not apply the preview. Use psd-wait after --detach."),
  entry("psd-verify", "Audit PSD layers, positions, text, fonts, strokes and shadows", ["node", "psd", "manifest", "out", "tolerance"], node, "--psd panel.psd --node 12:34", "Supply --psd or --manifest. Match by PSD layer ID. Inspect result.passed and issues even when the command succeeds."),
  entry("figma-batch", "Preflight or apply a transactional batch with rollback", [...body, ...write, "dry-run", "assets-file"], [], "--payload-file edits.json --dry-run", "Uses FIGMA_APPLY_EDITS. See its schema for supported edits. Defaults to dry-run. Writes require --apply."),
  entry("figma-doctor", "Diagnose Relay, plugin builds, Python, Photoshop and Unity", ["project-id"], [], "", "Read-only. Reports unavailable services without starting applications. Optional --project-id narrows Unity checks."),
  entry("figma-watch", "Observe node changes and optionally export or verify", ["node", "count", "interval", "on-change", "psd", "manifest", "out", "format", "scale"], node, "--node 12:34 --count 10 --interval 2 --on-change inspect", "Finite polling. Reports changes since sample 1. Use --on-change verify with a PSD or manifest, or export with --format."),
];
