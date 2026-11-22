---
id: "ADR-006"
title: "渐进式知识库与自动化开发日记体系"
date: "2026-11-22"
status: "active"
superseded_by: null
topics: ["knowledge-base", "adr", "devlog", "skills", "workflow"]
---

# ADR-006: 渐进式知识库与自动化开发日记体系

## Context
- 随着 Neeko 项目跨越多阶段演进，架构决策、设计讨论细节与远期脑洞会迅速膨胀。若把所有上下文塞进 `AGENTS.md` 或每次让 Agent 全量扫描文档，会造成严重的上下文污染与 Token 浪费。
- 同时，项目需要面向人类与 Notion 友好的开发日记，并引入严谨的工程工作流来保障代码质量。

## Decision
1. **Git 仓库为唯一真相源，Notion 为展示台**
   - 所有知识资产沉淀在 Git 仓库：`docs/KNOWLEDGE_INDEX.md`（自动生成轻量索引）、`docs/ADR/`（已拍板决策）、`devlog/`（编号开发日记，含上半场叙事与下半场 `<details>` 技术备忘）、`docs/IDEAS_BACKLOG.md`（远期脑洞池）。
   - Notion 仅作为对外阅读与发布展示台，不反向覆盖仓库真相源。
2. **渐进式检索协议（Progressive Retrieval）**
   - Agent 在设计或开发前先扫 `docs/KNOWLEDGE_INDEX.md`，仅当主题匹配时才按需读取对应 `docs/ADR/*.md`、`devlog/*.md` 或 `docs/IDEAS_BACKLOG.md`。
   - 冲突优先级：**active `docs/ADR/` > latest numbered `devlog/` > older `devlog/`**。
   - 索引由确定性脚本 `scripts/build-knowledge-index.ts`（`pnpm knowledge:index`）生成，禁止手改。
3. **专属知识技能与工程工作流**
   - 配置 `/neeko-journal`（里程碑归档）与 `/capture-idea`（编码中途无痛记灵感）。
   - 接入 Matt Pocock 工程技能体系（`/grill-me` → `/to-spec` → `/to-tickets` → `/tdd` → `/retro`），持续通过实践反馈迭代 `AGENTS.md`。

## Consequences
- Agent 上下文保持极度精炼，同时任何创世讨论细节与历史演进脉络均可无损追溯。
- 新旧决策替换通过 ADR `status: superseded` 与 `superseded_by` 显式追踪，避免历史文档误导后续开发。
