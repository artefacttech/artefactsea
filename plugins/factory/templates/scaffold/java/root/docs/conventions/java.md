# Java profile (draft)

This profile is a draft. No production project has proven it yet. The standard check prints its results as warnings and never fails a gate on them. Confirm each row when the project adopts Java, and record the choices in an ADR.

| Item | Rule |
|---|---|
| Toolchain | Java 21, from `.java-version` at the repository root. Gradle with the Kotlin DSL |
| Install | `gradle wrapper` once, then `./gradlew build`. Gradle dependency locking writes `gradle.lockfile`: run `./gradlew dependencies --write-locks` and commit it |
| Source root | `<package>/src/`. `build.gradle.kts` sets it. Tests live in `<package>/src/test/` |
| Packages | `modules.<feature>.<ring>`, `shared.<area>`, `entrypoints.<deployable_snake>`. The entrypoint folder keeps the deployable's name with `-` |
| File names | PascalCase per class, `^[A-Z][A-Za-z0-9]*\.java$` |
| Public entry of a module | the package's public classes. The rest stays package-private |
| Ports | interfaces in `application/ports/`, one per file |
| Boundary linter | ArchUnit `ArchRule` tests in `src/test/architecture/` |
| Lint and format | Checkstyle or Spotless. Not configured yet |
| Type check | the compiler |
| Validation at boundaries | Jakarta Bean Validation |
| Tests | JUnit. Unit tests are `*Test.java` |
| Integration marker | `*IT.java`. `make test-integration` runs them |
| Context propagation | the framework's request scope |
| Money | `BigDecimal` |
| Generated code | none yet. `make gen` says so |

## Tasks

| Task | Command in the package |
|---|---|
| `make lint` | compile, then the ArchUnit tests |
| `make test` | `gradle test` |
| `make test-integration` | `gradle integrationTest` |

Run the deployable with its variables set: `{{PROD_UPPER}}_ENV=local {{PROD_UPPER}}_SERVICE={{DEPLOYABLE}} {{PROD_UPPER}}_VERSION=0.0.0 gradle run`.
