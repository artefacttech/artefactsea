# Common patterns to flag

Code examples for the `code-review` skill. Each pattern shows a problem, its usual severity, and the fix.

## N+1 query (Python, Django ORM)

Severity: `major`. One query runs per row, so the page slows down as the table grows.

```python
# Bad: N+1 query
for user in users:
    print(user.profile.name)  # Separate query per user

# Good: Prefetch related
users = User.objects.prefetch_related('profile')
```

## Missing effect dependency (TypeScript, React)

Severity: `major`. The effect keeps the first `userId` and shows stale data after it changes.

```typescript
// Bad: Missing dependency in useEffect
useEffect(() => {
  fetchData(userId);
}, []);  // userId not in deps

// Good: Include all dependencies
useEffect(() => {
  fetchData(userId);
}, [userId]);
```

## SQL injection (Python)

Severity: `blocker`. User input becomes part of the SQL text.

```python
# Bad: SQL injection risk
cursor.execute(f"SELECT * FROM users WHERE id = {user_id}")

# Good: Parameterized query
cursor.execute("SELECT * FROM users WHERE id = %s", [user_id])
```

## Provenance

- Source repository: https://github.com/getsentry/skills
- Source path: `skills/code-review/SKILL.md`, section "Common Patterns to Flag"
- Commit: `a582c51ee29d0f35e6ac321340796f77d43da733` (default branch `main`)
- Licence: Apache License 2.0, Copyright 2025 Functional Software, Inc. dba Sentry. Text in `licenses/getsentry-skills-LICENSE`.
- Date copied: 2026-12-08
- Changes: This file is modified from the source. The code examples are unchanged. Moved into a separate file. Added a heading, a severity and a one-line reason per pattern.
- Adopted from the artefactsea factory plugin 1.5.0 (commit 84aa978) on 2026-12-10: inputs and outputs changed from the factory ticket to the Orca story file.
