---
name: design-critique
description: Checks drawn screens and the DESIGN.md they follow before anyone builds from them. Judges whether the screens belong to this product, scores the ten usability heuristics, checks the craft floor (contrast, spacing, type, states, browser surfaces, copy) and a list of generic defaults to refuse, and runs Impeccable's detector through screens.mjs check when it is installed. Returns findings as blocker, major or minor. Use in discover-directions and spec-ux as a self-check before returning screens, and in spec-review as the independent design check.
---

# Design critique

A method for static HTML screens (`<NN>-<screen>.html`) and the `DESIGN.md` they follow. It reads and reports. The agent that drew the screens fixes them.

The brief wins. A brand, a design system or a chosen direction the user named outranks every rule below and your own taste; a rule that conflicts with it yields.

## 1. Read the screens as their user would

Do this before you look at any detector output, so the scan does not anchor your judgement.

- **Specificity.** Name what makes each screen this product's: its content, its data, its user's job. A screen an unrelated product could use unchanged is a finding.
- **Heuristics.** Score each from 0 to 4, or `n/a` with a reason: visibility of system status; match with the real world; user control and freedom; consistency and standards; error prevention; recognition over recall; flexibility and efficiency; aesthetic and minimal design; error recovery; help. Most real screens land between 20 and 32 of 40. For each heuristic below 4, name the finding whose fix earns the next point.
- **Cognitive load.** Count the choices at each decision point: more than four visible at once is a finding unless the task needs them. The user never carries a value from one screen to the next in their head.
- **Personas.** Walk the main persona of the product spec or `docs/discovery/` through the main task, then a first-time user and a keyboard-only user. Name the element that stops each.

## 2. Check the craft floor

Each line is a check on the drawn screen:

- **Contrast:** body and placeholder text 4.5:1 or more, large text 3:1, controls and focus marks 3:1. Secondary text on a coloured surface takes a tint of that surface's hue; a neutral grey there fails.
- **Spacing:** tight inside a group, wider between groups, more space above a heading than below it. Text inside a bordered or filled container has at least 8px of inset.
- **Type:** body lines of 65 to 75 characters, a clear step in size and weight between roles, tabular numerals for amounts and table columns.
- **States:** every state the product spec names is drawn or covered by a rule: hover, focus, disabled, loading, error, empty, success.
- **Browser surfaces:** focus ring, text selection, caret, scrollbars and link underlines take the palette.
- **Copy:** the product's own words. A control names its action; an error names the problem and the way out.
- **Coverage:** every requirement that shows on screen is present and found within seconds.

Refuse these defaults unless the brief asks for one:

- identical cards of icon, heading and text as the page structure; cards inside cards;
- the hero-metric block: a big number, a small label and three supporting stats;
- a small label (eyebrow) above a heading;
- section numbers 01, 02, 03 that carry no information;
- gradient text; glass or blur as decoration; a coloured border-left or border-right wider than 1px on cards, rows or alerts; hard offset shadows with no blur;
- monospace as a "technical" costume outside code, data and measurements;
- emoji or Unicode glyphs in place of icons;
- a modal for a task that needs no interruption.

## 3. Run the detector

```
node "${CLAUDE_PLUGIN_ROOT}/templates/screens.mjs" check <screens folder or files>
```

It runs Impeccable's detector (`impeccable detect --json`) on each HTML screen and prints the findings per screen, then a total line. It finds the detector in the project's `.claude/skills/impeccable/`, the user's `~/.claude/skills/impeccable/`, or on PATH; `SCREENS_DETECTOR` names another path. When it prints `skipped`, say so in your result and rely on steps 1 and 2.

Check each finding against the screen. Fix a real one. Name a false positive with its reason, for example text inside a closed drawer that no user sees. Advisory findings mark generic design: weigh them in step 1.

## Severity

| Here | Means | Impeccable |
|---|---|---|
| blocker | a user cannot finish the main task, or the screen breaks the brief | P0 |
| major | real difficulty, or a WCAG AA failure (contrast, focus, labels) | P1 |
| minor | an annoyance with a workaround, or polish | P2, P3 |

A defect a user would call support about is at least major.

## Output

- `Heuristics: <score>/<max>`, and each heuristic under 3 with its finding.
- `Detector: <the total line, or skipped>`.
- One line per finding: `<blocker|major|minor> <file>: <what is wrong>, <the fix>`.
- One line per false positive: `<file> <rule>: <why no user meets it>`.

## Provenance

- Source repository: https://github.com/pbakaus/impeccable
- Source paths: `.claude/skills/impeccable/reference/critique.md`, `audit.md` and `craft-floor.md`
- Commit: `b1f13fb119aae2a19c84545bc2f57d71c6cd2a20` (default branch `main`)
- Licence: Apache-2.0. Full text in the plugin's `licenses/pbakaus-impeccable-LICENSE`. The source's `NOTICE.md` covers its platform references and extension fonts; none of them is used here.
- Date copied: 2026-12-12
- Changes: written in our words from the method. Kept the order (design review before the detector, so the scan does not anchor judgement), the ten heuristics scored 0 to 4 with `n/a`, the cognitive-load count, the persona walk, the craft-floor checks, the refuse list, the detector run with each finding verified in context, and the P0 to P3 scale, mapped to blocker, major and minor. Removed the two isolated sub-agents, the browser overlay and live server, snapshots and trends, the ignore file, the closing questions to the user and the command suggestions. The detector runs through `templates/screens.mjs check`, which is ours. Scoped to static screens and `DESIGN.md`.
