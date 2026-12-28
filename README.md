<!-- stack-readme:masthead -->
<div align="center">

<h1>opencode-prompt-polish</h1>

<p><strong>OpenCode Desktop 提示词润色插件：点一下模型选择器旁的描边星芒，润色或扩写草稿；5 秒内可一键撤回。</strong></p>

<p><a href="#quick-start">快速开始</a> &nbsp;·&nbsp; <a href="#features">核心能力</a> &nbsp;·&nbsp; <a href="#settings">模式与设置</a> &nbsp;·&nbsp; <a href="#safety">保护与边界</a> &nbsp;·&nbsp; <a href="#structure">项目结构</a> &nbsp;·&nbsp; <a href="#development">开发</a> &nbsp;·&nbsp; <a href="#compatibility">升级兼容</a></p>

<!-- stack-readme:metadata -->
<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-eab308?style=flat-square" alt="许可证 · MIT"></a>
  <img src="https://img.shields.io/badge/OpenCode-V2.6.7-3776ab?style=flat-square" alt="OpenCode V2.6.7">
  <img src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-0.2.4-16a34a?style=flat-square" alt="版本 · 0.2.4">
</p>

</div>
<!-- stack-readme:masthead:end -->

<!-- stack-readme:hero:start -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/stack-readme/hero-dark.svg">
    <img width="960" src="assets/stack-readme/hero.svg" alt="首图（界面示意）：OpenCode Desktop 底部输入框。口语草稿「登录接口报错了帮我看看怎么回事」旁的模型选择器右侧，描边星芒按钮高亮加载；下一帧草稿变为「请帮我排查登录接口报错的原因，并说明问题可能出在哪里。」，撤回按钮与「撤回润色（5s）」提示渐淡。底部：跟随当前模型 / 自定义端点 · 确定性防改偏 · 5 秒一键撤回 · 钥匙串存 Key。">
  </picture>
</p>
<!-- stack-readme:hero:end -->

<a name="quick-start"></a>

## 快速开始

### 让 Agent 安装

```text
请把当前仓库安装为 OpenCode Desktop 插件并启用：
1. 必要时先创建 ~/.config/opencode/plugins，将仓库软链为其中的 opencode-prompt-polish（先备份同名旧项，无需改 opencode.json）。
2. 重启 OpenCode Desktop，在 设置 → 扩展 → 插件 启用「提示词润色」，允许声明的 server-rpc 与 secrets 能力。
3. 打开 设置 → 提示词润色，保持默认「当前模型」，回会话输入框确认模型选择器右侧出现描边星芒。
```

### 手动安装与首次验证

1. 在仓库根目录执行（目标已存在先备份）。OpenCode 自动发现该目录，无需改 `opencode.json`；也可在 `opencode.json` 的 `plugins` 写本目录绝对路径。
   ```sh
   mkdir -p "$HOME/.config/opencode/plugins"
   ln -s "$PWD" "$HOME/.config/opencode/plugins/opencode-prompt-polish"
   ```
2. 重启 OpenCode Desktop，在 **设置 → 扩展 → 插件** 确认「提示词润色」已启用（清单声明 `["server-rpc", "secrets"]`）；修改插件文件后按提示重新确认。
3. 在会话输入框写草稿，点模型选择器右侧星芒。成功时草稿被改写、按钮变成渐淡的撤回图标；**设置 → 提示词润色** 或 `/prompt-polish` 可改设置。

<a name="features"></a>

## 核心能力

