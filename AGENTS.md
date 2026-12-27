# 项目协作约定

## 项目与范围
- 用途：OpenCode Desktop 提示词润色 / 扩写插件，一键改写输入框草稿并支持 5 秒撤回。
- 技术栈：TypeScript、Node.js >= 22、OpenCode 插件运行时 2.6.7；包管理器 npm（`package-lock.json`）。
- 交付范围：桌面端源码，不含 TUI、发布和自动安装。

## 定位与复用
- 关键入口：`src/index.ts`（server 插件 + RPC 注册）、`gui/init.ts`（Desktop 原生 UI）、`gui/state.ts`（撤回状态机）。
- 服务端逻辑在 `src/service.ts`；提示词与受保护内容校验集中 `src/prompt.ts`；不要在手势层重复业务规则。
- 修改前检查目标路径上的局部 `AGENTS.md`。

## 常用命令
| 工作目录 | 用途 | 命令 | 来源/验证状态 | 前置条件/副作用 |
|---|---|---|---|---|
| 仓库根 | 安装依赖 | `npm install` | `package.json` / 已执行 | 网络、写 `node_modules` |
| 仓库根 | 定向验证 | `npm test` | 已执行，55 项通过 | 仅本地测试，会起临时 HTTP 服务 |
| 仓库根 | 类型检查 | `npm run typecheck` | 已执行 | `tsc --noEmit` 与 GUI 配置 |
| 仓库根 | 合并前检查 | `npm run check` | 已执行 | 仅为类型检查和单测，不含真实 Desktop 交互 |

## 开发约定（stack-dev）
- 快测：`npm run check`
- 高风险：任意改动 `gui/init.ts` 的宿主信号、`view.Memo` 版本、`task`/定时器或原生 `Composer.SetText` 的调用方式；OpenCode Desktop 原生插件 API 对重入和异步上下文很敏感，必须真实桌面冒烟。
- 禁改：不修改 OpenCode 安装目录或用户 `~/.config/opencode` 来让测试通过；本地加载/软链由用户明确执行。

## 关键约束
- 默认模式复用 `ctx.experimental.generate.text` 并传输入框当前 `providerID + modelID + variant`，不切换用户会话模型。
- 自定义模式只支持 OpenAI 兼容 Chat Completions。API Key 与 `opencode-auto-title` 统一：GUI 经 `Secrets` 写系统钥匙串，服务端只在进程级内存持有（同一 OpenCode 服务进程会按工作区多次调用 `setup`，所有 backend 实例共享同一份运行时 Key；不要放在 backend 实例字段里），RPC 只返回 `apiKeySet`；环境变量回退固定为 `OPENCODE_PROMPT_POLISH_API_KEY`。带 Key 仅允许 HTTPS 或回环 HTTP，禁止重定向；不得把密钥写入 storage、日志或 RPC 返回值。
- 消耗统计只存每日聚合（调用成功/失败、输入/输出 Token、估算计数），不存草稿/密钥/逐条请求。自定义端点取响应 `usage`，原生 `generate.text` 无 usage 时明确估算；统计失败不得影响润色。
- 写回前必须通过 `normalizeRewrite` 与受保护 token 校验；不得把截断/空/超长输出写进草稿。
- 5 秒窗口以实际写回确认时起算，失效后必须恢复空闲；窗口内手动编辑不取消撤回，点击撤回恢复润色前快照；发送/切路由中断。
- 原生视觉用 `ui.iconButton` / `ui.button` / `ui.settingsList` / `ui.settingsRow` / `ui.field` / 语义 color token，图标是描边 `currentColor` SVG；设置页用原生行内下拉（值 + 箭头，打开 `Menu.OpenAsync`），不嵌 WebView，不使用工具栏式 `ui.segmented` 代替设置选择器。
- `ui.field` 由宿主 `ctx.CreateEditor` 驱动；凡是设置页 `view.Memo` 里有输入字段，memo version 必须包含每个 `editor.Version()`，否则按键值变化不会重绘，表现成「输入框无法输入」。
- OpenCode 2.6.7 的 composer dock 外层缓存不含插件 signal epoch：仅 `buttonChanged.Fire()` 不会让 `composer.toolbar` 在空闲窗口重绘。`paintButton()` 必须调用内容无副作用的 `Composer.InsertText("")` 触发宿主 Composer scope bump 后再 Fire；定时器每拍也用 `paintButton()`，不能只 Fire。
- 加载反馈不得人为延迟模型：先切 requesting 并 `paintButton()`，等待 `renderButton` 真正构建转圈（确认前心跳重试）后立即启动 RPC；不要 `sleep`/最短展示时间，也不要依赖用户再次输入触发重绘。
- `view.Handler` 的异步回调必须返回 Promise（`await runAction(...)` / `onPress: handler(() => save())`），禁止 `void asyncFn()` 丢弃；否则空闲窗口的请求 loading 不会重绘。请求期间按钮只显示图标转圈，不显示可见文字或加载 tooltip（仅为无障碍保留 label「正在润色… / 正在扩写…」）。点击后先 `Fire` 进入 requesting，由心跳重试直到 `renderButton` 确认已构建转圈；**确认后才启动 RPC**。不人为延迟 RPC 或展示结果：模型多快就多快处理，转圈只用于真实请求进行中的反馈。
- 5 秒确认/渐隐/到期观察器由宿主 `setTimeout` 单发链驱动：每一拍先排下一拍，再 `paintButton()`；进入 idle 后必须在 `renderButton` 确认已呈现正常按钮才停止，否则继续重排并重试，避免偶发漏帧把撤回图标留在屏幕。结束用 `clearTimeout` + token 作废旧回调。不得用 `while + await task.wait()` 轮询倒计时；真实空闲窗口必须能自动恢复。

## 验证与交付
- 纯逻辑（提示词、受保护 token、RPC handler、设置、custom HTTP、撤回状态机）用 `npm run check`。
- 变更 GUI 行为时，用 OpenCode Desktop 2.6.7 真实窗口验证：点击后立即看到转圈并禁用、成功写回后显示撤回图标与剩余秒数、窗口保持空闲也会按真实时间渐隐并在 5 秒到期自动恢复、点击撤回恢复快照、窗口内手动编辑不取消撤回、发送/切路由会停止观察器。`--inspect-background` 或长驻 CUA 脚本可能让帧暂时不呈现，需用独立调用复核最终可见状态。
- 报告实际执行的命令、结果和未验证项，不把类型检查通过描述成真实集成验收。
