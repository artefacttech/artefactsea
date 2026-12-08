# Local stack

This folder holds the dependencies a developer starts for local runs and integration tests.

- Put them in `local/compose.yaml`: databases, queues, stubs of outside systems.
- `make up` starts them. `make test-integration` runs against them.
- Each stub is a deployable named `<source>-stub` in `services.json`.
- Seed data comes from `db/seeds/`. It is synthetic. It holds no customer or real person data.
