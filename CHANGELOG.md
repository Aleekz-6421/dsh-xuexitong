# Changelog

## 0.2.0 — 2026-12-17

### 新增
- `xuexitong_scan`：扫描当前课程「章节」列表，返回每章 `num / title / unit / pending / done`，以及待完成清单 `pending` 和汇总 `pendingCount / pendingPoints`。
- `xuexitong_batch`：一键批量 —— 按顺序逐章打开待完成任务点并完成（视频 1× 播到 ≥90%；PDF 滚到页底），每完成一章回到章节列表继续下一章，直到没有待办或达到 `maxChapters`。支持 `dryRun` 只列清单、`maxSeconds` 单章限时、`pollMs` 轮询间隔。返回 `processed / skipped / failed / remaining`。
- `xuexitong_complete_task`：单页完成任务点 —— 当前打开的章节页是视频则原速播放至满足观看要求；是 PDF 则逐页滚到底。
- 文档：`README.md`（安装、全部工具、题型写法、已知限制、合规提示）、`CHANGELOG.md`。
- 测试：`test/synthetic-dom.mjs`（合成 DOM 冒烟测试：单选/多选/连线/排序/填空/UEditor/提交拦截）。

### 修复 / 改进
- 题型覆盖：`xuexitong_answer` 原来只支持单选题；现在支持 单选 / 多选 / 判断 / 连线 / 排序 / 填空（UEditor iframe）/ 简答。
- `xuexitong_submit` 增加提交前预检：有未作答题目时拒绝提交并列出题号（`force:true` 可绕过）。
- 作答状态改为点击后回读校验（`answered / picked`），避免 `marked` 竞态。
- `xuexitong_state` 新增：逐题报告题型、是否作答、当前选择/已填文本。
- 参数命名修复：把 `xuexitong_batch` 的 `maxItems` 参数改名为 `maxChapters` —— `maxItems` 与 JSON Schema 关键字冲突，导致工具 schema 校验失败（`Invalid schema for function ... at '/maxItems'`）。

### 破坏性变更
- 无（原有工具名称与参数保持不变）。

## 0.1.0 — 2026-10-21

- 初始版本：`xuexitong_launch / open / read / click / answer / submit`。
- 基于 CDP 的 Edge 会话（独立 profile）、frame 级读取、按可见字母点选单选题、提交并确认弹窗。
