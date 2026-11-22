---
name: capture-idea
description: "Quickly capture a sudden inspiration mid-coding into docs/IDEAS_BACKLOG.md or a draft ADR without interrupting the main coding flow."
---

# Capture Idea (`/capture-idea`)

Use this skill when a sudden idea, future optimization, or architectural thought comes up mid-implementation and should be saved without derailing the current task.

## Rules
- **Stay fast & non-intrusive**: Do not pause to over-design or refactor unrelated code.
- **Never derail the main coding task**: Record the idea cleanly, confirm in one line, and immediately resume the active implementation.

## Steps

1. **Classify**:
   - **Deferred feature / inspiration / experiment**: Append a concise bullet entry to `docs/IDEAS_BACKLOG.md` (creating it with a `# Ideas Backlog` header if absent):
     ```markdown
     - **[YYYY-MM-DD]** `[topic-1, topic-2]` **Short title** — One-line description and when/why to revisit.
     ```
   - **Structural decision candidate (needs later review)**: Create a draft ADR `docs/ADR/ADR-00N-xxx.md` with `status: "draft"` in its YAML frontmatter.

2. **Refresh Index**:
   - Run `pnpm knowledge:index` so `docs/KNOWLEDGE_INDEX.md` stays in sync.

3. **Resume**:
   - Immediately continue the current coding task.
