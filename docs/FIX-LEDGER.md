# 修复 Ledger（跨 Agent 协作）

> 协调者：主 Agent。唯一事实来源：上一轮 UI 功能审查报告。
> 规则：同一文件同一时刻只能有一个 Fixer 持有写权限；跨文件工单必须拆分。

## 当前批次：Batch 1

| 工单 | 优先级 | Owner | 独占文件 | 依赖 | 状态 | 验证 | Commit |
|---|---|---|---|---|---|---|---|
| FX-01 esc/escAttr 属性转义 | P0 | Fixer-A | popup.js | 无 | 待审 | node --check 通过；属性位残留 0 | `25e9fd2` |
| FX-11 popup 低风险项（0 值/文本视图/全选/冒号） | P2 | Fixer-A | popup.js | FX-01（同文件串行） | 待审 | node --check 通过 | `25e9fd2` |

> Fixer-A worktree：`C:\Users\niu\.t3\worktrees\field-fill\t3-0cf3d842-de2e3a8a835cd4a9`
> 备注：请求模型 `codearts/deepseek-v4.1-flash[1m]`，provider 实际报告运行 `codearts/deepseek-v4.1-flash`（上下文长度变体未生效，不影响代码）。
| FX-09 对比度/深色/color-scheme | P1 | Fixer-B | popup.html | 无 | 待复审 | B2 已补 select.inp 暗色规则 | `240fd31` + `0743292` |

> Fixer-B worktree：`C:\Users\niu\.t3\worktrees\field-fill\t3-5685bcd3-f9567161a43fc35b`
| FX-05 控件类型与真实填充结果 | P1 | Fixer-C | content.js | 无 | 待复审 | C2 已修 P1/P4/P6/P7 | `d869ee2` + `6adbb5c` |
| FX-08 background 健壮性 | P1 | Fixer-C | background.js | 无 | 待复审 | C2 已修 P3/P9/P10 | `d869ee2` + `6adbb5c` |

> C2 不修项（转 Batch 2）：P2 popup.js pending 文案；P5 popup 类型/扫描不含 checkbox/radio。

> Fixer-C worktree：`C:\Users\niu\.t3\worktrees\field-fill\t3-d218e4f4-3cfa4169ae7c6951`

### 委派失败记录

| 时间 | 目标 | 错误 | 处理 |
|---|---|---|---|
| Batch 1 | Codex (`codex_75f1aa70` / `officeace/deepseek-v4-flash-0731`) | `provider_unavailable: Provider instance codex_75f1aa70 is not registered` | FX-05/FX-08 改派 Fixer-C 到 Pi (`magpie/officeace/deepseek-v4-flash-0731`) |

### 实际 Agent 分配

| Agent | Provider / Model |
|---|---|
| Fixer-A | Claude / `codearts/deepseek-v4.1-flash[1m]` |
| Fixer-B | Pi / `magpie/officeace/glm-5.3-flash` |
| Fixer-C | Pi / `magpie/officeace/deepseek-v4-flash-0731`（改派） |
| Fixer-D | Claude / `officeace/glm-5.3-flash[1m]` |
| Reviewer-R1 | Claude（Claude 产物独立审查） |
| Reviewer-R2 | Pi（Pi 产物独立审查） |
| QA-01 一致性检查脚本 | P2 | Fixer-D | scripts/ | 无 | 需修改（低） | R3：4 处谓词假 ✔ | `40cba0d` → D2 补丁 |
| DOC-01 文档对齐 + backlog | P2 | Fixer-D | docs/、README.md | 无 | 需修改（低） | R3：补 自动填充.md 修正 | `40cba0d` → D2 补丁 |

> Fixer-D worktree：`C:\Users\niu\.t3\worktrees\field-fill\t3-27cfb67e-f1f92547194dc1d7`
> 备注：请求模型 `officeace/glm-5.3-flash[1m]`，provider 实际报告 `officeace/glm-5.3-flash`。

## 待办批次

### Batch 2（Batch 1 合并后）
| 工单 | Owner | 文件 | 依赖 |
|---|---|---|---|
| FX-03 导入备份规范化与结构校验 | Fixer-A | popup.js | FX-01 |
| FX-07 激活 Profile 状态一致性 | Fixer-A | popup.js | FX-03 |
| FX-06 SPA/多延迟/跨标签抑制 | Fixer-C | content.js | FX-05 |
| FX-02 统一 resolveFill 解析层（lib + background/content） | Fixer-C | lib/resolve.js、background.js、content.js | FX-08 |
| FX-10a 键盘语义（HTML 部分） | Fixer-B | popup.html | FX-09 |

### Batch 3（Batch 2 合并后）
| 工单 | Owner | 文件 | 依赖 |
|---|---|---|---|
| FX-02b popup.js 接入 resolveFill | Fixer-A | popup.js | FX-02 |
| FX-04 自动化时长字段名对齐 | Fixer-A（popup）+ Fixer-C（content） | popup.js、content.js | FX-02 |
| FX-10b 键盘行为（popup.js 部分） | Fixer-A | popup.js | FX-10a |
| FX-12 Dock 遮挡/拾取器互斥/重试 observer/select 歧义 | Fixer-C | content.js | FX-06 |
| FX-13 存储清理/右键菜单串行化 | Fixer-C | background.js | FX-08 |
| FT-01 Profile URL 绑定 + 推荐切换 | Feature-Agent | 独立分支 | FX-02 |

## 验收状态

| 工单 | Reviewer | 结论 | 备注 |
|---|---|---|---|
| FX-01 | R1 | **通过** | 可合并；残余风险：含冒号字段名解析（pre-existing） |
| FX-11 | R1 | **通过** | 同上 |
| FX-09 | R4→R6 | **通过** | B2 补丁 `0743292`；对比度/深色/箭头均达标 |
| FX-05 | R2→R7→R8 | **需修改** → 待复审 | C3 `16da9ce` 已修 F1/F3 |
| FX-08 | R2→R7→R8 | **需修改** → 待复审 | C3 `16da9ce` 已修 F2 |
| QA-01 | R3 | **需修改（低）** | 4 处 check() 谓词假通过；D2 修复中 |
| DOC-01 | R3 | **需修改（低）** | 自动填充.md 跳转描述不实；D2 已授权修正 |
| QA-01-PATCH | R5 | **通过** | `c4ef3fd`；6 场景变异测试全绿 |
| DOC-01-PATCH | R5 | **通过** | `c4ef3fd`；文档与实现一致 |

## 高风险项（需用户确认，本轮不执行）

- 删除 `docs/PRD.md` / `docs/Technical-Architecture.md`（与实现完全不符）——等待确认。
- 引入 `package.json` / 构建或 lint 配置变更——本轮不执行。
- 任何 storage key 的破坏性迁移——本轮只做兼容性清理。