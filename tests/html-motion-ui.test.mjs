import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const ui = read("../ui.html");
const skill = "ai/skills/figma-to-interactive-html/SKILL.md";
const template = "ai/skills/figma-to-interactive-html/assets/interactive-ui-template.html";
const block = ui.split("// BEGIN_AI_PROMPT_TEMPLATES")[1].split("// END_AI_PROMPT_TEMPLATES")[0];
const templates = Function(block + "; return AiPromptTemplates;")();

function uiFunction(name) {
  const start = ui.search(new RegExp(`    (?:async )?function ${name}\\(`));
  assert.notEqual(start, -1, name);
  const end = ui.indexOf("\n    }", start);
  assert.notEqual(end, -1, name);
  return ui.slice(start, end + "\n    }".length);
}

const buildPrompt = Function("AiPromptTemplates",
  ["normalizeRelayPluginRoot", "buildHtmlMotionPrompt", "renderAiPromptTemplate", "readAiPromptTemplate"]
    .map(uiFunction).join("\n") + "\nreturn buildHtmlMotionPrompt;"
)(templates);

test("HTML motion tab is wired and the referenced skill and template are shipped", () => {
  assert.match(ui, /data-prompt="htmlMotion"[^>]*>HTML 动态效果<\/button>/);
  assert.match(ui, /id="copyHtmlMotionPromptBtn"[^>]*>复制动画提示词<\/button>/);
  assert.match(ui, /copyHtmlMotionPromptBtn\.addEventListener\("click", copyHtmlMotionPrompt\)/);
  assert.doesNotMatch(block, /<\/script[\s>]|<!--/i);
  assert.equal(templates.htmlMotion, read("../prompts/html-motion.md").trim());
  assert.ok(fs.statSync(new URL("../" + skill, import.meta.url)).isFile());
  assert.ok(fs.statSync(new URL("../" + template, import.meta.url)).isFile());
});

test("one-click HTML output embeds assets and safely preserves nested source layer records", () => {
  assert.match(ui, /exportLayeredHtmlBtn\.addEventListener\("click", startLayeredHtmlExport\)/);
  const templateBlock = ui.split("// BEGIN_HTML_MOTION_TEMPLATE")[1].split("// END_HTML_MOTION_TEMPLATE")[0];
  assert.doesNotMatch(templateBlock, /<\/script[\s>]|<!--/i);
  const build = Function(templateBlock + uiFunction("buildLayeredHtml") + "\nreturn buildLayeredHtml;")();
  const title = "奖励 </script><script>bad()</script>";
  const bbox = { x: 0, y: 0, width: 640, height: 804 };
  const html = build({
    baseName: title, size: { width: 640, height: 804 },
    nodes: [
      { id: "root", synthetic: true, bbox },
      { id: "1:1", name: "容器", type: "FRAME", parentId: "root", bbox, pngBase64: "AA==" },
      { id: "1:2", name: title, type: "TEXT", parentId: "1:1", visible: false, sourceText: title,
        bbox: { x: 20, y: 30, width: 40, height: 50 }, pngBase64: "AQ==" }
    ]
  });
  const json = html.split('<script id="preview-config" type="application/json">')[1].split("</script>")[0];
  assert.doesNotMatch(json, /</);
  const config = JSON.parse(json);
  const [frame] = config.layers;
  const [text] = frame.children;
  assert.equal(config.scene.title, title);
  assert.equal(frame.type, "group");
  assert.equal(frame.asset, "1:1");
  assert.equal(text.sourceText, title);
  assert.equal(text.x, 20);
  assert.equal(text.visible, false);
  assert.equal(config.assets[text.asset], "data:image/png;base64,AQ==");
});

test("post-export prompt calls the plugin skill by absolute path and uses the attached HTML", () => {
  const prompt = buildPrompt("C:\\Portable Relay\\", "签到切图.html");
  assert.ok(prompt.includes("C:/Portable Relay/" + skill));
  assert.match(prompt, /建议文件名为「签到切图\.html」/);
  assert.match(prompt, /以我附上的 HTML 或本地路径为准/);
  assert.match(prompt, /直接设计并制作一版/);
  assert.match(prompt, /退场动画按需添加/);
  assert.doesNotMatch(buildPrompt("/opt/relay"), /建议文件名/);
  assert.ok(buildPrompt("\\\\server\\share\\Relay").includes("//server/share/Relay/" + skill));
  assert.throws(() => buildPrompt(""), /先连接 Relay/);
  assert.throws(() => buildPrompt("relative/Relay"), /必须是绝对本地路径/);
});

test("clipboard fallback opens the preview and selects all text after resolving the plugin path", async () => {
  const paths = {};
  const link = { hidden: false, download: "签到切图.html" };
  const prompt = buildPrompt("E:/Relay",link.download);
  const status = {};
  const manual = {
    focus() { this.focused = true; },
    select() { this.selected = true; },
  };
  const preview = { open: false };
  const button = {};
  const deps = {
    buildHtmlMotionPrompt: buildPrompt,
    relayConnected: false,
    relayRuntimePaths: paths,
    refreshRelayRuntimePaths: async () => { paths.pluginRoot = "E:/Relay"; },
    downloadLayeredHtmlLink: link,
    htmlMotionPromptPreview: preview,
    copyHtmlMotionPromptBtn: button,
    htmlMotionManualPrompt: manual,
    htmlMotionStatus: status,
    copyTextWithFallback: async (text) => {
      assert.equal(text, prompt);
      return false;
    },
  };
  const copy = Function(...Object.keys(deps),
    uiFunction("updateHtmlMotionPromptPreview") + "\n" + uiFunction("copyHtmlMotionPrompt") + "\nreturn copyHtmlMotionPrompt;")(
    ...Object.values(deps),
  );
  await copy();
  assert.equal(preview.open, true);
  assert.equal(manual.value, prompt);
  assert.equal(manual.focused, true);
  assert.equal(manual.selected, true);
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /手动复制/);
});
