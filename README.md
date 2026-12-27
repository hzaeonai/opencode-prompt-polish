<!-- stack-readme:masthead -->
<div align="center">

<h1>opencode-prompt-polish</h1>

<p><strong>OpenCode Desktop 提示词润色插件：在输入框模型选择器右侧放一颗描边星芒，点一下即可润色或扩写草稿；结果写回后 5 秒内可一键撤回。</strong></p>

<p><a href="#quick-start"><strong>快速开始</strong></a> &nbsp;·&nbsp; <a href="#features"><strong>核心能力</strong></a> &nbsp;·&nbsp; <a href="#settings"><strong>模式与设置</strong></a> &nbsp;·&nbsp; <a href="#safety"><strong>保护与边界</strong></a> &nbsp;·&nbsp; <a href="#structure"><strong>项目结构</strong></a> &nbsp;·&nbsp; <a href="#development"><strong>开发</strong></a></p>

<!-- stack-readme:metadata -->
<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-eab308?style=flat-square" alt="许可证 · MIT"></a>
  <img src="https://img.shields.io/badge/OpenCode-V2.6.7-3776ab?style=flat-square" alt="OpenCode V2.6.7">
  <img src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-0.2.1-16a34a?style=flat-square" alt="版本 · 0.2.1">
</p>

</div>
<!-- stack-readme:masthead:end -->

<!-- stack-readme:hero:start -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/stack-readme/hero-dark.svg">
    <img width="960" src="assets/stack-readme/hero.svg" alt="首图（界面示意）：OpenCode Desktop 底部输入框里，原始口语草稿「登录接口报错了帮我看看怎么回事」旁的模型选择器右侧，描边星芒按钮高亮并显示加载环；下一帧草稿变为「请帮我排查登录接口报错的原因，并说明问题可能出在哪里。」，右侧撤回按钮与「撤回润色（5s）」提示渐淡。底部标注：跟随当前模型 / 自定义端点 · 确定性防改偏 · 5 秒一键撤回 · 钥匙串存 Key。">
  </picture>
</p>
<!-- stack-readme:hero:end -->

<a name="quick-start"></a>

## 快速开始

### 让 Agent 安装

```text
请把当前仓库安装为 OpenCode Desktop 插件并启用：
1. 将仓库软链到 ~/.config/opencode/plugins/opencode-prompt-polish（先备份同名旧项，无需修改 opencode.json）。
2. 重启 OpenCode Desktop，到 设置 → 扩展 → 插件 确认「提示词润色」已启用，并允许它声明的 server-rpc 与 secrets 能力。
3. 打开 设置 → 提示词润色，保持默认的「当前模型」，回到会话输入框，确认模型选择器右侧能看到描边星芒按钮。
```

### 手动安装与首次验证

1. 在仓库根目录执行。OpenCode 自动发现插件目录，无需修改 `opencode.json`；若目标已存在，先备份：
   ```sh
   mkdir -p "$HOME/.config/opencode/plugins"
   ln -s "$PWD" "$HOME/.config/opencode/plugins/opencode-prompt-polish"
   ```
   也可以把本目录的绝对路径写入全局 `~/.config/opencode/opencode.json`（或项目 `.opencode/opencode.json`）的 `plugins` 数组。
2. 重启 OpenCode Desktop，在 **设置 → 扩展 → 插件** 确认「提示词润色」已启用；插件清单声明 `capabilities = ["server-rpc", "secrets"]`，修改插件文件后按提示重新确认。
3. 在任意会话的输入框写一段草稿，点模型选择器右侧的星芒。成功时草稿被改写、按钮变成渐淡的撤回图标；也可以打开 **设置 → 提示词润色** 或输入 `/prompt-polish` 检查设置。

<a name="features"></a>

## 核心能力

