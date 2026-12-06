---
name: tests-only
description: Writes or updates tests for requested functionality before implementation. Use when the user asks for test-first work, a failing test, or behavior coverage without production-code changes.
---

# Write tests before implementation

1. Read the relevant source, nearby tests, `AGENTS.md`, and Vitest configuration. Derive test cases from the user's requested behavior; do not invent unspecified business rules.
2. Add or update tests only. Do not edit application source, configuration, dependencies, documentation, or other non-test files. Keep test data inline where practical; any necessary fixture must live alongside the tests.
3. Use the repository's existing Vitest and Nest testing patterns. Unit tests use `*.spec.ts`; e2e tests use `*.e2e-spec.ts`. Preserve Node ESM import conventions, including `.js` extensions on relative TypeScript imports.
4. Assert externally observable behavior and meaningful edge cases, not implementation details. Keep the tests focused on the requested feature.
5. Run the smallest relevant test command, for example `pnpm exec vitest run src/path/to/feature.spec.ts`. Confirm new tests fail because the requested behavior is not implemented, rather than because of a broken test or setup.
6. If the behavior is too ambiguous to write meaningful assertions, ask for clarification instead of choosing a business rule.

Stop after the test-only change is validated. Report the test files changed, the command run, and the expected failing behavior. Do not implement the feature in this skill.
