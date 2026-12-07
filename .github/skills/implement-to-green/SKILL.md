---
name: implement-to-green
description: Implements requested functionality against existing failing tests and runs the test suites. Use after test-first coverage exists or when the user asks to make failing tests pass.
---

# Implement behavior to pass tests

1. Read `AGENTS.md`, the relevant tests and implementation, and related Nest modules. Treat the requested behavior and tests as the specification; inspect the actual call paths before editing.
2. Reproduce the relevant failure with the narrowest test command. Distinguish failures caused by missing behavior from failures caused by test setup or unrelated existing issues.
3. Change application implementation to satisfy the behavior with the smallest coherent change. Keep request handling in Nest controllers and business logic in injectable providers; register controllers and providers in the owning module and import feature modules through `AppModule`. Prefer Nest's standard return-value response handling.
4. Do not delete, skip, weaken, or rewrite tests merely to obtain a passing result. If tests contradict each other or the requested behavior, stop and explain the conflict rather than silently changing the specification.
5. Run the focused tests, then run `pnpm test`, `pnpm test:e2e`, `pnpm lint`, and `pnpm build` when relevant and practical. Fix failures caused by the implementation; report unrelated pre-existing failures separately.
6. Keep unrelated behavior and files unchanged. Add or change production dependencies only when required by the requested behavior, using pnpm.

Finish by summarizing the implementation and the validation results, including any test command that still fails and why.
