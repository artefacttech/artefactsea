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
