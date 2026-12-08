# Browser checks for criteria in a web UI

> Modified file. Adapted from `skills/webapp-testing/` in https://github.com/anthropics/skills at commit `c82f95bc9d46711013adb11f692bcd915f559ce0`, Copyright 2026 Anthropic, PBC, licensed under the Apache License 2.0. Changed for the factory plugin on 2026-12-08: every browser check runs as an end-to-end test inside the project's test command. The provenance block at the end lists the changes. Licence text: `plugins/factory/licenses/anthropics-skills-LICENSE`.

Read this file only when the `repo-conventions` skill says the product has a web UI, and a criterion or edge case concerns what a user sees or does in a browser.

## The constraint

- The qa agent runs the project's test command and read-only commands. A hook blocks everything else.
- So qa never writes a Playwright script, never runs `python` or a helper script, never starts a dev server, and never runs `playwright install`. The settings also deny `npx`.
- A browser check exists only as an end-to-end test file in the suite, run by the test command. Examples: `e2e/receipts.spec.ts` with Playwright Test, or `tests/e2e/test_receipts.py` with pytest and the Playwright plugin.
- The coder writes that test. qa reads it, runs it through the test command, and judges it.
- A UI criterion without such a test is a `major` finding. The fix names the test file to add, the user steps and the assertion.
- When the suite has no browser test runner, the browser binaries are missing, or the test command does not run the browser tests and no argument to it selects them, qa reports a `blocker`. A person adds the runner or the browsers to the worktree set-up, or extends the test command in `factory/config.json` and `repo-conventions`. qa installs nothing.

## How the suite starts the server

The source skill started servers with a helper script: start each server, poll its port until it accepts connections, run the automation, then stop the servers. In the factory the test runner owns that lifecycle.

- Playwright Test: a `webServer` entry in `playwright.config` with the start command, the port, `reuseExistingServer: false` and a timeout. One entry per server when the product has a backend and a frontend.
- pytest: a session fixture that starts the server, polls the port, yields, and stops the server at teardown. The example below follows the source helper step by step.
- The port comes from the worktree's env file (`PORT`). A hard-coded port such as 5173 or 3000 collides when three worktrees run at once. A hard-coded port is a `major` finding.

## Decision tree for a browser test

```
Criterion in the UI -> Is the page static HTML?
    ├─ Yes -> The test loads the file with a file:// URL.
    │         Selectors come from the HTML file.
    │
    └─ No (dynamic web app) -> The runner starts the server, then the test:
          1. Navigates and waits until the page is ready.
          2. Finds elements by role, label, text or test id.
          3. Performs the user's action.
          4. Asserts the visible result the criterion names.
```

## What qa checks in each browser test

1. **It waits before it inspects.** Inspecting the DOM of a dynamic app before it finishes loading gives flaky results. The test waits with `page.wait_for_load_state("networkidle")`, with `page.wait_for_selector(...)`, or with auto-waiting assertions such as `expect(locator).to_be_visible()` in Python or `await expect(locator).toBeVisible()` in TypeScript.
2. **It uses descriptive selectors.** Role, label, text, test id or a stable CSS id. A chain of positional selectors is a `minor` finding.
3. **It asserts the outcome the criterion names**: the text shown, the number of rows, the URL, a disabled button, an error message. A test that only checks that the page loaded does not map to the criterion.
4. **It runs headless Chromium** and leaves browser start and close to the runner.
5. **It checks the console** when the criterion or `repo-conventions` asks for a clean console. The test collects console messages of type `error` and asserts that there are none.
6. **It writes screenshots and traces to the runner's output folder**, such as `test-results/`. Never to `/tmp` or another path outside the worktree.
7. **It uses local dummy data.** No live accounts and no external services.

## Running the browser tests

- The full run of the test command includes the browser tests when the suite is set up as above.
- To see one browser test alone, append its file path or name filter to the test command, when the runner accepts it.
- Read a failure from the runner output: the failing step, the locator and the expected and received values. Report it as a `blocker` with the test file and line.

## Examples

pytest with the Playwright plugin. This fixture follows the source helper `with_server.py`: start, poll the port, run, stop.

```python
# tests/e2e/conftest.py
import os
import socket
import subprocess
import time

import pytest


@pytest.fixture(scope="session", autouse=True)
def server():
    port = int(os.environ["PORT"])
    process = subprocess.Popen(["npm", "run", "start"])
    deadline = time.time() + 30
    while time.time() < deadline:
        try:
            socket.create_connection(("localhost", port), timeout=1).close()
            break
        except OSError:
            time.sleep(0.5)
    else:
        process.terminate()
        raise RuntimeError(f"server did not start on port {port}")
    yield f"http://localhost:{port}"
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
```

A dynamic page, with element discovery turned into assertions and console capture:

```python
# tests/e2e/test_dashboard.py
from playwright.sync_api import Page, expect


def test_dashboard_link_opens_the_dashboard(page: Page, server):
    errors = []
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.goto(server)
    page.wait_for_load_state("networkidle")
    page.get_by_role("link", name="Dashboard").click()
    expect(page.get_by_role("heading", name="Dashboard")).to_be_visible()
    assert errors == []
```

A static HTML file:

```python
# tests/e2e/test_contact_form.py
import os

from playwright.sync_api import Page, expect


def test_contact_form_shows_confirmation(page: Page):
    page.goto("file://" + os.path.abspath("public/contact.html"))
    page.fill("#name", "Test User")
    page.fill("#email", "test@example.com")
    page.click("button[type='submit']")
    expect(page.locator("#result")).to_have_text("Thank you")
```

Playwright Test in TypeScript:

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

const port = Number(process.env.PORT);

export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: `http://localhost:${port}`, headless: true },
  webServer: { command: 'npm run start', port, reuseExistingServer: false, timeout: 60_000 },
});
```

```ts
// e2e/dashboard.spec.ts
import { test, expect } from '@playwright/test';

test('dashboard link opens the dashboard', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  expect(errors).toEqual([]);
});
```

Run Playwright Test through a package script, such as `npm test`. The factory settings deny `npx`.

## Provenance

- Source repository: https://github.com/anthropics/skills (default branch `main`)
- Source path: `skills/webapp-testing/SKILL.md`, `skills/webapp-testing/scripts/with_server.py`, `skills/webapp-testing/examples/element_discovery.py`, `skills/webapp-testing/examples/static_html_automation.py`, `skills/webapp-testing/examples/console_logging.py`
- Commit: `c82f95bc9d46711013adb11f692bcd915f559ce0`
- Licence: Apache-2.0, Copyright 2026 Anthropic, PBC (`skills/webapp-testing/LICENSE.txt`; the repository has no root licence and no NOTICE file). Full text in `plugins/factory/licenses/anthropics-skills-LICENSE`.
- Date copied: 2026-12-08
- Changes: Kept the decision tree, the reconnaissance-then-action pattern, the networkidle pitfall, descriptive selectors, headless Chromium and console capture. Moved every browser check into an end-to-end test file that the project's test command runs, because the qa agent may run only that command. Moved the server lifecycle of `with_server.py` into the test runner (`webServer` or a pytest fixture) and took the port from the worktree's env file. Removed the instruction to run the helper script as a black box, the ad hoc Python scripts, writes to `/tmp` and `/mnt/user-data`, and any browser install. Rewrote the three examples as pytest and Playwright Test files. Added the checks qa applies to each browser test and the severities for missing or unrunnable browser tests.