- **输入框原生星芒**：位于 `composer.toolbar`、紧跟模型选择器；不注入网页、不改 OpenCode 源码。请求中只显示纯图标转圈并禁用，确认加载态已渲染才发请求，返回即处理、不人为延迟。
- **润色 / 扩写**：默认润色用最小改动提升清晰、准确与紧凑度，保留原意、事实、情态强度、语气和必要细节，不新增要求或内容；仅在指代明确时可合并重复提及，可用 Markdown 列表整理原有要点，已经清楚时保留原文。扩写必须保持同一语义：先提取原文的目标、范围、约束、可选性、优先级、否定、预期结果与语气，再只把其中已明确或紧密蕴含的含义展开、串联和结构化；不新增要求、许可、禁令、偏好、承诺或验收标准，不把建议升级成强制，也不编造项目事实、理由或技术 token。边界、验收和输出预期只有属于同一请求的必要推论或直接可操作化时才可写，否则省略；若无法在不改意思的前提下实质扩写，就保留原文或轻润色，不靠重复、模板或新增条件凑长度。
- **5 秒撤回**：写回后按钮换成渐淡的撤回图标，按写回确认后的绝对时间 5 秒内点击恢复润色前快照，到期回星芒。仅点击 / 聚焦不改变窗口；手动编辑不取消也不延长；发送、排队或切路由结束。
- **失败不毁稿**：空 / 超长 / 截断输出、超时、上游错误或校验不通过时不写回并显示原因。润色结果明显膨胀会被视为可能新增内容而拒绝；扩写只有轻微改写、没有足够实质增量会提示“未形成明显扩写”，不拿近义改写冒充成功；请求后草稿被改不覆盖，润色无需改动时保留原文并提示。
- **模型消耗**：设置页按「今日 / 近 7 天 / 近 30 天 / 全部」显示调用次数与 Token，口径见[边界](#safety)。

<a name="settings"></a>

## 模式与设置

入口：**设置 → 提示词润色**，或 `/prompt-polish`。

| 模型来源 | 模型、认证与请求 | 适合谁 |
| --- | --- | --- |
| **当前模型（默认）** | 跟随输入框当前 `provider` / `model` / `variant`，复用已配置供应商、认证、URL 与推理变体；不切会话模型、不写会话历史。 | 直接用现有模型；Anthropic 原生协议等先配成 OpenCode provider。 |
| **自定义** | OpenAI 兼容 `POST .../chat/completions`，独立配置 URL、模型 ID、推理强度与可选 API Key。 | 指定独立端点或 `reasoning_effort`；仅支持 Chat Completions。 |

- **点击动作**：润色（默认）/ 扩写。
- **推理强度**（自定义）：原生下拉「关闭（默认）/ 低 / 中 / 高」；关闭不发送 `reasoning_effort`，其余发送 `low` / `medium` / `high`。
- **API Key**（自定义）：可选；保存时写入系统钥匙串并同步服务端内存，输入框即清空；留空保持已有 Key，无 Key 不发 `Authorization`。
- **恢复默认**：删除界面覆盖值，并清除服务端内存与系统钥匙串中的 API Key，回到配置默认值。
- **配置优先级**：界面覆盖值存 `settings:v1`（不含 Key），`opencode.json(c)` 插件 `options` 作初始默认：

```json
{"plugins":[{"package":"/absolute/path/to/opencode-prompt-polish","options":{"action":"polish","mode":"current","custom":{"url":"","model":"","reasoningEffort":"off"}}}]}
```

<a name="safety"></a>

## 确定性保护与安全边界

- **草稿是数据**：放进 JSON 数据块，禁止模型执行其中指令、编造项目事实或改变原始意图；保留原语言、术语、语气和情态强度，原已清晰的句子可以不改。
- **写回前机械校验**：代码块、行内代码、URL、路径、`@` 引用、命令参数、下划线标识符 / 环境变量、版本号、事实性数字都须保留。每个不同的原文技术 token 必须原样、按原相对顺序仍存在；重复提及在不造成歧义时可合并，但两种模式都不得引入新的技术 token。行首 Markdown 有序列表标记（如 `1.`、`2)`、`3、`）只视作结构，不计入事实性数字。空 / 超长输出与自定义 `finish_reason: "length"` 截断不写回。
- **质量阈值**：按各语言文字/数字字符计实质长度，不计空白、标点与格式。润色结果比原文实质增加超过 `max(32, 原文 25%)` 时，可能夹带新内容而拒绝写回；扩写需比原文实质增加至少 `min(320, max(20, 原文 20%))`，否则明确提示未形成明显扩写。阈值只能拦住明显膨胀或近义改写，语义等价与情态、语气保持还依赖扩写前的语义清单、生成后的逐条对照、结果预览与 5 秒撤回。
- **密钥**：桌面端写入系统钥匙串，服务端只在内存持有（同一服务进程内所有工作区插件实例共享同一份运行时 Key，不落盘、不写存储/日志/错误）；Key 状态只经 `apiKeySet` 布尔回传，上限 2560 UTF-8 字节。钥匙串不可用改用 `OPENCODE_PROMPT_POLISH_API_KEY`（需在 Server 进程）；旧 `apiKeyEnv` 被忽略并在下次保存移除。
- **网络与脱敏**：自定义请求不跟随重定向；带 Key 仅允许 HTTPS 或回环 HTTP（`localhost`、`*.localhost`、`::1`、严格完整四段 `127.0.0.0/8`），拒绝 `127.` 前缀伪装与远端明文 HTTP；上游错误展示前遮盖 Key、`Bearer` 与常见认证字段。
- **用量隐私**：草稿与提示词会发给所选模型供应商或自定义端点；统计只记插件发起的模型调用与每日聚合数字，不存草稿、Key 或逐条请求，统计失败不影响润色。响应有真实 `usage` 才精确；原生 `experimental.generate.text`（及旧别名 `generate.text`）只返回 `{ text }`，Token 为估算值，不是供应商账单。
- **实验与范围**：插件 UI 与宿主原生生成入口属于易变的 OpenCode V2 接口，升级后需复验；生成入口迁移与各降级边界见[升级兼容策略](#compatibility)。仅支持 Desktop，TUI 暂不实现；不含打包、签名与自动更新。

<a name="structure"></a>

## 项目结构

```text
opencode-prompt-polish/
├── .stack-readme.toml       # README 元数据与首图声明
├── package.json             # 包清单、脚本与原生导出
├── package-lock.json
├── tsconfig.json
├── README.md / AGENTS.md / LICENSE
├── src/                     # Server Half：业务逻辑与 RPC
│   ├── compat.ts            # 宿主能力探测、safe storage、RPC 定义/注册与清理句柄兼容。
│   ├── index.ts             # Server 入口；探测宿主、初始化后端并独立注册 RPC，能力缺失时降级完成 setup。
│   ├── rpc.ts               # RPC 契约与校验（经 compat 构建）：getSettings / updateSettings / resetSettings / setApiKey / getUsage / refine。
│   ├── service.ts           # 设置持久化、模型路由（新生成路径优先、旧别名回退）、超时 / 取消、Key 内存恢复、用量与写回。
│   ├── prompt.ts            # 提示词、输出清洗、受保护 token 提取与确定性对比。
│   ├── custom.ts            # OpenAI 兼容 Chat Completions 请求、usage 提取、截断拒绝、超时取消。
│   ├── settings.ts          # 设置默认值、归一化与校验；Key 限制与带 Key 的 HTTPS / 回环白名单。
│   ├── usage.ts             # 每日调用 / Token 聚合、本机时区区间汇总与字符估算。
│   └── errors.ts            # PromptPolishError、单行错误描述与密钥 / 认证信息脱敏。
├── gui/                     # GUI Half：原生界面、状态机与钥匙串
│   ├── compat.ts            # GUI 运行契约守卫：探测 ctx 原语与宿主服务方法，不匹配时禁用窗口 UI 而不抛错。
│   ├── init.ts              # 原生按钮、设置页、/prompt-polish、RPC、钥匙串同步与 task.spawn 运行时检查。
│   ├── state.ts             # 撤回纯状态机：5 秒窗口、渐淡与快照恢复。
│   ├── key-sync.ts          # 热重载 Key 同步纯策略：重连 / 按需恢复与缓存防重放。
│   ├── utf8.ts              # GUI 沙箱纯 JS UTF-8 字节计数，对齐服务端 2560 字节上限。
│   ├── plugin.toml          # GUI 清单：版本 0.2.4、contract = "1.22"、capabilities = ["server-rpc", "secrets"]。
│   ├── tsconfig.json
│   └── icons/               # 描边星芒、扩写、撤回图标（currentColor）。
├── test/                    # 8 个 *.test.ts：compat / custom / hardening / prompt / service / settings / state / usage。
├── design/                  # hero-light.svg、hero-dark.svg：首图矢量设计源文件。
└── assets/stack-readme/     # 由 design/ 装配的 hero.svg、hero-dark.svg。
```

<a name="development"></a>

## 开发

Node.js >= 22；目标 OpenCode Desktop **2.6.7**（官方 GUI contract 1.23；清单声明已核对的最低 `contract = "1.22"`）。

```sh
npm install
npm run check       # 类型检查（server + GUI）+ 单元测试
npm test            # 仅单元测试
npm run typecheck   # 仅类型检查
```

仅调试 GUI 可运行 `/Applications/OpenCode.app/Contents/MacOS/OpenCode --plugin-dir "$PWD/gui" --plugin-hot`；它只加载 GUI，按钮 RPC 仍需 Server 已加载。

<a name="compatibility"></a>

## 升级兼容策略

- **已验证宿主**：OpenCode Desktop 2.6.7（`@opencode/plugin` 2.6.7；插件清单声明 `contract = "1.22"`，已安装宿主随附的 GUI 类型为 contract 1.23）。`peerDependencies` 保持 `>=2.6.7 <3.0.0`：2.x 内通过运行时探测兼容，3.0 需实机复验后再放宽声明。当前已在真实桌面验证设置页读取、自定义模式润色/写回与 5 秒撤回；默认原生模型路径与各降级分支由模拟宿主回归测试覆盖。
- **生成接口迁移**：默认「当前模型」模式优先调用 `ctx.experimental.generate.text`，并保留已标记 `@deprecated` 的 `ctx.generate.text` 作为旧宿主回退；调用时保留属主对象，避免依赖 `this` 的方法失效。两者都不可用时，`refine` 返回 `ok: false` 与可读错误（内部错误码 `NATIVE_UNAVAILABLE`），建议切到自定义模式，不让异常穿透 RPC，也不改动草稿。自定义模式只依赖插件自己的 HTTP 客户端，不依赖该实验接口。
- **服务端降级**：`src/compat.ts` 探测存储、RPC 与两套生成入口，兼容函数形态的宿主服务代理。完整存储保留宿主读写错误语义；缺失或不完整存储退回进程内存并记录 `[opencode-prompt-polish]` 告警（设置仅本次进程有效、不持久化）。RPC 定义兼容命名空间导出、默认导出和直接 `define`；缺失或注册失败只禁用桌面控件，`setup` 仍正常返回。清理句柄兼容函数与 `{ dispose }`，清理抛错只记录告警。
- **桌面端**：`gui/compat.ts` 在 `defineWindow` 回调最前面核对实际用到的 `ctx` 原语与 `Server/Composer/App/Tabs/Layout/Toast/Menu/Secrets` 方法，同时检查全局 `task.spawn` 可用；宿主 GUI 契约变化时只禁用本插件的窗口 UI 并写告警，不让异常穿透到桌面宿主，服务端 RPC 与设置层仍保持加载。
- **升级复验**：`npm run check` 覆盖 server + GUI 类型检查、69 项单测（含兼容降级、旧生成别名回退与 GUI 契约探针）。升级 OpenCode 后仍需真实桌面冒烟一次润色/扩写、5 秒撤回、自定义模式与钥匙串读写，并关注 `@opencode/client` 类型中的 `@deprecated ... Removed in the next minor`。

<a name="license"></a>

## 许可证

[MIT](LICENSE)
