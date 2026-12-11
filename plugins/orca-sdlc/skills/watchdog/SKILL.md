---
name: watchdog
description: Wakes stalled stories. Sets up one Orca automation that, on an interval, feeds the live worker list to the stall view of story-next.mjs and sends each stalled story's coordinator the wake message the view prints, or tells the person when the coordinator chat is gone. Use in an Orca chat in the main checkout when the user asks for a watchdog, reports that a story or batch stopped moving, or asks why nothing happens, and as the prompt of the automation it creates.
---

# Watchdog

Orca wakes a coordinator on `worker_done`, an escalation or a question. It sends nothing when a worker dies or when a coordinator ends its turn with work still open. You close that gap with one scheduled check. The stall view decides what is stalled, you run the commands it prints, and each story's coordinator does the recovery. You never do a recovery yourself, never restart a worker and never merge.

## Ground rules

- Orca owns the schedule and the messages: `orca automations create|edit|list|runs|remove` and `orca orchestration send`. Read `orca skills get orca-cli --reference references/automations.md` once before you create or edit an automation. Write no polling loop and no watch script.
- Run the view only from the automation's own chat or a chat that coordinates no story. It reads `orca orchestration worker-list --json`, which takes no mail. Never run `orca orchestration check` here: it would take a coordinator's mail.
- Act only on proof. The view treats a worker as gone only when Orca reports `exited` or `lost`. `unverifiable` and a missing row prove nothing, and the view lists no stall for them.
- Send each printed command once and unchanged. If `send` fails, do only what the CLI prints.

## The stall view

```
orca orchestration worker-list --json --limit 100 | node "${CLAUDE_PLUGIN_ROOT}/templates/story-next.mjs" --stalls .agent-out --workers - [--idle-minutes <N>] [--among <KEY,KEY>]
```

It reads every story file under `.agent-out/` that is under way and prints three lists:

| List | Case | What to do |
|---|---|---|
| `send` | `worker-gone`: a running step whose worker is `exited` or `lost`. `report-unhandled`: a worker reported and its step has no `completed` line. `idle`: no worker runs, nothing waits for the user and the last step event is older than `--idle-minutes` (15) | Run the printed `orca orchestration send --to run:<run id> --subject "..." --body "..."` command |
| `tell the person` | `coordinator-gone`: the story coordinator of a batch story is `exited` or `lost`. `no-run`: a stalled story without a run id | Put the printed line in your reply, unchanged |
| `check` | A story waits for the person's merge on the host | Run the printed `gh pr view <number> --json state,mergedAt`. When the state is `MERGED`, run the printed `send` command. Otherwise do nothing |

It prints `nothing stalled` when all three are empty. It writes nothing and sends nothing.

## Set up (the user asks for a watchdog)

1. Ask once for the interval and take 10 minutes when the user names none.
2. Resolve the plugin folder: `echo "${CLAUDE_PLUGIN_ROOT}"`. The precheck runs in a plain shell and needs the absolute path.
3. Create the automation in the main checkout, disabled, with the stall view as its precheck, so a tick with nothing stalled starts no chat:
   ```
   orca automations create --name "orca-sdlc watchdog" --trigger "*/10 * * * *" --provider claude --workspace "path:<absolute path of the main checkout>" --precheck "cd <absolute path of the main checkout> && orca orchestration worker-list --json --limit 100 | node <plugin folder>/templates/story-next.mjs --stalls .agent-out --workers - --precheck" --prompt "Follow orca-sdlc:watchdog, section Run." --disabled --json
   ```
   With `--precheck` the view exits 0 when it lists something and 4 when nothing is stalled. Orca continues the run on exit 0 and lists every other tick as `skipped_precheck`.
4. Test it once: `orca automations run <id> --json`, then `orca automations runs --id <id> --json`. A run started by hand skips the precheck.
5. Show the user the automation id and the commands that control it: `orca automations edit <id> --disabled`, `orca automations remove <id>`. Enable it only after the user's yes: `orca automations edit <id> --enabled`. In an autonomous batch run the prompt's `Autonomous:` words are that yes: skip step 1 (10 minutes), enable it at once, and let the batch remove it at its finish.
6. After a plugin update the plugin folder has a new path: set the precheck again with `orca automations edit <id> --precheck "<the same command with the new folder>"`.

## Run (the automation's prompt, or the user says a run stalled)

1. Run the stall view.
2. For each line under `send`, run its command. Read the receipt: it says whether the coordinator gets the message at the end of its turn or as a follow-up.
3. For each line under `check`, read the PR state and send the wake only on `MERGED`.
4. Reply in at most 10 lines: each message you sent (story, step, case), each line under `tell the person` unchanged, and each `send` that failed with the CLI's words. Reply `watchdog: nothing stalled` when the view printed that. End the turn.

## When the coordinator chat is gone

A message to `run:<run id>` reaches the chat bound to that run. When no chat is bound, nobody reads it. Tell the person these two steps; the story file holds the state, so a new chat loses nothing:

1. Open a chat in the main checkout.
2. Say: "Continue <KEY>". The chat runs `orca orchestration run-use --id <run id>` (the `run` field of `.agent-out/<KEY>/story.md`) and follows `orca-sdlc:sdlc-coordinator` from step 2.

## Limits

- The view reads the newest 100 workers of every run on this Orca. A worker outside that page counts as unknown and is never reported as gone.
- A stall that persists gets one message per tick. The coordinator's `story-next` call gives the same answer each time, so a repeated message changes nothing.
- `idle` reads the story files only. A coordinator in a long turn that appended no step line for `--idle-minutes` gets a wake it does not need.
- A story at `needs-human` or at a plan or merge gate waits for the person and is never listed.
