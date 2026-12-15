import { z } from "zod";

/** 通用设计编辑 job 由 Relay 在派发前严格校验。 */
export const FIGMA_INSPECT_NODES = "FIGMA_INSPECT_NODES";
export const FIGMA_APPLY_EDITS = "FIGMA_APPLY_EDITS";
export const FIGMA_CONVERT_NODE_TO_COMPONENT = "FIGMA_CONVERT_NODE_TO_COMPONENT";
export const FIGMA_CONVERT_NODES_TO_COMPONENTS = "FIGMA_CONVERT_NODES_TO_COMPONENTS";
export const FIGMA_MANAGE_COMPONENT = "FIGMA_MANAGE_COMPONENT";

export const MAX_INSPECT_NODE_IDS = 50;
export const MAX_EDITS_PER_BATCH = 100;

const figmaNodeId = z.string().regex(/^I?-?\d+:\d+(;-?\d+:\d+)*$/, "invalid Figma node id");
const nodeName = z.string().trim().min(1).max(200);
const tempId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "invalid tempId");
/** 写入目标：真实节点 ID，或同批 create 操作产生的 temp:<tempId>。 */
const nodeRef = z.union([figmaNodeId, z.string().regex(/^temp:[A-Za-z0-9_-]{1,64}$/, "invalid temp reference")]);
const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "color must be #RRGGBB");
const unit = z.number().finite().min(0).max(1);
const size = z.number().finite().min(0.01).max(100000);
const coordinate = z.number().finite().min(-1000000).max(1000000);
const spacing = z.number().finite().min(0).max(10000);
const transformRow = z.array(coordinate).min(3).max(3);
const gradientStop = z.object({
  position: unit,
  color: z.object({ r: unit, g: unit, b: unit, a: unit }).strict(),
}).strict();
const fontStyleFields = {
  fontFamily: z.string().trim().min(1).max(200).optional(),
  fontStyle: z.string().trim().min(1).max(100).optional(),
};

const padding = z.union([
  spacing,
  z.object({ top: spacing.optional(), right: spacing.optional(), bottom: spacing.optional(), left: spacing.optional() }).strict(),
]);

/** bindVariable 允许绑定的字段：仅限数值/颜色类布局与外观属性。 */
export const BINDABLE_FIELDS = [
  "fills", "strokes", "itemSpacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "cornerRadius", "opacity", "width", "height", "strokeWeight",
] as const;

const editOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("setFill"), nodeId: nodeRef, color: hexColor, opacity: unit.optional() }).strict(),
  z.object({
    op: z.literal("setLinearGradientFill"), nodeId: nodeRef,
    transform: z.array(transformRow).min(2).max(2),
    stops: z.array(gradientStop).min(2).max(32),
    opacity: unit.optional(),
  }).strict(),
  z.object({
    op: z.literal("setImageFill"), nodeId: figmaNodeId,
    assetId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/, "invalid image asset ID"),
    bounds: z.object({ x: coordinate, y: coordinate, width: size, height: size }).strict().optional(),
  }).strict(),
  z.object({ op: z.literal("setStroke"), nodeId: nodeRef, color: hexColor, weight: z.number().finite().min(0).max(100).optional() }).strict(),
  z.object({ op: z.literal("setCornerRadius"), nodeId: nodeRef, radius: z.number().finite().min(0).max(10000) }).strict(),
  z.object({ op: z.literal("setOpacity"), nodeId: nodeRef, opacity: unit }).strict(),
  z.object({ op: z.literal("setVisible"), nodeId: nodeRef, visible: z.boolean() }).strict(),
  z.object({ op: z.literal("rename"), nodeId: nodeRef, name: nodeName }).strict(),
  z.object({ op: z.literal("setText"), nodeId: nodeRef, characters: z.string().max(5000) }).strict(),
  z.object({
    op: z.literal("setTextStyle"), nodeId: nodeRef,
    fontSize: z.number().finite().min(1).max(1000).optional(),
    ...fontStyleFields,
    align: z.enum(["LEFT", "CENTER", "RIGHT", "JUSTIFIED"]).optional(),
  }).strict(),
  z.object({
    op: z.literal("setAutoLayout"), nodeId: nodeRef,
    mode: z.enum(["NONE", "HORIZONTAL", "VERTICAL"]),
    itemSpacing: spacing.optional(),
    padding: padding.optional(),
    primaryAlign: z.enum(["MIN", "CENTER", "MAX", "SPACE_BETWEEN"]).optional(),
    counterAlign: z.enum(["MIN", "CENTER", "MAX", "BASELINE"]).optional(),
    sizing: z.object({ primary: z.enum(["FIXED", "AUTO"]).optional(), counter: z.enum(["FIXED", "AUTO"]).optional() }).strict().optional(),
  }).strict(),
  z.object({
    op: z.literal("setLayoutSizing"), nodeId: nodeRef,
    horizontal: z.enum(["FIXED", "HUG", "FILL"]).optional(),
    vertical: z.enum(["FIXED", "HUG", "FILL"]).optional(),
  }).strict(),
  z.object({
    op: z.literal("createFrame"), parentId: nodeRef, tempId,
    name: nodeName, width: size, height: size,
    x: coordinate.optional(), y: coordinate.optional(), index: z.number().int().min(0).max(100000).optional(),
  }).strict(),
  z.object({
    op: z.literal("createText"), parentId: nodeRef, tempId,
    characters: z.string().max(5000), fontSize: z.number().finite().min(1).max(1000).optional(), ...fontStyleFields,
    x: coordinate.optional(), y: coordinate.optional(), index: z.number().int().min(0).max(100000).optional(),
  }).strict(),
  z.object({
    op: z.literal("createInstance"), parentId: nodeRef, tempId, componentId: figmaNodeId,
    x: coordinate.optional(), y: coordinate.optional(), index: z.number().int().min(0).max(100000).optional(),
  }).strict(),
  z.object({
    op: z.literal("setInstanceProperties"), nodeId: nodeRef,
    properties: z.record(z.string().min(1).max(200), z.union([z.string().max(5000), z.boolean()])).refine((value) => Object.keys(value).length > 0 && Object.keys(value).length <= 50, "properties must have 1-50 entries"),
  }).strict(),
  z.object({
    op: z.literal("bindVariable"), nodeId: nodeRef, field: z.enum(BINDABLE_FIELDS),
    variableId: z.string().regex(/^VariableID:[A-Za-z0-9:/_-]{1,200}$/, "invalid variableId"),
  }).strict(),
]);

