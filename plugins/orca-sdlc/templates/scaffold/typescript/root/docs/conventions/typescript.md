# TypeScript profile

This profile applies the code standard to TypeScript packages. `docs/conventions/code-standard.md` section 10 holds the same rows for every language.

| Item | Rule |
|---|---|
| Toolchain | Node 24, from `.nvmrc` at the repository root. Node runs the `.ts` files directly |
| Install | `npm install` in the package folder. Commit `package-lock.json`. CI runs `npm ci` |
| Source root | `<package>/src/` |
| File names | kebab-case, `^[a-z0-9]+(-[a-z0-9]+)*(\.int)?(\.test)?\.tsx?$`. UI components are PascalCase in a `components/` folder |
| Imports | Relative imports carry the `.ts` extension. Type-only imports use `import type` |
| Public entry of a module | `modules/<feature>/index.ts` |
| Ports | interfaces in `modules/<feature>/application/ports.ts` |
| Boundary linter | eslint-plugin-boundaries in `<package>/eslint.config.mjs` |
| Lint and format | typescript-eslint strict type-checked, Prettier |
| Type check | `tsc --noEmit` with `strict` |
| Validation at boundaries | Zod. The config module parses the environment once at start |
| Tests | Vitest. Unit tests in `tests/unit/` or next to the code, named `*.test.ts` |
| Integration marker | `*.int.test.ts`. `make test-integration` runs them |
| Context propagation | `AsyncLocalStorage` |
| Money | a decimal library (decimal.js or big.js), never `number` |
| Generated code | `make gen` writes `src/generated/api.ts` from `contracts/openapi.yaml` with openapi-typescript |

## Versions

TypeScript stays on 5.9 until typescript-eslint and openapi-typescript support a newer major.

## Tasks

| Task | Command in the package |
|---|---|
| `make lint` | `npm run format:check`, `npm run lint`, `npm run typecheck` |
| `make test` | `npm test`: unit tests and the shared test vectors |
| `make test-integration` | `npm run test:integration` |
| `make gen` | `npx openapi-typescript` over the API description |

Run the deployable with its variables set: `{{PROD_UPPER}}_ENV=local {{PROD_UPPER}}_SERVICE={{DEPLOYABLE}} {{PROD_UPPER}}_VERSION=0.0.0 npm start`.
