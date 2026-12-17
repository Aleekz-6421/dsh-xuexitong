# 学习通驱动（dsh-xuexitong）

> DeepSeek Harness 的学习通（超星）自动化插件：用一个**真实的 Edge 浏览器**（CDP 驱动、独立 profile、手动扫码登录一次后长期复用）完成课程章节任务点、章节测验和作业。
>
> 只做学习通。不伪造请求、不绕过验证码/人脸，不内置 API Key；答案由正在和你对话的模型给出，插件负责“填进去、回读验证、按规则提交”。

## 用户使用步骤（说人话就行）

> 安装并启用插件后，**直接在对话里说中文就可以**，不需要输入任何命令或工具名。下面只是示例。

1. **第一次使用**：对我说一句「打开学习通」——会打开一个专门的 Edge 窗口，你在里面登录一次（扫码或账号密码），之后登录状态会一直保留。
2. **看看还剩什么没做**：说「看看我学习通还有哪些章节任务点没完成」，我会扫描课程并列出待完成章节。
3. **把视频/文档任务点做完**：说「把剩下的任务点按顺序做完」。视频会**原速**播放（10 分钟的视频就要等约 10 分钟），PDF 会滚动到最后；遇到章节测验等其他类型会跳过并告诉你。
4. **做作业/章节测验**：打开对应作业页后说「帮我把这页题做了」或把答案告诉我——我会读题、填好并逐题回读确认。**有任何一题没作答，不会提交**；提交前你可以说「先别提交」自己再看一遍。
5. **核对结果**：做完后说「再扫描一下看看还有没有漏的」。

小提示：

- 视频是真实播放，耗时和视频总时长差不多；
- 出现人脸/活体/验证码时会自动停下，需要你手动处理；
- 答案由对话中的 AI 或你本人给出，提交前请自己确认（拿不准的可以让 AI 先说明理由）。

## 功能

| 能力 | 工具 | 说明 |
|---|---|---|
| 启动/复用浏览器 | `xuexitong_launch` | 专用 Edge profile（`~/.dsh-xuexitong/profile`），登录一次长期有效 |
| 打开/阅读/点击 | `xuexitong_open` `xuexitong_read` `xuexitong_click` | 按 frame 读渲染后 DOM / 按文本或 CSS 点击；iframe 内容也读得到 |
| 扫描待完成任务点 | `xuexitong_scan` | 读课程「章节」列表，返回每章 `pending/done`、未完成清单与统计 |
| 一键批量 | `xuexitong_batch` | 按顺序逐章打开未完成任务点：**视频原速(1x)播到 ≥90%** / **PDF 滚到页底**，返回章节列表继续下一个，直到没有待办或达到 `maxChapters` |
| 单页完成一个任务点 | `xuexitong_complete_task` | 对当前已打开的章节页：视频原速播到 ≥90%；PDF 逐页滚到底。可用 `maxSeconds` 分段 |
| 读题/状态回读 | `xuexitong_state` | 逐题报告题型、是否已作答、当前选择/已填文本 |
| 作答 | `xuexitong_answer` | 单选 / 多选 / 判断 / 连线 / 排序 / 填空(UEditor iframe) / 简答；填完全部回读验证 |
| 提交 | `xuexitong_submit` | **提交前必检**：任何一题没答完直接拒绝提交并列出题号；`force:true` 才可强行提交 |

### 题型写法（`xuexitong_answer` 的 `answers` 数组，按页面题目顺序）

| 题型 | 写法 |
|---|---|
| 单选题 / 判断题 | 一个字母，如 `"C"` |
| 多选题 | 字母连写，如 `"AC"` |
| 连线题 | 按空号 1..n 的字母，如 `"C,E,D,A,B,F"` |
| 排序题 | 从左到右的字母，如 `"C,E,B,A,D"` |
| 填空题 | 文本；多个空用 `|` 分隔，如 `"hello\|world"`（也支持 UEditor） |
| 简答题 / 论述题 | 整段文本 |

