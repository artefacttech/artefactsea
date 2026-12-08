# factory plugin

The factory turns a request into tickets and runs each ticket through a production line: feature, small task or bug fix. Every line ends at one QC gate. Reviewer, security and QA check the work in parallel, then the product owner accepts or rejects it. The agent opens a PR. A human merges it. After the merge, a retro adds tests and notes to the project memory.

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

`/factory:init --upgrade` compares `factory/VERSION` with the installed plugin, shows the CHANGELOG entries in between, refreshes `factory/run.sh`, the ticket template, `prices.json` and `session-settings.json`, and adds new permission rules. It leaves memory, tickets, the archive, usage and `repo-conventions` untouched, and opens a PR.

## Test a change before release

Point a project at your working copy instead of the installed plugin:

```
FACTORY_PLUGIN_DIR=/path/to/artefactsea/plugins/factory factory/run.sh sequential
```

`run.sh` passes `--plugin-dir` to each ticket session and allows reads in that folder.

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
| `run.sh pr view <branch or PR URL>` | `{"url","state","number"}`, state `OPEN`, `MERGED` or `CLOSED`. Exit 1 and no output when there is no PR |
| `run.sh pr comments <branch or PR URL>` | One block per review comment: `[author] file:line` or `[author]`, then the text |
| `run.sh pr repo` | What the adapter read from the config and the origin URL, for checks |

Exit 2 means a usage, configuration or host error, with the reason on stderr. The merge check in `run.sh sequential`, `parallel` and `status` uses the same adapter.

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
- **Credentials**: https://git-scm.com/docs/git-credential. The adapter sets `GIT_TERMINAL_PROMPT=0` and an empty `GIT_ASKPASS`, so a missing credential fails at once instead of waiting for input.

Known limits of the adapter:

