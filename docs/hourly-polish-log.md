# Slate 定时自动优化清单与进度日志

本文件由后台定时自动化（`Slate 定时自动优化`，每天 4 次：10:00 / 14:00 / 18:00 / 22:00 `Asia/Shanghai`）读取与维护，用于跨会话衔接优化进度、避免重复劳动，并记录近期改动与验证结果。

## 执行护栏（每轮必读）

1. **分支隔离与自动感知 `main`**：仅在独立 worktree（`/Users/xzhang/vscode_workspace/slate-hourly-polish`）的 `auto/hourly-polish` 分支工作，严禁触碰主开发目录与 `main` 分支，严禁 `git push`。每轮开始前先检查 `git rev-list --count HEAD..main`：若 `main` 领先，尝试 `git merge --no-edit main` 无冲突吸收最新提交（若 `pnpm-lock.yaml` 变化则跑 `pnpm install --frozen-lockfile --offline`）；一旦出现合并冲突，立即 `git merge --abort`，将冲突记录到下方「阻塞 / 待人工确认」并**安全跳过本轮**，避免在过期基线上继续修改并放大冲突。
2. **宁缺毋滥、收益成本比与减法配额**：每轮只聚焦 **1 个真正高价值、对日常使用有实质收益、可独立验证的小闭环项**。提交前强制自检：改动带来的长期维护成本（含新增测试）必须明显低于解决的真实痛点，**若无高价值优化点直接安全空转不提交**；每累计 3～4 轮修复/功能提交，安排 1 轮专门做**代码减法体检**（清理死代码、简化复杂状态/副作用、按域拆分超 ~800 行单文件），避免无人值守只增不减。
3. **优先方向（严格收口，对齐 `AGENTS.md`）**：
   - **真实故障与数据一致性**（高优）：Agent 执行/并行/中断/凭据/会话/附件、API 关键边界缺陷与 `scripts/slate-cli.mjs` 可诊断性
   - **真实可感知体验缺陷与核心契约测试**（高优）：修复真实影响日常研发的交互问题，守护核心协作主链路 E2E（`tests/e2e/slate.spec.ts`）与核心契约/业务域单测
   - **定向减法体检与文档同步**（高优）：清理死代码与多余抽象、用框架原生能力替代手写状态机、按业务域扁平拆分超 ~800 行单文件，并保持 `README.md` / `docs/architecture.md` / `skills/slate-card/SKILL.md` 与代码一致
4. **反过度防御与产品直觉红线**：
   - 严禁往 `tests/e2e/` 新增单组件微交互用例（如 `Escape` 清搜索、连点锁、失败保草稿等；E2E 仅守核心协作主链路）；
   - 严禁在前端为非核心交互新增手写 `ref` 状态机、LRU 缓存淘汰或镜像后端规则的纯函数层及常量同步测试；若兜底低频边缘需 >40 行胶水代码，优先换原生方案否则放弃；
   - 严禁对本机 SQLite 几行～几十行小表做微秒级 SQL 微优化（除非存在随卡片数线性增长的明显 N+1）；
   - 严禁擅自添加违背产品直觉的隐式业务兜底（如隐式代写卡片正文/静默改业务语义）；拿不准产品意图或涉及交互取舍的项一律记入「阻塞 / 待人工确认」。严守 `AGENTS.md` CLI 合规边界（仅调官方未修改 CLI，绝不读取/转发凭据）。
5. **质量门禁**：提交前必须全部通过：
   - `pnpm check`（依次执行 Biome `lint` + `typecheck` + `test`）
   - `pnpm build`
   若修改涉及核心交互主链路、路由或 E2E 用例，按条件运行 `pnpm test:e2e`；若门禁失败且无法在当轮修复，回滚代码改动并仅在下方「阻塞 / 待人工确认」中记录原因。
6. **提交规范**：遵循根目录 `AGENTS.md`，使用**英文 Conventional Commits**（例如 `fix(web): avoid duplicate initial board load on project restore`），并同步更新本文件的「已完成日志」与「候选清单」。
7. **日志瘦身与按天归档**：为避免本文件持续膨胀影响上下文：
   - **候选优化池仅保留未完成项（`- [ ]`）**：每轮完成后直接从候选池移除对应条目，不再堆积 `- [x]`；
   - **已完成日志仅保留当日（`Asia/Shanghai`）记录且精简摘要**：每条“优化内容”控制在 1～2 句核心改动即可（细节由代码与 Git 历史承载）；若表格中存在早于当日的历史记录，将其按日期（`YYYY-MM-DD`）整天迁入 `docs/hourly-polish-archive/YYYY-MM-DD.md`（若对应日期文件已存在则追加去重），日常巡检无需读取 `docs/hourly-polish-archive/` 目录。
