---
name: init
description: Sets up the current repository for orca-sdlc in one pass. Runs the doctor, shows the detected stack, commands, layout and code standard gaps on one screen, asks once, then writes AGENTS.md, the ignore lines, the code standard files and the project memory folder docs/agent-memory/, and installs Orca's own skills. Use once per project, in the project root, before the first story, and with --upgrade after a new plugin version.
disable-model-invocation: true
allowed-tools: Read, Write, Edit, Bash(node "${CLAUDE_PLUGIN_ROOT}/templates/doctor.mjs" *), Bash(node "${CLAUDE_PLUGIN_ROOT}/templates/standard-check.mjs" *), Bash(node "${CLAUDE_PLUGIN_ROOT}/templates/story-check.mjs" *), Bash(git status*), Bash(git rev-parse*), Bash(git ls-files*), Bash(git check-ignore*), Bash(git switch -c orca-sdlc/init*), Bash(orca skills *)
---

# Init

Set up this repository for stories that run through Orca with this plugin. The plugin files are in `${CLAUDE_PLUGIN_ROOT}`. The arguments are `$ARGUMENTS`.

Orca owns workers, worktrees, setup scripts and the environment. Init never writes a setup script, a service or an env file. It never edits source code, package files, lockfiles or CI.

## Step 1: Run the doctor

```
node "${CLAUDE_PLUGIN_ROOT}/templates/doctor.mjs" --root . --json
```

The doctor only reads. It prints one JSON object: `facts` (stack, package manager, workspaces, the test, lint, build and run commands with the file each came from, the integration branch, the code host, the source file count, whether the repository is public), `agents` (which of `AGENTS.md`, `CLAUDE.md`, `.agent-out/` ignore line and Orca's skills exist), `standard` (the layout profile it matches, the mode it proposes and the count of findings per check) and `questions` (what it could not find out). Exit 1 means a check failed: show the failure and stop.

## Step 2: One confirmation screen

Show, in this order, at most 30 lines:

1. The facts and where each command came from.
2. What init will write, from Step 3, each with its path.
3. The code standard proposal:
   - An empty or new repository: mode `gate`, and the layout from the `scaffold` skill.
   - An existing repository: mode `report` and a baseline of today's findings, so the standard applies to new and changed code only. Nobody is asked to move existing code.
4. Where the files go. Ask this once:
   - **Committed** (our own repositories): the code standard, `.orca-sdlc/`, `docs/agent-memory/` and `AGENTS.md` are committed on a branch `orca-sdlc/init` for a PR the user opens.
   - **Local** (client repositories that keep agent files out): the same files are written and listed in `.git/info/exclude`, so they never reach a commit.
5. Project memory: `docs/agent-memory/INDEX.md`. Every project gets it. The retro of each merged story writes its lessons there, and the next story reads them. Committed mode commits the folder. Local mode lists it in `.git/info/exclude`.
6. The doctor's questions.

Wait for the user's answer. Change nothing before it.

## Step 3: Write

In committed mode, create the branch first: `git switch -c orca-sdlc/init`. In local mode, list every written path in `.git/info/exclude`: `AGENTS.md` when init created it, `docs/conventions/code-standard.md`, `.claude/rules/code-standard.md`, `.orca-sdlc/`, `docs/agent-memory/`, `.agent-out/` and `qa/`.

1. `AGENTS.md`, only when missing, from `${CLAUDE_PLUGIN_ROOT}/templates/AGENTS.md`, filled with the doctor's facts: Project, Commands, Conventions, Rules, Never touch. When it exists, add only missing commands under Commands and keep every other line.
2. Ignore lines for `.agent-out/` and `qa/`: in `.gitignore` in committed mode, in `.git/info/exclude` in local mode.
3. `docs/conventions/code-standard.md` from `${CLAUDE_PLUGIN_ROOT}/standards/code-standard.md`, and `.claude/rules/code-standard.md` from `${CLAUDE_PLUGIN_ROOT}/templates/rules/code-standard.md`.
4. `.orca-sdlc/standard.json` with the mode, the profile and the check commands the user confirmed, and `.orca-sdlc/VERSION` with the plugin version from `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`.
5. An existing repository: `node "${CLAUDE_PLUGIN_ROOT}/templates/standard-check.mjs" --root . --write-baseline`, which writes `.orca-sdlc/standard-baseline.json`.
6. Project memory: the folder `docs/agent-memory/` with `INDEX.md`, only when `INDEX.md` is missing. The file holds the heading `# Agent memory` and, below it, one line per note: `- [[topic]]: what it covers`. It starts with no note line. Check it: `node "${CLAUDE_PLUGIN_ROOT}/templates/story-check.mjs" --action memcheck --memory-dir docs/agent-memory`.
7. Orca's own skills, when `.claude/skills/orchestration/` is missing: `orca skills install`. They are Orca's files and stay git-ignored.
8. Attribution off: merge `"attribution": {"commit": "", "pr": ""}` into `.claude/settings.json` in committed mode, or into `.claude/settings.local.json` in local mode, and keep every other key. Claude sessions in this repository then add no Co-Authored-By trailer to commits and no Generated with line to pull requests.
9. In committed mode in a private repository, add the plugin to `enabledPlugins` and its marketplace to `extraKnownMarketplaces` in `.claude/settings.json`, so teammates are offered it. Never write the marketplace name into a public repository.

## Step 4: Report

List every file written, with its mode (committed or local). Run the standard check once and show its summary line per check. End with the next step: open an Orca chat in this checkout and run the `sdlc-coordinator` skill with a story key or a request.

## --upgrade

Compare `.orca-sdlc/VERSION` with the installed plugin version. Show the `CHANGELOG.md` entries in between. Refresh `docs/conventions/code-standard.md` and `.claude/rules/code-standard.md`. Add the attribution setting of Step 3 item 8 when it is missing. Keep `.orca-sdlc/standard.json`, the baseline, `AGENTS.md` and every memory note. Create `docs/agent-memory/INDEX.md` as in Step 3 when it is missing. Write the new version.
