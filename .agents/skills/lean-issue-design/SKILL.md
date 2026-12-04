---
name: lean-issue-design
description: >-
  编写或更新 GitHub Issue、拆解工程路线图（Roadmap）、评估调研论文/RFC 落地、
  或起草跨模块技术方案时触发。Use when writing/updating GitHub Issues,
  breaking down roadmaps, translating deepresearch papers/RFCs, or drafting
  technical proposals so scope stays minimal and bug-first.
---

# Lean Issue Design

## 3 项硬检查
1. **先找 1 行现网 Bug**：先排查漏传参数、截断、阻塞顺序、重复注册等 <50 行即可修的问题；能用确定性代码解决 80% 痛点的，不搬论文架构进 P0。
2. **三层严格分拣**：每份方案必须拆清「**P0 必做**（含防加戏红线与接口预留） / **进阶规格**（仅留设计、不阻塞本 PR） / **条件触发，暂不排期**（重算力、微调、爬虫等）」；验收标准**只列 P0 项**。
3. **体积与目标红线**：单张 Issue 正文严格 **≤ 2,000 字**；**一 Issue/PR 只干一件事**，严禁修 Bug 捆绑大重构。

## 极简模板
````markdown
## 先讲人话
（≤5 行：修什么真实痛点、不做会怎样、为什么不能用更简单的办法。）

## P0 必做核心项
1. **[改什么]**（精确文件/行为）
   - *防加戏红线*：明确本切片**不做什么**。
   - *接口预留*：为后续进阶保留的干净字段/钩子。

## 进阶规格（保留设计，暂不阻塞）
- ...

## 条件触发，暂不排期
- ...（写清触发条件；重算力/长周期项同步记入 `docs/IDEAS_BACKLOG.md`）

## 验收标准
- [ ] （仅限 P0 可直接验证项）
````
