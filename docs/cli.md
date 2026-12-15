# 项目 CLI

## 安装命令与发现用法

### 让 AI 发现工具

界面操作需要连接已更新的本地 Relay。

图形界面入口为插件「设置 → AI Skill」：连接 Relay 后自动检查，也可点击「检查状态」。Codex / Claude Code 各有「写入 Skill」或「更新 Skill」按钮；写入成功后会重新读取本机文件。状态检查覆盖 Skill 正文、客户端元数据和当前安装目录的后备路径，区分未写入、已写入、需要更新和本地修改。它不代表 AI 已实际选择 Skill；技能列表未出现时重新打开 AI 会话。

终端安装方式：

```powershell
npm run ai:install-skill
# 按需只安装一个客户端：
npm run ai:install-skill -- --target codex
npm run ai:install-skill -- --target claude
```

安装目标分别为当前用户的 `~/.agents/skills/figma-relay`（Codex）和 `~/.claude/skills/figma-relay`（Claude Code）。安装器只写该 Skill 及安装来源记录，生成本机绝对 CLI 后备路径，不修改全局 AI 配置。重复安装会更新未被本地修改的安装器管理文件；遇到其他同名 Skill 或本地修改时停止并保留文件。

AI 通过 Skill 的名称和描述发现本机 Relay，选中后按 `--help → commands → describe` 查找当前用法。可显式调用 `$figma-relay`（Codex）或 `/figma-relay`（Claude Code）；自动选择取决于会话的技能加载和任务匹配，未出现时重新打开会话。项目内的 `AGENTS.md` 和 `CLAUDE.md` 也提供入口。插件启动的交互式或跟踪 AI 任务会在提示中提供 CLI 发现指引，是否已被正在运行的 Relay 使用取决于它加载的代码版本。

### 查找命令与参数

在已安装依赖、完成构建的源码目录运行 `npm link --ignore-scripts --offline`，即可在终端直接使用 `figma-relay`。尚未注册命令时，本文中的 `figma-relay` 可替换为 `node dist/cli.js`（需要在项目目录运行）。帮助与目录查询无需 Relay、Figma、Unity 在线，也无需读取认证令牌。

```powershell
figma-relay --help
figma-relay commands
figma-relay commands --kind control --search unity --json
figma-relay describe unity.projects.list --json
figma-relay describe FIGMA_INSPECT_NODES
figma-relay figma-children --help
figma-relay help selection
figma-relay control --job-type unity.projects.list --help
```

AI 调用顺序：先用 `commands` 按功能查找名字，再用 `describe <name> --json` 获取参数契约和示例。目录分为 `command`（顶层命令）、`figma`（`figma-command --job-type`）和 `control`（`control --job-type`）。`commands --json` 包含 `schemaVersion`、产品 `version`、`commands` 和 `operations`；`describe --json` 包含名字、类型、用法及输入 schema。业务操作还包含 `payloadSchema`、`examples`、`notes` 和 `source`，示例提供程序调用用的 `argv` 数组以及 PowerShell 使用的文件调用方式。

设计编辑操作的 schema 由实际 Zod 输入校验生成；跨字段规则和运行条件以运行时校验为准，schema 中的 `x-runtimeValidation` 表示额外校验。旧操作的复杂嵌套参数会在 `notes` / schema 的说明中标明边界和实现来源。目录表示当前安装版本提供的契约，不代表某个 Figma 插件或 Unity Editor 当前在线；先通过 `sessions` 或实际状态查询核对连接。

### 检查或重载开发插件

构建后先用 `plugin-wait` 按文件等待自动重载。它会比较本机 `code.js`、`.build_version` 和在线插件报告的构建号。只想看当前版本时用 `plugin-check`，输出的 `result.status` 为 `ready` 或 `outdated`。检查命令成功执行时退出码为 0，即使版本不一致也要看 `sessions[].matches`。

```powershell
figma-relay sessions
figma-relay plugin-check --all
figma-relay plugin-wait --file-key <fileKey> --timeout 30
```

需要主动重载时，单会话运行 `figma-relay plugin-reload`。多个会话共用开发插件文件时，运行 `figma-relay plugin-reload --all --timeout 30` 会让所有监听该文件的实例重新加载。先核对所有会话，确保没有正在进行的操作或尚未保存的插件输入。指定文件或会话无法隔离这次文件变更。Relay 忙、文件身份不明确或 CLI 与 Relay 目录不一致时，命令会拒绝触发。

