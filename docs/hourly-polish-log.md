# Slate 定时自动优化清单与进度日志

本文件由后台定时自动化（`Slate 定时自动优化`，每天 4 次：10:00 / 14:00 / 18:00 / 22:00 `Asia/Shanghai`）读取与维护，用于跨会话衔接优化进度、避免重复劳动，并记录近期改动与验证结果。

## 执行护栏（每轮必读）

1. **分支隔离与自动感知 `main`**：仅在独立 worktree（如 `../slate-hourly-polish`）的 `auto/hourly-polish` 分支工作，严禁触碰主开发目录与 `main` 分支，严禁 `git push`。每轮开始前先检查 `git rev-list --count HEAD..main`：若 `main` 领先，尝试 `git merge --no-edit main` 无冲突吸收最新提交（若 `pnpm-lock.yaml` 变化则跑 `pnpm install --frozen-lockfile --offline`）；一旦出现合并冲突，立即 `git merge --abort`，将冲突记录到下方「阻塞 / 待人工确认」并**安全跳过本轮**，避免在过期基线上继续修改并放大冲突。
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

- （暂无）

---

## 已完成优化日志（仅保留当日记录，历史按天归档于 `docs/hourly-polish-archive/YYYY-MM-DD.md`）

| 时间 (Asia/Shanghai) | 方向 | 优化内容 | 验证结果 | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-10 01:38 | 真实故障与数据一致性 | 修复绑定 Git 仓库在 `auto` / `worktree` 模式及 `slate worktree` 下创建的 `.slate-actors/` 与 `.slate-worktrees/` 未写入 `.git/info/exclude` 导致宿主仓库 `git status` 被未跟踪目录污染的问题，并补充工作区与 CLI 单测验证宿主仓库保持干净 | `pnpm check` / `pnpm build` 全通过 | `fix(agent): exclude managed .slate-actors and .slate-worktrees via git info/exclude` |
| 2026-12-10 09:40 | 定向减法体检与文档同步 | 将 1117 行的 `scripts/slate-cli.mjs` 按职责扁平拆分为帮助/错误格式化（`slate-cli-help.mjs`）、精简投影（`slate-cli-compact.mjs`）与命令分发主入口并同步 `scripts/build-cli.mjs` 打包清单；将 1146 行的 `scripts/slate-cli.test.mjs` 按业务域拆分为核心命令、文件/Worktree、精简投影 3 个测试文件与共享夹具 | `pnpm check` / `pnpm build` 全通过 | `refactor(cli): split slate-cli help, compact projections, and domain tests` |
| 2026-12-10 17:41 | 真实故障与数据一致性 | 修复删除运行中卡片或项目时未通知本地 Agent 中止执行，且 `AgentLoop` 遇到 404/403 终态错误会误标 `recover` 并触发 `onIdle -> tick` 死循环的问题；为 `BoardApi` 补齐带状态码的 `BoardApiError`，并在 API 与 Agent 单测中覆盖删除停机和 404 丢弃行为 | `pnpm check` / `pnpm build` 全通过 | `fix(agent): stop active runs on delete and drop 404/403 loop jobs` |

---

## 阻塞 / 待人工确认

> 风险较高、涉及破坏性变更、存在分支合并冲突或需要产品决策的问题记在这里，不在无人值守时擅自修改。

- [2026-12-11 01:35] 同步 `main` 发生合并冲突，已执行 `git merge --abort` 并安全跳过本轮，待人工解决合并冲突后再继续自动优化：
  - `main` 领先提交（2 个）：`2d31c60`（`docs: polish README and README.en with comparison table and workflow overview`）、`3346512`（`feat: add web i18n support and standardize API/contracts error messages in English`）
  - 冲突文件：`apps/api/src/http/routes.ts`、`packages/contracts/src/index.ts`
