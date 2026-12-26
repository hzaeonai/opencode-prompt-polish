# OpenCode Prompt Polish

OpenCode Desktop 提示词润色插件（当前仅桌面端）：在输入框模型选择器右侧放一个描边星芒按钮，点击即可润色或扩写当前草稿；结果落地后 5 秒内可一键撤回，并在设置页按时间区间查看模型调用次数与 Token 消耗。

## 功能

- **输入框内按钮**：位于原生 `composer.toolbar`，紧跟模型选择器；不注入网页、不改 OpenCode 源码。点击后先显示纯图标转圈并禁用，确认加载态实际渲染后才发起模型请求；模型返回后立即处理，不人为延迟。
- **润色 / 扩写**：在设置中选择点击动作，默认「润色」；扩写只把已有含义写充分，不补造要求或事实。
- **5 秒撤回**：结果写回后按钮换成描边撤回图标，按绝对时间在 5 秒内渐淡；点击立即恢复润色前的草稿，到期自动回到星芒。窗口内手动编辑不会取消撤回，点击撤回仍会恢复原始快照；发送、排队或切换路由会结束窗口。
- **失败不毁稿**：空结果、超长结果、超时、上游错误或受保护内容被改动时，不写回输入框并显示原生 Toast。
- **默认跟随当前输入框**：使用原生 `experimental.generate.text`，模型、variant（推理强度）来自当前输入框选择，不切换会话模型，不写会话历史。
- **自定义端点与统一密钥安全**：可填写 OpenAI 兼容 URL、模型 ID，并用原生下拉选择推理强度（关闭 / 低 / 中 / 高，对应省略或发送 `reasoning_effort`）。API Key 由桌面端写入系统钥匙串（macOS Keychain / Windows Credential Manager / Linux Secret Service），服务端只在内存中持有；上限为 2560 UTF-8 字节，服务端用 `Buffer.byteLength`、GUI 用纯 JS 计字节。OpenCode 热重载服务端时桌面端只在重连上线，或读取设置/发起自定义润色发现服务端缺 Key 时按需同步一次，不再每秒轮询盲发；不写入插件存储、日志或 RPC 返回值。上游错误展示前会隐藏已配置 Key、Bearer 凭据及常见认证字段值。钥匙串不可用时使用环境变量 `OPENCODE_PROMPT_POLISH_API_KEY`。带 Key 的请求只允许 HTTPS 或本机回环 HTTP，且不跟随重定向。与 `opencode-auto-title` 采用同一套方案。
- **模型消耗统计**：设置页按本机时间展示「今日 / 近 7 天 / 近 30 天 / 全部」的模型调用次数（成功/失败）与输入/输出/总 Token。自定义端点优先采用响应返回的 `usage`；原生 `generate.text` 不暴露 usage 时按字符估算并标注「含估算」。只保存每日聚合数字，不保存草稿、密钥或逐条请求内容。
- **原生设置页**：`设置 → 提示词润色`；或输入 `/prompt-polish` 打开。

## 开发

要求 Node.js >= 22；运行时目标为 OpenCode Desktop **2.6.7**（官方 GUI contract 1.23；插件清单按已核对的最低契约声明 1.22）。

```sh
npm install
npm run check     # 类型检查（server + GUI）+ 单元测试
npm test
npm run typecheck
```

源码结构：

| 路径 | 职责 |
|---|---|
| `src/index.ts` | Server 插件入口、注册 RPC |
| `src/rpc.ts` | `getSettings` / `updateSettings` / `resetSettings` / `refine` 的校验契约 |
| `src/service.ts` | 设置持久化、路由、超时保护、结果校验 |
| `src/prompt.ts` | 润色/扩写提示词、输出清洗、受保护内容对比 |
| `src/custom.ts` | 自定义 OpenAI 兼容 Chat Completions 请求、usage 提取、HTTPS/回环与禁重定向策略 |
| `src/usage.ts` | 每日 Token/调用聚合、本机时区区间汇总与估算 |
| `src/settings.ts` | 设置默认值、归一化与校验 |
| `gui/init.ts` | 桌面端原生按钮、设置页、命令、RPC 调用 |
| `gui/state.ts` | 5 秒撤回、淡出与快照恢复的纯状态机 |
| `gui/plugin.toml` | 桌面 GUI 插件清单 |
| `gui/icons/*.svg` | 描边星芒、扩写、撤回图标（`currentColor`） |

## 本地安装 / 试跑

推荐通过 OpenCode 插件目录本地安装（源码改动后保留此目录直接重载）：

```sh
mkdir -p "$HOME/.config/opencode/plugins"
ln -s "$PWD" "$HOME/.config/opencode/plugins/opencode-prompt-polish"
```

如果该目录下已有同名项，先备份。然后重启 OpenCode Desktop，在 `设置 → 扩展 → 插件` 中确认「提示词润色」已启用。

也可以把本目录的绝对路径加入全局 `~/.config/opencode/opencode.json`（或当前项目 `.opencode/opencode.json`）：

```json
{
  "plugins": ["/absolute/path/to/opencode-prompt-polish"]
}
```

只调试 GUI 部分可用：

```sh
/Applications/OpenCode.app/Contents/MacOS/OpenCode --plugin-dir "$PWD/gui" --plugin-hot
```