8. **禁止事项**：不得修改 `.env`、`.local/`、`_previews/`，不得引入不必要的第三方依赖，不得改动已提交的历史 SQL 迁移文件。

---

## 候选优化池（仅保留未完成项，按价值排序）

> 每轮优先从靠前的高价值项中挑选 1 项，或在巡检代码时发现更具体、更高价值的细节后补充进来；完成后直接移除。严禁收录违背 `AGENTS.md` 局部性原则、单人本机复杂度预算（如小表微秒级 SQL 微优化）或前端微交互过度防御的条目。

- [ ] 按独立业务职责扁平拆分合并后重回 ~1620 行的 `apps/web/src/CardDrawer.tsx`（标题/正文、标签条、任务清单、子任务、产出与预览弹窗），并评估简化抽屉内多余的 `loadSeqRef` / `previewSeqRef` 竞态计数
- [ ] 按独立业务域扁平拆分超 1000 行的 `apps/api/src/domain/attachments.ts`（文件存储与流式校验、预览/访达定位、卡片/评论/产出绑定与孤儿清理）

---

## 已完成优化日志（仅保留当日记录，历史按天归档于 `docs/hourly-polish-archive/YYYY-MM-DD.md`）

| 时间 (Asia/Shanghai) | 方向 | 优化内容 | 验证结果 | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-05 10:08 | 定向减法与拆分 | 按独立业务职责将 `apps/web/src/CardDrawer.tsx`（1483→845 行）扁平拆出 `CardTagsSection`、`CardParticipantsSection`、`CardChecklistSection`、`CardSubcardsSection`、`CardOutputsSection` 至 `apps/web/src/card-drawer/`，就近收口各区块状态/预览/弹窗与 Escape 关闭顺序，降低抽屉耦合度 | `pnpm test:e2e` / `pnpm check` / `pnpm build` 全通过 | `refactor(web): split CardDrawer sections into domain subcomponents` |
| 2026-12-05 14:06 | 真实故障与契约单测 | 修复 `apps/agent/src/assistant/parser.ts` 在超长标题下自动生成的提案 `summary` 超 200 字触发 Zod 400、未闭合 `slate-json` 代码块无法解析以及损坏协议块泄露进回退正文的问题，并去重/防御性清洗 `update_card` 的 `patch.tags`；在 `apps/agent/test/assistant-parser.test.ts` 补齐损坏/未闭合围栏回退、空 `drafts` 兜底与无效 `update_card` patch 过滤边界单测（确认 `applyAssistantProposals` 本身已按幂等去重语义处理重复 `actions` ID，不破坏性收紧契约） | `pnpm check` / `pnpm build` 全通过 | `fix(agent): harden assistant output parser fallbacks and add boundary tests` |
| 2026-12-05 18:07 | 定向减法与拆分 | 按业务职责将超 975 行的 `apps/web/src/CreateCardModal.tsx`（975→402 行）扁平拆出 `AiDraftInputStage`、`SingleDraftReview`、`MultiDraftReview`、`ManualCardForm` 与共享工具 `shared.ts` 至 `apps/web/src/create-card/`，将手动表单与单卡审阅局部状态（含 `key` 重挂载自动复位）下沉到对应子组件，并统一去重标签解析 `parseTagsText` | `pnpm check` / `pnpm build` / `pnpm test:e2e` 全通过 | `refactor(web): split CreateCardModal into flat domain subcomponents` |
| 2026-12-05 23:56 | 真实故障与契约单测 | 修复 `claude-code` / `antigravity` 驱动在执行成功（`code=0` 且收到成功事件）时仍扫描 `stdoutTail` 导致回复提及 401/登录字样被误判为 `authFailure` 并污染过期态的缺陷；补齐 `codex` 驱动的 `error`/`turn.failed` 错误提取、运行时 `authFailure` 检测、`stderr` 摘要回退与 `recordFile.stderrTail` 留存，提取 `applyCodexStreamLine` 并在 `apps/agent/test/drivers.test.ts` 补充三驱动运行时回归单测 | `pnpm check` / `pnpm build` 全通过 | `fix(agent): prevent false auth failures on completed runs and surface codex runtime errors` |

---

## 阻塞 / 待人工确认

> 风险较高、涉及破坏性变更、存在分支合并冲突或需要产品决策的问题记在这里，不在无人值守时擅自修改。

- （暂无）
