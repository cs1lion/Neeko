---
name: neeko-journal
description: "Archive milestone discussions into devlog/ with YAML frontmatter, extract finalized decisions into docs/ADR/, capture future ideas into docs/IDEAS_BACKLOG.md, and regenerate docs/KNOWLEDGE_INDEX.md via pnpm knowledge:index."
---

# Neeko Journal (`/neeko-journal`)

Run this workflow after completing a milestone, finishing a major design discussion, or whenever the user invokes `/neeko-journal`.

## Steps

### 1. Archive Devlog (`devlog/00N-xxx.md`)
- Determine the next 3-digit sequence number (`001`, `002`, ...) from existing `devlog/*.md` files (or update the current milestone's entry if already started).
- Include standard YAML frontmatter at the top:
  ```yaml
  ---
  id: "00N"
  title: "00N - 标题"
  date: "YYYY-MM-DD"
  phase: "Phase X"
  status: "Done"
  topics: ["topic-1", "topic-2"]
  decisions: ["ADR-00N"]
  ---
  ```
- Structure the body into two halves:
  1. **Upper Half (Human / Notion-ready Narrative)**:
     - `## 1. 今日目标（Goal）`
     - `## 2. 核心决策（Key Decisions）`
     - `## 3. 实现与验证（Implementation & Verification）` (cite exact `pnpm typecheck` / `pnpm test` results)
     - `## 4. 踩坑笔记（Pitfalls & Notes）`
     - `## 5. Neeko 观察旁白（预留 / Neeko's Commentary）`
     - `## 6. 下期预告（Next Up）`
  2. **Lower Half (Collapsible Discussion & Technical Memo)**:
     ```markdown
     <details>
     <summary>沟通细节与技术备忘</summary>

     - Preserve full architectural rationale, rejected alternatives, edge cases, and verification logs here.

     </details>
     ```

### 2. Extract Finalized Decisions (`docs/ADR/ADR-00N-xxx.md`)
- For each finalized architectural or design decision from the session, create `docs/ADR/ADR-00N-xxx.md` (creating `docs/ADR/` if needed) with YAML frontmatter:
  ```yaml
  ---
  id: "ADR-00N"
  title: "Short Decision Title"
  date: "YYYY-MM-DD"
  status: "active"
  superseded_by: null
  topics: ["topic-1", "topic-2"]
  ---
  ```
- Include Context, Decision, and Consequences sections.
- **Superseding old decisions**: If a new ADR overturns or replaces an earlier ADR, update the older ADR's frontmatter in-place:
  - Set `status: "superseded"`
  - Set `superseded_by: "ADR-00N"`

### 3. Capture Deferred Ideas (`docs/IDEAS_BACKLOG.md`)
- Append any "great idea, not for right now" items discussed during the session to `docs/IDEAS_BACKLOG.md` (creating the file if needed) with date, topic tags, and brief context.

### 4. Regenerate Knowledge Index
- Always run:
  ```bash
  pnpm knowledge:index
  ```
- Never edit `docs/KNOWLEDGE_INDEX.md` manually.
