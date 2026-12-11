---
name: batch
description: Runs a list of stories through the SDLC with a limit on how many run at once. Writes each story file, orders the stories by dependency, shared files and the exclusive flag, asks the sequence script on each wake which stories may start, starts one story coordinator per story as a nested Orca coordinator, and starts the next story when one reaches its merge gate or stops. Use in an Orca chat in the main checkout when the user gives several Jira keys, a JQL filter, a sprint or a list of requests to run together.
---

# Batch

You schedule stories. Each story runs under its own `sdlc-coordinator`. You never do a story's work and you never merge.

## Ground rules

- Start with `orca skills get orchestration` and follow that version's guide, including its section on nested coordinators. Orca owns workers, gates and messages.
- After `worker-start`, end your turn. Orca wakes you with `worker_done`, an escalation or a question. Never poll.
- Write files with your file tool to `.agent-out/` and pass them with `--spec-file` or `--body-file`. No heredocs.
- The limit N is 3 unless the user names another number. It counts the stories of this batch: pass their keys as `--among <KEY,KEY>` to every batch view and start check. A story outside the batch still blocks a start when it shares a file or both are exclusive. Count a story as running from its start until its coordinator reports `pr-open`, `needs-human` or `done`.

## Procedure

1. **Collect.** Read the stories: `orca jira issue <KEY> --json` per key, a JQL search through Orca's `orca-jira` skill, or the user's list.
2. **Prepare.** For each story follow `story-splitting` and write `.agent-out/<KEY>/story.md` with status `ready`, `files_expected`, `depends_on` and `exclusive`. A story that fails the Definition of Ready stays out of the batch: list it with its question. A story that already has a story file keeps that file unchanged.
3. **Order.** Set `depends_on` between two stories when one needs the other's result or both name the same file in `files_expected`: the smaller story first. Run the wave preview: `node "${CLAUDE_PLUGIN_ROOT}/templates/waves.mjs" .agent-out --limit <N>`. Show the user one table: key, line, depends_on, exclusive, the wave and the start order, then the preview's held-back and hot-file lines. A hot file that chains several stories: name the prefactor story that would split it, and let the user decide. Wait for the user's yes or corrections. In an autonomous run (below) write the table to `.agent-out/batch-<run>.md`, show it, and go on without the yes. When `orca-sdlc:dispatch` started this batch, every story carries the ready label and passed the Definition of Ready: write the table to `.agent-out/batch-<run>.md`, show it, and go on without the yes.
4. **Run.** `orca orchestration run-create --objective "Batch: <n> stories" --json`. Then do step 5.
5. **On each wake.** Handle each message, then run the batch view:
   `node "${CLAUDE_PLUGIN_ROOT}/templates/story-next.mjs" --batch .agent-out --among <KEY,KEY> --limit <N> --alive <name,name>`
   Pass the keys in the start order the user approved and the worker names from `orca orchestration worker-list --json`. The view lists the stories to start now, the running stories, the stalled stories, each overlap, the waiting stories with their reasons, and one summary line per story. Then:
   - For each story under "start now", in the printed order, do its "do" text. It runs the start check `node "${CLAUDE_PLUGIN_ROOT}/templates/story-check.mjs" .agent-out/<KEY>/story.md --action start --stories-dir .agent-out --limit <N> --among <KEY,KEY>`, sets the story's status to `running` on exit 0, and starts the story coordinator: `worker-start --spec-file .agent-out/<KEY>/batch.md --worktree current --agent claude --name story-<KEY>`. Spec: "Run the `orca-sdlc:sdlc-coordinator` skill for <KEY>. The story file exists at <absolute path>: skip the Story step and continue with story-next. Report worker_done in at most 300 words when the story reaches `pr-open` (with the PR link and the last round block), `needs-human` (with the Needs human line) or `done`." Record the dispatch id in the story's `dispatches` map as `story-<KEY>: <id>`: the watchdog reads it.
   - For each story under "stalled", do its recovery.
   - For each line under "overlap", send the printed message to the later story's coordinator.
   - Write the view to `.agent-out/batch-<run>.md` and show the user the summary. A `pr-open` story waits for the user's merge. A `needs-human` story waits for the user's answer in its own coordinator chat.
   End your turn. Keep nothing else in mind: the next wake runs the same command.
6. **Finish.** The batch ends when the view prints "no story runs and none may start". Show the summary once more, then the cost view: `node "${CLAUDE_PLUGIN_ROOT}/templates/story-cost.mjs" --batch .agent-out --among <KEY,KEY> --track-log .agent-out/track-log.csv --transcripts "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"`. Append nothing to `.agent-out/track-log.csv`: each story coordinator writes its own line.

The start check holds the start rules: the status is `ready`; every story in `depends_on` is `merged` or `done`; no running story shares a file in `files_expected` or `files_changed`; for an `exclusive` story, no other `exclusive` story runs; and fewer than N stories run. The view runs it for every ready story and counts the stories it starts in the same call.

## Autonomous run

The user turns it on in the prompt with `Autonomous: on` or `Autonomous: full` and may cap it with `Max stories: <N>`. Without those words, or with `Autonomous: off`, everything above holds unchanged.

- Before each start, write `autonomous: on` (or `full`) in the story file. Leave `off` on a story the user names as human.
- `Max stories: N`: keep the first N keys of the start order in `--among`. List the others in the report as not started.
- At the start, set up `orca-sdlc:watchdog` with a 10-minute interval and enable it: the prompt's `Autonomous:` words are the user's yes for it. Remove the automation at the finish.
- Each story coordinator answers its plan gate by rule, merges its PR and its retro PR into the working branch after a passed gate, and parks what needs a person (`sdlc-coordinator`, the autonomous lines of plan-gate, merge-gate and retro). A parked story stays `needs-human`. Keep starting the stories that do not depend on it. A story that depends on an autonomous story starts when that story is `done`, so its retro notes are merged first.
- A worker's permission prompt: `orca orchestration deny --dispatch <id> --prompt <approval_id> --reason "autonomous run: no prompt answers; continue without it or report"`, and list it in the report. Commands the stories need belong in the repository's `.claude/settings.json` allow list before the run.
- Finish: write `.agent-out/autonomous-report.md`. Per story: key, status, PR and merge commit, gate rounds and `loop_count`, the `[auto]` lines under Assumptions, and for a parked story its Needs human line. Then: the stories not started, each denied permission prompt, and each wake the watchdog sent. Open one PR from the working branch to the repository's default branch with that report as its description: `gh pr create --base <default branch> --head <working branch> --title "Autonomous run <date>: <n> stories" --body-file .agent-out/autonomous-report.md`. Never merge it: a person reviews and decides.

## Limits

- The start rules live in `story-check.mjs` and the batch view in `story-next.mjs`. Both read the story files only. A new chat continues the batch with the command of step 5 and the keys from `.agent-out/batch-<run>.md`.
- Orca sends no wake when a story coordinator dies. The watchdog automation of `orca-sdlc:watchdog` reports it. `orca-sdlc:dispatch` starts a batch on a schedule from the stories marked ready on the code host.
- Raise N only after a batch at the current N ran without rate-limit stops and without test failures that pass alone.
