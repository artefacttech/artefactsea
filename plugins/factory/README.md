# factory plugin

The factory turns a request into tickets and runs each ticket through a production line: feature, small task or bug fix. Every line ends at one QC gate. Reviewer, security and QA check the work in parallel, then the product owner accepts or rejects it. The agent opens a PR. A person merges it with one command, or the merge policy merges it when every rule holds. After the merge, a retro adds tests and notes to the project memory.

`FACTORY_BUILD.md` at the marketplace root is the full specification.

## Install

Run once per machine:

```
gh auth setup-git
claude plugin marketplace add artefacttech/artefactsea
claude plugin install factory@artefactsea
```

The marketplace repository is private. Claude Code clones it with your git credentials. `gh auth setup-git` makes git use your `gh` sign-in. A `GITHUB_TOKEN` variable alone does not authenticate plugin updates.

Run once per project, in the project root:

```
/factory:init
```

Open `claude` once in the project root before the first factory run, and accept the trust prompt. Headless sessions in an untrusted folder ignore the project's permission rules.

## Your day with the factory

1. **Once per project:** `/factory:init`. The doctor checks the repository and this machine, and init writes the factory files on `factory/init`. Start the watcher with `factory/run.sh watch`, or as a launchd agent (see "Unattended mode").
2. **Ask for work:** `/factory:new` with what you want. It writes the tickets, and the watcher starts them.
3. **Open the console:** `factory/run.sh console`. One tmux session holds the board, the inbox and every ticket that waits for you.
4. **Answer the inbox:** the `inbox` window runs `/factory:inbox`. It asks one question per item and carries out your answer with `run.sh`.
5. **Merge:** `factory/run.sh approve <id>` merges a PR with one command, a local one or one on the git host, after a test run on the merge result. A click on the host counts too. With the merge policy on, the watcher merges every PR that passes its rules, and leaves the rest in the inbox.
6. **Read the digest:** `factory/run.sh digest` lists what the policy merged since yesterday, each with the command that reverts it.
7. **Read the numbers:** `factory/run.sh autonomy` says how many tickets merged without a person in the last week and why the others stopped.

## Normal mode and vendor mode

- **Normal mode.** The project loads the plugin from the `artefactsea` marketplace. `/factory:init` adds `enabledPlugins` and `extraKnownMarketplaces` to the project's `.claude/settings.json`, so teammates are offered the plugin when they open the project.
- **Vendor mode.** For a client repository that blocks outside tooling, run `/factory:init --vendor`. It copies the marketplace and the plugin into `vendor/claude-plugins/`, registers that folder as a project marketplace, and installs the plugin from it. `factory/VERSION` records the version and the source commit.

## Release a version

1. Merge the change on `main` of `artefacttech/artefactsea`.
2. Run the tests: `node --test "plugins/factory/tests/*.test.mjs"`. Run them by path, because the copied Cloudflare skill has test files of its own.
3. Run `claude plugin validate plugins/factory` and `claude plugin validate .`.
4. Raise `version` in `plugins/factory/.claude-plugin/plugin.json`. Never set a version in `marketplace.json`.
5. Add a `CHANGELOG.md` entry. For a promotion PR, write its PR number, for example `(#12)`, and never the project name.
6. Tell the teams. Auto-update is off for private marketplaces, so each engineer runs `claude plugin update factory@artefactsea`, then `/factory:init --upgrade` in each project.

When prices change, update `templates/prices.json` with its source URL and date, and release a version.

## Review a promotion PR

A project retro drafts a promotion PR on branch `promote/<project>-<id>`. Before you merge:

- Check the diff for client names, product names, domain terms and project paths. Ask for a neutral rewrite when one appears.
- Check that the rule is general: it must help any project, not one codebase.
- Keep the change to the smallest rule line in the matching skill.
- After the merge, add the CHANGELOG line with the PR number and release a version. The project's next retro marks the lesson "promoted in <version>".

## How projects upgrade

`/factory:init --upgrade` compares `factory/VERSION` with the installed plugin, shows the CHANGELOG entries in between, refreshes `factory/run.sh`, the ticket template, `prices.json`, `session-settings.json` and the launchd template, and adds new permission rules, config keys and `.gitignore` lines. It leaves memory, tickets, the archive, usage and `repo-conventions` untouched, and opens a PR.

## Test a change before release

Point a project at your working copy instead of the installed plugin:

```
FACTORY_PLUGIN_DIR=/path/to/artefactsea/plugins/factory factory/run.sh sequential
```

`run.sh` passes `--plugin-dir` to each ticket session and allows reads in that folder.

## Doctor

The doctor answers one question: is this repository ready for the factory on this machine? It assumes nothing about the code host, the layout, the branch names or the toolchain. It detects them, verifies them, and asks a person only what it could not find out.

`/factory:init` runs it from the plugin before any factory file exists. After the install it is `factory/run.sh doctor`:

```
factory/run.sh doctor                 # every phase, a readable report
factory/run.sh doctor --json          # the same as one JSON object
factory/run.sh doctor --fix           # also applies the safe fixes, after printing each
factory/run.sh doctor --quick         # only the cheap checks, for a watch loop
factory/run.sh doctor --no-verify     # detect only: no install, no test run
```

Other options: `--root <repo>`, `--base <branch or commit>`, `--timeout <seconds per step>` (default 1200), `--no-ai`, `--no-save`, `--out <file>`. Exit 0 means no check failed, 1 that a check failed, 2 a usage error.

### What it does, in order

1. **Detect**, from files and git only. Package managers and workspaces (npm, pnpm, yarn, bun, pip, poetry, uv, pipenv, pdm, Go, Cargo, Maven, Gradle, make) and each workspace's scripts. The team's CI files (`.gitlab-ci.yml` and its local includes and components, `.github/workflows`, Gitea and Forgejo workflows, `Jenkinsfile`, `bitbucket-pipelines.yml`, `azure-pipelines.yml`) as the ground truth for commands, versions and services. Wanted runtime versions (`.nvmrc`, `.node-version`, `.tool-versions`, `engines`, `.python-version`, `requires-python`, `go.mod`, CI images and setup actions). `.env.example` keys. Compose services and the ports they publish. Lockfile entries this platform lacks. The integration branch: `origin/HEAD`, else the one of `main`, `master`, `develop`, `dev`, `trunk` with the latest merge, and whether factory files are on it. The code host. `.gitignore` effects on every path the factory commits. Tracked and untracked files that match secret patterns. Source files and lines, CPU cores, memory and free disk.
2. **Verify**, in a fresh git worktree of the integration branch, never in the person's checkout: install, then per workspace typecheck, lint, fast tests and full tests, each timed. It names a script that cannot fail (`|| true`, `|| :`, `exit 0`, a lint that passes while printing errors) and a red baseline with its failing tests (vitest, jest, node:test, pytest, go test, cargo test, surefire, tsc and mypy files).
3. **Diagnose** each failure from a table of known patterns. Only an unmatched failure goes to `claude -p` with Sonnet and a 0.30 USD cap, with the output tail and the unit's manifest, test config and CI files. `--no-ai` skips it.
4. **Fix** with `--fix`: only safe, local and reversible fixes, each printed with its undo. Then the failed step runs again. Repository changes go to `factory/logs/doctor-proposed.patch` and are never applied. The doctor never stashes, resets, checks out or edits a tracked file.
5. **Size** the proposals from the measurements.
6. **Decide the mode** and say why.

### The checks

| Check | Fails when |
|---|---|
| `git.base` | no integration branch is found (a guess is a warning) |
| `git.factory` | the checkout has factory files that the integration branch lacks |
| `git.dirty` | warning only: the person has uncommitted changes, which the doctor leaves alone |
| `stack.*`, `ci` | unknown when nothing is found; a CI file it cannot read is a warning |
| `versions.*` | the runtime is missing or misses a wanted version; a CI-only difference is a warning |
| `lockfile.*` | the lockfile has no package of an optional dependency for this platform |
| `docker`, `services.*` | Docker is missing or down while compose or CI services need it; a stopped service is a warning |
| `gitignore` | the team's `.gitignore` ignores a path the factory commits |
| `settings.deny.*` | a deny rule in `.claude/settings.json` hides a tracked file |
| `secrets` | warning only: tracked files match a secret pattern and stay readable as fixtures |
| `disk` | under 2 GB free (a warning under 10 GB) |
| `host`, `host.adapter`, `host.login` | the host is unknown, the adapter cannot read the remote, or the CLI or credential is not signed in |
| `tools.*` | git, node 18+, claude, a package manager or the host CLI is missing |
| `verify.*` | an install, typecheck, lint or test step fails or times out |
| `cannot-fail.*` | a lint, typecheck or test script cannot fail |

### Known failures

| Pattern | Cause | Fix |
|---|---|---|
| platform binary | an optional dependency's package for this platform is missing (`Cannot find module`, `Unable to resolve`, sharp, esbuild) | safe: `npm install --no-save <package>@<version from the lockfile>`, kept in `factory/.machine.json` |
| docker down | the Docker daemon is not running | safe on macOS: `open -a Docker` |
| refused port | the tests reach a port nobody listens on | safe when a compose file publishes it: `docker compose -f <file> up -d <service>`; otherwise start the service or give each slot its own |
| database missing | the server runs but the test database does not exist | config: `slot_setup_command` |
| port in use | `EADDRINUSE` | manual: find the process with `lsof` |
| runtime version | engines, `go.mod` or `requires-python` reject this runtime | manual: install the wanted version |
| missing env | a required variable is not set in the fresh worktree | config: a `slot_env` line |
| lockfile sync | the lockfile does not match the manifest | repository: update the lockfile on a fix branch |
| playwright browsers | the browsers are not installed | safe: `npx playwright install chromium` |
| sandbox block | `Operation not permitted` | manual: `allowWrite` or `sandbox_env` |
| disk full | `ENOSPC` | manual |
| host login | the host CLI or credential is not signed in | manual: sign in, or local mode |
| missing tool | `command not found` | manual: install the tool |
| network | the registry or a host is unreachable | manual |
| python module, module missing | a dependency is not installed or not declared | manual, or repository |

### Proposals

- `commands.test_fast` joins each workspace's fast suite: a script named `test:pure`, `test:unit`, `test:fast`, `test:quick` or `unit`, or a full suite that passed in under 60 seconds. Coding and commits use it.
- `commands.test` joins the full suites that passed: the root test script first, then each workspace suite the root script does not already run. The gate uses it. A red suite is quarantined: it stays out, and the confirmation screen asks whether to install with it quarantined or to fix it first.
- `commands.lint` and `commands.build` (the root build script, or every typecheck) keep only steps that passed and can fail.
- Targeted test commands: each workspace's test and typecheck commands. Init allows each alone and with arguments, so agents run one file instead of the whole suite.
- `slots.count`: a third of the CPU cores and a quarter of the memory in GB, at most 4, and at most 2 when any suite takes over 30 seconds. On the first real monorepo two 45-second frontend suites in parallel slots made timing-sensitive tests flake.
- `test_timeout_seconds`: three times the measured `commands.test`, rounded up to a minute, from 300 to 3600.
- `budgets_usd`: the template budgets times 1 up to 20 000 source lines, 1.3 up to 100 000, 1.6 up to 300 000, and 2 above.
- A service the tests need on a port gets a per-slot proposal: its own container on port `1<app port>` (3101 becomes 13101), the CI setup steps (migrations) after it, and a `slot_env` line with the URL.
- Secrets: a deny rule covers only untracked secret files and secret folders. A tracked file that matches a secret pattern is a fixture. Init drops every template deny rule that would hide a tracked file, and `--upgrade` never adds it back.
- `.gitignore`: for each factory path the team's rules ignore, negation lines that re-include each ignored parent folder, ignore its other content again, and re-include the file. Git cannot re-include a file inside an ignored folder, so the order matters. The doctor checks the result with `git check-ignore` before it proposes it.

### This machine only

A fix that holds only for this machine, such as a platform package the lockfile lacks, goes to `factory/.machine.json`:

```json
{ "platform": "darwin-arm64", "after_install": ["npm install --no-save @typescript/typescript-darwin-arm64@7.0.2"] }
```

Git ignores the file. Shared config never holds a platform fix. `run.sh` runs each `after_install` command in every fresh worktree after the install command and before the baseline test: ticket worktrees, retro worktrees and the merge worktree of `approve`. A failing fix stops the ticket with a needs-human reason that names it.

### Mode

Host mode needs two things: the git host adapter reads the origin remote (`factory/run.sh pr repo`, or the same rules before init), and the host CLI or the git credential is signed in. Anything else is local mode, with the reason in the report and in `factory/README.md`. A host name it does not know is probed at the unauthenticated version endpoints of GitLab, Gitea and Forgejo, Bitbucket Data Center, GitHub Enterprise and Azure DevOps Server.

### Output

The report has one line per check with its fix, then the proposals, the proposed repository changes, the mode and the questions. `--json` prints one object with every fact, check, step (time, exit, output tail, diagnosis, failing tests), fix, proposal and question. It is saved to `factory/logs/doctor.json` when `factory/` exists, with the step logs next to it. `proposals.facts` is the input of `render.mjs --doctor`.

### Context7

`/factory:init` can turn on the Context7 MCP server for library docs. It is off by default: `"context7": {"enabled": false, "api_key_env": ""}` in `factory/config.json`. When it is on, `.mcp.json` gets the server pinned to one version, and its key comes only from the environment variable that `api_key_env` names. The text of each docs query leaves the machine for context7.com. Never put code, client names or secrets in a query.

### Limits

- The AI fallback, the host probes against real servers, `--fix` on a real Docker and the Playwright install were tested with fakes and a local HTTP server only.
- The YAML reader covers what CI and compose files use. It does not resolve GitLab `!reference` tags or remote includes. The report lists remote includes as not readable.
- Windows is not tested.

## Code standard (1.1.0)

The plugin enforces a code standard: monorepo by default, a single-service variant, language profiles, and pass/fail checks.

| Part | Where |
|---|---|
| The factory edition of the standard, with its changes from the source and their reasons (section 12) | `standards/code-standard.md` |
| Short index the architect, planner, coder and reviewer preload | `skills/code-standard/` |
| Judgement checks for the reviewer | `skills/standard-review/` |
| Mechanical checks, one pass or fail per check | `templates/standard-check.mjs`, copied to `factory/standard-check.mjs` |
| New repository or missing layout pieces | `/factory:scaffold <typescript|python|java|go> [--single-service]` |
| Rules file for people's own sessions | `templates/rules/code-standard.md`, copied to `.claude/rules/` |

Modes, set per project in `factory/config.json`:

- `report` is the default for an existing repository. Failures are listed and never block.
- `gate` is the default for a repository made by `/factory:scaffold`. A new failure fails the QC gate, and the commit guard checks commit titles.
- `off` runs nothing.

TypeScript and Python are full profiles. Java and Go are drafts: they get rules and a scaffold, but their failures never block a gate.

Agents get the standard through skills, because skills load in every session. `.claude/rules/` loads in a headless session only after someone accepts the folder's trust prompt.

## Git hosts (1.2.0)

The factory works with five git hosts. `git_host` in `factory/config.json` names the host. `git_host_url` holds the base URL of a self-hosted or enterprise host and stays `""` for the public ones. `/factory:init` reads both from `git remote get-url origin` and asks when the host is not a public one.

| `git_host` | Hosts | Needs installed | Credential |
|---|---|---|---|
| `github` | github.com, GitHub Enterprise | `gh` | `gh auth login` (`--hostname` for Enterprise) |
| `gitlab` | gitlab.com, self-hosted GitLab | `glab` | `glab auth login` (`--hostname` for self-hosted) |
| `bitbucket` | Bitbucket Cloud, Bitbucket Data Center | git and Node only | the HTTPS credential git push uses, from git's credential helper |
| `azure` | Azure Repos (dev.azure.com, visualstudio.com), Azure DevOps Server | `az` with the `azure-devops` extension | `az login`, or `az devops login` with a PAT |
| `gitea` | Gitea, Forgejo | git and Node only | the HTTPS credential git push uses, from git's credential helper |

Agents and skills never call `gh`, `glab`, `az` or a host API. They call the adapter in `factory/run.sh`:

| Command | Output |
|---|---|
| `run.sh pr create --base B --head H --title T --body-file F` | The PR URL. An open PR for H answers with its URL instead of a second PR |
| `run.sh pr view <branch or PR URL>` | `{"url","state","number","mergeable"}`, state `OPEN`, `MERGED` or `CLOSED`, mergeable `true`, `false` (a conflict) or `null` (unknown, or not open). Exit 1 and no output when there is no PR |
| `run.sh pr checks <branch or PR URL>` | `{"state","failed":[{"name","url"}]}` for the PR head: state `PENDING`, `SUCCESS`, `FAILURE` or `NONE` (no checks). Exit 1 when there is no PR |
| `run.sh pr comments <branch or PR URL>` | One block per review comment: `[author] file:line` or `[author]`, then the text |
| `run.sh pr repo` | What the adapter read from the config and the origin URL, for checks |

Exit 1 means no PR. Exit 2 means a usage, configuration or host error, network errors included, with the reason on stderr. The merge check in `run.sh sequential`, `parallel`, `status` and `watch` and the PR feedback check of `watch` use the same adapter.

`pr checks` reads the checks of the PR head. One failed check gives `FAILURE`, otherwise one running check gives `PENDING`, otherwise any check gives `SUCCESS` (skipped ones included), and no check gives `NONE`. A cancelled or stopped check counts as failed: it never turns green on its own.

Safety:

- No verb merges, closes, approves or deletes. A person merges every PR.
- In a ticket session (`FACTORY_TICKET` set), `pr create` refuses any head other than `factory/<ticket>`. In local mode it refuses every PR.
- A PR URL must sit on the configured host and name the configured repository, so a ticket file cannot send the credential elsewhere. The REST adapters refuse redirects and next pages on another origin.
- The REST adapters take the credential from `git credential fill`, never from an environment variable. Ticket sessions cannot read it: the session rules deny `Bash(git credential *)`, and the guard denies `git credential`.
- In ticket sessions the guard denies `gh`, `glab`, `tea`, `gt`, `az repos`, `az devops`, and `curl` or `wget` to a git host, and names `run.sh pr` instead. The project rules deny the merge commands of every host CLI.
- Pushes and `run.sh pr` run outside the Bash sandbox through `excludedCommands`, so the sandbox allows no git host. It allows the package registries only.

What each adapter calls, checked against the documentation on 2026-12-09:

- **github**: `gh pr create`, `gh pr view --json url,state,number`, `gh pr list --head --state all`, and `gh api repos/{owner}/{repo}/pulls/{n}/comments` for inline comments. `--repo HOST/OWNER/REPO` and `GH_HOST` select the host. Sources: https://cli.github.com/manual/gh_pr_create, https://cli.github.com/manual/gh_pr_view, https://cli.github.com/manual/gh_pr_list, https://cli.github.com/manual/gh_api, https://cli.github.com/manual/gh_help_environment, https://docs.github.com/en/rest/pulls/comments, https://docs.github.com/en/graphql/reference/pulls (`PullRequestState`).
- **gitlab**: `glab mr create --source-branch --target-branch --title --description --yes --no-editor`, then `glab api` on `projects/:id/merge_requests` and `.../discussions`. `glab mr view` takes an ID or a branch and no URL, so the adapter reads the state through the API. `GITLAB_HOST` and `--hostname` select the host. Sources: https://docs.gitlab.com/cli/mr/create/, https://docs.gitlab.com/cli/mr/view/, https://docs.gitlab.com/cli/api/, https://docs.gitlab.com/cli/connection/, https://docs.gitlab.com/api/merge_requests/, https://docs.gitlab.com/api/discussions/.
- **azure**: `az repos pr create`, `az repos pr show`, `az repos pr list --status all`, and `az devops invoke --area git --resource pullRequestThreads` for comments. `--org`, `--project` and `--repository` come from the remote. Status `active`, `completed` and `abandoned` map to `OPEN`, `MERGED` and `CLOSED`. Sources: https://learn.microsoft.com/en-us/cli/azure/repos/pr, https://learn.microsoft.com/en-us/cli/azure/devops, https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-request?view=azure-devops-rest-7.1, https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-request-threads/list?view=azure-devops-rest-7.1.
- **bitbucket, Cloud**: `https://api.bitbucket.org/2.0/repositories/{workspace}/{repo}/pullrequests` (create, list with a repeated `state`, get) and `.../pullrequests/{id}/comments`. `DECLINED` and `SUPERSEDED` map to `CLOSED`. Sources: https://dac-static.atlassian.com/cloud/bitbucket/swagger.v3.json (the developer.atlassian.com pages render only with JavaScript), https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/.
- **bitbucket, Data Center**: `{base}/rest/api/1.0/projects/{key}/repos/{slug}/pull-requests` (create with `fromRef` and `toRef`, list with `at`, `direction=OUTGOING` and `state=ALL`, get) and `.../pull-requests/{id}/activities` for comments. The base is `git_host_url`, or the https remote before `/scm/`. Sources: https://docs.atlassian.com/bitbucket-server/rest/7.21.0/bitbucket-rest.html, https://dac-static.atlassian.com/server/bitbucket/9.6.swagger.v3.json, https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html.
- **gitea**: `{base}/api/v1/repos/{owner}/{repo}/pulls` (create, list with `state=all`, get), `.../pulls/{n}/reviews`, `.../reviews/{id}/comments` and `.../issues/{n}/comments`. `merged: true` means `MERGED`. Sources: https://gitea.com/swagger.v1.json, https://docs.gitea.com/development/api-usage.
- **Credentials**: https://git-scm.com/docs/git-credential.

What `pr checks` and `mergeable` read on each host, checked against the documentation on 2026-12-09:

- **github**: `gh pr checks <n> --json name,bucket,link`. `bucket` is `pass`, `fail`, `pending`, `skipping` or `cancel`; `cancel` counts as failed. `gh pr checks` exits 8 while checks are pending, and the adapter reads the JSON whatever the exit code; "no checks reported" means `NONE`. `mergeable` is the GraphQL `MergeableState` from `gh pr view --json mergeable`: `MERGEABLE` is true, `CONFLICTING` false, `UNKNOWN` null. Resolved review threads come from `gh api graphql`, `reviewThreads { isResolved comments { fullDatabaseId } }`, matched with the REST inline comment ids. Sources: https://cli.github.com/manual/gh_pr_checks, https://cli.github.com/manual/gh_pr_view, https://cli.github.com/manual/gh_pr_list, https://docs.github.com/en/graphql/reference/pulls (`MergeableState`, `PullRequestReviewThread.isResolved`, `PullRequestReviewComment.fullDatabaseId`).
- **gitlab**: the `head_pipeline` of `GET projects/:id/merge_requests/:iid` through `glab api`. `success` passes, `failed`, `canceling` and `canceled` fail, `skipped` is skipped, every other status is pending, and no pipeline is `NONE`. A failed pipeline names its jobs from `GET projects/:id/pipelines/:id/jobs?scope[]=failed&scope[]=canceled`, without jobs that may fail (`allow_failure`). `mergeable` is false for `has_conflicts: true` or `detailed_merge_status: conflict`, null while `detailed_merge_status` is `unchecked`, `checking`, `preparing` or `approvals_syncing`, and true otherwise. Comments are resolved when a note is `resolvable` and `resolved`. Sources: https://docs.gitlab.com/api/merge_requests/, https://docs.gitlab.com/api/pipelines/, https://docs.gitlab.com/api/jobs/, https://docs.gitlab.com/api/discussions/.
- **azure**: `az repos pr policy list --id <n>`, the policy evaluations of the PR, filtered to the Build policy (`0609b952-1397-4640-95ec-e00a01b2c241`) and the Status policy (`cbdc66da-9728-4af8-aada-9a5a32e4a226`, or display name `Status`). `approved` passes, `rejected` and `broken` fail, `queued` and `running` are pending, `notApplicable` is skipped. Reviewer, comment and work item policies are left out. A failed build links `<org>/<project>/_build/results?buildId=<id>` from the evaluation context. `mergeable` is the PR's `mergeStatus`: `succeeded` true, `conflicts` false, anything else null. A thread with status `fixed`, `wontFix`, `closed` or `byDesign` is resolved. Sources: https://learn.microsoft.com/en-us/cli/azure/repos/pr/policy, https://learn.microsoft.com/en-us/rest/api/azure/devops/policy/evaluations/list?view=azure-devops-rest-7.1, https://learn.microsoft.com/en-us/rest/api/azure/devops/policy/configurations/create?view=azure-devops-rest-7.1 (the Build policy id), https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-request?view=azure-devops-rest-7.1 (`mergeStatus`), https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-request-threads/list?view=azure-devops-rest-7.1 (`CommentThreadStatus`).
- **bitbucket, Cloud**: the commit statuses of the PR head, `GET /repositories/{workspace}/{repo}/commit/{source.commit.hash}/statuses`. `SUCCESSFUL` passes, `FAILED` and `STOPPED` fail, `INPROGRESS` is pending. The pull request resource has no mergeability field, so `mergeable` comes from `GET .../pullrequests/{id}/mergeability/checks`: the check with `type: git_mergeability_check` gives `reason: clean` true and `reason: conflicts` false; no reason gives null. A comment with a `resolution` is resolved. Source: https://dac-static.atlassian.com/cloud/bitbucket/swagger.v3.json (`commitstatus`, `pullrequest_mergeability_checks`, `git_mergeability_check`, `pullrequest_comment.resolution`).
- **bitbucket, Data Center**: the build statuses of `fromRef.latestCommit` from `GET {base}/rest/build-status/latest/commits/{commit}`, the endpoint that lists every status of a commit. `SUCCESSFUL` passes, `FAILED` and `CANCELLED` fail, `INPROGRESS` and `UNKNOWN` are pending. `mergeable` comes from `GET .../pull-requests/{id}/merge`: `conflicted: true` or `outcome: CONFLICTED` false, `outcome: CLEAN` true, `UNKNOWN` null. A comment with `state: RESOLVED` or `threadResolved: true` is resolved. Sources: https://dac-static.atlassian.com/server/bitbucket/9.6.swagger.v3.json (`RestPullRequestMergeability`, `RestBuildStatus`, `RestComment`), https://docs.atlassian.com/bitbucket-server/rest/7.21.0/bitbucket-build-rest.html.
- **gitea**: the combined status of `head.sha`, `GET /repos/{owner}/{repo}/commits/{sha}/status`, read per entry of `statuses` by its `status` field. `success` and `warning` pass, `skipped` is skipped, `pending` is pending, `error` and `failure` fail. `mergeable` is the pull request's `mergeable` boolean. A review comment with a `resolver` is resolved. Source: https://gitea.com/swagger.v1.json (`PullRequest.mergeable`, `CombinedStatus`, `CommitStatus`, `PullReviewComment.resolver`). The adapter sets `GIT_TERMINAL_PROMPT=0` and an empty `GIT_ASKPASS`, so a missing credential fails at once instead of waiting for input.

Known limits of the adapter:

- No adapter ran against a real account. The tests use fake `gh`, `glab` and `az` programs and a local server that fakes the Bitbucket and Gitea APIs.
- The Azure Status policy id is not in the Microsoft Learn pages. It comes from Microsoft's `terraform-provider-azuredevops` source, and the adapter matches the display name `Status` too.
- Gitea's `mergeable` is a plain boolean: it reads `false` while the server still computes it. The watcher marks a conflict only when the ticket branch lacks commits of the base, so a wrong `false` does no harm there. `pr view` prints what the host says.
- The Bitbucket Data Center build-status endpoint is marked deprecated since 7.14 and is still in 9.6. The newer `.../commits/{id}/builds` endpoint returns one status for a given key, so it cannot list a commit's checks.
- The output of `gh pr checks` for a PR without checks is not documented. The adapter treats the message "no checks reported" as `NONE`.
- The `az devops invoke` area `git` and resource `pullRequestThreads` are not in the documentation. `pr comments` on Azure stays unproven until it runs against a real organization.
- `az repos pr create` takes the description one line per argument. The adapter escapes a line that starts with `-` and has no space, and shortens a description over 4000 characters. That limit comes from the Azure DevOps web form, not from the REST documentation.
- Bitbucket Cloud API tokens: git takes the Bitbucket username with the token, and the REST API takes the Atlassian account email or a Bearer token. The adapter sends Basic auth first and retries with Bearer on HTTP 401. A credential with the user `x-token-auth` or `x-bitbucket-api-token-auth` goes as Bearer at once.
- The Bitbucket Cloud spec does not list the `q` filter for the pull request list. The adapter sends it, falls back to the full list on HTTP 400, and always checks the branch itself.
- Bitbucket Data Center project and repository tokens work with Bearer. Its documentation contradicts itself on Basic auth with `x-token-auth`. Project keys go out in upper case.
- Forgejo is treated as Gitea. No Forgejo server was tested. A Gitea review comment's `position` is printed as its line number.
- `gh` and `glab` lists stop at 100 PRs per branch and 100 comments. The REST adapters read at most 50 pages.
- An ssh remote on a self-hosted host needs `git_host_url`. The REST adapters need an HTTPS credential in git's helper even when git pushes over ssh. A helper that stores credentials per path (`credential.useHttpPath`) is asked without a path.
- `tea` is archived, and its pull request aliases were not checked. The project rules deny every `tea pr`, `tea pull` and `tea pulls` command, and `gt pr merge` for its successor (https://about.gitea.com/products/tea/).

## Unattended mode (1.3.0)

`factory/run.sh watch` runs the factory on its own. It is a fixed loop in `run.sh`. No model decides what runs next, and no outside tool is needed. A person still merges every PR.

### What a tick does

A tick runs at start, then every `watch_interval_seconds` from `factory/config.json` (default 300) or `--interval <seconds>`.

1. **Config.** It reads `factory/config.json` again, so a change takes effect on the next tick without a restart. A file that does not parse keeps the last good copy, and the log says why.
2. **Reconcile.** It compares the tickets in `running` or `qc-gate` and the session records in `factory/.sessions/` with the processes that run. See "Crash recovery" below.
3. **Host work**, skipped while the host backs off:
   1. **Merge check.** It reads every open ticket PR through the host adapter. A merged PR sets its ticket `merged` and marks every other open ticket PR `stale`. In merge mode `auto` only the open PRs the merge touches go stale: see "Which PRs a merge makes stale".
   2. **Checkout sync.** It fast-forwards the main checkout to `origin/<default branch>`. See below.
   3. **PR feedback.** It reads the checks, the unresolved review comments and the mergeability of every `pr-open` ticket. See below.
   4. **Retro.** It starts one retro for a merged ticket when `auto_retro` allows it. See below.
4. **Free slots.** It starts every startable ticket that fits a free slot, with the rules of `parallel`: dependencies merged, no shared expected file, one `exclusive` ticket at a time, `slots.count`, the budgets, the 3-round limit and the daily cap. It never waits for a running session.
5. **Board.** It rewrites `factory/BOARD.md` and records the tick time for `run.sh status`.
6. **Sleep.** A session that ends wakes the loop early, so a free slot fills at once.

Each event is one line on stdout and in `factory/logs/watch.log`, and one JSON object in `factory/logs/events.jsonl`. A repeated wait, such as a skipped sync, is logged once until its reason changes.

Options:

- `--once` runs one tick, then waits for the sessions it started or adopted. Use it from cron and in tests.
- `--local` runs tickets in local mode and starts no retro.
- `--print-launchd` prints the launchd agent. See below.

### Crash recovery

`run.sh` writes `factory/.sessions/<id>.json` when it starts a session, for tickets and retros, and removes it once it has handled the session's end. The record holds the session id, the log path and offset, the status the ticket had, the session's pid and process start time, and the pid and start time of the `run.sh` that follows it. Sessions cannot write that folder.

On watcher start and every tick:

- A record whose `run.sh` still runs is left to that `run.sh`, for example a `parallel` run or a person's `run.sh retro`.
- A session whose `run.sh` stopped but whose process still runs is adopted. The watcher keeps its slot, waits for its process to end, and then handles its end as its own: notifications, the gate limit and a ticket left mid-line. So a watcher killed with SIGKILL, or stopped by launchd after `ExitTimeOut`, loses no session and starts no second one.
- A session that ended while no `run.sh` watched gets the normal end-of-session handling when its log ends with the result line `claude -p` writes last.
- A lost session, with no process and no result line, gets one automatic restart: status back to `ready` (or `stale` when it started stale), `lost_sessions: 1`, and the Work log line `session lost at <time>, restarted`. The second loss sets `needs-human` with the reason and a recommended action. Set `lost_sessions` to 0 to allow another restart.
- A ticket in `running` or `qc-gate` without any record is judged by the end of `factory/logs/<id>.log` in the same way.
- Retros: an adopted retro gets the retro lock. A retro whose session ended gets its PR check, then its worktree, slot and record are removed and the lock released. A lost retro is tried once more on a later tick (`retro_lost: 1`); the second loss notifies `retro-failed`. A retro lock whose owner no longer runs is released and its worktree removed.

### Locks

`factory/.watch.lock` and `factory/.retro.lock` hold JSON: `{"owner", "pid", "start"}`, where `start` is the process start time from `ps -o lstart=`. A lock counts as held only while a process with that pid and that start time runs. A pid that the system gave to another process therefore does not keep a dead lock alive, and the next watcher or retro takes it over with a `lock-takeover` event. A lock without a pid, such as the one an interactive `/factory:retro` writes, is never taken over.

### Host outages

The adapter tells a host failure from "no PR": `run.sh pr view` and `pr checks` exit 1 when there is no PR, and 2 on a usage, configuration or host error, network errors included. Inside the watcher, a host failure in the merge check, the PR feedback check or the retro check:

- skips the rest of the host work for that tick;
- backs off: the next host check waits the tick interval times 2 per failure in a row (2, 4, 8 times), at most 30 minutes;
- leaves local work running: reconcile, free slots and the board go on every tick;
- notifies `host-down` once, after 3 failures in a row, and `host-up` once, at the first success after that.

`run.sh status` shows the failures in a row and the time of the next try.

### PR feedback

Each tick, the watcher reads every `pr-open` ticket's PR with `pr view`, `pr checks` and the review comments:

- a failed check sends the check name and its log link;
- a new unresolved review comment sends the author, the file and line, and the text. Resolved comments and empty reviews stay out;
- `mergeable: false` sends a conflict and sets `stale`, so `run.sh` rebases the branch before the session. That works when the base moved outside the factory too. A branch that already contains the base is not marked: hosts report `false` for a while when they recompute mergeability.

New items go into the ticket under "PR feedback" as `### Feedback round N, <time>`, and the ticket goes back to `ready` (or `stale`) for the ticket session. Section 9 of the `ticket` skill answers it: CI failures go to the coder with the check names and links, comments go through `receiving-code-review`, and the full gate runs again.

- `feedback_fp` in the ticket holds a fingerprint per delivered item: a check by name and log link, a comment by id and text, a conflict by base commit. The same item is never sent twice. A rerun of a check has a new link, so a new failure counts.
- Each round raises `loop_count`. A round that reaches 3 sets `needs-human` instead of starting a session, and the round stays in the ticket for the person.
- The rounds run inside the ticket's budget, and a round does not start while the daily cap is reached.

### Ready means green

The ticket field `ci` holds the state of the PR's checks: `pending`, `green`, `red` or `none`. The board shows a `pr-open` ticket with pending checks in "Awaiting CI", and "Awaiting Merge" holds only the rest. `pr-ready` is notified once when the checks turn green, or when the PR has no checks on two ticks in a row, and only while the host reports no conflict. A host can take a moment to register the checks of a new push, so one tick without checks counts as pending.

### Daily spending cap

`daily_budget_usd` in `factory/config.json` (default 25; 0 turns it off) caps the spend per UTC day. Today's spend is the `cost_usd` sum of the rows in `factory/usage.csv` whose last activity is today.

- Before it starts a ticket, a retro or a feedback round, `run.sh` sums today's spend. At or over the cap it starts nothing, logs it, and notifies `budget-cap` once per day.
- A session gets `--max-budget-usd` = the smaller of what the ticket has left and what the day has left. A retro gets the smaller of `retro_budget_usd` and the day.
- A session that stops at the day's limit is no budget problem of its ticket: the ticket goes back to `ready` (or `stale`) with a Work log line, and nothing else starts that day.

### Attention items

Every needs-human reason has one line: `Question: ... Recommended: ... Other options: ...`. `run.sh` writes its reasons in that form in code, the usage hook writes the budget reason that way, and the `ticket` skill tells the main session to. Command output, such as a failing test, follows the line in the ticket. `notify_command` gets the line in `FACTORY_REASON`.

### Observability

`factory/logs/events.jsonl` has one JSON object per event: `time`, `event`, `ticket`, `status`, `cost_usd` and `detail`. Events include `watch-start`, `watch-stop`, `session-start`, `session-end`, `session-adopted`, `session-lost`, `session-restarted`, `needs-human`, `pr-opened`, `pr-feedback`, `pr-ready`, `merged`, `stale`, `paused`, `retro-start`, `retro-end`, `retro-pr-opened`, `retro-lost`, `retro-failed`, `retro-lock-released`, `host-failure`, `host-down`, `host-up`, `budget-cap`, `lock-takeover`, `notify-failed` and `tick-failed`.

```
factory/run.sh events [--ticket <id>] [--since <ISO time>] [--json]
```

prints one line per event, or the JSON lines with `--json`. `factory/run.sh status` starts with a health block:

```
Health
  watcher:        running, pid 4242
  last tick:      2026-12-09T10:00:00Z (40 s ago)
  host failures:  0 in a row
  spend today:    3.20 of 25.00 USD (UTC 2026-12-09)
  slots in use:   2 of 3
  sessions:       2 tracked: T-004 pid 5101 running, retro-T-002 pid 5120 running
```

### Telemetry

The `telemetry` block of `factory/config.json` is off by default:

```json
"telemetry": {
  "enabled": false,
  "otlp_endpoint": "http://localhost:4317",
  "protocol": "grpc",
  "metrics": true,
  "logs": true,
  "traces": false,
  "metrics_temporality": "cumulative",
  "headers_env": "",
  "log_tool_details": false
}
```

When `enabled` is `true`, `run.sh` sets these variables, all from the Claude Code monitoring documentation (https://code.claude.com/docs/en/monitoring-usage), for every ticket and retro session, and for no other process:

| Variable | Value |
|---|---|
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` |
| `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER` | `otlp`, or `none` when `metrics` or `logs` is `false` |
| `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_ENDPOINT` | `protocol` and `otlp_endpoint` |
| `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE` | `metrics_temporality`. Prometheus needs `cumulative` |
| `OTEL_RESOURCE_ATTRIBUTES` | `factory.project=<folder>,factory.ticket=<id>,factory.line=<line>,factory.kind=<ticket or retro>`, after any value the environment has. A retro carries the merged ticket's id |
| `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA`, `OTEL_TRACES_EXPORTER` | `1` and `otlp`, only when `traces` is `true` |
| `OTEL_LOG_TOOL_DETAILS` | `1`, only when `log_tool_details` is `true`. It logs Bash commands and tool input, and it makes the factory agents' names appear in the cost metrics instead of `custom` |
| `OTEL_EXPORTER_OTLP_HEADERS` | The value of the environment variable that `headers_env` names, for example `FACTORY_OTEL_HEADERS` |

Auth headers never live in `factory/config.json`, which is committed. A `headers` key there is ignored, and the log says so. Set the variable in the watcher's environment, for example in the `EnvironmentVariables` of the launchd plist. Claude Code does not pass `OTEL_*` variables to the commands it runs.

When `enabled` is `false`, `run.sh` adds none of them. Variables already in the environment `run.sh` was started from pass through unchanged, and managed settings still apply.

The plugin has a local stack in `templates/monitoring/`: an OpenTelemetry collector, Prometheus and Grafana, with the dashboard "Factory sessions" (sessions, commits, pull requests, tokens, cost per ticket, per agent and per day, and tool permission decisions). It runs once per machine:

1. Copy the folder from a clone of `artefacttech/artefactsea`: `cp -R plugins/factory/templates/monitoring ~/factory-monitoring`.
2. `cd ~/factory-monitoring && docker compose up -d`. The collector takes OTLP on `localhost:4317` (gRPC) and `localhost:4318` (HTTP). Prometheus listens on `localhost:9090`, Grafana on `localhost:3000` (first login `admin` / `admin`). Every port binds to `127.0.0.1` only.
3. Set `"enabled": true` in the `telemetry` block of each project's `factory/config.json`. The next tick uses it.
4. Open Grafana, folder Factory, dashboard "Factory sessions".

The dashboard reads short-lived counters: each session is its own series, so it sums the largest value of each series in the range. `factory/run.sh report`, from `usage.csv`, stays the cost of record.

### Checkout sync

The sync replaces the manual pull after a merge. It runs only when the main checkout is on the default branch and `origin/<default branch>` is a fast-forward of it.

1. It saves the rows of the local `factory/usage.csv`.
2. It restores `factory/BOARD.md` and `factory/usage.csv` to HEAD.
3. It fast-forwards.
4. It adds back every saved row the new `usage.csv` lacks, under the same header, with no duplicates. A row's identity is ticket, session, agent id and model. The local copy of a row wins, because the usage hook rewrites a run's rows in place.
5. It rebuilds the board.

A change to any other tracked file skips the sync, and the log names the files. The sync never stashes, resets or forces. It holds the usage hook's lock while it replaces `usage.csv`. When the fast-forward fails, it writes the saved `usage.csv` back.

### Automatic retro

`auto_retro` in `factory/config.json` is `true` by default. A tick starts a retro for the first ticket with status `merged` and no archive copy, when both hold:

- no retro runs, and `factory/.retro.lock` is free;
- no `factory/retro-*` or `factory/seed-*` branch on the remote has an open PR. The tick lists the branches with `git ls-remote` and asks the adapter for each PR. An open retro or seed PR changes `factory/memory/`, so the next retro waits for its merge.

The retro runs as `factory/run.sh retro <id>`. A person can run that command too. `run.sh` does the mechanical parts in code:

- It takes `factory/.retro.lock`, with its pid and start time, so a dead owner's lock is taken over.
- It creates `factory/retro-<id>` from `origin/<default branch>` in `../factory-worktrees/<repository>/retro-<id>`, writes the slot env file for slot `slots.count + 1`, and runs the install command.
- It copies `factory/usage.csv` into the worktree, and writes a board there that shows the ticket done.
- It starts `claude -p "/factory:retro <id>"` in the worktree. The settings come from `session-settings.json` like a ticket session's: the same sandbox, the retro worktree as the write area, and the `retro` block, which allows `factory/memory/` and `factory/archive/` in the worktree only. The session gets `FACTORY_TICKET=retro-<id>`, so `run.sh pr create` accepts only the head `factory/retro-<id>`, and `FACTORY_RETRO=1`. Its budget is `retro_budget_usd` (default 1.00 USD), capped by what the day has left.
- After the session it sets the ticket `done` in the main checkout when the retro PR exists, removes the worktree and releases the lock. The branch stays for the PR.

The session does the learning: the merge check, regression tests, memory lines, promotion drafts, the archive copy, `memcheck`, the commit, the push and `run.sh pr create`. The guard lets it write its worktree, `factory/memory/` and `factory/archive/<id>.md` there, and its own logs `retro-<id>*` and `promotion-<id>*`. Nothing else.

A retro that ends without a PR leaves the ticket `merged`. The watcher does not repeat it. A closed retro PR also stops the next try. Both need a person.

### Start it in a terminal

```
factory/run.sh watch
```

- One watcher runs per checkout. `factory/.watch.lock` holds its pid and start time. A second watcher exits with code 1. A lock whose process no longer runs is taken over.
- `sequential` and `parallel` refuse to start next to a live watcher, because both would start the same ready ticket.
- The first Ctrl-C or SIGTERM stops new work and waits for the running sessions. The sessions run in their own process group, so the Ctrl-C reaches only `run.sh`. A second signal ends the sessions, sets their tickets `needs-human`, releases the locks and exits.

The project rules allow `Bash(factory/run.sh watch *)` for the person. Sessions never get it: `run.sh` drops that rule from the project rules it copies into a session, `session-settings.json` denies `run.sh watch` and `run.sh retro`, and the guard denies both. `run.sh watch` and `run.sh retro` also refuse to run when `FACTORY_TICKET` is set.

### Start it with launchd (macOS)

```
factory/run.sh watch --print-launchd
```

It prints a filled copy of `templates/launchd/factory-watch.plist` on stdout and the `launchctl` commands on stderr. It writes nothing into `~/Library` and loads nothing.

- `WorkingDirectory` is the main checkout. `ProgramArguments` is `<checkout>/factory/run.sh watch`, plus `--interval` and `--local` when you print with them.
- `PATH` holds the folders of `claude`, `git`, `node` and the host CLI (`gh`, `glab` or `az`) found at print time, then the system folders. launchd does not read your shell profile.
- `RunAtLoad` and `KeepAlive` are on, with a 60-second `ThrottleInterval`. Output goes to `factory/logs/watch.stdout.log` and `factory/logs/watch.stderr.log`.
- `ExitTimeOut` is 900 seconds. On `launchctl bootout` or a stop, launchd sends SIGTERM: the watcher starts no new work and waits for its sessions. After 900 seconds launchd sends SIGKILL. Sessions run in their own process group, so they keep running, and the next watcher adopts them.

Save it and load it yourself:

```
factory/run.sh watch --print-launchd > ~/Library/LaunchAgents/com.factory.watch.<folder>.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.factory.watch.<folder>.plist
```

Stop it with `launchctl bootout gui/$(id -u)/com.factory.watch.<folder>`. Print the plist again after you move the checkout or install a tool elsewhere.

### Notifications

`run.sh` shows a notification on the machine it runs on when the factory waits for a person. Nothing needs setup.

| Machine | Shown with |
|---|---|
| macOS | `terminal-notifier` when it is installed: a click opens a terminal with `factory/run.sh inbox`. Otherwise Notification Center through `osascript`, without a click action |
| Windows, also from WSL or Git Bash | A toast through `powershell.exe` |
| Linux | `notify-send` |

The notification names the repository and the ticket, holds the reason, and ends with `Answer with: factory/run.sh inbox`. The title and the reason reach the notifier as arguments, never as script text.

`desktop_notify` in `factory/config.json` chooses the events:

| Value | Events |
|---|---|
| `"attention"`, the default | `needs-human`, `merge-held`, `budget-cap`, `host-down`, `retro-failed` |
| `"all"` | Every event in the table below |
| `"off"` | None |

`FACTORY_DESKTOP_NOTIFY` in the environment overrides the config for one run. A notifier that is missing or fails writes one line to the log and stops nothing. The Windows toast is not yet proven on a real Windows machine.

`notify_command` is for a team channel, next to the desktop notification. `notify_command` in `factory/config.json` is `""` by default. When it is set, `run.sh` runs it through `/bin/sh` in the main checkout on these events:

| `FACTORY_EVENT` | When |
|---|---|
| `needs-human` | A ticket enters `needs-human`, set by `run.sh`, the session or the usage hook |
| `pr-opened` | A ticket session opened a new PR |
| `pr-ready` | The PR's checks turned green, or it has none, and the host reports no conflict |
| `retro-pr-opened` | A retro session opened its PR and the ticket is `done` |
| `retro-failed` | A retro stopped without a PR, or was lost twice |
| `host-down` | The git host failed 3 checks in a row |
| `host-up` | The git host answers again after `host-down` |
| `budget-cap` | Today's spend reached `daily_budget_usd`. Once per UTC day |
| `merged` | A person merged a local PR with `run.sh approve`. `FACTORY_REASON` names the merge commit and its revert command |
| `auto-merged` | The merge policy merged a PR. `FACTORY_REASON` names the merge commit and its revert command |
| `merge-held` | The merge policy left a PR for a person: a rule refused it, or the merge stopped on the tests or on the host. `FACTORY_REASON` holds the cause. Once per cause |

The command gets `FACTORY_EVENT`, `FACTORY_TICKET_ID`, `FACTORY_STATUS`, `FACTORY_REASON` and `FACTORY_URL` in its environment. `FACTORY_REASON` holds the attention line for `needs-human`, `retro-failed`, `host-down` and `budget-cap`. `run.sh` never puts these values into the command text, so a reason cannot inject a command. Quote them in your command, as below. A failing or hanging command is logged and stopped after 30 seconds. It never stops the factory. The sequential and parallel runs notify too.

A macOS notification. The values go to AppleScript as arguments, never as script text:

```json
"notify_command": "osascript -e 'on run argv' -e 'display notification (item 2 of argv) with title (item 1 of argv)' -e 'end run' \"factory $FACTORY_EVENT $FACTORY_TICKET_ID\" \"$FACTORY_REASON $FACTORY_URL\""
```

A Slack message. `factory/config.json` is committed, so the webhook URL stays in your own script outside the repository:

```json
"notify_command": "$HOME/bin/factory-notify"
```

```sh
#!/bin/sh
# ~/bin/factory-notify. The webhook URL lives in a file only you can read.
webhook=$(cat "$HOME/.config/factory/slack-webhook")
node -e 'const e = process.env; process.stdout.write(JSON.stringify({ text: `factory ${e.FACTORY_EVENT} ${e.FACTORY_TICKET_ID} ${e.FACTORY_STATUS}: ${e.FACTORY_REASON} ${e.FACTORY_URL}` }))' |
  curl -sS --fail -X POST -H 'Content-Type: application/json' --data-binary @- "$webhook"
```

`node` builds the JSON, so a quote in a reason cannot break the message.

### Upgrades

`/factory:init --upgrade` adds the missing config keys (`daily_budget_usd` and the `telemetry` block, off) and appends the `.gitignore` lines an older project lacks: `factory/.retro.lock`, `factory/.watch.lock`, `factory/.sessions/`, and `factory/logs/events.jsonl` when `factory/logs/` is not ignored.

### What still needs a person

- Merging the PRs the merge policy leaves to a person. With `merge.mode` `manual`, the default, that is every ticket PR. Retro PRs, seed PRs and promotion PRs always wait for a person. "Merging" below describes `approve` and the policy.
- Tickets in `needs-human`. `factory/run.sh inbox` lists them with the commands that answer them, and `factory/run.sh resume` sends a ticket back. The next tick picks it up.
- Seed approvals. `/factory:seed` runs in an interactive session, and its PR waits for a person. Retros wait while it is open.
- A retro that ended without a PR, or whose PR was closed. Fix the cause and run `factory/run.sh retro <id>`, or set the ticket `done`.
- Local changes to tracked files in the main checkout. They block the sync until you commit or discard them.
- A merged change to `factory/run.sh`. The log asks for a restart of the watcher. `launchctl kickstart -k gui/$(id -u)/com.factory.watch.<folder>` restarts the agent. `factory/config.json` needs no restart: each tick reads it.
- Local-mode merges the policy does not make. `factory/run.sh approve <id>` merges one with one command.
- `factory/run.sh cleanup` after retro PRs merge. The watcher removes no ticket worktree.

### Limits

- Only `run.sh watch` reconciles. A `sequential` or `parallel` run that dies leaves its records for the next watcher.
- A ticket in `running` with no record and a live session from a `run.sh` older than 1.3.0 counts as lost. Stop the old sessions before the upgrade.
- The PR feedback check runs only in `run.sh watch`, once per tick, so feedback arrives up to one interval late.
- The adapter reads at most 100 review threads of 100 comments each through `gh api graphql`, 100 failed jobs on GitLab, and the page limits of each REST host.
- The coder cannot open CI log links from the sandbox. It reproduces a failure with the local test, lint and build commands, and records `unclear` when it cannot.
- Today's spend counts what `usage.csv` holds. A session that runs while the day turns counts on the day of its last activity.
- `factory/logs/` is writable by a sandboxed session, so a session could add lines to `events.jsonl`. The session records, locks, watcher state and gate evidence live in `factory/.sessions/` and the lock files, which sessions cannot write.
- The loop ran only against the fake `claude`, the fake host CLIs and the fake REST servers of the tests. See the CHANGELOG for what a live run must still prove.

## Answering the factory

A person keeps tickets moving with four commands. Nobody edits ticket YAML, sets an environment variable or runs git to answer the factory. `/factory:inbox` runs the same commands from a claude session and asks before each one. `resume` and `split` refuse to run inside a factory session, and the guard and the session rules deny them there: a session never raises its own budget or resets its own gate rounds.

### inbox

```
factory/run.sh inbox [--json]
```

It runs the merge check, then lists what waits for a person:

| kind | What it is | Its commands |
|---|---|---|
| `needs-human` | A ticket that stopped. A reason in the form `Question: ... Recommended: ... Other options: ...` is split into `question`, `recommended` and `options`. An older free-text reason stays whole in `reason`, with no question made up | The `factory/run.sh` commands the reason names in backticks, then the resume the ticket needs: `--budget` when the budget ran out, `--reset-loops --note` after 3 failed gate rounds, `--note` otherwise |
| `review` | An open PR, on the host or in local mode. When the ticket has assumptions, `reason` lists them with their state | `factory/run.sh review <id>`, `factory/run.sh approve <id>` for the person, and with assumptions `factory/run.sh resume <id> --note "A<n>: <the right choice>"` |
| `blocked` | A ready or stale ticket whose dependencies are not merged. `reason` names them with their status | `review` for a dependency with an open PR |
| `cap` | Today's spend reached `daily_budget_usd` | None. Raise the key in `factory/config.json` |

With `--json` it prints `{"items":[...],"health":{...}}`. Each item has the keys `kind`, `ticket`, `title`, `status`, `line`, `question`, `recommended`, `options`, `reason`, `pr`, `cost_usd`, `budget_usd`, `loop_count`, `gate` and `actions`, in that order. `gate` reads `R<round> <reviewer>/<security>/<qa>/<po>`, for example `R1 PASS/PASS/FAIL/-`. Each action is `{"label","command"}`. A value in angle brackets, such as `<your answer>`, is for the person to fill in. `health` holds what `run.sh status` shows. Log lines go to stderr, so stdout holds only the JSON.

### resume

```
factory/run.sh resume <id> [--budget <usd>] [--add-budget <usd>] [--note <text>] [--reset-loops]
```

- It takes a ticket in `needs-human`, `ready` or `stale`, and a `pr-open` ticket with a `--note` that says what to change. That is the review comment of local mode.
- It sets `ready`, or `stale` when the ticket has a PR and its branch lacks the base, so `run.sh` rebases it first.
- `--budget` sets `budget_usd`. `--add-budget` adds to it. It refuses a budget at or under the cost so far, and `loop_count` 3 without `--reset-loops`, and names the command that works.
- It resets `lost_sessions`, writes the Work log lines `- person <time>: <note>` and `- run.sh <time>: resumed by a person [<key>]: <changes>`, and replaces the reason under "Needs human" with `Resolved <time>: see the Work log.`
- The next session reads the note first and acts on it, for example by answering the findings of the last gate round.
- The same call twice changes nothing the second time. It only reads git.

### split

```
factory/run.sh split <id> --criteria AC2[,AC3] [--title <title>] [--line bug|small|feature] [--status ready|needs-human] [--reason "Question: ... Recommended: ... Other options: ..."]
```

It moves those acceptance criteria into a new ticket and prints the new id. The new ticket depends on the source, has the line `small` unless told, no expected files, and the budget of its line from `budgets_usd`. Its criteria are numbered from AC1 and name their old id. `--status needs-human` needs a `--reason` in the attention form. The source keeps at least one criterion and gets a Work log line. The same call twice prints the same id.

### review

```
factory/run.sh review <id>
```

For a local-mode PR it prints the PR description file, the verdicts and findings of each gate round, the gate the hooks recorded for the branch head, the diffstat against the base, the commands for the full diff and the worktree, and `factory/run.sh approve <id>`, the one-command merge, with the git commands of a merge by hand. `review` itself never merges. For a host PR it prints the URL and the gate summary. The rounds are what the session wrote. The line `Recorded verdicts:` is what `approve` and the merge policy go by: `commit 3f2a9c1 passed`, or what is missing. With the merge policy on, it first says why the policy left the PR to a person. When the ticket has assumptions, it lists them next, with the command that corrects one.

### Local-mode merges

The merge check sees a local PR as merged when the branch `factory/<id>` is in the base: `origin/<base>` after a fetch, or the local base branch when the repository has no origin. Then it sets `merged`, releases the tickets that wait for it, and marks the other open PRs `stale`, as for a host PR. A `pr:` value in quotes counts the same as one without.

### The init branch

While the default branch has no `factory/run.sh` but the local branch `factory/init` has it, the init PR is not merged yet. Tickets then start from `factory/init`, so their worktrees hold the factory files. `run.sh` logs it once per run, and `run.sh status` shows it in the `base` row. Once the default branch has `factory/run.sh`, tickets start from it again. `FACTORY_BASE_BRANCH` turns the fallback off.

### Fast and full tests

| Key in `commands` | Default | Used by |
|---|---|---|
| `test` | none | qa in the gate, the baseline check of a fresh worktree |
| `test_fast` | `test` | the coder while it works, and the commit guard |
| `test_targeted` | `[]` | Permission patterns such as `npm run test:pure -w backend -- *` for one file or one workspace |
| `typecheck` | `""` | A command or a list of commands |

Ticket sessions may run each of them, alone or with arguments. qa may run them too.

### Read guard

A ticket or retro session reads only its worktree, `factory/` in the main checkout, the plugin, the temp folder, package and toolchain caches in the home folder such as `~/.npm` and `~/go/pkg/mod`, and system folders such as `/usr` and `/etc`. The guard checks the Read, Grep and Glob tools, and the file operands of Bash commands that read: `cat`, `head`, `tail`, `less`, `ls`, `wc`, `diff`, `grep`, `rg`, `find`, `sed`, `awk`, `cp` sources, input redirects and more. It resolves links, so a link in the worktree that points out of it opens no way out. A project that needs another folder, such as a library next to it, lists it in `read_roots` in `factory/config.json`. The guard reads command text. A script that opens a file itself, such as `node -e`, is not checked.

## Merging (1.4.0)

Code merges, never an agent. A person merges with one command, or the merge policy in `factory/config.json` lets the watcher merge what passes every rule. A session can do neither: `run.sh` refuses `approve` when `FACTORY_TICKET` is set, the session rules deny it, the guard denies it, `run.sh` drops a project rule that allows it from every session, and the host merge is no verb of `run.sh pr`.

### approve

```
factory/run.sh approve <id>
```

The person's one-command merge of an open PR, local or on the git host, in any merge mode. The ticket is `pr-open` or `stale`, and no session works on it. It takes the merge policy's rules below, and sets aside the ones a person may waive:

| Rule | approve |
|---|---|
| A failed gate: a recorded FAIL or REJECT for the head, CI of a host PR, the merge-result test | always hold |
| Missing gate evidence: no recorded verdict for the head, or only one for an older commit | set aside, named in the output and the Work log. The person who approves is the reviewer then |
| Rounds, Budget, Assumptions, Untested criteria, Protected paths | set aside, each named in the output and the Work log. Each open assumption becomes `confirmed` in the name of `git config user.name` |
| A merge the policy tried and the host refused | tried again |
| `mode` `manual` | approve merges anyway |

For a host PR it reads the CI state from the host at that moment, so it needs no watcher. A head without checks counts as no CI.

A local PR:

1. It fetches the base. When the base moved, it rebases `factory/<id>` onto it, in the ticket's worktree or in a temporary worktree. A conflict stops it: the ticket goes `stale`, the conflict counts as a failed gate round, and the next session rebases and resolves the conflicts.
2. It builds the merge commit with `git merge-tree --write-tree` and `git commit-tree`, without a checkout: the base as first parent, the branch as second, and the message `Merge branch 'factory/<id>' into '<base>'`. This needs git 2.38 or later.
3. In a temporary worktree of that commit, never in your checkout, it runs the install command, the fixes in `factory/.machine.json`, `slot_setup_command` and the full `commands.test`, in the slot after the retro's. A failure stops it: the base, the branch and the ticket stay as they were, the output's tail goes to the ticket's Work log, and it names `factory/run.sh resume <id> --note "<what to fix>"`. `factory/.sessions/merge-tests.json` keeps the result per branch head, base head and fingerprint of these commands, the last 50, so a pair that passed is not tested again. `approve` tests a pair that failed again, in case the failure was the machine's.
4. It pushes that tested merge commit to `origin/<base>` when an origin exists. Without an origin it fast-forwards the local base branch. git refuses a fast-forward that would overwrite a local change, so your work is safe.
5. It marks the ticket `merged`, writes the `merged` event and the `merged` notification with the revert command, marks the other open PRs `stale` as "Which PRs a merge makes stale" says, and fast-forwards the main checkout like the checkout sync. The tickets that wait for it start at the next tick.

```
$ factory/run.sh approve T-004
T-004: testing the merge of factory/T-004 into main in a temporary worktree. The full test command runs first.
T-004 is merged into main as 3f2a9c1 and pushed to origin/main: Merge branch 'factory/T-004' into 'main'.
The full test command passed on the merge result.
Revert it with: git revert -m 1 3f2a9c1e5d0b8a7f6e4d3c2b1a0f9e8d7c6b5a49
The tickets that wait for T-004 start at the next watcher tick.
```

A host PR:

1. It fetches the base and the PR's branch from origin, and stops when the host has the PR no longer open.
2. It builds the merge of that head and the base and tests it as for a local PR. A test it passed before for the same pair and commands counts.
3. It calls the host's merge through the adapter, with the tested head and `merge.method`. The host's own rules, such as an approving review, still decide: a refusal stops it with the host's reason.
4. It marks the ticket `merged`, with the merge commit the host reports and its revert command, and makes the other open PRs stale as after any merge.

```
$ factory/run.sh approve T-008
Set aside by your approve: it changes the protected path db/migrations/**: db/migrations/001_add_limits.sql.
T-008: testing the merge of factory/T-008 into main in a temporary worktree. The full test command runs first.
T-008 is merged into main as 9c41d07 on the host, https://github.com/acme/pilot/pull/8.
The full test command passed on the merge result.
Revert it with: git revert -m 1 9c41d07e2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e
The tickets that wait for T-008 start at the next watcher tick.
```

A host that cannot be reached stops `approve` with the host's error and changes nothing: run it again later. One merge runs at a time: `factory/.sessions/merge.lock`.

### The merge policy

```json
"merge": { "mode": "manual", "method": "merge", "protected_paths": [], "require_ci": true, "gate_evidence": "recorded" }
```

`mode` is `manual` by default: the watcher merges nothing. With `auto`, each tick of `run.sh watch`, after the PR feedback, merges every `pr-open` ticket for which all of these hold:

| Rule | Holds when |
|---|---|
| Gate | The hooks recorded reviewer `PASS`, security `PASS`, qa `PASS` and po `ACCEPT` for the head commit that would merge. See "The gate evidence" below |
| Rounds | `loop_count` is under 3 |
| Budget | `cost_usd` is not over `budget_usd` |
| Assumptions | No open assumption, unless `assumptions` is `merge`, and no line in the ticket's "Assumptions" that `run.sh` cannot read. See "Assume and flag" |
| Untested criteria | No Work log line `untested AC<n>: no <kind>`. See "Services the tests need" |
| CI, host PRs | `ci` is `green` or `none`. Red never merges. `require_ci: false` lets `pending` through |
| Protected paths | No file the branch changes against the base matches a pattern in `protected_paths` |
| Sandbox | The merge-result test can run in a sandbox, or `confine_tests` is `off`. See "The tests of a ticket branch run in a sandbox" |
| Evidence intact | The gate evidence has no `tamper` line and is a plain file of yours |

A pattern starts at the repository root. `**` crosses folders, `*` and `?` do not, and a pattern also matches every file below the folder it names. The policy of bmmb:

```json
"merge": {
  "mode": "auto",
  "protected_paths": ["db/migrations/**", "**/auth/**", "**/limits/**", "**/payments/**"],
  "require_ci": true
}
```

A migration, an auth change, a limits change or a payments change always waits for a person. Everything else that passed the gate and CI merges.

How it merges. A local PR goes through the routine of `approve`. A host PR merges with the host's own merge, through the adapter of its git host, so its branch protection still applies. Each merge names the head commit `run.sh` checked, and the host refuses a branch that moved since:

| git_host | The merge call | The expected head |
|---|---|---|
| github | `gh pr merge <number> --merge` or `--squash` | `--match-head-commit <sha>` |
| gitlab | `PUT /projects/:id/merge_requests/:iid/merge` through `glab api` | `sha` |
| azure | `PATCH .../pullRequests/<id>` with status `completed` through `az devops invoke` | `lastMergeSourceCommit` |
| bitbucket (Cloud) | `POST .../pullrequests/<id>/merge` | the head is compared right before the call |
| bitbucket (Data Center) | `POST .../pull-requests/<id>/merge?version=<n>` | the head is compared first, and `version` refuses a push after that |
| gitea | `POST .../pulls/<index>/merge` | `head_commit_id` |

A host PR gets the merge-result test of `approve` first. `run.sh` fetches the PR's branch from origin, so it tests the head the host has, builds the merge with the base, and runs the install and the full test command on it. A failure holds the PR, with the output's tail in the ticket's Work log, and the host never sees a merge call. A pass sends that same head to the host, unless the base moved after the test: then the next round tests the new pair. The watcher never tests the same head and base pair twice.

`method` picks how the host merges: `merge`, the default, makes a merge commit, and `squash` one squashed commit. A local PR always gets a merge commit. No call deletes the branch. The calls live in the adapters inside `run.sh`, never in a CLI verb.

A host that cannot be reached is a host failure: the watcher backs off and tries again, as for every host check. A host that answers and refuses the merge, such as branch protection that wants an approving review, holds the PR for a person with the host's reason. The watcher never sends the same branch head and base pair again, so a refusal is no loop. `factory/run.sh approve <id>` sends it again once the host's rules are met.

What it writes. Each automatic merge writes the `auto-merged` event, with the merge commit and the revert command, and the `auto-merged` notification. A PR the rules refuse writes one `merge-held` event per new reason and waits in the inbox as a `review` item whose `reason` ends with `Not merged automatically: <rule>.`. `run.sh review` shows the same line. A merge that failed, such as a red test run on the merge result or a host that refused, is not tried again until the branch or the base moves.

### The gate evidence

The ticket's own session writes "Gate results". A session that wrote `reviewer: PASS` itself, or committed more code after its gate ran, would pass a rule that read that text. So the merge policy and `approve` read the gate from a file no session can write, tied to the commit that was judged.

`factory/.sessions/gate-<id>.jsonl` holds one JSON line per event:

| kind | Written by | Holds |
|---|---|---|
| `verdict` | The usage hook, when reviewer, security, qa or po stops (SubagentStop) | `agent`; `verdict`: the agent's own verdict line from its last message, `PASS`, `FAIL`, `ACCEPT`, `REJECT`, or `NONE` when it has none; `head`: `git rev-parse HEAD` of the ticket worktree at that moment; `dirty`: true when tracked files had uncommitted changes; `agent_id`; `session_id`; `time` |
| `launch` | The guard, when the session launches a gate agent | `agent`, `prompt_sha256`, `prompt_start` (the first 300 characters), `session_id`, and `denied` when the guard refused it |
| `rebase` | `run.sh`, after its own clean rebase for a merge | `from` and `to`: the head before and after |
| `tamper` | `factory/confine.mjs`, when a run of the ticket's code changed the gate evidence, `factory/config.json` or `factory/run.sh` | `by`: the run, such as ``the commit guard's `npm test` ``; `files`: what changed |

Hooks run outside the session's sandbox. The session rules deny edits to `factory/.sessions/`, the sandbox's write list does not hold it, and the guard denies writes there from Edit, Write and Bash.

The gate passed for a commit when, among the `verdict` lines for that commit with a clean tree, the latest of reviewer, security and qa reads `PASS` and the latest of po reads `ACCEPT`. A FAIL after a PASS on the same commit holds. A line for an older commit counts for a newer one only through a `rebase` line: a clean rebase that `run.sh` made right before a merge changes the head but not the reviewed change, and no session follows it. A stale ticket's rebase gets no such line: its next session reruns the gate. The head that counts is the PR head before the merge: the branch for a local PR, the branch on origin for a host PR. The local merge commit or a host's squash commit does not matter.

`merge.gate_evidence` picks the source:

- `recorded`, the default of a new install: the records above.
- `ticket`: the last round under "Gate results", as before this version. `/factory:init --upgrade` writes it into an existing project, whose open PRs have no records yet, and prints how to switch. Set `recorded` once those PRs merged or reran their gate.

What a person sees when the evidence is missing. The inbox item and `review` say why, then how to answer:

```
Not merged automatically: no recorded reviewer, security, qa or po verdict for commit 4be81d0: the last gate ran on 9a3c2f7. Rerun the gate with `factory/run.sh resume T-004 --note "rerun the gate"`, or review the PR and approve it with `factory/run.sh approve T-004`.
```

Other reasons name the agents and the cause: `the last gate ran on <commit>`, `it ran with uncommitted changes in the worktree`, `its last run gave no verdict line`, or `no gate of this ticket was recorded`. A recorded FAIL reads `the recorded gate of commit 4be81d0 reads qa FAIL`, and `approve` never sets it aside. Missing evidence it sets aside:

```
$ factory/run.sh approve T-004
Set aside by your approve: no recorded reviewer, security, qa or po verdict for commit 4be81d0: the last gate ran on 9a3c2f7.
```

How strong it is. The verdict is the gate agent's own last message, and the head is the worktree's at that moment, so a session cannot write a verdict or move it to another commit. It can still steer an agent through its prompt or through the diff file it writes for the round. The guard denies a gate agent prompt that holds a verdict such as `reviewer: PASS`, and the `launch` lines keep each prompt's hash and start for an audit. Any other wording passes. A session can also launch an agent again on the same commit until it passes: each try leaves its `launch` and `verdict` lines. The ticket's tests, which run outside the session, run in a sandbox that cannot write the file: see the next section.

### The tests of a ticket branch run in a sandbox

Two places run code a session wrote outside Claude Code's Bash sandbox, with your full rights. The commit guard is a hook, and it runs the fast test command before each commit. `run.sh` installs and tests the merge result before each merge. Without a sandbox, a test there could write the gate evidence, `factory/config.json`, `factory/run.sh`, `.git/hooks` or your home folder, and reach any host. Both now run that code through `factory/confine.mjs`, in an OS sandbox:

| Run | Code | Writes | Network |
|---|---|---|---|
| Commit guard: `commands.test_fast`, or `commands.test` without one | The ticket worktree | The worktree and the temp folders | localhost |
| Merge-result test: the install command and this machine's fixes | The merge result | Its temporary worktree and the temp folders | Any host |
| Merge-result test: `commands.test` | The merge result | Its temporary worktree and the temp folders | localhost |
| A fresh worktree of a branch that already exists, as after a deleted worktree: install, fixes, baseline test, CodeGraph index | The ticket branch | The worktree and the temp folders | Any host for the install, the fixes and the index, localhost for the test |
| The retro worktree of a retro branch that already exists: install and fixes | The retro branch | The worktree and the temp folders | Any host |

No run can write the main checkout, the repository's git folder, which holds the hooks, the config and every worktree's git files, or the worktree's own `.git` file, even when they sit inside a temp folder. Reads are not limited. "localhost" means listening on any port and connecting to localhost, as `sandbox_local_binding` allows in sessions, so a test reaches the slot's database on its port. With `"sandbox_local_binding": false` the tests get no network. `sandbox_env` in `factory/session-settings.json` moves the npm, uv and Go caches into the temp folder, as in sessions. A new ticket's worktree holds the base, which a person or the merge policy merged, and installs and tests as before.

`confine_tests` in `factory/config.json` decides what happens without a sandbox tool:

- `prefer`, the default: the commit guard and `approve` run the tests as before, and `run.sh` logs `the install and tests of ticket branches run without a sandbox: <why>` once per run. Merge mode `auto` holds every merge instead: `the merge-result test would run without a sandbox: <why>`. `approve` sets that hold aside and prints it.
- `require`: no code of a ticket branch runs. The commit guard blocks the commit, the merge policy and `approve` hold the merge, and a fresh worktree of an existing branch waits for a person.
- `off`: everything runs without a sandbox, even when a tool exists. That was the behaviour of 1.4.

The tool. On macOS the sandbox is `/usr/bin/sandbox-exec` with a Seatbelt profile written for each run. Apple marks `sandbox-exec` deprecated, but every macOS ships it, and Anthropic's sandbox runtime, the base of Claude Code's own sandbox, uses it too. The profile denies everything by default, takes its process, Mach service, sysctl and device rules from that runtime, allows writes to the run's folder and the temp folders, then denies the protected paths and any rename of the folders above them. Seatbelt filters the network by address, never by host name, so "any host" means any host. On Linux it is `bwrap` (bubblewrap) from the PATH, which Claude Code's Linux sandbox needs anyway: the file system read-only, the run's folder and the temp folders writable, the protected paths read-only again, and `/run` empty except the resolver, which hides Docker's and the user's service sockets there. `bwrap` keeps the host network for localhost and any host. A tool that fails a trivial run counts as missing. `FACTORY_CONFINE_TOOL=none` makes a machine act as if it had none. Anthropic's sandbox runtime as a command, `srt`, could filter installs by host name. It is a separate npm install, it needs ripgrep, and on Linux socat, its settings format is a beta, and Claude Code builds on the package but offers no command to run something in its sandbox. So the factory uses the two system tools.

Not in the sandbox:

- `slot_setup_command` and `slot_teardown_command`. `factory/config.json` on the base gives them, and they may need Docker. They run in the ticket's worktree, though: a command that reads files there, such as `docker compose` with the repository's compose file or an npm script, runs what the ticket wrote.
- The doctor. A person runs it on the integration branch, or on the commit `--base` names.
- `notify_command` and `factory/integrations/board_sync.sh`, from the main checkout.

The reading side. Before and after each run of a ticket's code, the commit guard and `run.sh` compare the ticket's gate evidence, `factory/config.json` and `factory/run.sh`. A change blocks the commit or stops the merge, for example ``the test command `npm test` wrote factory/.sessions/gate-T-001.jsonl in the main checkout while it ran on the merge result``, and adds a `tamper` line to the gate evidence. The merge policy then holds the ticket with `the tests wrote ... during ...` until a person approves it. A gate evidence file that is a link, has a second name or belongs to another user counts the same: `factory/.sessions/gate-T-001.jsonl is not a plain file of yours`. A merge-result test that passed without a sandbox never stands in for a confined one: the next try tests again.

Two more places ran a ticket's code with your rights, and they are closed too. `run.sh` runs its own git commands with `core.hooksPath=/dev/null`: with a relative hooks path, such as husky's, git took the hooks of a rebase from the ticket's worktree. And a session gets the main checkout's `.mcp.json`: Claude Code starts its MCP servers outside the sandbox, and the worktree's copy is the session's to edit.

What it costs. On an Apple M4 Mac under load, a confined `true` takes 35 to 40 ms more than a plain one in `run.sh`, and a commit guard run about 50 ms more, because the guard also checks the tool each time. Most of it is starting `sandbox-exec` and one `git rev-parse`.

### Which PRs a merge makes stale

After any merge, by a person, by `approve` or by the policy, the other open PRs lack the new base.

- In merge mode `manual` every other open PR goes `stale`. A person may merge one by hand, untested, so each gets rebased and gated again.
- In merge mode `auto` an open PR goes `stale` only when a file it changes also changed on the base since its branch left it, or when `git merge-tree` finds a conflict between it and the new base. The event and the Work log name the files: `stale after T-001 merged: both change shared.txt`. Every other open PR stays `pr-open` and gets no rework budget: the merge-result test checks it against the new base before any merge.

A conflict found at merge time, by `approve` or by the policy, sends an open PR back `stale` with `stale_rework_usd` more budget, and counts as a failed gate round, as a conflict the host reports does. At the third round the ticket goes `needs-human` with the question how to resolve the conflict.

### digest

```
factory/run.sh digest [--since <ISO time>]
```

The automatic merges since the time, by default the last 24 hours, oldest first, each with its revert command:

```
Automatic merges since 2026-12-08T08:00:00Z: 1

T-004 Add the CSV export
  merged 2026-12-09T07:12:03Z into main as 3f2a9c1, 1.42 USD
  revert: git revert -m 1 3f2a9c1e5d0b8a7f6e4d3c2b1a0f9e8d7c6b5a49

Run a revert in a checkout of the base branch, then push it. A revert is a new commit: nothing is rewritten.

Waiting for you: T-006. factory/run.sh inbox says why.
```

A merge that took assumptions in mode `merge` adds the line `  unreviewed assumptions: A1 <question>; A2 <question>` under its revert command.


### autonomy

```
factory/run.sh autonomy [--since <ISO time>] [--json]
```

How much the factory did without a person since the time, by default the last 7 days. It reads only `factory/logs/events.jsonl`:

```
Autonomy since 2026-12-03T08:00:00Z

Merged tickets: 4, of them 2 without a person (50%).
  merged by the merge policy, no person involved:      2, average cost 1.00 USD
  merged by the merge policy after a person answered:  1, average cost 3.00 USD
  merged by a person, with approve or on the host:     1, average cost 2.00 USD
Open tickets: 2, of them 1 wait for a person now: T-005.

Stops for a person: 3, 0.5 per merged ticket.
  budget                  1
  assumptions to confirm  1
  other question          1
A person answered 2 of them, after 1.3 h in the median.
```

- A stop is one wait of a ticket for a person. It opens at `needs-human` or `merge-held` and closes at the next `resume` or merge. A hold that cleared by itself before the policy merged, such as CI turning green, is no stop.
- A ticket merged without a person when the merge policy merged it and nobody resumed or approved it before.
- The reason of a stop comes from the words of its question or hold: assumptions to confirm, criteria not tested here, protected path, budget, gate round limit, conflict, missing service, gate evidence, CI, merge-result test, coder blocked, PR feedback. Anything else is `other question`.
- The reasons say where to look. Many `other question` stops mean tickets are underspecified. Many `budget` stops mean the budgets are too low for the line. Many `assumptions to confirm` stops with no corrections are a case for `"assumptions": "merge"`.
- `--json` prints the merged tickets, the open ones, each stop with its times, the reason counts and the median wait in milliseconds.
- Limits. The numbers are as complete as the event log: a ticket whose events were deleted is not counted. A merge by hand on the host counts as merged by a person. A person who edits a ticket file without `resume` leaves no event. The time is the time a ticket waited, not the time a person worked.

## Assume and flag

A ticket session that meets a small open question, such as a label text, a default page size or which of two equal helpers to reuse, picks an answer, records it in the ticket, and finishes the ticket. A person checks the answer later. Only a question the rules below forbid stops the ticket with `needs-human`.

`assumptions` in `factory/config.json` picks the mode:

| Value | The session | The merge |
|---|---|---|
| `ask` | Sets `needs-human` for every open question, as before | As before |
| `hold`, the default of a new install | Assumes and flags | The merge policy holds a PR with an open assumption until a person approves it |
| `merge` | Assumes and flags | The merge policy merges it and marks the open assumptions `unreviewed`. `digest` lists them |

`/factory:init --upgrade` writes `"ask"` into an existing project and prints how to switch. A missing or unknown value means `ask`. `run.sh` passes the mode to a ticket session as `FACTORY_ASSUMPTIONS`, as it passes `FACTORY_LOCAL`.

### What a session may assume

The main session first looks in "Knowledge used" for a `[[decisions]]` line that answers the question. It follows a confirmed line, or one a person decided, without asking, and writes a Work log line that names it. An `Unreviewed` line is no person's answer: the session flags its choice again, or recommends it in mode `ask`. Otherwise, in mode `hold` or `merge`, it assumes only when every row of this table in the `ticket-format` skill holds:

| Check | Holds when |
|---|---|
| Reversible | A later small change undoes a wrong choice |
| Inside the ticket | It stays within the acceptance criteria and `files_expected`, and changes the meaning of no criterion |
| Not sensitive | It touches no protected path, no data migration or deletion, no auth or permission rule, no money or pricing, no public API or contract shape, no new dependency or external service |
| Honest | A wrong choice would not mislead a user about their data |
| Few | It would be at most the fifth open assumption of the ticket. A sixth means the ticket is underspecified |

Otherwise it sets `needs-human` with the question. The budget stop, the gate round limit and a coder blocked by a failure stay as they were. po reads the assumptions in the gate. One that changes a criterion's meaning or breaks the table is a REJECT finding, and the main session then asks it as a question.

### The line

The main session writes one line per assumption under `## Assumptions`, before `## Needs human`:

```
- A1 2026-12-09T10:02:11Z: Which page size does the export list use? The ticket names none. Assumed: 20 rows. Why: the other lists use 20. If wrong: change PAGE_SIZE in src/export.js. State: open
```

| State | Written by | When |
|---|---|---|
| `open` | The main session | It assumed |
| `confirmed <who> <time>` | `approve` | A person merged the PR. `<who>` is `git config user.name`, or `person` |
| `unreviewed <time>` | The merge policy | It merged the PR in mode `merge` |
| `rejected <time>: <the answer>` | The main session | A person's note named the id |

`run.sh` reads a line it cannot parse as open and malformed. It holds the merge in every mode, and `review` shows the line as the session wrote it.

### Where a person sees them

- `factory/run.sh review <id>` lists each assumption with its state, its reason and what must change, then the command that corrects one:

  ```
  Assumptions the session made:
    A1 open: Which page size does the export list use? The ticket names none. Assumed: 20 rows. Why: the other lists use 20. If wrong: change PAGE_SIZE in src/export.js.
  Correct one:
    factory/run.sh resume T-004 --note "A<n>: <the right choice>"
  ```

- The inbox review item lists them in `reason` and adds the action `Correct an assumption` with the same command.
- The PR body has an "Assumptions" section, so a host PR shows them.
- In merge mode `auto`, the hold reads `2 assumptions wait for your confirmation: A1 <question>; A2 <question>`, each question cut to 80 characters, followed by the commands that answer it. It goes out as the `merge-held` event and notification, once per new reason, like every other hold.
- `digest` lists the `unreviewed` ones under the merge that took them.

### Confirm or correct

- Confirm with `factory/run.sh approve <id>`. It sets the hold aside, merges, sets every open assumption to `confirmed`, prints each, and writes one Work log line.
- Correct one with `factory/run.sh resume <id> --note "A2: use the ISO date"`. The next session sets A2 to `rejected` with your answer, the coder makes the change, and the gate runs again. A rejected assumption never holds the merge.
- An `unreviewed` assumption that turns out wrong is already merged. Revert the merge with the command `digest` prints, or ask for the change with `/factory:new`.

### Decision memory

`run.sh` never writes `factory/memory/`. The retro carries each assumption of the merged ticket into `factory/memory/decisions.md`, a normal topic note listed in `INDEX.md`:

```
- Page size of the export list: 20 rows. Confirmed in [[T-004]].
- Label of the export button: "Download CSV", not "Export CSV". Decided by a person in [[T-004]].
- Date helper of the export: formatDate. Unreviewed: follow it, and flag it again. Assumed in [[T-004]].
```

A `rejected` assumption becomes the person's answer. An `open` one counts as unreviewed. A merge by hand on the host leaves its assumptions open, and so does a merge the host completes later after the policy sent it. A newer answer to the same question replaces the old line, unless it is unreviewed and the old one is not. Decision lines carry no tag and are never promoted. `/factory:new` reads `decisions.md` and copies the lines a ticket may meet into its "Knowledge used", where the session finds them.

### Limits

- The rules are text the main session follows. `run.sh` cannot tell a choice the session made without a line from no choice at all, and it does not check who wrote a state. po's check in the gate is the only review of the lines before the merge.
- A merge the host completes later, after the policy sent it, writes no `auto-merged` event, so `digest` lists neither the merge nor its assumptions. `approve` confirms the assumptions when the host accepts such a merge, before it completes.
- A line can be cut short when its "If wrong" text holds `State: open`: `run.sh` reads the first `State:` that names a state.

## Services the tests need

A ticket session whose tests need a service nobody set up, such as a new test that needs postgres, asks `run.sh` for it instead of failing its gate rounds:

```
<FACTORY_HOME>/factory/run.sh env need postgres
```

The kind is `postgres`, `mysql`, `redis` or `mongo`, the kinds the doctor can start and wait for. Like `run.sh pr`, the command leaves the session's sandbox (`excludedCommands` and an allow rule in `templates/session-settings.json`). It takes the kind and nothing else, and acts only for the session that runs it: `FACTORY_TICKET` names a ticket whose session record runs, and that session is a parent process of the command. The guard denies it with a variable in front, inside a compound command or without the absolute path. An unknown kind exits 2 and tells the session to ask a person.

### The ladder

`run.sh` takes the first step that works, outside the sandbox. The steps come from `envPlan` in `templates/services.mjs`, a pure function of what `run.sh` probed.

| Step | When | What run.sh does |
|---|---|---|
| existing | The slot has the service from an earlier request or slot start, or a server of that kind listens where a `slot_env` line points | Reports it. Starts nothing |
| compose | Docker runs, and a compose file of the main checkout has a service of that kind with an image | `docker compose up -d --no-deps --no-build` of that service, as the project `factory-<repo>-<hash>-<kind>-slot<n>`. An override file in `factory/.sessions/services/` publishes it on 127.0.0.1 on the slot's port and adds the variables the URL needs when the file lacks them. It drops what a slot would share with another slot, your own stack or the host: `container_name`, `volumes`, `volumes_from`, `network_mode`, `privileged`, `pid`, `ipc`, `userns_mode`, `devices`, `cap_add` and `security_opt`. Init scripts the file mounts therefore do not run. Values such as `${PG_PASS:-postgres}` come from the environment, then the `.env` beside the compose file. It needs Docker Compose 2.24 or later |
| docker | Docker runs | The table's image, `postgres:16-alpine`, `mysql:8`, `redis:7-alpine` or `mongo:7`, as the container `factory-<repo>-<hash>-<kind>-slot<n>` on 127.0.0.1. It waits until the image's own probe answers inside the container |
| local | postgres (`initdb`, `pg_ctl`, `psql`) or redis (`redis-server`) is installed, on the PATH or where Homebrew and Debian keep postgres | A local instance with its data in `factory/.sessions/services/<kind>-slot<n>`, on 127.0.0.1. mysql and mongo have no local step |
| propose | Nothing safe worked | Sets the ticket `needs-human` with the exact command a person runs. It never installs anything |

A slot's port for a kind is the slot's app port plus 20000 for postgres, 30000 for mysql, 40000 for redis and 50000 for mongo: postgres in slot 1 of `"base_port": 3101` listens on 23101. A compose file and an env example are read from the main checkout, which a session cannot write, never from the ticket's worktree. A compose file that is a link into the worktrees folder is not used.

On success it prints the connection lines and one sentence, and exits 0:

```
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:23101/app
postgres runs in Docker on 127.0.0.1:23101 for slot 1: put that line in front of the test command, as in `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:23101/app npm test`.
```

The variable is the one an env example uses for that kind, such as `DB_URL`, else `DATABASE_URL`, `REDIS_URL` or `MONGODB_URI`. Exit 1 means the ticket is `needs-human` now, exit 2 a refusal.

### Where the values go

- `run.sh` writes them into `env_file` in the worktree, after the `slot_env` lines. A service's line replaces a `slot_env` line of the same name. It writes a new file and renames it over the old name, so a link a session put there is replaced, never written through, and a folder that leads out of the worktree gets nothing.
- The commit guard's test run gets them as variables, from the records of the session's slot. `run.sh` gives them to the install, the fixes, `slot_setup_command` and the baseline test of the slot. `confine.mjs` lets a test reach the port of a service `run.sh` started even with `"sandbox_local_binding": false`. A server it found gets no such opening.
- The merge-result test provisions what the project and the ticket need in the merge slot, puts the values into its env file and its variables, and stops those services after the test. A service that cannot start there stops the merge without a kept result, so the next try starts it again.

### The record

`factory/.sessions/services.json`, which no session can write, holds one record per service per slot, and the kinds the project learned:

```json
{ "services": [{ "ticket": "T-004", "slot": 1, "kind": "postgres", "how": "docker", "host": "127.0.0.1", "port": 23101,
  "env": { "DATABASE_URL": "postgresql://postgres:postgres@127.0.0.1:23101/app" }, "started_at": "2026-12-09T10:02:11Z",
  "stop": { "container": "factory-pilot-1a2b3c-postgres-slot1" } }], "learned": ["postgres"] }
```

- `stop` is `{ "container" }`, `{ "project" }`, `{ "dir" }`, or `null` for a server `run.sh` did not start and never stops.
- A second request for the same slot and kind returns the record and starts nothing.
- A slot serves one ticket at a time. When a ticket starts in a slot, `run.sh` stops what another ticket left there, so the new ticket's tests never meet the other ticket's migrations.
- The record is written before the start, with `started_at` empty. A `run.sh` that stopped halfway leaves a record that says what to remove, and the next request for that slot and kind, or the release, removes it. Names come from the repository path, the slot and the kind, so nothing is lost between a start and its record.

### Stopping

- A merge, by `approve`, the merge policy or on the host, stops the ticket's services.
- The merge slot's services stop after each merge-result test, and before the next one in case a test was interrupted.
- `run.sh cleanup` stops the services of merged and done tickets next to `slot_teardown_command`, and those of a ticket whose file is gone.
- A container goes with its volumes (`docker rm -f -v`), a compose project with its volumes (`docker compose -p <project> down -v`), a local instance with its data folder. A stop that fails, such as while Docker is down, keeps the record, and the next `cleanup` tries again.

### Learning

When a request starts something, by compose, docker or local, `run.sh` adds the kind to `learned`. Each later slot start provisions it before the install and the baseline test. The first time, the command also prints:

```
Each slot start of this project now provisions postgres on this machine. A person makes it permanent with "services": ["postgres"] in factory/config.json.
```

`"services"` in `factory/config.json` lists the kinds each slot start provisions on every machine. `run.sh` never writes a tracked file for it. `factory/run.sh env status [<id>]` shows each slot's services, the ticket they serve, whether they answer, and what each slot start provisions.

### When nothing works

The ticket's "Needs human" line names the command, then the two answers:

```
Question: The tests of T-004 need a mysql server, and none can start here: Docker is installed but not running. How should they reach mysql? Recommended: Run `open -a Docker`, then `factory/run.sh resume T-004`. The next session asks for mysql again. Other options: `factory/run.sh resume T-004 --note "cannot test here"`: the session goes on without mysql, names the criteria it could not test, and the merge waits for your approve.
```

Without Docker it names `brew install postgresql@16` or `brew install redis` on macOS and the `apt-get` line on Linux, or Docker itself for mysql and mongo. A Docker start that failed names the `docker run` command it tried. The session ends at `needs-human`, and its end sends the usual notification.

After `cannot test here`, the main session writes one Work log line per criterion whose test needs the service, and the coder writes those tests so they skip when the variable is not set:

```
- main 2026-12-09T10:02:11Z: untested AC2: no postgres. The export query test needs a postgres server.
```

qa maps such a criterion as `untested here: no postgres`, and po as untested, never as passed. The merge policy holds the PR with `AC2, AC3 were not tested here: no postgres`. `review` and the inbox name them, and `approve` sets the hold aside like an open assumption.

### What a session can still do with it

- Start one service per kind in its own slot: a fixed image, or a service of the main checkout's compose file. A compose service runs the repository's image, command and variables as merged on the base, without its volumes and host-level options. Docker pulls images outside the sandbox.
- Reach those services on 127.0.0.1 from its sandbox. In a container the database superuser can run commands in that container, such as postgres `COPY ... TO PROGRAM`, and the container reaches the internet. A local instance runs outside any sandbox as you, so the tests get a postgres role without superuser rights, and a redis without `CONFIG`, `MODULE`, `DEBUG`, `MIGRATE`, `REPLICAOF` and `SLAVEOF`. The postgres superuser's password reaches `initdb` through stdin, never a file, and is removed after the set-up. A flaw in the server itself, such as a redis Lua bug, would still run as you.
- Set its own ticket `needs-human`, which it can do anyway.
- It cannot pass text that reaches a shell, ask in another ticket's name, choose a slot or a port, or install. The guard accepts only `<FACTORY_HOME>/factory/run.sh env need <kind>` with one word for the kind.

### Limits

- The existing step takes a server where a `slot_env` line points. When that line names one shared server, the tests of parallel slots share it. A server an env example names, such as your own development database, is never taken.
- The local step was checked in the official postgres 16 and redis 7 images on Linux, not with Homebrew's postgres on a Mac.
- The merge slot starts and stops its services for each merge-result test, about 15 seconds for postgres.
- A ticket that moves to another slot gets that slot's services. Its old slot keeps its services until the ticket merges or another ticket takes the slot.
- A second ticket in a slot starts its services from scratch, about 15 seconds for postgres.
- `env need` rewrites the worktree's env file from the slot env, as each session start does, so a line the session added there goes.
- The session must put the values in front of its test command when the project does not read `env_file`. With `"session_bash": "allowlist"`, such a command may need its own allow rule.

## Sessions for a person (1.4.0)

### open

```
factory/run.sh open <id> [--here]
```

It resumes the ticket's last session, so a person can talk to the agent that did the work. It runs `claude --resume <session id> --settings factory/logs/<id>.settings.json --setting-sources project,local` in the ticket's worktree, with `--plugin-dir` when `FACTORY_PLUGIN_DIR` is set. The session gets the ticket's variables, so the guard keeps its rules and the usage hook counts the cost on the ticket. It writes a Work log line that a person opened the session.

- Inside tmux it opens a new window named after the ticket. `--here` keeps it in the current terminal.
- It refuses while a session of the ticket runs, while a watcher may start one on a `ready` or `stale` ticket, and inside a factory session.
- The session id comes from the ticket's last `session-start` event.

### console

```
factory/run.sh console
```

One tmux session, `factory-<project folder>`, for the person's day:

| Window | Runs |
|---|---|
| 0 `board` | `factory/run.sh top` |
| 1 `inbox` | `claude "/factory:inbox"` in the main checkout, with the project settings |
| one per ticket | `factory/run.sh open <id> --here` for each `needs-human` ticket |

When the session exists, `console` adds a window for each new waiting ticket and attaches. Inside tmux it switches to it. Detach with Ctrl-b d. Without tmux it prints the three commands to run in separate terminals and how to install tmux:

```
tmux is not installed. Open three terminals in /Users/me/code/bmmb and run:
  1. factory/run.sh top            the board
  2. claude "/factory:inbox"       the inbox
  3. factory/run.sh open T-002    one terminal per ticket that waits for you: T-002
Install tmux to get them in one window: brew install tmux.
```

`monitor` keeps its own session, `factory-monitor-<project folder>`. `FACTORY_TMUX` names another tmux binary.

## Watching the agents

Three commands show a person that the agents work: `top`, `follow` and `monitor`. They live in `factory/monitor.mjs`, and `run.sh` hands them over. They read the ticket files, the ticket logs, `factory/usage.csv` and the lock files. They write nothing and start no session. They refuse to run inside a factory session.

### top

```
factory/run.sh top
```

A full-screen dashboard. It redraws every 2 seconds and fits the terminal width. It restores the terminal when it exits, also on Ctrl-C.

- The header shows the project, the time, whether the watcher in `factory/.watch.lock` runs, today's spend from `factory/usage.csv`, and the tickets per status.
- One row per ticket that is not `done` or `merged`, running tickets first. A row shows the line, the status, the agent at work, its latest action in plain words, how long ago that was, the elapsed time, the gate round, the cost so far and the PR.
- The agent at work is the newest agent the main session launched whose report has not arrived, else `main`. `qa +2` means two more agents work next to it, as in the gate.
- The latest action reads like `Bash: npm test`, `Read src/routes.js` or `running tests: npm test`. The last one is a test command that has not returned yet.
- `●` marks a ticket whose log changed in the last minute. `!` marks a `running` or `qc-gate` ticket whose log has been silent for over 10 minutes, or that has no log.
- A `needs-human` row shows the first line of its reason. A `pr-open` row shows how its last session ended.
- The last 8 lines of `factory/logs/watch.log` follow the table, when a watcher has run.
- `q` quits. A number opens that ticket in `follow`. `q` there comes back to `top`.

`factory/run.sh top --once` prints one frame and exits. So does `top` when its output goes to a pipe. `--width <columns>` sets the width of that frame. Narrow terminals drop the PR column first, then the line, the gate round, the elapsed time, the cost and the time since the action.

### follow

```
factory/run.sh follow T-013
factory/run.sh follow T-013 --from-start
```

A live stream of one ticket log, like `tail -f`. Each event is one line: the time, the agent in its own color, and what happened. The agent launches with its task, each tool call, the agent reports with their first line, the gate verdicts and the session result with its cost:

```
23:34:29  reviewer   launched: Review T-013 round 1
23:34:31  security   launched: Security check T-013 round 1
23:34:32  qa         launched: QA T-013 round 1
23:34:35  qa         Bash: npm test
23:34:36  security   finished: security: PASS
23:34:43  qa         finished: qa: PASS
23:34:45  reviewer   finished: reviewer: PASS
23:34:53  po         launched: PO acceptance T-013
23:35:01  po         finished: po: ACCEPT
```

- Without `--from-start` it prints the last 30 events, then follows.
- It stops at the session's result line, so it also prints a finished log and exits. `--follow` keeps watching for the next session of the ticket, as after a rerun.
- It also stops when the ticket no longer runs and its log has been quiet for a minute.
- A failed tool call or a denied one prints its first line. Tool results never print.
- `follow retro-T-012` follows a retro session.

### monitor

```
factory/run.sh monitor
```

With tmux, `monitor` opens the tmux session `factory-monitor-<project folder>`, or attaches to it when it runs. `factory-<project folder>` belongs to `console`. The first pane runs `top`. Each `running` or `qc-gate` ticket gets a `follow` pane. A small loop in the session's second window, `panes`, reads the tickets every 3 seconds. It opens a pane when a ticket starts and closes it when the ticket leaves `running` and `qc-gate`. A pane you close stays closed while its ticket runs. `q` in `top` ends the session. Detach with Ctrl-b d, and run `monitor` again to come back.

Without tmux, `monitor` prints one line with the install command and runs `top`. Install tmux:

- macOS: `brew install tmux`
- Debian and Ubuntu: `sudo apt install tmux`
- Fedora: `sudo dnf install tmux`

### How it reads the logs

- A ticket log is the `stream-json` output of `claude -p`. Each run appends a session to it.
- The main session launches agents with the Agent tool. A subagent's events carry `parent_tool_use_id`, the id of that Agent call. Its report is the tool result of the same call.
- `top` keeps a file offset per log and reads only the new bytes, so a redraw stays cheap with many tickets.
- A partial last line waits for its newline. A line that is no JSON, such as a warning on stderr, prints as `stderr`. Unknown event types print nothing. A line over 16 MiB is skipped.
- Logs from older plugin versions work: the `Task` tool name, subagent events without a launch line, and several sessions in one log.

### Limits

- The cost column is `cost_usd` of the ticket. The usage hook updates it when an agent finishes, so the main session's share arrives at its end.
- Today's spend counts the `usage.csv` rows that finished today, local time.
- The tests ran `top`, `follow` and `monitor` against recorded logs and a fake `tmux`. See the CHANGELOG for what a live run must still prove.

## The inbox

When the factory stops for a person, `/factory:inbox` settles it in one conversation. Before, the person read the ticket's YAML, decided, edited the ticket by hand, rebased the branch and reran `run.sh`.

```
/factory:inbox            every item that waits for you
/factory:inbox T-002      one ticket
```

- It runs `factory/run.sh inbox --json` and takes the items most urgent first: tickets that need a person, PRs to review, blocked tickets, then spending caps.
- For each item it shows at most five plain lines: what happened, why, the question, the factory's advice, and the cost against the budget. It asks one question with the AskUserQuestion tool. The advice comes first. The person can also type an answer or a question.
- It carries out the answer only through `factory/run.sh`. `doctor --fix` repairs an environment cause, after the card showed what it changes. `split` moves criteria that no command can test into a new ticket. `resume` gives the ticket a budget and a note that tells the next session what to do. `review` prints the review pack. For a local PR the inbox shows `factory/run.sh approve <id>`, which the person runs in a terminal. The project settings deny it in a claude session.
- It never merges, pushes, rebases or commits, and never edits a ticket file. `tests/skills.test.mjs` checks the skill text for this, and `tests/inbox-contract.test.mjs` checks that `run.sh inbox --json` prints what the skill reads.
- At the end it runs `factory/run.sh status` and `factory/run.sh digest`, and shows each automatic merge with its revert command. A running watcher picks up the resumed tickets at its next tick. Without one, it tells the person to start `factory/run.sh watch` in a terminal.
- With nothing waiting, it says so and shows the health block.

### Example

T-002 stopped with "budget reached". qa had failed in round 1 for two reasons. The sandbox could not read a TLS test key committed in the repository, so the test command failed. AC3 asked for a browser check that no command runs.

```
> /factory:inbox

1 item waits for you: 1 needs a decision.
Checking the environment first. This runs the project's commands and takes a few minutes.

T-002 "Show the upload status on the dashboard" stopped: budget reached.
Why: qa failed in round 1. The tests could not read test/helpers/tls/localhost.key in the sandbox, and AC3 needs a browser check that no command runs.
Question: should the ticket get more budget?
Advice: let sessions read committed test keys, move AC3 to its own ticket, resume at 5 USD.
Spent: 1.87 of 3.00 USD, gate round 1 of 3.

T-002: how should the factory go on?
  1. Fix, split, resume (Recommended)
     doctor --fix lets sessions read committed test keys. AC3 moves to a new ticket that waits for you. T-002 resumes at 5 USD.
  2. Resume at 5 USD only
     The key stays unreadable, so qa fails again.
  3. Leave it for now
  4. Other: type your answer

> 1

doctor: sessions can read the committed test key test/helpers/tls/localhost.key.
split: T-005 holds AC3 and waits for you. It depends on T-002.
resume: T-002 is ready at 5.00 USD.

The watcher picks up the resumed tickets at its next tick.
```

The commands behind answer 1:

```
factory/run.sh doctor --fix
factory/run.sh split T-002 --criteria AC3 --title "Upload status shows in the browser" --status needs-human --reason "Question: AC3 needs a browser, and no command runs browser tests. How should it be checked? Recommended: Add a browser test command that starts the app per slot, then set the ticket ready. Other options: Check it by hand after T-002 merges and close the ticket."
factory/run.sh resume T-002 --budget 5 --note "doctor fixed the test key read. AC3 moved to T-005. Cover the page wiring with component tests, then rerun the QC gate."
```

### Untestable criteria at intake

`/factory:new` checks every acceptance criterion against what the environment can test before it writes a ticket. It reads the commands in `factory/config.json` and, when it exists, `factory/logs/doctor.json`. A criterion that needs a browser, a device, a manual sign-off, an external system or a service the test command does not start is flagged in the confirmation step. The person keeps it and names the command that tests it, moves it to a follow-up ticket marked `needs-human`, or drops it. The follow-up ticket carries a `Question: ... Recommended: ... Other options: ...` line and shows up in the inbox. T-002's browser criterion would have been flagged there, before any budget went into it.

### Limits

- The inbox needs the runner commands `inbox`, `resume`, `split`, `review` and `doctor`. With an older `run.sh`, it asks for `/factory:init --upgrade`.
- A ticket that a split creates waits for the next inbox, so one pass asks nothing twice.
- The tests check the skill text, not a live conversation. See the CHANGELOG for what a live run must still prove.

## Models

| Tier | Model | Agents |
|---|---|---|
| Large | `claude-opus-5-5` | architect, planner, coder |
| Small | `claude-sonnet-5-5` | reviewer, security, qa, po |

## Assumptions

- The marketplace lives at `artefacttech/artefactsea`. Its name is `artefactsea`, so the install ID is `factory@artefactsea`.
- The version lives only in `plugins/factory/.claude-plugin/plugin.json`. The marketplace entry has no version, because two copies produce a mismatch warning.
- The pilot project is `artefacttech/pilot-repo`, a receipts API built for this purpose.
- Third-party skills come only from the source repositories in `SOURCES.md`, never from copies installed on a developer machine.
- Factory headless sessions load project settings only (`--setting-sources project,local`). A developer's own plugins and hooks stay out of ticket runs.
- Sequential runs also use a worktree, one ticket at a time. In the main checkout, a coder's `git add -A` would sweep `factory/usage.csv` and `factory/BOARD.md` into the ticket branch.
- The ticket main session runs on `claude-sonnet-5-5` (`main_model` in `factory/config.json`). It coordinates and copies verdicts. The coding and judgment happen in the agents.
- Permissions are split. `templates/settings.json` holds the project-wide rules from B4. `templates/session-settings.json` holds the rules that apply only during ticket runs, because they would otherwise block `/factory:init --upgrade` and `/factory:retro` in interactive sessions.
- Force pushes are allowed only as `git push --force-with-lease origin factory/*`, so a stale ticket can update its PR after a rebase. Pushes to the default branch and `+refspec` pushes are denied.
- Plugin agents preload skills by their `factory:` names. A probe on Claude Code 2.1.339 showed that plain names load as well.
- The usage hook reads the token counts in transcript files, which the Claude Code docs call internal. `factory/run.sh report` compares its totals with the `total_cost_usd` each session reports, so a format change shows up as a difference.

## Differences from FACTORY_BUILD.md

Each one follows the current Claude Code documentation or a fault the proof runs found.

| Area | Guide | This plugin | Why |
|---|---|---|---|
| Manifest | `owner` in plugin.json | `author`; `owner` only in marketplace.json | The manifest has no `owner` field |
| Permissions | One list in `templates/settings.json` | Project rules in `templates/settings.json`, ticket-run rules in `templates/session-settings.json` | "During ticket runs" rules would block `/factory:init --upgrade` and `/factory:retro` |
| Trust | Not covered | `run.sh` copies the project's rules into each session's `--settings` | Headless sessions in an untrusted folder ignore project allow rules |
| Force push | All force pushes denied | `git push --force-with-lease origin factory/*` allowed | A stale ticket must update its PR after a rebase |
| Gate agents | Review the diff | Read `factory/logs/<id>-round<N>.diff` | They have no Bash, so they cannot run `git diff` |
| qa | "Run the test command" | Bash, limited by `guard.sh` to the test, fast test, targeted test, typecheck and lint commands and read-only commands | Agent tool lists cannot narrow Bash |
| Project files | B2.2 | Adds `factory/config.json`, `factory/session-settings.json`, `factory/audits/` | Scripts need the commands; B7.6 writes audits |
| Hooks | `guard.sh`, `usage.sh` | Same entry points, logic in `guard.mjs` and `usage.mjs` | Hook input is JSON; Node is already required |
| usage.csv | 10 columns | Adds `agent_id`, `cache_create_1h`, `cost_usd` | Reruns replace their row; 1-hour cache writes cost more |
| Usage source | Transcripts | Transcripts, plus a sweep of killed subagents and a cross-check with `total_cost_usd` | The transcript format is undocumented; a budget stop kills subagents before they report |
| Worktrees | `../factory-worktrees/<id>` | `../factory-worktrees/<repository>/<id>` | Projects in the same parent folder collided on T-001 |
| Sequential runs | Main checkout | A worktree, one ticket at a time | `git add -A` would commit factory state into the ticket |
| Retro | Main checkout | Its own worktree | The main checkout keeps its runtime files |
| Commands in skills | Variables | Literal values | Permission rules match the literal text; `$VAR` commands are denied |
| Main session model | Not set | `claude-sonnet-5-5` | It coordinates; the agents do the work |
| /factory:init | Runs anywhere | Interactive session only | Headless sessions cannot approve writes under `.claude/` |
| Vendor mode | Relative marketplace path | Relative path written by hand | `claude plugin marketplace add` stores an absolute path |
| ticket-splitting source | `to-issues` | `to-tickets` | Upstream merged `to-issues` into `to-tickets` |
| Timestamps | Each agent records its start and end | `usage.sh` writes agent rows on SubagentStart and SubagentStop; the main session writes only `rebase` and `pr` | A budget stop left T-001 without gate end times and a po row |
| Slot databases | Create and remove a database per slot | `slot_setup_command` and `slot_teardown_command` in `factory/config.json`, with `{slot}` and `{port}` | One mechanism for any database; file databases inside the worktree need neither |
| CodeGraph tools in agents | Tool names | `mcp__codegraph__*` | One rule covers all 8 tools and survives renames between versions |
| Secret files | `.env*` denied except the worktree's own env file | That env file is denied too | Agents never need it; tests load it through the test command |
| Bash write leaks | Scope guard on edits and writes (B4) | Ticket sessions also run Bash in Claude Code's OS sandbox, the `sandbox` block of `templates/session-settings.json`. Commands and the programs they start write only in the worktree, the ticket file, `factory/logs` and the temp folders, reach only the npm, PyPI and Go registries, and cannot retry outside the sandbox. `"sandbox": false` in `factory/config.json` turns it off. The commit guard and `run.sh` run a ticket's install and tests in a sandbox of their own, `factory/confine.mjs` | The guard and the permission rules read only the command text, so `sed -i`, `node -e` or a test could write anywhere and read secret files |
| Git host | `gh` or `glab` (B4, B8) | One adapter, `factory/run.sh pr`, for GitHub, GitLab, Bitbucket, Azure DevOps and Gitea. Agents and skills never call a host CLI or API | Projects live on more hosts than GitHub and GitLab, and one adapter keeps the no-merge rule in one place |
| Gate round limit | The main session sets `needs-human` when `loop_count` reaches 3 (B6) | Also enforced in code: the guard hook denies a fourth coder launch, and `run.sh` stops a session that ends at `loop_count` 3 and refuses to restart such a ticket | The model counted the rounds itself, and no proof run reached 3, because the coder stops early on a failure it cannot fix |
| /factory:init check | Check that the plugin is enabled | No separate check | The command exists only while the plugin is enabled |
| Promotion | A5: the retro opens a promotion PR | The retro prints the commands (B6.7) | B6.7 step 4: a person checks the draft for client data first |
| Orchestration | A person runs `run.sh` and `/factory:retro` after each merge (B8) | `run.sh watch`: a fixed loop that reconciles sessions after a crash, checks merges, pulls the main checkout, routes PR feedback back to the ticket, starts retros through `run.sh retro` and fills free slots, within a daily spending cap | `run.sh` stopped at "no startable ticket left", and every merge, CI failure and review comment needed a person to rerun it |
| Merging | A human merges every PR (A5, B8) | `run.sh approve` merges a local PR with one command, after a test run on the merge result. The merge policy, off by default, lets `run.sh watch` merge what passes fixed rules, with the host's own merge on every git host. No agent and no session can merge | The person asked for an autopilot: every merge was a set of hand-typed git commands, and a clean PR waited for a person who only clicked |

## Known limits

The Bash sandbox in ticket sessions (`"sandbox": true`, the default):

- It covers Bash commands and the programs they start. Claude's file tools follow the permission rules. Hooks run outside it. The commit guard's test run and the merge-result test execute code the coder wrote, so they run in a sandbox of their own, `factory/confine.mjs`, per `confine_tests`: see "The tests of a ticket branch run in a sandbox".
- That sandbox limits writes, not reads. An install gets any host: on macOS Seatbelt cannot filter by host name, and on Linux `bwrap` keeps the host network for installs and tests alike. An install script can send what it reads, such as `~/.npmrc` or `~/.aws`, to any host, as it could before. The Linux backend was not run: no Linux machine took part in the tests.
- Without a sandbox tool under `"confine_tests": "prefer"`, and always under `"off"`, the commit guard's and `approve`'s test runs can write anywhere you can. The reading-side check then catches a change to the gate evidence, `factory/config.json` and `factory/run.sh` only.
- With `"sandbox": false` the session's own Bash commands run without any sandbox: every test command the session runs can write the gate evidence directly. `confine_tests` still covers the commit guard and `run.sh`, but the gate evidence of such a project is only as strong as the guard's reading of command text.
- The slot setup and teardown commands run without a sandbox in the ticket's worktree. A command that reads files there runs what the ticket wrote.
- The CodeGraph and Context7 MCP servers start with `npx` in the ticket's worktree, outside the sandbox. `npx` prefers a matching package in the worktree's `node_modules`, which the session can write.
- `"session_bash": "sandbox"`, the default, sets `autoAllowBashIfSandboxed`: a Bash command the sandbox holds runs without an allow rule. The deny rules, the guard hook and the sandbox's write list and network allowlist still bound it. `"session_bash": "allowlist"` keeps one allow rule per command, as in 1.4. The allow rules for the test commands, which the doctor proposes, stay in both modes: qa and the commit guard read them.
- It denies writes to the git files `run.sh` later uses outside it: the main repository's `hooks`, `config`, `HEAD`, `index` and `packed-refs`, the base branch ref, the other worktrees' git folders, and the worktree's own `.git` file. Claude Code opens the whole git folder to a linked worktree, so without these a session could plant a hook or a config that `run.sh` runs unsandboxed, or move the base branch.
- It blocks only the secret files that a `Read` deny rule names. The project rules name `.env*`, `*.pem`, `*.key`, `~/.ssh`, `~/.aws`, `~/.azure`, `~/.git-credentials`, `~/.config/gh`, `~/.config/glab-cli` and `~/.config/tea`. Other credential files, such as `~/.npmrc` or `~/.netrc`, stay readable. A test that loads the slot's `.env` reads nothing inside the sandbox.
- `git push` to `factory/*` and `<FACTORY_HOME>/factory/run.sh pr ...` run outside the sandbox, through `excludedCommands`. Only the bare command with the absolute path matches: a compound such as `run.sh pr view ...; echo $?`, a relative path or a `$FACTORY_HOME` path stays sandboxed and fails. The guard hook denies such a command before it runs and tells the session to run it alone. Inside the sandbox, git's credential helpers cannot read the credentials. A git hook that a project keeps in the worktree, for example through husky's `core.hooksPath`, runs unsandboxed during that push.
- A `git fetch` inside the session cannot authenticate to a private repository, and a rebase inside it cannot write `.claude/`. So sessions never fetch or rebase. `run.sh` fetches before each session and rebases a stale ticket before its session starts. A rebase that stops on conflicts stays in progress for the coder to finish. When the base moves during a session, the session marks the ticket stale and `run.sh` rebases it on the next run.
- Claude Code keeps a command with a quoted name sandboxed even when `excludedCommands` lists it. The ticket skill writes the board command without quotes. `run.sh` also refreshes `BOARD.md` every `FACTORY_WATCH_SECONDS` while a session runs.
- `sandbox_env` moves the npm, uv and Go build caches to the temp folder. Tools that keep other state in the home folder, such as Gradle, fail. On macOS, `run.sh` sets `"allowLocalBinding": true` so tests can start a server on localhost. That also lets sandboxed commands reach any service listening on localhost, and an unauthenticated one, such as a debugger, can act for them outside the sandbox. Set `"sandbox_local_binding": false` in `factory/config.json` when the tests need no port.
- Only the hosts in `allowedDomains` answer: the npm, PyPI and Go registries. No git host is among them, so a dependency fetched from a git URL fails inside the sandbox. A private registry or a test that calls another host needs its host in `factory/session-settings.json`. Repository settings cannot widen the sandbox, because `"allowUnsandboxedCommands": false` passed with `--settings` makes it admin-required. `/factory:init --upgrade` replaces that file, so record such changes.
- The proxy checks host names only. A script can still send data to an allowed registry host.
- On Linux and WSL2 the sandbox needs `bubblewrap` and `socat`. With `failIfUnavailable`, a session that cannot start the sandbox exits at once, and the ticket goes to `needs-human`.
