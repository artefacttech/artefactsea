---
name: scaffold
description: Writes the layout of the code standard into the current repository for one language profile. A new repository gets a working skeleton; an existing one gets the missing files, and every existing file stays as it is. Use before orca-sdlc:init on a new product, or to bring a repository up to the standard's layout.
argument-hint: "<typescript|python|java|go> [--single-service]"
disable-model-invocation: true
---

# scaffold

Write the layout of the code standard into the current repository. The arguments are `$ARGUMENTS`. The script is `${CLAUDE_PLUGIN_ROOT}/templates/scaffold/scaffold.mjs`. It never overwrites a file. It prints `created <path>` or `kept <path>` for each file.

## 1. Read the arguments

- The first argument is the profile: `typescript`, `python`, `java` or `go`. When it is missing or another word, ask the user for one and stop until they answer.
- `--single-service` writes the layout of a repository that holds one service (code standard section 11). Without it, the layout is a monorepo (sections 1 and 2).
- Java and Go are draft profiles. Tell the user now: their checks print warnings and never fail a gate, and no production project has proven them yet.

## 2. Find the root

- Work from the root that `git rev-parse --show-toplevel` prints. Outside a git repository, work from the current folder and tell the user to run `git init` first.
- When `services.json` exists, read `product` and the deployables from it. Propose those values in step 3.

## 3. Ask for the names

Ask the user for four values in one message. Propose a value for each, taken from the repository name, `services.json`, or the user's request.

| Value | Rule | Proposal |
|---|---|---|
| Product code | 2 to 16 lowercase letters or digits, starting with a letter | the repository name without punctuation, cut to 16 characters |
| Package | lowercase kebab-case, named by role | `backend` |
| First deployable | kebab-case, two words or more: `<prod>-<name>` for a service, `job-<name>` for a job, `<source>-stub` for a stub | `<prod>-api` |
| First feature | lowercase kebab-case, the first business area | ask; `items` when the user has none yet |

Wait for the answer. Use the user's values as they give them.

## 4. Show the dry run

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/templates/scaffold/scaffold.mjs" --root <root> --profile <profile> --product <prod> --package <package> --deployable <deployable> --feature <feature> [--single-service] --dry-run
```

- A non-zero exit means a bad value. Show the message, ask for a corrected value, and run the dry run again.
- Show the user the list. Count the `created` and `kept` lines. Point out each `kept` file: the scaffold leaves it as it is, so the user may need to merge by hand. A kept `Makefile` without the standard's task names is the common case.
- Ask the user to confirm. Stop until they do.

## 5. Write the files

Run the same command without `--dry-run`. Report the summary line.

## 6. Tell the user what comes next

Give the commands for the profile. They run in the package folder, or at the root with `--single-service`.

| Profile | Install | Lockfile to commit |
|---|---|---|
| typescript | `npm install` | `package-lock.json` |
| python | `uv sync`, or `python3 -m venv .venv` and `.venv/bin/pip install --group dev -e .` | `uv.lock` |
| java (draft) | `gradle wrapper`, then `./gradlew dependencies --write-locks` | `gradle.lockfile` |
| go (draft) | `go mod tidy` | `go.sum` |

Then tell the user:

1. Run `make gen`, then `make lint test` at the root. All three pass on the fresh skeleton. Commit the files `make gen` writes under `src/generated/`: the standard check fails the gate while generated code is not committed.
2. Install Gitleaks and OSV-Scanner. `make secrets` and `make deps-check` fail with a clear message without them.
3. With `--single-service`, set `contracts_version` in `services.json` to the version of the contracts package the service pins, and point `CONTRACTS_SPEC` in the `Makefile` at its `openapi.yaml`.
4. Replace the team names in `CODEOWNERS` and the descriptions in `services.json` and `docs/components/<deployable>.md`.
5. Commit the result on a branch.
6. Run `orca-sdlc:init` next. The scaffold wrote `.orca-sdlc/standard.json` with the standard mode `gate`. The coordinator runs the standard check for each gate round with `node "${CLAUDE_PLUGIN_ROOT}/templates/standard-check.mjs"`.

## Never

- Never edit or delete a file the scaffold kept. Tell the user about it instead.
- Never run the script without the user's confirmation of the dry run.
- Never commit or push. The user does that.