命令只更新一次本机 `code.js` 的修改时间，依赖 Figma 开发插件的文件监听，无需聚焦窗口或模拟按键。它不会编译代码、打开已关闭的插件或启动 Relay。每个原文件都必须出现新的会话 ID 并通过构建号核对，才会返回 `reloaded`。后续操作使用返回的 `sessionId`。超时后先用 `sessions` 和 `plugin-check --all` 核对，确认开发插件开启了自动重载，避免重复触发。

### 常用工作流命令

这些命令通过项目 CLI 使用当前在线的插件。用 `figma-relay sessions` 确认目标，把示例里的 `$s` 换成会话 ID。`--node` 支持节点 ID、带连字符的 ID 或带 `node-id` 的 Figma 设计链接。链接只在本地解析，文件 key 和指定会话必须对应。一次命令内的后续操作始终使用同一会话。连接中断时不会转向其他文件。

| 命令 | 用途与示例参数 |
|---|---|
| `figma-search` | `--node 12:34 --name AUTO --type TEXT --text AUTO --layer-id 2`，按名称、类型、文字内容和 PSD 图层 ID 组合过滤 |
| `figma-tree` | `--node 12:34 --depth 8`，按深度优先顺序返回节点、父 ID、层级和同级序号 |
| `figma-fonts` | `--node 12:34 --family GROBOLD`，检查实际使用、缺失、替换和可用字体。`--family` 仅筛选可用字体列表，替换判断依赖 PSD 原始字体记录 |
| `figma-effects` | `--node 12:34` 查看阴影和模糊。用 `--payload-file` 预演增删改 |
| `figma-diff` | `--node 12:34 --other 12:35`，在同一文件中按同级序号路径比对属性、层级和截图 |
| `figma-compare` | `--node 12:34 --psd panel.psd`，比较 PSD 存储的合成图和节点实际渲染。缺少合成图时可传 Photoshop 导出的 PNG |
| `figma-export` | `--nodes '12:34,12:35' --format 'PNG,JPG,SVG,PDF' --out exports`，每个节点逐个导出。单文件上限 32 MiB，`--scale` 仅影响位图 |
| `figma-nine-slice` | `--node 12:34`，推断九宫或三切边框。可传 `{"border":{"left":8,"top":8,"right":8,"bottom":8}}`，应用后会包装或就地更新源节点 |
| `figma-merge-images` | `--nodes '12:34,12:35'`，检查叠放顺序。应用后在原图旁生成新图，保留源图层 |
| `figma-export-psd` | `--node 12:34 --scale 1 --out exports`，沿用面板的分层渲染、分块上传和 PSD 组装，输出 PSD 及索引。Figma 文字按渲染图层导出 |
| `figma-export-html` | `--nodes '12:34,12:35' --out exports`，导出含内嵌图片的分层 HTML，沿用 HTML 动效模板 |
| `figma-export-unity-text` | `--node 12:34 --out exports`，只导出 TextMeshPro 样式 JSON。指定 `--project-id` 和 `--apply` 会写入对应 Unity Editor 的当前选中文本 |
| `figma-backups` | `--action list` 列出当前页的层级整理恢复备份。`--action restore --backup-id 12:30 --node 12:34` 恢复指定根。`--action delete --backup-id 12:30` 删除指定备份 |
| `psd-import` | `--psd panel.psd --request-id panel-001`，直接创建新根。可传 `--node` 指定父 Frame 或主组件，默认使用当前页 |
| `psd-preview` | `--psd panel.psd --node 12:34`，对已导入的 Frame 或主组件预览增量变更，不应用变更 |
| `psd-verify` | `--node 12:34 --psd panel.psd`，按 PSD 图层 ID 检查缺层、重复层、可见性、文字内容、字体、描边、内外阴影和位置 |
| `figma-batch` | `--payload-file edits.json --dry-run`，使用 `FIGMA_APPLY_EDITS` 的白名单、整批预检和失败回滚。支持 `--assets-file`，不能把任意 CLI 命令拼成事务 |
| `figma-doctor` | 只读检查本机 Relay、插件构建号、Python 依赖、Photoshop COM 注册和 Unity 连接。可指定 `--project-id`。不会启动应用，检查结果见 `status`、`problems` 和各服务详情 |
| `figma-watch` | `--node 12:34 --interval 2 --count 10 --on-change inspect`，按快照轮询。变化后可用 `export --format PNG` 导出，或用 `verify --psd panel.psd` 校验 |

