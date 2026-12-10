# Contributing

The rules live in `docs/conventions/`. This page lists what a change needs.

## Branches

- Name a branch `<type>/<scope>-<short-description>`, lowercase with hyphens: `feat/{{FEATURE}}-first-rule`.
- Types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`, `revert`.

## Commits

- Write the title as `type(scope): subject`, at most 72 characters.
- The scope is a deployable without its prefix, or an area: `contracts`, `db`, `local`, `docs`, `ci`.
- The subject is imperative, does not start with an upper-case letter, and has no full stop at the end.
- A breaking change puts `!` after the scope and adds a `BREAKING CHANGE:` footer.

## Pull requests

- Squash-merge to a protected `main`.
- Change `contracts/` first when an HTTP, message or record shape changes. Run `make gen` and commit `generated/`.
- Add a new migration for a schema change. Never edit a merged migration.
- Update the brief in `docs/components/` when the behaviour changes.

## Before you push

Run these tasks. CI runs the same ones.

```
make lint
make test
make check-standard
```
