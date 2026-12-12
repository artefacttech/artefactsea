# Sources

Every third-party skill in this plugin, with its origin. Licence texts live in `licenses/`. Each adapted SKILL.md ends with a provenance block that repeats its row.

The skills were cloned from GitHub on 2026-12-08 for the artefactsea factory plugin and adopted here on 2026-12-10. design-critique, spec-clarify and spec-analyze were written on 2026-12-12 from the files of their pinned commits. No skill installed on a developer machine was used as a source.

| Our skill | Source repository | Source path | Commit | Licence | Date copied | Changes |
|---|---|---|---|---|---|---|
| story-splitting | https://github.com/mattpocock/skills | skills/engineering/to-tickets/SKILL.md; docs/engineering/to-tickets.md (from ticket-splitting) | b2fb44151ea2afdfc7a15b5928eff495285e2dc4 | MIT | 2026-12-08 | Kept vertical slices, refactoring first, blocking edges, expand and contract and the user review. Removed the setup prerequisite, the issue fetch, tracker publishing, labels and sub-issues. Added line classification, 2 to 5 testable criteria, files_expected, depends_on, exclusive and Knowledge used. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| grill-me | https://github.com/mattpocock/skills | skills/productivity/grill-me/SKILL.md with the method from skills/productivity/grilling/SKILL.md | b2fb44151ea2afdfc7a15b5928eff495285e2dc4 | MIT | 2026-12-08 | Wrote the grilling method in place of loading a second skill. Removed the subagent fact lookup and emoji markers. Writes no file. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| task-planning | https://github.com/obra/superpowers | skills/writing-plans/SKILL.md | 22f0b463e7a5e579904dd6211a520321035526f7 | MIT | 2026-12-08 | Input is the story. Output is the Plan text for the coordinator. Added criteria, Knowledge used and files_expected checks. Removed plan file saving, worktree context and the execution handoff. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| test-first-coding | https://github.com/obra/superpowers | skills/test-driven-development/SKILL.md, writing-good-tests.md | 22f0b463e7a5e579904dd6211a520321035526f7 | MIT | 2026-12-08 | Input is the story and the Commands of AGENTS.md. Output is commits, Work log lines and files_changed. Added the `test(red):` commit, the bug line sequence and the 5-attempt limit. Removed the diagram and the writing-skills link. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| systematic-debugging | https://github.com/obra/superpowers | skills/systematic-debugging/ (SKILL.md, root-cause-tracing.md, defense-in-depth.md, condition-based-waiting.md) | 22f0b463e7a5e579904dd6211a520321035526f7 | MIT | 2026-12-08 | Kept the 4 phases and the 3-fix architecture check. Added the 5-attempt stop. Replaced the keychain and codesign example with a generic one. find-polluter.sh became written steps. The TypeScript example was not copied. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| verification-before-completion | https://github.com/obra/superpowers | skills/verification-before-completion/SKILL.md | 22f0b463e7a5e579904dd6211a520321035526f7 | MIT | 2026-12-08 | Uses the Commands of AGENTS.md. Output is a verification block in the Work log. Added claims for gate findings and files_changed. Replaced agent delegation with a check of the coder's own claims. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| receiving-code-review | https://github.com/obra/superpowers | skills/receiving-code-review/SKILL.md | 22f0b463e7a5e579904dd6211a520321035526f7 | MIT | 2026-12-08 | Input is the latest gate round in the story. Output is one Work log line per finding. Fixes are test first with a 5-attempt limit. Removed the GitHub thread-reply step. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| pr-writing | https://github.com/obra/superpowers | skills/finishing-a-development-branch/SKILL.md | 22f0b463e7a5e579904dd6211a520321035526f7 | MIT | 2026-12-08 | Kept test verification, push, PR creation and the PR template. Removed merge, keep, discard and all cleanup. Added the story-based title and body. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| code-review | https://github.com/obra/superpowers and https://github.com/getsentry/skills | skills/requesting-code-review/SKILL.md and code-reviewer.md; skills/code-review/SKILL.md | 22f0b463e7a5e579904dd6211a520321035526f7; a582c51ee29d0f35e6ac321340796f77d43da733 | MIT; Apache-2.0 | 2026-12-08 | Merged both checklists. Input is the story and the round diff file. Output is the gate verdict block. Sentry's examples moved to patterns.md. Removed reviewer dispatch, git commands, worktrees and the Sentry link. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| security-scan | https://github.com/cloudflare/security-audit-skill | skills/security-audit/ATTACK-CLASSES.md, SKILL.md (principles, severity, anti-patterns), HUNTING.md | c1c8a8c1471069fb0e188eeaff69b8e8db6564a8 | MIT | 2026-12-08 | Scoped to the story diff. Removed phases, subagents, the ledger, validators and sandboxed runs. Severities mapped to blocker, major and minor. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| audit | https://github.com/cloudflare/security-audit-skill | skills/security-audit/ (20 files, byte for byte in skills/audit/security-audit/) | c1c8a8c1471069fb0e188eeaff69b8e8db6564a8 | MIT | 2026-12-08 | Used whole. New SKILL.md wrapper: the target is the repository root, the run directory stays outside the repository, the report goes to `.agent-out/audits/<date>/`, and confirmed findings can become bug stories. It launches its own subagents and runs its Node validators, only when a person asks for an audit. Adopted through the artefactsea factory plugin 1.5.0 (84aa978) on 2026-12-10 and changed to the Orca story file. |
| ponytail | https://github.com/DietrichGebert/ponytail | skills/ponytail/SKILL.md | 96608e078b2d5ea607c5c3b8b5a54d1c1fba6846 | MIT | 2026-12-11 | Version 5.3.3, the copy reviewed by the agentland skills gate. Body unchanged. The description is rewritten for the coder worker, `argument-hint` is removed, `metadata.version` is added, and a section "In orca-sdlc" sets the full level and puts the story's criteria, the Plan and test-first-coding first. A provenance block closes the file. |
| design-critique | https://github.com/pbakaus/impeccable | .claude/skills/impeccable/reference/critique.md, audit.md, craft-floor.md | b1f13fb119aae2a19c84545bc2f57d71c6cd2a20 | Apache-2.0 | 2026-12-12 | Written in our words from the method: design review before the detector, the ten heuristics scored 0 to 4, cognitive load, the persona walk, the craft floor, the refuse list, the detector with each finding verified, P0 to P3 mapped to blocker, major and minor. Removed the sub-agents, the browser overlay, snapshots, the ignore file and the closing questions. The detector runs through our `templates/screens.mjs check`, and only when Impeccable is installed. The source's NOTICE.md covers parts that are not used here. |
| spec-clarify | https://github.com/github/spec-kit | templates/commands/clarify.md | 425e9b14305d3e19547f36b9371c849c96fe6a74 | MIT | 2026-12-12 | Written in our words from the method: the ten-category scan, at most 5 questions ranked by impact times uncertainty, options with a recommended answer, answers written into the section they change. All questions go in one message, and the gaps beyond 5 become `assumed` decisions. Removed the hooks, the prerequisite script, the Clarifications log and the checklist re-validation. |
| spec-analyze | https://github.com/github/spec-kit | templates/commands/analyze.md | 425e9b14305d3e19547f36b9371c849c96fe6a74 | MIT | 2026-12-12 | Written in our words from the method: read-only, the inventory, six detection passes, the severity heuristic mapped to blocker, major and minor, at most 50 findings, coverage metrics. Reads this plugin's product spec, DESIGN.md, screens and tickets; AGENTS.md and the code standard take the place of the constitution. Removed the hooks, the prerequisite script, the data-model citations and the remediation offer. |
| ui-ux-pro-max | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | .claude/skills/ui-ux-pro-max | 11ca2b3bdd555649f278ee348c32a9302b24dcf1 | MIT | 2026-12-10 | Trimmed copy 2.15.0-trim.1: the SKILL.md states that the copy keeps the `--design-system` search, every `--domain` except `google-fonts`, and the `react`, `shadcn` and `html-tailwind` stacks. It drops the `google-fonts` data, `--preview`, the other 20 stacks, the upstream test suite, `validate_data.py` and the font-licence, icon-upstream and provenance dumps. The run instructions call the script by its absolute path under `${CLAUDE_PLUGIN_ROOT}`, and a provenance block closes the file. |