多节点导出、合并、备份、九宫格和 Unity 样式采集请在目标页面运行。搜索、树和字体检查省略 `--node` 时读取当前页。树默认遍历所有层级，搜索默认返回 100 条，单次命令最多 50000 条。`nextOffset` 非空时用 `--offset` 继续。监听默认采样 10 次，首份作为基准，只报告采样时可读属性的变化，轮询间已经恢复的改动不会出现。

#### 先预演，再写入

效果、九宫格、合并、备份恢复和删除、批量编辑均需 `--apply` 才会写入。恢复操作会替换目标根并消耗备份。`psd-import` 本身是创建操作，`--detach` 只改变等待方式。每次写入前核对文件和节点，使用新的稳定请求 ID。效果下标从 0 开始，`update` 只传要改的字段，`remove` 只需 `action` 和 `index`。

```powershell
$s = '替换成实际会话ID'
$node = '12:34'
figma-relay figma-effects --session-id $s --node $node
$edit = @{ action='add'; effect=@{type='INNER_SHADOW'; color='#000000'; opacity=0.49; offset=@{x=0;y=6}; radius=3} }
$edit | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 effect.json
figma-relay figma-effects --session-id $s --node $node --payload-file effect.json
# 核对预演结果后再运行写入命令
figma-relay figma-effects --session-id $s --node $node --payload-file effect.json --apply --request-id shadow-001
```

`figma-batch` 的请求文件示例使用 `{"edits":[{"op":"rename","nodeId":"12:34","name":"Title"}]}`。通过 `figma-relay describe FIGMA_APPLY_EDITS --json` 查看全部编辑类型。批次预演通过后再传 `--apply`。请求文件中的 `dryRun:true` 与 `--apply` 不能同时使用。

#### 导入与验收

```powershell
$task = (figma-relay psd-import --psd '.\panel.psd' --request-id panel-001 --session-id $s | ConvertFrom-Json).result.task
if ($task.status -eq 'completed') {
  $root = $task.summary.rootNodeId
  figma-relay psd-verify --node $root --manifest $task.manifestSummaryPath --session-id $s
  figma-relay figma-compare --node $root --psd '.\panel.psd' --session-id $s
  figma-relay psd-preview --node $root --psd '.\panel.psd' --session-id $s
}
```

`psd-verify` 优先使用最终渲染清单，特别是存在蒙版、组效果或合并渲染时。直接传 `--psd` 会重新读取源图层。校验按可见源图层匹配，文本默认比较字形中心，允许 3 px 偏差，普通图层位置和尺寸允许 1 px 偏差，可通过 `--tolerance` 修改。报告中 `passed`、`issueCount`、`issues` 表示检查结果，命令退出码 0 表示成功生成报告。原始图层 ID 缺失时会报告无法核对。

像素对比在黑白背景上分别合成，按较大尺寸左上对齐，无缩放。对照图从左到右是基准、实际、差异。字体抗锯齿会造成非零差异，需结合结构检查判断。每次输出独立子目录，默认在 `.tmp/cli-exports`，`--out` 可指定父目录。PSD 默认由 Relay 在自己的导出目录生成，传入 `--out` 时会额外复制 PSD 和索引。

PSD 上传上限 1 GiB，超过 4 MiB 时逐块发送。新命令单步超时默认 120 秒。导入或预览超时使用 `psd-status` 或 `psd-wait` 查询原任务。Figma 写入超时使用 `task-status --task-id <请求ID>`，Unity 同步结果不明时用原项目和请求 ID 调用 `unity.command-status`。不要自动重复提交。

### 按节点链接检查和导出

单节点检查和截图可以直接使用 Figma 设计链接或节点 ID，无需准备 JSON 文件。链接只用于在本地提取文件 key 和节点 ID。多会话时可同时传入 `--session-id`，目标必须与链接匹配。

```powershell
figma-relay figma-inspect --node 'https://www.figma.com/design/FILE/Example?node-id=12-34' --depth 0
figma-relay figma-screenshot --node 12:34 --session-id <sessionId>
```

`figma-inspect` 默认展开一层子节点，深度范围为 0 到 3。返回的 `effects` 按顺序列出效果，内阴影和外投影包含颜色、不透明度、偏移、半径、扩展、混合模式及可见性。截图可能激活目标页面，PNG 路径见 `result.screenshot.path`。

