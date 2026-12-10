# Contract tests

Black-box tests of the running deployables. They are a separate project. They import no product code.

- They talk to the deployables over HTTP, the queue and the database only.
- They check the shapes in `contracts/` and the shared test vectors.
- Add a `tasks.mk` here with a `test` task. `make test-contract` runs it.
- `make up` and the deployables must run first.