## Licence files

| File | Covers |
|---|---|
| `licenses/mattpocock-skills-LICENSE` | story-splitting, grill-me |
| `licenses/obra-superpowers-LICENSE` | task-planning, test-first-coding, systematic-debugging, verification-before-completion, receiving-code-review, pr-writing, code-review |
| `licenses/getsentry-skills-LICENSE` | code-review (Apache-2.0) |
| `licenses/cloudflare-security-audit-skill-LICENSE` | security-scan, audit |
| `licenses/nextlevelbuilder-ui-ux-pro-max-skill-LICENSE` | ui-ux-pro-max |
| `licenses/dietrichgebert-ponytail-LICENSE` | ponytail |
| `licenses/pbakaus-impeccable-LICENSE` | design-critique (Apache-2.0) |
| `licenses/github-spec-kit-LICENSE` | spec-clarify, spec-analyze |
| `licenses/anthropics-skills-LICENSE` | the webapp-testing method named in the provenance block of criteria-testing (Apache-2.0); no file of that source is vendored |

## Written for this plugin

The team's own work, with no third-party text:

- story-format
- sdlc-coordinator
- batch
- init
- specify, and the agents spec-requirements, spec-ux and spec-review
- discover, and the agents discover-research and discover-directions
- criteria-testing
- architecture-note
- acceptance-check
- retro-notes
- code-standard
- standard-review
- scaffold