export type FigmaEditOp = z.infer<typeof editOp>;

/** 每种 op 实际写入的属性键，用于拒绝同批内对同一节点同一属性的重复修改。 */
function touchedKeys(edit: FigmaEditOp): string[] {
  switch (edit.op) {
    case "setFill": case "setLinearGradientFill": return ["fills"];
    case "setImageFill":
      return ["fills", "boundVariable:fills", ...(edit.bounds ? ["boundVariable:width", "boundVariable:height"] : [])];
    case "setStroke": return ["strokes", ...(edit.weight === undefined ? [] : ["strokeWeight"])];
    case "setCornerRadius": return ["cornerRadius"];
    case "setOpacity": return ["opacity"];
    case "setVisible": return ["visible"];
    case "rename": return ["name"];
    case "setText": return ["characters"];
    case "setTextStyle": return [
      ...(edit.fontSize === undefined ? [] : ["fontSize"]),
      ...(edit.fontFamily || edit.fontStyle ? ["fontName"] : []),
      ...(edit.align ? ["textAlignHorizontal"] : []),
    ];
    case "setAutoLayout": return ["layoutMode"];
    case "setLayoutSizing": return [...(edit.horizontal ? ["layoutSizingHorizontal"] : []), ...(edit.vertical ? ["layoutSizingVertical"] : [])];
    case "setInstanceProperties": return Object.keys(edit.properties).map((key) => "componentProperty:" + key);
    case "bindVariable": return ["boundVariable:" + edit.field];
    default: return [];
  }
}

export const figmaApplyEditsJobSchema = z.object({
  type: z.literal(FIGMA_APPLY_EDITS),
  dryRun: z.boolean().default(false),
  edits: z.array(editOp).min(1).max(MAX_EDITS_PER_BATCH),
}).strict().superRefine((job, context) => {
  const created = new Set<string>();
  const touched = new Map<string, number>();
  job.edits.forEach((edit, index) => {
    const references = "nodeId" in edit ? [edit.nodeId] : [edit.parentId];
    for (const reference of references) {
      if (reference.startsWith("temp:") && !created.has(reference.slice(5))) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["edits", index], message: `references ${reference} before it is created in this batch` });
      }
    }
    if ("tempId" in edit) {
      if (created.has(edit.tempId)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["edits", index, "tempId"], message: `duplicate tempId ${edit.tempId}` });
      created.add(edit.tempId);
    }
    if (edit.op === "setTextStyle" && edit.fontSize === undefined && !edit.fontFamily && !edit.fontStyle && !edit.align) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["edits", index], message: "setTextStyle requires at least one field" });
    }
    if (edit.op === "setLayoutSizing" && !edit.horizontal && !edit.vertical) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["edits", index], message: "setLayoutSizing requires horizontal or vertical" });
    }
    if (edit.op === "setLinearGradientFill") {
      const [[a, b], [c, d]] = edit.transform;
      if (Math.abs(a * d - b * c) < 1e-10) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["edits", index, "transform"], message: "gradient transform must be invertible" });
      }
      if (edit.stops.some((stop, stopIndex) => stopIndex > 0 && stop.position < edit.stops[stopIndex - 1].position)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["edits", index, "stops"], message: "gradient stops must be sorted by position" });
      }
    }
    if ("nodeId" in edit) {
      for (const key of touchedKeys(edit)) {
        const slot = edit.nodeId + "|" + key;
        const first = touched.get(slot);
        if (first !== undefined) {
          context.addIssue({ code: z.ZodIssueCode.custom, path: ["edits", index], message: `${key} of ${edit.nodeId} is already changed by edit ${first}` });
        } else {
          touched.set(slot, index);
        }
      }
    }
  });
});