## 技术用法（工具调用流程）

1. **扫描**：`xuexitong_scan` → 返回 `pending`（待办章节：`num` 如 `8.3`、`title`、`id`、`pending` 个数）与 `pendingCount/pendingPoints` 汇总。
2. **批量刷任务点**：`xuexitong_batch`（可先 `dryRun:true` 看清单；`maxChapters` 控制本次最多几章）。
3. **做题**：打开作业页 → `xuexitong_state` 看题型 → `xuexitong_answer` 填 → 回读确认 → `xuexitong_submit` 提交。

> 视频是**真实等待时间**：原速播放 10 分钟的视频就需要约 10 分钟（`xuexitong_batch` 会一直等到播完再进入下一章）。`maxSeconds` 可给单章设上限，被截断的会记为 skipped。

## 设计原则

- **真实浏览器会话**：真实点击、真实输入、真实播放；不调用私有 API、不伪造进度、不修改页面数据。
- **答案由当前模型给出**：插件不内置 LLM、不需要 API Key；模型作答 → `xuexitong_answer` 填 → `xuexitong_state` 回读 → `xuexitong_submit` 提交。
- **提交保护**：`xuexitong_submit` 先跑 `xuexitong_state` 级别的检查，空题 > 0 时抛错不点提交（`force:true` 才能带空题提交）。
- **回读验证**：作答后逐题 `answered/picked` 回读；与写的对不上时会标红提示。
- **诚实记账**：`xuexitong_batch` 的 processed / skipped / failed 分别记录真正完成、跳过（测验/其他类型）和失败。
- **遇到人工验证不绕过**：人脸/活体/验证码出现时停下，交给用户处理。

## 已知限制

- 视频只能真实时长播放（播放器会强制 1× 并拒绝拖拽），批量耗时与视频总时长相当。
- `xuexitong_batch` 只处理视频/PDF 任务点；章节测验、讨论、AI 实践等会出现在 `skipped`，需要单独用 `xuexitong_answer` + `xuexitong_submit` 处理。
- 目前没有侧栏面板 UI（纯工具驱动，由对话中的 Agent 调用）。
- 没有自动答题：题目由对话模型/用户给答案，插件负责填和交；不接外部题库。
- 平台改版可能导致选择器失效；`xuexitong_state` 与回读结果会暴露异常。
- 仅 Windows + Microsoft Edge（默认路径可在环境变量 `XUEXITONG_EDGE` 修改）。

## 安装

本包是本地包（`@local/dsh-xuexitong`），通过 profile 的 `package.json` 链接到本目录即可。也可以按 DSH 插件方式添加：把本目录作为一个 bundle 安装到 profile（`plugin_manager install_bundle`）。

环境变量（可选）：`XUEXITONG_EDGE`（Edge 路径）、`XUEXITONG_CDP_PORT`（默认 9229）、`XUEXITONG_PROFILE`（默认 `~/.dsh-xuexitong/profile`）。

## 开发与校验

- `npm run check`：`node --check lib/index.js` + `scripts/check-tool-schemas.mjs` —— 检查工具参数名是否撞上 JSON Schema 关键字（`maxItems` 等）、参数描述是否合法。**改工具参数后务必跑一下**（曾因参数名 `maxItems` 撞关键字导致所有会话 `INVALID_REQUEST`）。
- `npm test`：`test/synthetic-dom.mjs`，合成 DOM 的六题型作答 + 回读 + 空题拦截 + 提交冒烟（需先 `xuexitong_launch` 起 CDP 9229）。

## 合规提示

自动刷课/自动答题可能违反学习通用户协议与学校规定，平台有行为检测，可能导致成绩作废或账号受限。是否使用及后果由使用者自行承担；建议只把它当作“省去重复点击”的辅助，答案仍需自己确认。

## 相关

- 变更记录：[CHANGELOG.md](./CHANGELOG.md)