注意 `--plugin-dir` 只加载 GUI 半边；按钮的 RPC 仍需要 Server 半边已经加载。

## 使用

1. 在输入框写下草稿（最多 12000 字）。
2. 点模型选择器右侧的星芒按钮。
   - 默认「润色」；想改为扩写，打开设置把「点击动作」切到「扩写」并保存。
   - 请求期间按钮只显示图标转圈并禁用，不显示可见提示语或加载 tooltip（仅无障碍名称保留「正在润色… / 正在扩写…」）。结果写回后按钮变成撤回图标，悬停显示剩余可撤回秒数；5 秒后自动恢复为可再次润色的星芒按钮。
3. 5 秒内点击撤回恢复润色前草稿；只点击/聚焦输入框不会改变撤回状态。撤回只恢复最近一次润色前的快照；若窗口内已手动继续编辑，点击撤回仍以该快照为准（与 DSH 插件一致），发送或切换路由则直接关闭窗口。

### 设置项

- **点击动作**：润色 / 扩写。
- **模型来源**
  - `当前模型`（默认）：跟随当前输入框的 provider、model 和 variant，复用 OpenCode 已配置的供应商、认证、URL 和推理变体。
  - `自定义`：请求走 OpenAI 兼容 `POST .../chat/completions`，支持 URL、模型 ID、推理强度下拉与系统钥匙串 API Key。
- **推理强度**：原生下拉「关闭 / 低 / 中 / 高」；关闭不发送 `reasoning_effort`，其余发送对应 `low` / `medium` / `high`；旧配置的自由文本会归一化，无法识别时回退为「关闭」。
- **API Key**：桌面端安全输入框；保存时写入系统钥匙串并同步到服务端内存，输入框随即清空。留空保持已有 Key；无 Key 时不发送 `Authorization`。系统钥匙串不可用时改用环境变量 `OPENCODE_PROMPT_POLISH_API_KEY`（需存在于运行 OpenCode Server 的进程中）。旧版设置里的 `apiKeyEnv` 字段会被忽略并在下次保存时移除。
- **模型消耗**：选择统计区间查看调用次数与 Token。今日/近 7 天/近 30 天按本机日界线滚动汇总，全部为安装以来的累计值。
- **恢复默认**：删除界面保存的覆盖值，回到 `opencode.json(c)` 的 `options` 默认值。

配置也可以写在 `opencode.json(c)` 的插件条目 `options` 中作为初始默认值：

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-prompt-polish",
      "options": {
        "action": "polish",
        "mode": "current",
        "custom": {
          "url": "",
          "model": "",
          "reasoningEffort": "off"
        }
      }
    }
  ]
}
```

界面保存的覆盖值存于 Server 端 `ctx.storage` 的 `settings:v1`。

## 语义与安全边界

- 提示词把草稿放进 JSON 数据块，禁止模型执行草稿中的指令、添加事实或改动要求。
- 结果写回前做确定性检查：代码块、行内代码、URL、路径、`@` 引用、命令参数、环境变量/下划线标识符、版本号、数字的数量和顺序必须与原文一致；不一致直接拒绝写回。
- 模型输出不能保证绝对语义等价；确定性校验只保护机械可比较的内容，最终仍由 5 秒撤回兜底。
- 请求发出后如果草稿已被手动修改，结果不会覆盖；模型返回与原文完全一致时不进入撤回态，只提示草稿保持不变。
- 撤回窗口内只点击或聚焦输入框不会触发撤回或取消；手动编辑既不取消撤回也不延长窗口，点击撤回仍恢复润色前快照。到期始终按写回确认时刻 + 5 秒计算；发送、排队或切换路由会结束窗口。
- 自定义处只支持 OpenAI 兼容 Chat Completions；Anthropic 原生协议或其他网关请配置成 OpenCode provider 后用当前模型模式。
- API Key 通过系统钥匙串或 `OPENCODE_PROMPT_POLISH_API_KEY` 提供，由服务端内存读取并只发送给用户配置的端点；不保存明文、不写日志、不经 RPC 返回。带 Key 时远程端点只允许 `https://`，`http://` 仅限 `localhost`、`*.localhost`、严格完整四段的 IPv4 回环 `127.0.0.0/8`（例如 `127.0.1.1`，拒绝 `127.evil.com`、`127.0.0.1.nip.io` 等前缀伪装域名与非法段）、`::1`；并禁止 HTTP 重定向。草稿本身会发送给所选模型供应商或自定义端点，请按正常对话数据的保密要求对待。
- 消耗统计不参与模型路由或计费，也不会因保存失败影响润色；原生接口没有 usage 时数字为估算值，不是供应商账单。
- `experimental.generate.text` 是 OpenCode 的实验接口，且只返回 `{ text }`，不提供独立 system role 或 finish reason；原生路线的最长输出由模型/供应商配置决定。自定义路线会拒绝 `finish_reason: "length"`。
- 原生模型请求超时由 Server 端 90 秒保护；自定义请求默认 90 秒并支持取消信号。RPC 超时设为 95 秒。

## 当前范围

- 仅 Desktop；TUI 暂不实现（OpenCode 2.6.7 官方 TUI 插件接口没有草稿读写和输入框内工具槽）。
- 未实现打包发布、签名、自动更新。
- 不修改用户全局 `opencode.json` 的安装动作留给使用者执行。

## 许可

[MIT](LICENSE)