- **输入框内的原生按钮**：位于 `composer.toolbar`，紧跟模型选择器；不注入网页、不改 OpenCode 源码。请求期间按钮只显示纯图标转圈并禁用，确认加载态已渲染才发起请求，模型返回后立即处理，不人为延迟。
- **润色 / 扩写**：默认「润色」，改写表达并保持紧凑；切到「扩写」只把已有含义写充分，不补造要求、事实、例子或数字。草稿上限 12000 字。
- **5 秒撤回**：结果写回后按钮换成描边撤回图标，按写回确认后的绝对时间在 5 秒内线性渐淡；点击立即恢复润色前的草稿快照，到期自动回到星芒。只点击或聚焦输入框不会改变撤回；窗口内手动编辑不取消也不延长，点击撤回仍恢复原快照；发送、排队或切换路由会结束窗口。
- **失败不毁稿**：空结果、超长、截断、超时、上游错误或受保护内容被改动时，不写回输入框，保留原草稿并用原生 Toast 说明原因；请求期间草稿已被修改时结果不会覆盖，模型返回原文时只提示草稿保持不变。
- **模型消耗**：设置页按本机时间展示「今日 / 近 7 天 / 近 30 天 / 全部」的调用次数（成功 / 失败）与输入 / 输出 / 总 Token，口径见[安全边界](#safety)。

<a name="settings"></a>

## 模式与设置

设置入口：**设置 → 提示词润色**，或在输入框输入 `/prompt-polish`。

| 模型来源 | 模型、认证与请求 | 适合谁 |
| --- | --- | --- |
| **当前模型（默认）** | 跟随当前输入框的 `provider`、`model` 与 `variant`，复用 OpenCode 已配置的供应商、认证、URL 和推理变体；不切换会话模型，不写会话历史。 | 想直接用现有模型，或已在 OpenCode 配好其他供应商（Anthropic 原生协议等也先配成 provider 再选这里）。 |
| **自定义** | 走你填写的 OpenAI 兼容 `POST .../chat/completions`，独立设置模型 URL、模型 ID、推理强度与可选 API Key。 | 想指定独立端点、模型或 `reasoning_effort`；仅支持 Chat Completions 协议。 |

其余设置项：

- **点击动作**：润色 / 扩写，默认润色。
- **推理强度**（自定义）：原生下拉「关闭 / 低 / 中 / 高」；关闭不发送 `reasoning_effort`，其余发送 `low` / `medium` / `high`。
- **API Key**（自定义）：可选。桌面端安全输入框保存时写入系统钥匙串并同步到服务端内存，输入框随即清空；留空保持已有 Key，无 Key 时不发送 `Authorization`。
- **恢复默认**：删除界面保存的覆盖值，并清除服务端内存与系统钥匙串中的 API Key，回到配置默认值。

界面保存的覆盖值存于 Server 端 `ctx.storage` 的 `settings:v1`（不含 API Key）。`opencode.json(c)` 中插件条目的 `options` 可作为初始默认值：

```json
{
  "plugins": [{
    "package": "/absolute/path/to/opencode-prompt-polish",
    "options": {
      "action": "polish",
      "mode": "current",
      "custom": { "url": "", "model": "", "reasoningEffort": "off" }
    }
  }]
}
```

<a name="safety"></a>

## 确定性保护与安全边界

- **草稿是数据，不是指令**：提示词把草稿放进 JSON 数据块，禁止模型执行草稿里的指令、添加事实或改动要求；改写保留原语言、术语与段落结构。
- **写回前机械校验**：代码块、行内代码、URL、路径、`@` 引用、命令参数、下划线标识符（含环境变量形式）、版本号、数字的**数量和顺序**必须与原文一致；任一不一致直接拒绝写回。空输出、超长输出、自定义响应 `finish_reason: "length"` 截断同样不写回。
- **语义仍有限**：确定性校验只保护机械可比较的 token，不保证绝对语义等价；最终由 5 秒撤回兜底。
- **密钥**：Key 只由桌面端写入系统钥匙串（macOS Keychain / Windows Credential Manager / Linux Secret Service），服务端只在内存持有，API Key 状态只经 `apiKeySet` 布尔回传；Key 不写插件存储、日志或错误信息，保存前校验上限 2560 UTF-8 字节。钥匙串不可用时改用固定环境变量 `OPENCODE_PROMPT_POLISH_API_KEY`（需存在于运行 OpenCode Server 的进程中）；旧版 `apiKeyEnv` 配置会被忽略并在下次保存时移除。
- **网络**：自定义请求一律不跟随重定向；带 Key 时只允许 HTTPS 或本机回环 HTTP，回环只认 `localhost`、`*.localhost`、`::1` 与严格完整的 `127.0.0.0/8` 四段地址，拒绝以 `127.` 开头的伪回环域名，也拒绝远端明文 HTTP。
- **错误脱敏**：上游错误展示前会隐藏已配置的 Key、`Bearer` 凭据与常见认证字段值，只留压缩后的诊断信息。
- **用量与隐私**：草稿与提示词会发送给你选择的模型供应商或自定义端点；「模型消耗」只统计插件发起的模型调用，只保存每日聚合数字（调用成功 / 失败、输入 / 输出 / 估算次数），不保存草稿、Key 或逐条请求，统计失败不影响润色。自定义响应优先采用真实 `usage`；原生 `generate.text` 不返回 usage，其 Token 为估算值，不是供应商账单。
- **实验接口与范围**：`experimental.generate.text` 是 OpenCode 的实验接口，只返回 `{ text }`，不提供独立 system role 或 finish reason，原生路线输出上限由模型 / 供应商决定；原生调用与插件 UI 升级 OpenCode 后需复验。当前仅支持 Desktop，TUI 暂不实现（OpenCode 2.6.7 TUI 插件接口没有草稿读写和输入框工具槽）；仓库不含打包、签名与自动更新。

<a name="structure"></a>

## 项目结构

| 路径 | 职责 |
| --- | --- |
| `src/index.ts` | Server 插件入口；注册 RPC，由后端处理设置、模型路由与用量。 |
| `src/rpc.ts` | 类型化 RPC 契约与输入 / 输出校验，完整方法：`getSettings`、`updateSettings`、`resetSettings`、`setApiKey`、`getUsage`、`refine`。 |
| `src/service.ts` | 后端编排：设置持久化与校验、当前模型 / 自定义模型路由、超时保护、Key 内存恢复、用量记录、受保护写回。 |
| `src/prompt.ts` | 润色 / 扩写提示词、输出清洗、受保护 token 提取与确定性对比，是写回前校验的入口。 |
| `src/custom.ts` | OpenAI 兼容 Chat Completions 端点候选、请求、响应文本 / `usage` 提取、超时与取消、截断拒绝。 |
| `src/settings.ts` | 设置默认值、归一化与校验；API Key 长度 / 字符校验与带 Key 的 HTTPS / 回环 URL 白名单。 |
| `src/usage.ts` | 每日调用与 Token 聚合、本机日界线区间汇总、无 `usage` 时的字符估算。 |
| `src/errors.ts` | `PromptPolishError` 错误类型、单行错误描述与密钥 / 认证信息脱敏。 |
| `gui/init.ts` | 桌面端原生星芒 / 撤回按钮与设置页、`/prompt-polish` 命令、RPC 调用、钥匙串读写与重连 / 按需同步。 |
| `gui/state.ts` | 空闲 / 请求中 / 写回 / 撤回 / 撤回中的纯状态机：5 秒窗口、线性渐淡与快照恢复。 |
| `gui/key-sync.ts` | 热重载后的 Key 同步纯策略：重连与按需恢复、缓存防重放。 |
| `gui/utf8.ts` | GUI 沙箱内纯 JS 的 UTF-8 字节计数，让桌面端与服务端对 2560 字节上限的口径一致。 |
| `gui/plugin.toml` | 桌面 GUI 插件清单：名称、版本 `0.2.1`、`contract = "1.22"`、`capabilities = ["server-rpc", "secrets"]`。 |
| `gui/icons/*.svg` | 描边星芒、扩写、撤回三个图标，使用 `currentColor` 随主题着色。 |
| `test/*.test.ts` | 提示词、状态机、服务 / RPC、自定义请求、设置、密钥与用量的单元测试。 |
| `design/hero-*.svg` · `assets/stack-readme/hero*.svg` | 浅 / 深双版原创首图的设计源文件与交付副本。 |

<a name="development"></a>

## 开发

要求 Node.js >= 22；运行时目标为 OpenCode Desktop **2.6.7**（官方 GUI contract 1.23；插件清单按已核对的最低契约声明 `contract = "1.22"`）。

```sh
npm install
npm run check       # 类型检查（server + GUI）+ 全部单元测试
npm test            # 仅运行单元测试
npm run typecheck   # 仅运行类型检查
```

只调试 GUI 半边可用：

```sh
/Applications/OpenCode.app/Contents/MacOS/OpenCode --plugin-dir "$PWD/gui" --plugin-hot
```

`--plugin-dir` 只加载 GUI，按钮的 RPC 仍需要 Server 半边已加载。

<a name="license"></a>

## 许可证

[MIT](LICENSE)
