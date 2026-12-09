---
name: lesson-promotion
description: Drafts the smallest plugin skill change for each memory lesson tagged general, strips every client name, product name, domain term and project path, writes the draft to factory/logs/promotion-<id>.md, and prints the commands that open it as a PR on the marketplace repository. Use in /factory:retro after retro-notes. Never pushes to the marketplace repository.
user-invocable: false
---

# Lesson promotion

A general lesson helps every project that uses the factory. This skill turns the general lessons of one retro into one draft change to the plugin skills. The draft goes to `factory/logs/promotion-<id>.md`. The user reads it for client data, then opens the PR on the marketplace repository. The retro never pushes to the marketplace repository.

## Inputs

- The lessons tagged `general` by `retro-notes`: the rule line, its note and the ticket id. Decision lines in `decisions.md` never come here: they answer one project's questions.
- The installed plugin skills: `${CLAUDE_PLUGIN_ROOT}/skills/*/SKILL.md`.
- The plugin version: `version` in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`.
- The marketplace repository: `artefacttech/artefactsea`.
- The project name: `basename -s .git "$(git remote get-url origin)"`.
- The branch: `promote/<project>-<id>`.

## 1. Pick the skill

Pick the skill of the agent that must act on the rule:

| The lesson is about | Skill |
|---|---|
| splitting a request, lines, criteria, `files_expected`, `depends_on`, `exclusive` | `ticket-splitting` |
| design decisions and ADRs | `architecture-note` |
| plan steps | `task-planning` |
| writing tests, test-first order | `test-first-coding` |
| finding the cause of a failure | `systematic-debugging` |
| checks before the coder reports done | `verification-before-completion` |
| acting on gate findings | `receiving-code-review` |
| PR descriptions | `pr-writing` |
| what the reviewer checks | `code-review` |
| what the security gate checks | `security-scan` |
| test runs and the criteria-to-test map | `criteria-testing` |
| acceptance per criterion | `acceptance-check` |
| memory notes, retros, seeding | `retro-notes` or `seed` |
| none of the above | `ticket-format` |

Read the chosen skill in full. When it already states the rule, drop the lesson and record `covered by <skill>`.

## 2. Draft the smallest change

- Add one rule line to the section where the rule applies. Reword an existing line only when the lesson corrects it.
- Never delete a rule. Add no section when an existing section fits.
- Match the skill's style: short declarative sentences with concrete nouns.
- Write the reason in at most 2 sentences: the failure the rule prevents, in general terms.

## 3. Strip project data

Replace every client name, product name, domain term and project path with a generic noun. A path such as `src/billing/convert.js` becomes "the conversion module". Remove ticket ids, people, hostnames, URLs, amounts and dates. A public tool name may stay when the rule is about that tool.

Then run the term check:

1. Write `factory/logs/promotion-<id>.terms` with one term per line:
   - the repository name and its owner, from `git remote get-url origin`;
   - the package names in the manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml` and the like);
   - each term that `CONTEXT.md` defines;
   - each path in the ticket's `files_changed`, its file name and each folder name in it;
   - each memory note name.
2. Run `grep -n -i -w -F -f factory/logs/promotion-<id>.terms factory/logs/promotion-<id>.md`.
3. Read each hit. Rewrite each hit that names something of this project. When a hit is a generic word, such as `tests` or `cost`, delete it from the terms file.
4. Run the check again until grep prints nothing.

The draft file holds no branch name, because the branch name carries the project name.

When a lesson cannot be stated without a project term, it is a project lesson. Drop it from the draft. In its memory line, delete `General lesson, promotion proposed on promote/<project>-<id>. `. Tell the user.

## 4. Write the draft

Write all changes of one retro to `factory/logs/promotion-<id>.md`. The whole file becomes the PR body, so it holds no project data.

~~~markdown
# Promote lessons to the factory plugin

Drafted against factory <version>.

## Change 1: <skill>

File: `plugins/factory/skills/<skill>/SKILL.md`
Section: `## <heading>`
Action: add after the line "<existing line>"

New line:

    - <the rule line>

Why: <1 or 2 sentences>

## Release note

For `CHANGELOG.md`: `- <skill>: <rule summary> (#<this PR number>)`
~~~

Use `Action: replace the line "<existing line>"` for a reworded line. Number the changes when there are several.

## 5. Print the review step and the commands

After the retro PR opens, print to the user:

1. The absolute path of the draft.
2. The request: read the draft for client names, product names, domain terms and project paths before you open the PR.
3. A warning: the branch name `promote/<project>-<id>` carries the repository name to the marketplace repository. When that name is a client name, replace `<project>` with a neutral label in the commands and in the memory line.
4. The commands, with every value filled in:

~~~bash
gh repo clone artefacttech/artefactsea "${TMPDIR:-/tmp}/artefactsea-<id>"
cd "${TMPDIR:-/tmp}/artefactsea-<id>"
git switch -c promote/<project>-<id>
# Apply each change in the draft to plugins/factory/skills/<skill>/SKILL.md.
git add plugins/factory/skills
git commit -m "promote: <summary>"
git push -u origin promote/<project>-<id>
gh pr create --repo artefacttech/artefactsea --head promote/<project>-<id> --title "Promote: <summary>" --body-file <absolute path of the draft>
~~~

These commands target the marketplace repository, not the project, so they do not go through `factory/run.sh pr`. They are examples for the person. The marketplace lives on GitHub, so they use `gh`. A person who keeps a mirror of the marketplace on GitLab uses `glab repo clone` and `glab mr create` instead.

Never run these commands. Never clone, push to or open a PR on the marketplace repository. The user runs them.

## After the release

1. The plugin owner merges the PR, adds the release note with the PR number to `CHANGELOG.md`, and bumps the version.
2. The lesson stays in the project's memory.
3. In a later retro, `retro-notes` step 1 finds the PR number in the installed plugin's `CHANGELOG.md`. It replaces `promotion proposed on promote/<project>-<id>` with `promoted in factory <version>`.
4. After `/factory:init --upgrade` in the project, the shared skill carries the rule.

## Output

Return to the retro: the draft path, one line per change (skill and new line), one line per dropped lesson with the reason, and the commands from step 5.