批量检查可继续在 PowerShell 中用请求文件读取节点属性。

```powershell
figma-relay sessions
figma-relay describe FIGMA_INSPECT_NODES --json
$request = @{ nodeIds = @('33:465'); depth = 0; includeText = $false } | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText((Join-Path $PWD 'request.json'), $request, [System.Text.UTF8Encoding]::new($false))
figma-relay figma-command --job-type FIGMA_INSPECT_NODES --session-id <sessionId> --payload-file request.json
```

将节点 ID 和 sessionId 替换为目标会话的实际值。`--job-type` 放操作名；Figma 的 `--payload-file` 只放该操作的业务参数，`sessionId` / `fileKey` 用命令行参数传入。帮助查询只展示示例，不执行示例。`--json` 用于帮助与目录，业务命令本身始终输出 JSON。退出码为 0 成功、1 连接或业务失败、2 用法错误；诊断写入 stderr。

按节点 ID 原地转成 Component，并可在同一次操作里命名。

```powershell
figma-relay describe FIGMA_CONVERT_NODE_TO_COMPONENT --json
$request = @{ nodeId = '33:465'; name = 'Button' } | ConvertTo-Json
[System.IO.File]::WriteAllText((Join-Path $PWD 'request.json'), $request, [System.Text.UTF8Encoding]::new($false))
figma-relay figma-command --job-type FIGMA_CONVERT_NODE_TO_COMPONENT --session-id <sessionId> --payload-file request.json
```

省略 `name` 时沿用源图层名。Figma 可能重新分配节点 ID，后续操作使用返回的 `componentId`。

批量原地转换使用 `FIGMA_CONVERT_NODES_TO_COMPONENTS`。`items` 包含 1 到 50 个 `{ nodeId, name? }`，每个节点独立生成一个组件。Relay 先查验所有来源，再依次转换。若 Figma 中途报错，用原 `--request-id` 查询 `task-status` 中的 `components`，确认已完成的节点后再处理剩余项。

管理组件实例和属性使用 `FIGMA_MANAGE_COMPONENT`，payload 提供 `nodeId` 和 `action`。

| 目的 | `action` 示例 |
| --- | --- |
| 交换实例的主组件 | `{"op":"swapInstance","componentId":"33:466"}` |
| 分离实例 | `{"op":"detachInstance"}` |
| 清除实例覆盖 | `{"op":"resetInstanceOverrides"}` |
| 新增布尔属性定义 | `{"op":"addComponentProperty","name":"Show Icon","definition":{"type":"BOOLEAN","defaultValue":true}}` |
| 删除属性定义 | `{"op":"removeComponentProperty","propertyKey":"Show Icon#33:467"}` |

属性定义支持 `BOOLEAN`、`TEXT` 和 `INSTANCE_SWAP`。实例交换属性的默认值传目标组件 ID。删除时使用新增命令或 `FIGMA_INSPECT_NODES` 返回的完整属性键。分离后用返回的 `frameId` 引用新 Frame。

Unity 项目管理控制支持 `unity.projects.list/add/select/remove`、`unity.bridge.install`、`unity.gateway.get`。添加传 `path`，选择、移除、安装和发现必须传显式 `id`，不自动使用最近选择的项目。CLI 和插件使用同一注册表与安装逻辑；旧 `/unity-projects` HTTP 入口返回 410。示例：

```powershell
node dist/cli.js control --job-type unity.projects.list --payload '{}'
node dist/cli.js control --job-type unity.projects.add --payload-file project.json
node dist/cli.js control --job-type unity.gateway.get --payload '{"id":"<projectId>"}'
```

Unity 业务入口新增 `unity.command` 与 `unity.command-status`。payload 必须指定注册项目 `id` 和稳定的 `requestId`；提交时还需 `action`、可选对象 `body`、可选查询字符串 `query` 和 `timeoutMs`（100 至 120000）。例如：

```powershell
node dist/cli.js control --job-type unity.command --payload '{"id":"<projectId>","requestId":"health-001","action":"unity.health"}'
node dist/cli.js control --job-type unity.command-status --payload '{"id":"<projectId>","requestId":"health-001"}'
```

