---
name: spec-clarify
description: Finds the decisions a draft product spec leaves open. Scans ten ambiguity categories, ranks the gaps by impact and uncertainty, asks at most 5 questions, each with why it matters and a recommended answer, and records every other gap as an assumption with its default. Writes each answer back into the requirement it changes. Use in spec-requirements, mode product spec, and in the specify skill when it puts the questions to the user.
---

# Spec clarify

The user answers once. So the questions are few, each one changes what gets built, and every other gap gets a default the user can see and overturn.

## 1. Scan

Read the draft product spec, the request and the context. Mark each category Clear, Partial or Missing:

| Category | Look for |
|---|---|
| Scope | the user's goal and how success shows, what is out of scope, the roles and how they differ |
| Data | entities and fields, identity and uniqueness, states and their transitions, volumes |
| Flow | the main journeys; empty, loading and error states; accessibility; languages |
| Quality | response times, limits, recovery, logs and metrics, security and privacy, compliance |
| Integrations | external services and how they fail, import and export formats, versions |
| Edge cases | wrong input, throttling, concurrent edits |
| Constraints | language, storage, hosting, tradeoffs already decided |
| Terms | one name per thing, and the names to avoid |
| Done | criteria a test can check, measurable targets |
| Placeholders | TODO, TBD, ???, `<...>`, and adjectives with no value ("fast", "robust", "intuitive") |

The request, the code, `AGENTS.md` and `docs/discovery/` settle what they state: that category is Clear. Never ask again what discovery decided.

## 2. Choose at most 5 questions

- A candidate is a Partial or Missing item whose answer changes what gets built, tested or shown. How to implement it, which library to use and the order of the tickets belong to later stages.
- Rank by impact times uncertainty, highest-impact categories first: one security question outranks two wording questions.
- Ask at most 5 questions. Each other gap becomes an assumption: the default you would recommend, with its reason in one line.
- A decision that a MUST rule of `AGENTS.md` leaves to a person, such as editing an existing test or adding a dependency, is always one of the questions and never an assumption.
- With no open decision, say so and list the assumptions.

## 3. Write each question

- A full question that ends with `?` and makes sense on its own. A label or a requirement id alone is no question; the id may follow in brackets.
- One line on why it matters: what changes in the build or the tests.
- 2 to 5 options in a table, or a short answer of 5 words or fewer. The recommended option comes first, with its reason in one or two lines.

```
**Q1. <question>?** (R4)
Why it matters: <one line>
Recommended: B, <reason>
| Option | Meaning |
|---|---|
| A | ... |
| B | ... |
```

## 4. Record the answers

- One numbering for everything under Decisions: `- Q<n>: <question> Answer: <answer> (user | recommended | discover | assumed)`. A question the user answered is `user`, one where they took the recommendation is `recommended`, a decision copied from discovery is `discover`, and a gap nobody was asked about is `assumed`.
- Apply each answer to the requirement it changes: add or rewrite the `R<n>` line, turn a vague adjective into a value, add the edge case. Replace the statement it contradicts, so no old version remains.
- One term per thing across the spec. When a term changes, rename it everywhere at once.

## Output

The questions as written in step 3, the assumptions as `Q<n>` lines marked `(assumed)`, and one line per category: Clear, Asked (its Q numbers), Assumed (its Q numbers) or Deferred (the reason).

## Provenance

- Source repository: https://github.com/github/spec-kit
- Source path: `templates/commands/clarify.md`
- Commit: `425e9b14305d3e19547f36b9371c849c96fe6a74` (default branch `main`)
- Licence: MIT, copyright GitHub, Inc. Full text in the plugin's `licenses/github-spec-kit-LICENSE`.
- Date copied: 2026-12-12
- Changes: written in our words from the method. Kept the ten-category coverage scan, the limit of 5 questions ranked by impact times uncertainty, options with a recommended answer and a one-line stake, the short-answer limit of 5 words, and writing each answer into the section it changes while replacing what it contradicts. Asks all questions in one message, where the source asks one at a time, because the specify skill asks the user once; records the gaps beyond 5 as `assumed` decisions the user sees and can overturn. Removed the extension hooks, the prerequisite script, the `## Clarifications` session log and the checklist re-validation.
