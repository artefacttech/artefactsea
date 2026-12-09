// ESLint for this package: typescript-eslint strict type-checked, and the boundary
// rules of the four rings with eslint-plugin-boundaries.
//   - domain imports only domain and the standard library;
//   - application imports the domain and the ports of its own module;
//   - infrastructure and interface import the application and domain of their own module,
//     shared/, generated/, and other modules through their index.ts;
//   - a module imports another module only through its index.ts;
//   - only entrypoints import shared/adapters/.
import { defineConfig } from "eslint/config";
import boundaries from "eslint-plugin-boundaries";
import tseslint from "typescript-eslint";

// Rings of one module are siblings under their module folder.
const sameModule = { relationship: { to: "sibling" } };
const ownRing = { relationship: { to: "child" } };
const index = "index.ts";

export default defineConfig(
  { ignores: ["node_modules/", "dist/", "coverage/", "src/generated/"] },
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["src/**/*.ts"],
    plugins: { boundaries },
    settings: {
      "boundaries/elements": [
        { type: "domain", pattern: "domain" },
        { type: "application", pattern: "application" },
        { type: "infrastructure", pattern: "infrastructure" },
        { type: "interface", pattern: "interface" },
        { type: "module", pattern: "src/modules/*" },
        { type: "adapters", pattern: "src/shared/adapters" },
        { type: "shared", pattern: "src/shared" },
        { type: "entrypoint", pattern: "src/entrypoints/*" },
        { type: "generated", pattern: "src/generated" },
      ],
    },
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          policies: [
            {
              from: { element: { type: "domain" } },
              allow: {
                to: { element: { type: "domain" } },
                dependency: sameModule,
              },
            },
            {
              from: { element: { type: "application" } },
              allow: {
                to: { element: { type: "domain" } },
                dependency: sameModule,
              },
            },
            {
              from: { element: { types: ["infrastructure", "interface"] } },
              allow: {
                to: { element: { types: ["domain", "application"] } },
                dependency: sameModule,
              },
            },
            {
              from: { element: { types: ["infrastructure", "interface"] } },
              allow: [
                { to: { element: { types: ["shared", "generated"] } } },
                {
                  to: { element: { type: "module", fileInternalPath: index } },
                },
              ],
            },
            {
              from: { element: { type: "module" } },
              allow: {
                to: {
                  element: {
                    types: [
                      "domain",
                      "application",
                      "infrastructure",
                      "interface",
                    ],
                  },
                },
                dependency: ownRing,
              },
            },
            {
              from: { element: { type: "shared" } },
              allow: { to: { element: { types: ["shared", "generated"] } } },
            },
            {
              from: { element: { type: "adapters" } },
              allow: {
                to: { element: { types: ["adapters", "shared", "generated"] } },
              },
            },
            {
              from: { element: { type: "entrypoint" } },
              allow: [
                {
                  to: {
                    element: { types: ["shared", "adapters", "generated"] },
                  },
                },
                {
                  to: { element: { type: "module", fileInternalPath: index } },
                },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "src/modules/*/domain/**/*.ts",
      "src/modules/*/application/**/*.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!\\.{1,2}/|node:)",
              message:
                "Domain and application code imports no outside package. Declare a port.",
            },
          ],
        },
      ],
    },
  },
);