Unity Bridge 由 Unity **主动出站**连接 Relay 的 `/unity`：一条长连接，不需要发现文件、端口级联或每命令一次握手，断线按退避重连。中继侧不再有"读取本地发现文件并拨入 `/bridge`"的兼容路径——升级后必须重启 Relay，否则 Unity 侧只会记录"未连接"。握手校验 Bridge token、协议版本、精确产品版本与项目路径。公开 `unity.gateway.get` 不返回令牌，会话在线时返回 `transport: "inbound"` 与会话心跳时间，离线时返回 `{"found": false}`。

Relay 使用 `FIGMA_RELAY_BRIDGE_TOKEN`（未设置时回退 `FIGMA_RELAY_TOKEN`）。`unity.bridge.install` 按工程把凭据保存到当前用户的 `%LOCALAPPDATA%/FigmaRelay/unity-bridge/`（其他平台为 `~/.figma-relay/unity-bridge/`）。安装会清除 `ProjectSettings/FigmaBridgeImportSettings.json` 中的旧 `relayToken` 字段并保留共享导入设置。已有工程在新版本首次使用时需通过 Relay 重新安装 Bridge。手工更换时，在 Unity 的 **Tools → Figma Bridge** 中填入新 Token，点 **保存并重连**。如果旧 Token 已提交到 Git，应另外轮换 Relay 上对应的凭据。

## 长驻模式（消除每命令一次进程启动与握手）

AI 包装脚本或批处理可以只启动一次 `serve`，用同一条 WebSocket 连接发送多轮请求：

```powershell
node dist/cli.js serve --url ws://127.0.0.1:32130/relay
```

- stdin 每行一个请求：`{"action":"relay.control","payload":{"controlAction":"unity.command","controlPayload":{...}},"timeout":15}`
- stdout 每行一个响应：`{"requestId":"...","ok":true,"result":{...}}`；首行是 `{"type":"serve.ready",...}`，stdin 结束（EOF）时输出 `{"type":"serve.closed","requests":N}` 并以 0 退出。
- 处理顺序与 stdin 一致，调用方无需自行配对；非法行返回 `ok:false` 且 code 为 `USAGE`，不中断循环。
- `payload` 仍按 CLI 协议严格校验（未知键会被拒绝），可用字段与一次性命令完全相同；`requestId` 省略时自动生成。

与一次性命令的唯一差别是进程与连接数量：一次性命令每条一次进程启动 + 一次 WS 握手，`serve` 全程一次。

UI 的健康、选择、Canvas、图片导入、层级和字体同步以及 Node 日志采集已切换 WS，业务在 Unity 主线程执行；UI 不再扫描端口。`run_full_import.py` 经项目 CLI 执行 Unity 导入，`--unity-project-id` 与 `--unity-project` 共同校验目标，旧 `--unity-gateway-url` 已删除。导入编排与拖放已使用共享 WS 控制，运行时真值通过 Unity CLI，旧 Bridge 业务 HTTP 已拒绝执行。

命令状态为 queued/running/completed/failed；断线或超时只查询原 requestId，不自动重放。保留记录中的相同请求 ID 与参数只执行一次，不同参数被拒绝；最多保留 1000 项。满时回收已完成的 health/ping/selected-folder/logs 只读结果，不能回收写入记录；无可回收项则拒绝新请求。已回收的只读请求可重新查询。Editor 域重载或 Bridge 重启会丢失内存状态，旧 ID 查询返回 unknown，此时不能据此重新写入。单帧请求上限 16 MiB。UI/Python 错误保留项目和请求 ID，便于用 `unity.command-status` 核对；安装 Bridge 不等于实际 Editor 编译或运行验收。

传输回归可独立于 Unity 运行：`dotnet build tests/fixtures/unity-bridge-client-host/BridgeClientHost.csproj`，设置 `UNITY_BRIDGE_CLIENT_HOST` 为生成的 `BridgeClientHost.dll` 绝对路径，再运行 `node --test tests/unity-outbound-client.test.mjs`；同一测试可用 Unity 自带的 Mono 运行（设 `UNITY_BRIDGE_CLIENT_RUNNER=mono` 与 `UNITY_MONO_EXE`，宿主换成针对 Mono BCL 编译的 exe）。此测试链接实际 C# 传输源码，仅替换 Unity API 和业务队列，不证明真实资源操作正确。

PSD 控制已接入 `control --job-type psd.import.start|get|apply|adopt-baseline`（竖线表示选择一个 action）。启动 payload 包含稳定的 `clientRequestId`、`fileName`、`fileBase64`、`mode` 和 `target`；查询包含 `taskId`；应用与采用基线还必须包含预览返回的 `baselineFingerprint`。使用 `--session-id` 固定会话，Relay 校验目标文件与任务归属。示例：