export const figmaInspectNodesJobSchema = z.object({
  type: z.literal(FIGMA_INSPECT_NODES),
  nodeIds: z.array(figmaNodeId).min(1).max(MAX_INSPECT_NODE_IDS),
  depth: z.number().int().min(0).max(3).default(1),
  includeText: z.boolean().default(true),
}).strict();

const componentSource = z.object({
  nodeId: figmaNodeId,
  name: nodeName.optional(),
}).strict();

export const figmaConvertNodeToComponentJobSchema = componentSource.extend({
  type: z.literal(FIGMA_CONVERT_NODE_TO_COMPONENT),
});

export const figmaConvertNodesToComponentsJobSchema = z.object({
  type: z.literal(FIGMA_CONVERT_NODES_TO_COMPONENTS),
  items: z.array(componentSource).min(1).max(50),
}).strict().superRefine(({ items }, context) => {
  const ids = new Set<string>();
  items.forEach(({ nodeId }, index) => {
    if (ids.has(nodeId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["items", index, "nodeId"], message: "duplicate source node" });
    }
    ids.add(nodeId);
  });
});

const componentPropertyDefinition = z.discriminatedUnion("type", [
  z.object({ type: z.literal("BOOLEAN"), defaultValue: z.boolean() }).strict(),
  z.object({ type: z.literal("TEXT"), defaultValue: z.string().max(5000) }).strict(),
  z.object({ type: z.literal("INSTANCE_SWAP"), defaultValue: figmaNodeId }).strict(),
]);

export const figmaManageComponentJobSchema = z.object({
  type: z.literal(FIGMA_MANAGE_COMPONENT),
  nodeId: figmaNodeId,
  action: z.discriminatedUnion("op", [
    z.object({ op: z.literal("swapInstance"), componentId: figmaNodeId }).strict(),
    z.object({ op: z.literal("detachInstance") }).strict(),
    z.object({ op: z.literal("resetInstanceOverrides") }).strict(),
    z.object({ op: z.literal("addComponentProperty"), name: nodeName, definition: componentPropertyDefinition }).strict(),
    z.object({ op: z.literal("removeComponentProperty"), propertyKey: z.string().min(1).max(500) }).strict(),
  ]),
}).strict();

/** 其余 jobType 返回 undefined，继续走各自的处理流程。 */
export type FigmaEditJobValidation =
  | { ok: true; job: Record<string, unknown>; editCount: number; opCounts: Record<string, number> }
  | { ok: false; message: string; issueCount: number };

const MAX_ISSUES_IN_MESSAGE = 5;
const designEditJobSchemas = new Map<string, z.ZodType>([
  [FIGMA_APPLY_EDITS, figmaApplyEditsJobSchema],
  [FIGMA_INSPECT_NODES, figmaInspectNodesJobSchema],
  [FIGMA_CONVERT_NODE_TO_COMPONENT, figmaConvertNodeToComponentJobSchema],
  [FIGMA_CONVERT_NODES_TO_COMPONENTS, figmaConvertNodesToComponentsJobSchema],
  [FIGMA_MANAGE_COMPONENT, figmaManageComponentJobSchema],
]);

export function validateFigmaEditJob(jobType: string, job: Record<string, unknown>): FigmaEditJobValidation | undefined {
  const schema = designEditJobSchemas.get(jobType);
  if (!schema) return undefined;
  const parsed = schema.safeParse({ ...job, type: jobType });
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const message = issues.slice(0, MAX_ISSUES_IN_MESSAGE)
      .map((issue) => (issue.path.length ? issue.path.join(".") + ": " : "") + issue.message)
      .join("; ");
    return { ok: false, message: `${jobType} rejected: ${message}${issues.length > MAX_ISSUES_IN_MESSAGE ? ` (+${issues.length - MAX_ISSUES_IN_MESSAGE} more)` : ""}`, issueCount: issues.length };
  }
  const data = parsed.data as Record<string, unknown>;
  const edits = Array.isArray(data.edits) ? data.edits as FigmaEditOp[] : [];
  const opCounts: Record<string, number> = {};
  const imageAssetIds = new Set<string>();
  for (const edit of edits) {
    opCounts[edit.op] = (opCounts[edit.op] || 0) + 1;
    if (edit.op === "setImageFill") imageAssetIds.add(edit.assetId);
  }
  if (imageAssetIds.size > 0) data.assets = Array.from(imageAssetIds, (id) => ({ id }));
  return { ok: true, job: data, editCount: edits.length, opCounts };
}