- No adapter ran against a real account. The tests use fake `gh`, `glab` and `az` programs and a local server that fakes the Bitbucket and Gitea APIs.
- The `az devops invoke` area `git` and resource `pullRequestThreads` are not in the documentation. `pr comments` on Azure stays unproven until it runs against a real organization.
- `az repos pr create` takes the description one line per argument. The adapter escapes a line that starts with `-` and has no space, and shortens a description over 4000 characters. That limit comes from the Azure DevOps web form, not from the REST documentation.
- Bitbucket Cloud API tokens: git takes the Bitbucket username with the token, and the REST API takes the Atlassian account email or a Bearer token. The adapter sends Basic auth first and retries with Bearer on HTTP 401. A credential with the user `x-token-auth` or `x-bitbucket-api-token-auth` goes as Bearer at once.
- The Bitbucket Cloud spec does not list the `q` filter for the pull request list. The adapter sends it, falls back to the full list on HTTP 400, and always checks the branch itself.
- Bitbucket Data Center project and repository tokens work with Bearer. Its documentation contradicts itself on Basic auth with `x-token-auth`. Project keys go out in upper case.
- Forgejo is treated as Gitea. No Forgejo server was tested. A Gitea review comment's `position` is printed as its line number.
- `gh` and `glab` lists stop at 100 PRs per branch and 100 comments. The REST adapters read at most 50 pages.
- An ssh remote on a self-hosted host needs `git_host_url`. The REST adapters need an HTTPS credential in git's helper even when git pushes over ssh. A helper that stores credentials per path (`credential.useHttpPath`) is asked without a path.
- `tea` is archived, and its pull request aliases were not checked. The project rules deny every `tea pr`, `tea pull` and `tea pulls` command, and `gt pr merge` for its successor (https://about.gitea.com/products/tea/).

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
| qa | "Run the test command" | Bash, limited by `guard.sh` to the test and lint commands and read-only commands | Agent tool lists cannot narrow Bash |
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
| Bash write leaks | Scope guard on edits and writes (B4) | Ticket sessions also run Bash in Claude Code's OS sandbox, the `sandbox` block of `templates/session-settings.json`. Commands and the programs they start write only in the worktree, the ticket file, `factory/logs` and the temp folders, reach only the npm, PyPI and Go registries, and cannot retry outside the sandbox. `"sandbox": false` in `factory/config.json` turns it off | The guard and the permission rules read only the command text, so `sed -i`, `node -e` or a test could write anywhere and read secret files |
| Git host | `gh` or `glab` (B4, B8) | One adapter, `factory/run.sh pr`, for GitHub, GitLab, Bitbucket, Azure DevOps and Gitea. Agents and skills never call a host CLI or API | Projects live on more hosts than GitHub and GitLab, and one adapter keeps the no-merge rule in one place |
| Gate round limit | The main session sets `needs-human` when `loop_count` reaches 3 (B6) | Also enforced in code: the guard hook denies a fourth coder launch, and `run.sh` stops a session that ends at `loop_count` 3 and refuses to restart such a ticket | The model counted the rounds itself, and no proof run reached 3, because the coder stops early on a failure it cannot fix |
| /factory:init check | Check that the plugin is enabled | No separate check | The command exists only while the plugin is enabled |
| Promotion | A5: the retro opens a promotion PR | The retro prints the commands (B6.7) | B6.7 step 4: a person checks the draft for client data first |

## Known limits

The Bash sandbox in ticket sessions (`"sandbox": true`, the default):

- It covers Bash commands and the programs they start. Claude's file tools follow the permission rules. Hooks run outside it, the commit guard's test run included.
- It blocks only the secret files that a `Read` deny rule names. The project rules name `.env*`, `*.pem`, `*.key`, `~/.ssh`, `~/.aws`, `~/.azure`, `~/.git-credentials`, `~/.config/gh`, `~/.config/glab-cli` and `~/.config/tea`. Other credential files, such as `~/.npmrc` or `~/.netrc`, stay readable. A test that loads the slot's `.env` reads nothing inside the sandbox.
- `git push` to `factory/*` and `<FACTORY_HOME>/factory/run.sh pr ...` run outside the sandbox, through `excludedCommands`. Only the bare command with the absolute path matches: a compound such as `run.sh pr view ...; echo $?`, a relative path or a `$FACTORY_HOME` path stays sandboxed and fails. The guard hook denies such a command before it runs and tells the session to run it alone. Inside the sandbox, git's credential helpers cannot read the credentials. A git hook that a project keeps in the worktree, for example through husky's `core.hooksPath`, runs unsandboxed during that push.
- A `git fetch` inside the session cannot authenticate to a private repository, and a rebase inside it cannot write `.claude/`. So sessions never fetch or rebase. `run.sh` fetches before each session and rebases a stale ticket before its session starts. A rebase that stops on conflicts stays in progress for the coder to finish. When the base moves during a session, the session marks the ticket stale and `run.sh` rebases it on the next run.
- Claude Code keeps a command with a quoted name sandboxed even when `excludedCommands` lists it. The ticket skill writes the board command without quotes. `run.sh` also refreshes `BOARD.md` every `FACTORY_WATCH_SECONDS` while a session runs.
- `sandbox_env` moves the npm, uv and Go build caches to the temp folder. Tools that keep other state in the home folder, such as Gradle, fail. On macOS, `run.sh` sets `"allowLocalBinding": true` so tests can start a server on localhost. That also lets sandboxed commands reach any service listening on localhost, and an unauthenticated one, such as a debugger, can act for them outside the sandbox. Set `"sandbox_local_binding": false` in `factory/config.json` when the tests need no port.
- Only the hosts in `allowedDomains` answer: the npm, PyPI and Go registries. No git host is among them, so a dependency fetched from a git URL fails inside the sandbox. A private registry or a test that calls another host needs its host in `factory/session-settings.json`. Repository settings cannot widen the sandbox, because `"allowUnsandboxedCommands": false` passed with `--settings` makes it admin-required. `/factory:init --upgrade` replaces that file, so record such changes.
- The proxy checks host names only. A script can still send data to an allowed registry host.
- On Linux and WSL2 the sandbox needs `bubblewrap` and `socat`. With `failIfUnavailable`, a session that cannot start the sandbox exits at once, and the ticket goes to `needs-human`.