```powershell
node dist/cli.js control --job-type psd.import.start --session-id <sessionId> --payload-file psd-request.json
node dist/cli.js control --job-type psd.import.get --session-id <sessionId> --payload '{"taskId":"<clientRequestId>"}'
node dist/cli.js psd-status --session-id <sessionId> --task-id <clientRequestId>
node dist/cli.js psd-wait --session-id <sessionId> --task-id <clientRequestId> --timeout 120
node dist/cli.js psd-cancel --session-id <sessionId> --task-id <clientRequestId>
```

插件进度使用 `psd.import.subscribe/unsubscribe`，与 AI、Prefab 订阅互不替换。旧 PSD HTTP 业务入口返回 410。PSD 状态保留在当前 Relay 进程内，最多 100 项；重启后旧任务 ID 若已有产物则拒绝重新执行，不代表支持重启恢复。请求失败或结果不明时先查询原 taskId，不自动重复写入。

首次 PSD 导入默认优先使用已安装且注册了 COM 的 Photoshop；未检测到 Photoshop 时，使用 `psd-tools` 合成图层，不再回退到只读取原始像素。Python 依赖通过 `server/requirements.txt` 安装，解释器优先级为 `FIGMA_RELAY_PYTHON`、项目 `.venv`、`py -3`、`python`。高级合成需要 psd-tools 的 composite 依赖；缺少依赖时报明确错误，不静默丢弃效果。

Photoshop 会话记录本次是否启动了该实例。导入前已运行的 Photoshop 保持打开；由本次启动的实例在 Figma 导入及文字校正结束后自动退出，失败或取消也执行同样的收尾。释放时核对 PID 和进程创建时间，只连接原实例；用户在导入期间另开了文档时保留 Photoshop 并记录原因，避免关闭用户文件。多个 Photoshop 导入串行到会话释放完成，避免任务之间互相退出进程。

退出检查单独运行，最长等待 30 秒；如果 COM 无响应，只终止本任务的 Python 清理程序并记录警告，不强行终止 Photoshop，也不阻塞后续任务。

诊断时可显式设置 `FIGMA_RELAY_PSD_RENDERER=auto|photoshop|psd-tools|raw`；默认 `auto` 按上述规则选择，`raw` 只用于排查原始通道像素。psd-tools 对部分复杂效果支持有限，渲染器及降级说明记录在任务日志和清单中。

首次导入忽略自身或祖先组隐藏的图层；增量预览保留这些图层的源 layerId，并按有效 `visible=false` 比较和应用，避免把显隐修改误判成源图层删除。

混合字体文本会记录实际字体段，在增量预览中核对字体段和主字体基线；未改动的混合字体不会产生空字体误报，真实字体段修改仍会进入原有文字冲突检查。

Figma 插件拖入 PSD 支持原文件最大 **1 GiB（1,073,741,824 字节）**。超过 256 MiB 的文件按 4 MiB 分块读取和上传，通过 `psd.import.upload-chunk` 写入磁盘，再由 `psd.import.start` 的 `uploadId` 引用；不能将整个 1 GiB 文件编码为单个 Base64 字符串。`uploadId` 必须等于原 `clientRequestId`，所有分块必须来自相同文件、会话和相同上传元数据。相同分块可安全重传，冲突分块和不完整上传会被拒绝；只有最后的 start 会提交 Figma 导入，结果不明时仍须查询原任务。

超限文件在读取和发送前直接拒绝。CLI `/relay` 仍使用 16 MiB 单消息上限，大文件也可逐块调用 upload-chunk 后通过 uploadId 启动。分块上传失败会释放插件界面，不会进入尚未创建的 PSD 任务等待。PSD 上传日志和未知状态提示保留原 taskId，WebSocket 错误日志包含断开原因。

`psd-wait` 经 WebSocket 接收进度，在完成、失败、取消或需要用户处理的预览状态返回；超时或退出 CLI 不取消任务。`psd-cancel` 在导出阶段返回 `accepted: true` 和 `cancel_requested`，导出进程结束且未提交 Figma 后才返回 `cancelled`；空闲预览可立即取消。一旦开始提交 Figma，取消返回 `accepted: false` 并保留实际状态，不终止提交进程或伪造取消成功。CLI 退出码 0 表示请求已成功处理，须检查 `result.accepted` 及 `result.task.status` 判断取消或任务结果。

