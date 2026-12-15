import assert from "node:assert/strict";
import test from "node:test";

import { designEditDescribeNode, designEditManageComponent } from "../code/10_design_edit.mjs";
import { validateFigmaEditJob } from "../dist/figmaEditSchema.js";

test("component instance operations select the native API and return replacement IDs", async () => {
  const component = { type: "COMPONENT", id: "2:3" };
  const calls = [];
  const instance = {
    id: "2:4", type: "INSTANCE",
    swapComponent: (target) => calls.push(["swap", target]),
    removeOverrides: () => calls.push(["reset"]),
    detachInstance: () => ({ type: "FRAME", id: "2:5" }),
  };
  const nodes = new Map([[component.id, component], [instance.id, instance]]);
  const runtime = {
    getNodeByIdAsync: async (id) => nodes.get(id),
    commitUndo: () => calls.push(["undo"]),
  };
  const run = (action) => designEditManageComponent({ nodeId: instance.id, action }, runtime);
  assert.equal((await run({ op: "swapInstance", componentId: component.id })).componentId, component.id);
  assert.equal((await run({ op: "resetInstanceOverrides" })).allPass, true);
  instance.parent = { type: "INSTANCE" };
  assert.match((await run({ op: "detachInstance" })).errors[0], /ancestors/);
  instance.parent = null;
  assert.equal((await run({ op: "detachInstance" })).frameId, "2:5");
  assert.deepEqual(calls, [["swap", component], ["undo"], ["reset"], ["undo"], ["undo"]]);
});

test("component property operations expose and use Figma's exact property key", async () => {
  const definitions = {};
  const propertyKey = "Title#2:3";
  const component = {
    id: "2:2", type: "COMPONENT", componentPropertyDefinitions: definitions,
    addComponentProperty(name, type, defaultValue) {
      assert.equal(name, "Title");
      definitions[propertyKey] = { type, defaultValue };
      return propertyKey;
    },
    deleteComponentProperty(key) { delete definitions[key]; },
  };
  const runtime = { getNodeByIdAsync: async () => component };
  const run = (action) => designEditManageComponent({ nodeId: component.id, action }, runtime);
  const definition = { type: "TEXT", defaultValue: "Hello" };
  const added = await run({ op: "addComponentProperty", name: "Title", definition });
  assert.equal(added.propertyKey, propertyKey);
  assert.deepEqual(designEditDescribeNode(component).componentPropertyDefinitions, { [propertyKey]: definition });
  assert.equal((await run({ op: "removeComponentProperty", propertyKey })).allPass, true);
  assert.deepEqual(component.componentPropertyDefinitions, {});
});

test("component management schema rejects mismatched defaults and extra instance action fields", () => {
  const validate = (action) => validateFigmaEditJob("FIGMA_MANAGE_COMPONENT", { nodeId: "2:2", action });
  assert.equal(validate({ op: "addComponentProperty", name: "Show", definition: { type: "BOOLEAN", defaultValue: true } }).ok, true);
  assert.equal(validate({ op: "addComponentProperty", name: "Show", definition: { type: "BOOLEAN", defaultValue: "true" } }).ok, false);
  assert.equal(validate({ op: "detachInstance", componentId: "2:3" }).ok, false);
});
