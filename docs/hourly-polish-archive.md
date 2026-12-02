# Slate 每小时自动优化历史归档

本文件用于归档从 `docs/hourly-polish-log.md` 滚出的较早优化记录，以控制主清单体积并避免定时任务上下文膨胀。日常定时巡检**无需读取本文件**。

## 已归档优化记录

| 时间 (Asia/Shanghai) | 方向 | 优化内容 | 验证结果 | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-01 15:12 | 功能细节与边界 Bug 修复 | 修复 `GET /v1/cards` 查询参数 `includeArchived` 使用 `z.coerce.boolean()` 导致 `"false"` / `"0"` 被误解析为 `true` 的问题，改为严格解析 `true`/`false`/`1`/`0` 并补充单测 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(api): 严格解析卡片列表 includeArchived 布尔查询参数` |
| 2026-12-01 16:02 | UI 与交互体验优化 | 修复 `CreateCardModal` 打开期间因 Agent 在线态变动或切换选项意外重置模式与手动表单状态的问题；新增支持 `Select` 冒泡协调与 IME 保护的 `Escape` 关闭/收起快捷键，并 memoize `cardsById` | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): 修复建卡弹窗状态意外重置并支持 Escape 关闭` |
| 2026-12-01 17:01 | 代码结构重构与性能优化 | 为 `App.tsx` 的 `loadAll()` 增加 `AbortController` 与递增序号防竞态保护，卸载时自动中止请求；通过 `loadAllRef` 固定 SSE 订阅，消除输入搜索词或切换筛选时频繁断开重连 `/v1/events/stream` 的开销 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `perf(web): 为看板加载增加防竞态中止并稳定 SSE 订阅` |
| 2026-12-01 18:02 | 类型安全与工程/文档完善 | 收紧 `@slate/contracts` 校验：为 `cardDecisionCreateSchema.options` 增加选项 ID 唯一性约束、为 `agentLoginProgressSchema.verificationUri` 增加 `http/https` URL 校验并补充单测；同步更新 `docs/architecture.md` 补齐 `002`/`003` 表结构与 AI 助手/决策拍板流程 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `feat(contracts): 收紧决策选项与登录链接合约校验并同步架构文档` |
| 2026-12-01 19:01 | 功能细节与边界 Bug 修复 | 修复 `DELETE /v1/projects/:id` 在仅剩 1 个项目时删除不存在 ID 误返回 422 而非 404 的校验顺序；补齐 `POST /v1/projects` 禁止绑定其他项目专属 `defaultAgentId` 的校验并补充单测 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(api): 修复项目删除错误码顺序与建项跨项目 Agent 校验` |
| 2026-12-01 20:01 | 功能细节与边界 Bug 修复 | 修复 `findExecutable` 仅检测 `X_OK` 可能误命中目录的问题并补单测；移除 `codex.ts` 硬编码个人路径改用当前 Node 目录与标准回退路径；为 `antigravity.ts` 补齐基于本机目录 mtime 的 `runtimeAuthFailure` 自动恢复 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(agent): 修复驱动可执行文件探测、硬编码路径与登录态自恢复` |
| 2026-12-01 20:55 | UI 与交互体验优化 | 完善 `CardDrawer.tsx` 分层 `Escape` 退出（`Select`/预览/标题/正文/子卡片/`@` 菜单）与 IME 组合输入保护；新增正文 `⌘+Enter` 保存、卡片详情与文件预览防竞态加载、加载失败重试空态，以及归档/删除/停止操作的 `pending` 禁用与错误提示 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): 完善卡片抽屉分层快捷键、防竞态加载与操作错误提示` |
| 2026-12-01 21:55 | 代码结构重构与性能优化 | 将 `CardDrawer.tsx`（1404 行 → 860 行）拆分为 `card-drawer/` 下的 `CardDecisionsSection`、`CardCommentsSection`、`CardAuditModal` 与 `utils.ts`，隔离评论草稿/`@` 弹层/决策备注/审计 diff 展开状态以减少重渲染，补充剪贴板提示定时器卸载清理并抽取 `runCardMutation` 公共逻辑 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `refactor(web): 拆分卡片抽屉决策、评论与审计子模块并隔离重渲染状态` |
| 2026-12-02 00:29 | UI 与交互体验优化 | 为 `AgentDrawer.tsx` 补齐分层 `Escape` 关闭（兼容 `ConfirmDialog`/`Select`/注册表单与 IME）及关闭态重置；为 `ProjectAssistantPanel.tsx` 补齐不抢占模态弹窗/外部输入框的 `Escape` 收起、`selectedAgentId` 离线/切项目自动回退、`loadRuns`/`sendPrompt` 防竞态中止与去重、取消运行 `pending` 态及 `⌘+Enter` IME 保护 | `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): 完善 Agent 抽屉与项目助手快捷键、状态重置及防竞态回退` |
| 2026-12-02 09:12 | 类型安全与工程/文档完善 | 清理全仓 16 条 Biome 告警与 2 条 info 达成零告警：将 `apps/api/src/db/pool.ts` 默认查询泛型从 `Record<string, any>` 收紧为 `Record<string, unknown>`；为 `CreateCardModal.tsx` 草稿与可编辑清单引入稳定客户端 ID 替换数组索引 `key`（顺手补齐清单回车 IME 保护）；拆分/补全 `App.tsx`、`CardDrawer.tsx`、`ProjectAssistantPanel.tsx` 的 React Hook 依赖并引入 `AbortController`/tick 追踪以消除轮询重建与无意义重载；同步收紧 `agents.ts`/`presence.ts`/`claude-code.ts`/`setup.ts` 的可选链与模板字符串写法 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `refactor: tighten db query typing and resolve all Biome lint diagnostics` |