当前实现会话查询、Figma 通用命令、AI/整理控制，以及任务查询、等待和取消。需要使用本次构建的 Relay，以及重新加载后的 Figma 插件；旧 Relay 或缺少 WebSocket 结果能力的插件会被拒绝。本次代码验证没有重启正在运行的服务。

在项目目录中运行：

```powershell
node dist/cli.js --help
node dist/cli.js sessions
node dist/cli.js selection --session-id <sessionId>
node dist/cli.js figma-command --session-id <sessionId> --job-type QUERY_PLUGIN_STATUS --payload '{"includeSelection":true}'
node dist/cli.js selection --file-key <fileKey> --timeout 15
node dist/cli.js selection --session-id <sessionId> --detach
node dist/cli.js task-status --task-id <taskId>
node dist/cli.js task-cancel --task-id <taskId>
node dist/cli.js task-wait --task-id <taskId> --timeout 120
```

只有一个在线 Figma 会话时可省略目标；存在多个匹配会话时必须明确选择。sessionId 与 fileKey 同时指定时必须匹配同一会话。

默认地址为 ws://127.0.0.1:32130/relay，可用 --url 指定其它本机端口。CLI 只连接服务，不负责服务启动、重启或停止。安装包声明的命令名是 figma-relay；开发目录可以通过 node dist/cli.js 直接使用，无需全局安装。

## 输出与身份

- 结果为 stdout 上单行 JSON；诊断日志输出到 stderr，并通过现有日志系统记录。
- 退出码：0 成功、1 连接或业务失败、2 命令行参数错误。
- CLI 认证令牌优先读取 FIGMA_RELAY_TOKEN，其次读取本项目 .local/admin-token.txt；FIGMA_RELAY_TOKEN_FILE 可覆盖令牌文件位置。Unity Bridge 使用独立的 FIGMA_RELAY_BRIDGE_TOKEN；未设置时复用 FIGMA_RELAY_TOKEN。
- 服务端复用当前 adminToken 配置校验令牌；/relay 不接受带浏览器 Origin 的连接。
- CLI 产品版本须与 Relay 一致，消息协议版本独立为 1。

## T2 协议

| 消息 | 用途 |
| --- | --- |
| relay.hello | role=cli、protocolVersion=1、clientVersion 握手 |
| relay.ready / relay.error | 接受或拒绝握手，返回服务版本 |
| relay.request | requestId、operationId、action、payload |
| relay.response | 同一 requestId/operationId，ok 与 result 或 error |
| command.request | Relay 下发 Figma 命令；新任务携带 resultTransport=websocket |
| command.received | 插件接收确认，不表示执行完成 |
| relay.request，action=job.result | 插件通过已有 WS 请求机制提交最终结果 |

CLI action 支持 relay.sessions、figma.selection、figma.command、relay.control、task.status、task.wait 和 task.cancel。使用 --detach 时只提交任务并返回任务标识 requestId；Relay 进程存活期间可从另一 CLI 进程查询。Figma 插件须声明 job.result、job.reconcile、job.cancel 能力。结果只允许通过任务令牌和目标会话校验的插件提交；重复提交确认首次存储的结果，不再次覆盖。

## T3 任务可靠性

`task-wait` 使用 Relay WebSocket 事件订阅，不轮询 HTTP；CLI 进程退出不会取消任务。使用 `--request-id` 可安全重试，相同任务和目标只会复用原任务，不会重复下发。任务状态包括 `queued`、`running`、`cancel_requested`、`waiting_reconnect`、`succeeded`、`failed`、`cancelled` 和 `result_unknown`。WebSocket 任务断线后进入 `waiting_reconnect`，30 秒内只接受插件重连核对或真实结果，不自动重放；期限过后变为 `result_unknown`。取消中的运行任务明确返回 `running`，不伪造中断。recovery token 只用于插件与 Relay 鉴权，不输出到 CLI JSON 或日志。

`figma-command` 是 T4 的通用 Figma job 入口。`--job-type` 必须是插件已实现的 job type，`--payload` 是该 job 的 JSON 字段；任务仍经过目标会话校验、幂等 request ID、WebSocket 结果鉴权和写入闸门。

