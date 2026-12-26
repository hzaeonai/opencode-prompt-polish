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
| 仓库根 | 定向验证 | `npm test` | 已执行，33 项通过 | 仅本地测试，会起临时 HTTP 服务 |
| 仓库根 | 类型检查 | `npm run typecheck` | 已执行 | `tsc --noEmit` 与 GUI 配置 |
| 仓库根 | 合并前检查 | `npm run check` | 已执行 | 仅为类型检查和单测，不含真实 Desktop 交互 |

## 开发约定（stack-dev）
- 快测：`npm run check`
- 高风险：任意改动 `gui/init.ts` 的宿主信号、`view.Memo` 版本、`task`/定时器或原生 `Composer.SetText` 的调用方式；OpenCode Desktop 原生插件 API 对重入和异步上下文很敏感，必须真实桌面冒烟。
- 禁改：不修改 OpenCode 安装目录或用户 `~/.config/opencode` 来让测试通过；本地加载/软链由用户明确执行。

## 关键约束
- 默认模式复用 `ctx.experimental.generate.text` 并传输入框当前 `providerID + modelID + variant`，不切换用户会话模型。
- 自定义模式只支持 OpenAI 兼容 Chat Completions；API Key 只允许环境变量名，不得把密钥写入插件 storage、日志或 RPC 返回值。
- 写回前必须通过 `normalizeRewrite` 与受保护 token 校验；不得把截断/空/超长输出写进草稿。
- 5 秒窗口以实际写回确认时起算，失效后必须恢复空闲；窗口内手动编辑不取消撤回，点击撤回恢复润色前快照；发送/切路由中断。
- 原生视觉用 `ui.iconButton` / `ui.button` / `ui.settingsList` / `ui.settingsRow` / `ui.field` / 语义 color token，图标是描边 `currentColor` SVG；设置页用原生行内下拉（值 + 箭头，打开 `Menu.OpenAsync`），不嵌 WebView，不使用工具栏式 `ui.segmented` 代替设置选择器。
- `ui.field` 由宿主 `ctx.CreateEditor` 驱动；凡是设置页 `view.Memo` 里有输入字段，memo version 必须包含每个 `editor.Version()`，否则按键值变化不会重绘，表现成「输入框无法输入」。

## 验证与交付
- 纯逻辑（提示词、受保护 token、RPC handler、设置、custom HTTP、撤回状态机）用 `npm run check`。
- 变更 GUI 行为时，用 OpenCode Desktop 2.6.7 隔离 profile + `--inspect-socket` 或在真实窗口验证：按钮位于模型选择器右侧、空闲/加载/撤回三态、点击撤回快照、窗口内手动编辑不取消撤回、只聚焦输入框不变态、5 秒到期恢复；`--inspect-background` 会冻结后台帧，测试轮询需主动呈现帧或让窗口前台。
- 报告实际执行的命令、结果和未验证项，不把类型检查通过描述成真实集成验收。
