# Python profile

This profile applies the code standard to Python packages. `docs/conventions/code-standard.md` section 10 holds the same rows for every language.

| Item | Rule |
|---|---|
| Toolchain | Python 3.12 or later, from `.python-version` at the repository root |
| Install | `uv sync` in the package folder. It creates `.venv` and writes `uv.lock`. Commit `uv.lock`. CI runs `uv sync --locked` |
| Install without uv | `python3 -m venv .venv`, then `.venv/bin/pip install --group dev -e .` |
| Source root | `<package>/src/{{IMPORT_ROOT}}/`. Every folder has `__init__.py` |
| File names | snake_case, `^[a-z0-9_]+\.py$` |
| Imports | Relative imports inside the import root. Tests import the import root by name |
| Public entry of a module | `modules/<feature>/__init__.py` with `__all__` |
| Ports | `typing.Protocol` classes in `modules/<feature>/application/ports.py` |
| Boundary linter | import-linter contracts under `[tool.importlinter]` in `<package>/pyproject.toml` |
| Lint and format | ruff (lint and format) |
| Type check | mypy in strict mode |
| Validation at boundaries | pydantic. The config module reads the environment once at start |
| Tests | pytest in `tests/unit/`, files `test_<module>.py` |
| Integration marker | `@pytest.mark.integration`. Every test in `tests/integration/` gets it |
| Context propagation | `contextvars` |
| Money | `decimal.Decimal`, never `float` |
| Generated code | `make gen` writes `src/{{IMPORT_ROOT}}/generated/api.py` from `contracts/openapi.yaml` with datamodel-code-generator |

## Boundary contracts

| Contract | Rule |
|---|---|
| Rings | In each module, `interface` and `infrastructure` sit over `application`, which sits over `domain` |
| Domain and application | They import no shared code, entrypoint or generated code |
| Public entry | Modules and entrypoints import a module only through its `__init__.py` |
| Independence | Modules import no other module. List them one by one to let one module use another |
| Adapters | Only entrypoints import `shared/adapters/` |

## Tasks

| Task | Command in the package |
|---|---|
| `make lint` | `ruff format --check .`, `ruff check .`, `lint-imports`, `mypy` |
| `make test` | `pytest -m "not integration"`: unit tests and the shared test vectors |
| `make test-integration` | `pytest -m integration` |
| `make gen` | `datamodel-codegen` over the API description |

The tasks run the tools from `.venv/bin/`. Run the deployable with its variables set: `{{PROD_UPPER}}_ENV=local {{PROD_UPPER}}_SERVICE={{DEPLOYABLE}} {{PROD_UPPER}}_VERSION=0.0.0 .venv/bin/python -m {{IMPORT_ROOT}}.entrypoints.{{DEPLOYABLE_SNAKE}}.main`.