大清单使用 `--payload-file manifest.json`，资源登记使用 `--assets-file assets.json`（资源 ID 到本机路径的 JSON 对象）。请求上限为 16 MB，资源仍受 Relay 允许目录限制；二进制资源继续通过受控下载读取。Python 入口 `client/figma_relay_cli.py` 用临时 JSON 文件调用本项目 CLI，保留脚本依赖的 requestId/result 结构，等待超时只重新订阅同一任务，不重复提交。

`control --job-type ai.run.get --payload-file control.json` 等控制命令使用原有 runId/capabilityToken 校验。已接入 ai.providers/status/config/open-terminal、ai.run.start/get/followup/stop，以及 cleanup.run.start/get/approve/cancel/confirm-component-sets。需要执行会话的动作必须唯一匹配在线目标，CLI 目标参数不能与 payload 冲突。

Figma 插件的「AI 提示词」页供生成和复制提示词，用户可将其粘贴到外部 AI 会话。上述运行 control 命令供显式调用的 CLI 客户端使用。

Figma 任务全部通过 WebSocket 下发及回传，旧 polling 配置不能开启任务轮询。UI 拒绝缺少 WebSocket 任务身份的旧命令；旧 POST /figma/result 返回 410 升级提示，不能绕过令牌提交结果。

## 当前边界

单次查询/订阅超时范围为 0.1 至 120 秒，默认 15 秒。已完成任务约保留 10 分钟；Relay 重启不会恢复内存任务，旧 taskId 返回 TASK_UNKNOWN。断线任务按上述 waiting_reconnect/result_unknown 流程处理，不自动重放，也不进入 HTTP 轮询。未下发任务可直接取消；已经下发的任务须由插件确认取消终态。

新 CLI 路径没有 MCP 调用；T5 业务调用迁移完成，旧 MCP 服务、SDK、配置与启动链已在 T6 移除。尚无真实 Figma/Unity 全链路与视觉验收结果。

## T5 Unity 与导入

共享 `control --job-type` 入口支持 `unity.command`、`unity.command-status` 和项目管理动作。Unity 命令携带注册项目 `id`、稳定 `requestId`、`action` 与 `body`，通过本地令牌、精确版本和项目身份校验的 Bridge WebSocket 执行；未知写入不自动重放。`unity.resolve-image` 返回 `assetPath` 与 `mimeType`，需按现有允许目录规则登记为 Relay 资源后受控下载。

Figma 到 Prefab 使用 `figma.prefab.start`，payload 包含 `clientRequestId`、`projectId`、`gatewayProjectPath`、`targetFolder`、`sessionId`、`fileKey`、`nodeId`、`nodeName`、`nodeWidth` 和 `nodeHeight`。相同 ID/参数复用原任务，同 ID 异参拒绝。`figma.prefab.get` 使用 `taskId` 和原会话身份核对状态；插件通过 `figma.prefab.subscribe/unsubscribe` 接收独立进度事件。任务最多 100 项，终态保留 30 分钟；重启后不恢复内存状态，已有产物 ID 拒绝重放。

`prefab.resolve-dropped` 使用显式 `projectId` 与 `files`（每项 `fileName`、可选 `text`）；路径由注册表决定，不接受调用方替换工程路径。冲突结果列出候选，不能自行选择同名 Prefab。

`dump_unity_prefab_truth.py` 通过 `unity command eval_file --project-path ... --format json` 采集真值，要求 Unity CLI 可用（`FIGMA_UNITY_CLI` 可指定可执行文件）。执行结果必须匹配项目、Prefab 路径和 truth schema；超时只报告失败，不重试。旧 Unity 业务 HTTP 及 Relay 导入/裁图 HTTP 入口均返回 410 升级提示。

## T6 状态、日志与独立启动

`control --job-type relay.status --payload {}` 查询状态和运行目录；`control --job-type logs.query --payload-file query.json` 查询日志，参数形如 `{"query":{"source":"relay","limit":200}}`。支持时间、来源、级别、操作 ID、模块与关键字筛选，limit 为 1–1000，非法参数明确拒绝。UI 日志导出使用相同查询结果。

外部操作者可使用 `启动Relay.bat` 或 `scripts/start_relay.ps1` 启动独立 Relay，`npm run doctor` 和 `npm run smoke` 通过 CLI/WS 验证；AI 任务不得管理该服务生命周期。旧 MCP 配置、启动文件与服务入口已删除。全新安装执行 `npm ci`、`npm run build`，增量构建会清除已退役的 MCP 编译入口。
