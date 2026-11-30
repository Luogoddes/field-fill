# 修复 Ledger（跨 Agent 协作）

> 协调者：主 Agent。唯一事实来源：UI 功能审查报告。
> 规则：同一文件同一时刻只能有一个 Fixer 持有写权限；跨文件工单必须拆分。
> 当前分支：`t3/ui-feature-audit`。所有合并均经过独立 Reviewer 通过。

## Batch 1 — 已完成并合并

| 工单 | 优先级 | Owner | 文件 | Reviewer | 结论 | Merge commit |
|---|---|---|---|---|---|---|
| FX-01 esc/escAttr 属性转义 | P0 | Fixer-A | popup.js | R1 | 通过 | `944494f` |
| FX-11 popup 低风险项 | P2 | Fixer-A | popup.js | R1 | 通过 | `944494f` |
| FX-09 对比度/深色/color-scheme | P1 | Fixer-B / B2 | popup.html | R4→R6 | 通过 | `23003a0` |
| FX-05 控件类型与真实填充结果 | P1 | Fixer-C / C2 / C3 | content.js | R2→R7→R8 | 通过 | `41f7f0a` |
| FX-08 background 健壮性 | P1 | Fixer-C / C2 / C3 | background.js | R2→R7→R8 | 通过 | `41f7f0a` |
| QA-01 一致性检查脚本 | P2 | Fixer-D / D2 | scripts/ | R3→R5 | 通过 | `53c0b9d` |
| DOC-01 文档对齐 + backlog | P2 | Fixer-D / D2 | docs/、README.md | R3→R5 | 通过 | `53c0b9d` |

Ledger 提交：`a989f26`。合并后整体验证：3 个 JS `node --check` 通过；`node scripts/check-consistency.mjs` 0 错误 0 警告；工作区干净。

### 委派失败记录

| 目标 | 错误 | 处理 |
|---|---|---|
| Codex (`codex_75f1aa70`) | `provider_unavailable: Provider instance codex_75f1aa70 is not registered` | FX-05/FX-08 改派到 Pi |

### 实际 Agent 分配

| Agent | Provider / Model |
|---|---|
| Fixer-A | Claude / `codearts/deepseek-v4.1-flash[1m]` |
| Fixer-B / B2 | Pi / `magpie/officeace/glm-5.3-flash`；B2 Claude |
| Fixer-C / C2 / C3 | Pi / `magpie/officeace/deepseek-v4-flash-0731`；C2/C3 Claude |
| Fixer-D / D2 | Claude / `officeace/glm-5.3-flash[1m]` |
| Reviewer R1–R8 | 与对应 Fixer 不同会话，Claude / Pi 交叉 |

## 交付合并与收尾修复(已完成)

| 步骤 | 提交 / 分支 | 结论 |
|---|---|---|
| 本地 main 原有未提交改动 | WIP `3ea11fc`(7 文件 +661/−215) | 已保留 |
| Batch 1 合并分支 | `t3/ui-feature-audit` @ `28365c2` | 已合并 |
| 冲突合并(Fixer-E) | `c0f8815`(父 `3ea11fc` + `28365c2`) | R9:合并机制合格 |
| 收尾修复(Fixer-E2) | `f2c685f` | R10:通过 |
| 工具链入库 | `d4bac91` | scripts/validate.cjs、tests/、CI 工作流 |
| CI 修复 | `56428a2` | changelog 提取末尾缺换行 |

### Reviewer-R9 结论:需修改(已全部处理)

| 项 | 严重度 | 处理 |
|---|---|---|
| DEL-1 `shared/schema.js` 未入库 → 备份导入 100% 失败 | 阻断 | E2 补交,`VALID_FIELD_TYPES` 增 `checkbox`/`radio` |
| DEL-2 check-consistency [2] 误判 Edge 商店徽章 | CI 挂红 | 改为只严格校验 Chrome MV3 徽章;商店徽章允许落后 |
| DEL-3 autoFill 双 checkbox 分支语义不一致 | 低危 | E2 统一为 `setCheckedValue`(false 列表 + 回读) |
| DEL-4 注入失败与填充失败共用「页面未响应」文案 | 低危 | E2 细分 `uffInjectionFailed` 标记 |

Reviewer-R10(Pi / DeepSeek V4 Pro)复核:通过,无阻断项。

### 交付后 CI 状态(GitHub)

| 工作流 | 结果 |
|---|---|
| Static checks (`56428a2`) | 成功 |
| Sync Wiki (`d4bac91`) | 成功 |
| Release Extension (`d4bac91`) | 失败 → 已由 `56428a2` 修复,待手动触发 |

Release 失败根因:`release.yml` 提取 README changelog 后写文件未补末尾换行,`cat` 与 heredoc delimiter 拼成一行,`GITHUB_OUTPUT` 报 `Matching delimiter not found`。

## 待办批次

### Batch 2
| 工单 | Owner | 文件 | 依赖 |
|---|---|---|---|
| FX-03 导入备份规范化与结构校验 | Fixer-A | popup.js | 无 |
| FX-07 激活 Profile 状态一致性 | Fixer-A | popup.js | FX-03 |
| FX-06 SPA/多延迟/跨标签抑制 | Fixer-C | content.js | FX-05 |
| FX-02 统一 resolveFill 解析层（lib + background/content） | Fixer-C | lib/resolve.js、background.js、content.js | FX-08 |
| FX-10a 键盘语义（HTML 部分） | Fixer-B | popup.html | FX-09 |
| FX-05-P2 popup pending 文案 | Fixer-A | popup.js | FX-05 |
| FX-05-P5 popup 字段类型/扫描含 checkbox/radio | Fixer-A | popup.js、popup.html | FX-05 |

### Batch 3
| 工单 | Owner | 文件 | 依赖 |
|---|---|---|---|
| FX-02b popup.js 接入 resolveFill | Fixer-A | popup.js | FX-02 |
| FX-04 自动化时长字段名对齐 | Fixer-A + Fixer-C | popup.js、content.js | FX-02 |
| FX-10b 键盘行为（popup.js 部分） | Fixer-A | popup.js | FX-10a |
| FX-12 Dock 遮挡/拾取器互斥/重试 observer/select 歧义 | Fixer-C | content.js | FX-06 |
| FX-13 存储清理/右键菜单串行化 | Fixer-C | background.js | FX-08 |
| FT-01 Profile URL 绑定 + 推荐切换 | Feature-Agent | 独立分支 | FX-02 |

## 审查遗留（非阻塞）

- R1：字段名含 `:`/`：` 时文本视图 round-trip 会清空（pre-existing，建议后续工单）。
- R4/R6：暗色 `--t1` 与 `--t2` 同值，视觉层级扁平；死规则清理建议独立 PR。
- R2：P2 popup 全 pending 场景文案；P5 UI 无法创建 checkbox/radio 字段（已转 Batch 2）。
- R7/R8：autoFill 的 date/time 仍走通用写入（无补零），与 doFill 不完全对称（非本次回归）。
- R8：Fixer-C3 曾在共享 `.git/info/exclude` 追加 `.serena/`，合并前已清理该两行；`.serena/` 目录仍存在于 C3 worktree，未入库。

## 高风险项（需用户确认，本轮未执行）

- 删除 `docs/PRD.md` / `docs/Technical-Architecture.md`（与实现完全不符）。
- 引入 `package.json` / 构建或 lint 配置变更。
- 任何 storage key 的破坏性迁移。
- 新增 `LICENSE` 文件（许可证类型需作者确认）。