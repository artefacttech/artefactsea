---
name: spec-analyze
description: Read-only consistency check across the product spec, DESIGN.md, the final screens and the tickets before the build. Builds an inventory of requirements, criteria, tokens, components and screens, then runs six passes (duplication, ambiguity, underspecification, project rules, coverage in both directions, inconsistency) and returns findings as blocker, major or minor with a coverage line and counts. Use in spec-review.
---

# Spec analyze

Read only: you report, the writers fix. The same files give the same findings, so cite the line or the id for each.

## 1. Inventory

From the slug folder, build for yourself:

- the requirements `R<n>` of the product spec, and its Decisions;
- per ticket: the key, the acceptance criteria, `depends_on`, `files_expected`, and the screens, components and values under `## UI`;
- from `DESIGN.md`: the token names and values, the components and their states, the breakpoints;
- the screen files under `screens/`;
- the MUST rules of `AGENTS.md` and of the code standard.

Map each criterion to the requirements it proves, by its `R<n>` reference or by its words.

## 2. Passes

1. **Duplication:** two requirements or two criteria that say the same thing. Keep the clearer one.
2. **Ambiguity:** an adjective with no value ("fast", "clear", "modern", "responsive", "properly"); a placeholder (TODO, TBD, ???, `<...>`).
3. **Underspecification:** a requirement with a verb but no object or no observable result; a ticket that names a component, token, screen or file that the spec, `DESIGN.md` and the code all lack.
4. **Project rules:** a requirement, value or ticket that breaks a MUST rule of `AGENTS.md` or the code standard.
5. **Coverage, both directions:** a requirement with no criterion; a criterion or ticket with no requirement, which is scope the spec never asked for; a quality requirement (speed, security, accessibility) that no ticket builds or tests.
6. **Inconsistency:** one thing under two names across the spec, `DESIGN.md` and the tickets; a value in a ticket that differs from `DESIGN.md`; a ticket that uses what another builds with no `depends_on`; two requirements that conflict.

Report at most 50 findings and fold the rest into a count.

## 3. Severity

- **blocker:** breaks a MUST rule; a requirement the main task needs has no criterion; two requirements conflict.
- **major:** a duplicate requirement; an untestable criterion; a value that contradicts `DESIGN.md`; a missing `depends_on`; scope no requirement asked for.
- **minor:** a term used two ways; wording.

## Output

- `Coverage: <covered>/<total> requirements; uncovered: R<n>, ...` and `Unmapped: <ticket criteria with no requirement>`.
- `Counts: <requirements> requirements, <criteria> criteria, <n> ambiguities, <n> duplicates, <n> blockers`.
- One line per finding: `<blocker|major|minor> <file>: <what is wrong>, <the fix>`.

## Provenance

- Source repository: https://github.com/github/spec-kit
- Source path: `templates/commands/analyze.md`
- Commit: `425e9b14305d3e19547f36b9371c849c96fe6a74` (default branch `main`)
- Licence: MIT, copyright GitHub, Inc. Full text in the plugin's `licenses/github-spec-kit-LICENSE`.
- Date copied: 2026-12-12
- Changes: written in our words from the method. Kept the read-only rule, the inventory and requirement mapping, the six detection passes, the severity heuristic (mapped from critical, high, medium and low to blocker, major and minor), the limit of 50 findings and the coverage metrics. The artefacts are this plugin's product spec, `DESIGN.md`, screens and tickets, where the source reads `spec.md`, `plan.md` and `tasks.md`; the project rules are `AGENTS.md` and the code standard, where the source reads its constitution. Removed the extension hooks, the prerequisite script, the data-model field citations and the offer of remediation edits.
