---
name: neeko-journal
description: "Archive milestone notes into devlog/NNN-*.md with YAML frontmatter compatible with Notion sync (pnpm devlog:sync), and capture deferred ideas into docs/IDEAS_BACKLOG.md."
---

# Neeko Journal (`/neeko-journal`)

Use this skill when the user invokes `/neeko-journal` or wants to archive a milestone note for Notion sync.

## Steps

### 1. Archive Devlog (`devlog/00N-xxx.md`)
- Pick the next 3-digit sequence number (`001`, `002`, ...) from existing `devlog/[0-9][0-9][0-9]-*.md` files.
- Include YAML frontmatter compatible with `scripts/sync-notion.ts`:
  ```yaml
  ---
  id: "00N"
  title: "00N - 标题"
  date: "YYYY-MM-DD"
  phase: "Phase X"
  status: "Done"
  topics: ["topic-1", "topic-2"]
  ---
  ```
- Structure the body for Notion readability:
  1. **Upper Half (Narrative)**:
     - `## 1. 今日目标（Goal）`
     - `## 2. 核心决策（Key Decisions）`
     - `## 3. 实现与验证（Implementation & Verification）` (cite exact `pnpm typecheck` / `pnpm test` results)
     - `## 4. 踩坑笔记（Pitfalls & Notes）`
     - `## 5. Neeko 观察旁白（预留 / Neeko's Commentary）`
     - `## 6. 下期预告（Next Up）`
  2. **Lower Half (Optional Collapsible Memo — becomes a Notion Toggle block)**:
     ```markdown
     <details>
     <summary>沟通细节与技术备忘</summary>

     - Key trade-offs, rejected alternatives, or verification notes.

     </details>
     ```

### 2. Optional Sync & Ideas
- Append any deferred future ideas to `docs/IDEAS_BACKLOG.md`.
- To preview or push to Notion, run `pnpm devlog:sync -- --dry-run` (or `pnpm devlog:sync` with Notion credentials).
