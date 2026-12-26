# OpenCode Prompt Polish

OpenCode Desktop 提示词润色插件（当前仅桌面端）：在输入框模型选择器右侧放一个描边星芒按钮，点击即可润色或扩写当前草稿；结果落地后 5 秒内可一键撤回。

## 功能

- **输入框内按钮**：位于原生 `composer.toolbar`，紧跟模型选择器；不注入网页、不改 OpenCode 源码。点击后先显示纯图标转圈并禁用，确认加载态实际渲染后才发起模型请求；模型返回后立即处理，不人为延迟。
- **润色 / 扩写**：在设置中选择点击动作，默认「润色」；扩写只把已有含义写充分，不补造要求或事实。
- **5 秒撤回**：结果写回后按钮换成描边撤回图标，按绝对时间在 5 秒内渐淡；点击立即恢复润色前的草稿，到期自动回到星芒。窗口内手动编辑不会取消撤回，点击撤回仍会恢复原始快照；发送、排队或切换路由会结束窗口。
- **失败不毁稿**：空结果、超长结果、超时、上游错误或受保护内容被改动时，不写回输入框并显示原生 Toast。
- **默认跟随当前输入框**：使用原生 `experimental.generate.text`，模型、variant（推理强度）来自当前输入框选择，不切换会话模型，不写会话历史。
- **自定义端点**：可填写 OpenAI 兼容 URL、模型 ID、可选 `reasoning_effort`，以及可选的 API Key 环境变量名。密钥本身不会存入插件存储或经 RPC 回传。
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
| `src/custom.ts` | 自定义 OpenAI 兼容 Chat Completions 请求 |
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
  - `自定义`：请求走 OpenAI 兼容 `POST .../chat/completions`，支持 URL、模型 ID、推理强度和 API Key 环境变量名。
- **API Key 环境变量**：只保存变量名；变量需存在于运行 OpenCode Server 的进程环境中。留空不发送 `Authorization`。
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
          "reasoningEffort": "",
          "apiKeyEnv": ""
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
- API Key 只通过 `apiKeyEnv` 指定的环境变量读取并发送给自定义端点，不保存密钥值、不写日志、不经 RPC 返回；远程端点应使用 `https://`。草稿本身会发送给所选模型供应商或自定义端点，请按正常对话数据的保密要求对待。
- `experimental.generate.text` 是 OpenCode 的实验接口，且只返回 `{ text }`，不提供独立 system role 或 finish reason；原生路线的最长输出由模型/供应商配置决定。自定义路线会拒绝 `finish_reason: "length"`。
- 原生模型请求超时由 Server 端 90 秒保护；自定义请求默认 90 秒并支持取消信号。RPC 超时设为 95 秒。

## 当前范围

- 仅 Desktop；TUI 暂不实现（OpenCode 2.6.7 官方 TUI 插件接口没有草稿读写和输入框内工具槽）。
- 未实现打包发布、签名、自动更新。
- 不修改用户全局 `opencode.json` 的安装动作留给使用者执行。

## 许可

[MIT](LICENSE)
