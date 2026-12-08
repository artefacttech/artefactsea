---
name: repo-conventions
description: Holds this project's stack, folder layout, naming rules, test, lint and build commands, commit and branch rules, and hot files. Every factory agent reads it before it works in the repository.
user-invocable: false
---

<!--
/factory:init writes this file to .claude/skills/repo-conventions/SKILL.md.
It replaces every name in double braces below with a confirmed project fact and deletes this comment.
It keeps the CodeGraph section only when CodeGraph is installed. Otherwise it deletes the section and its markers.

{{PROJECT_NAME}}           repository name
{{STACK}}                  language, framework and runtime version, for example "TypeScript, Express 5, Node 22"
{{PACKAGE_MANAGER}}        for example "pnpm 9"
{{FOLDER_LAYOUT}}          one list line per top-level folder: path and what it holds
{{NAMING_RULES}}           one list line per rule: files, functions, types, tests, database tables
{{INSTALL_COMMAND}}        same value as commands.install in factory/config.json
{{TEST_COMMAND}}           same value as commands.test
{{LINT_COMMAND}}           same value as commands.lint
{{BUILD_COMMAND}}          same value as commands.build
{{TEST_DURATION}}          measured time of one full test run, for example "about 2 minutes"
{{COMMIT_FORMAT}}          the format the git log uses, for example "Conventional Commits: type(scope): subject"
{{DEFAULT_BRANCH}}         same value as default_branch
{{HOT_FILES}}              one list line per hot file or glob: lockfile, migrations, route index, shared config
{{WEB_UI}}                 yes or no
{{TEST_DATABASE}}          how tests use a database, or "no database"
{{TEST_PORTS}}             which ports tests open, or "no ports"
{{TEST_CACHES_AND_FILES}}  caches and files tests write, or "none"
{{ADR_PATH}}               normally docs/adr/
{{CONTEXT_PATH}}           normally CONTEXT.md
-->

# Repository conventions: {{PROJECT_NAME}}

Every factory agent reads this skill. It states facts about this repository. `factory/run.sh` and the hooks read the same commands from `factory/config.json`. Change both together.

## Stack

- Stack: {{STACK}}
- Package manager: {{PACKAGE_MANAGER}}. Add dependencies only through it.

## Folder layout

{{FOLDER_LAYOUT}}

## Naming rules

{{NAMING_RULES}}

## Commands

Run each command from the repository root, or from the worktree root in a worktree. Use the commands exactly as written.

| Purpose | Command |
|---|---|
| Install | `{{INSTALL_COMMAND}}` |
| Test, full suite | `{{TEST_COMMAND}}` |
| Lint | `{{LINT_COMMAND}}` |
| Build | `{{BUILD_COMMAND}}` |

One full test run takes {{TEST_DURATION}}. The commit guard runs the full test command before each commit.

## Tests and shared resources

- Database: {{TEST_DATABASE}}
- Ports: {{TEST_PORTS}}
- Caches and files: {{TEST_CACHES_AND_FILES}}

Parallel tickets run in separate worktrees. Each worktree gets its own port and database. The ticket's `port` and `database` fields name them. Tests take them from the environment. Never hard-code a port, a database name or a shared file path.

## Web UI

Web UI: {{WEB_UI}}. When the value is yes, qa adds browser checks for the criteria a user sees in the UI.

## Commits

- Format: {{COMMIT_FORMAT}}
- A failing test written first is committed as `test(red): <what the test proves>`. The commit guard lets only this prefix commit while tests fail.

## Branches

- Default branch: `{{DEFAULT_BRANCH}}`.
- Ticket branch: `factory/<id>`, for example `factory/T-007`.
- Retro branch: `factory/retro-<id>`. Seed branch: `factory/seed-<document-name>`. Install branch: `factory/init`.
- Never push to `{{DEFAULT_BRANCH}}`. Never merge. The user merges every PR.

## Hot files

A ticket that edits one of these files, adds a dependency or adds a migration sets `exclusive: true` and runs alone.

{{HOT_FILES}}

## Knowledge

- Architecture decisions: `{{ADR_PATH}}`, one decision per file.
- Domain language: `{{CONTEXT_PATH}}`.
- Project memory: `factory/memory/INDEX.md` and its notes. The architect, planner, coder and gate agents read memory only through the ticket's "Knowledge used" section.

<!-- codegraph:start -->
## CodeGraph

Explore code through the CodeGraph tools first. Open a file only when you need its full content.
<!-- codegraph:end -->
