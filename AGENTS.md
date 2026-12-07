# Copilot instructions

## Project shape

This is a pnpm-managed NestJS 12 application using TypeScript ESM. `src/main.ts` bootstraps `AppModule`, which currently registers only an empty `AppController`; warehouse stock behavior has not been implemented yet. `csv/stocks.csv` is semicolon-delimited stock data and is not currently consumed by the application.

As stock-update features are added, keep HTTP routing in controllers and put stock processing and other business logic in injectable providers. Register each feature's controllers and providers in its Nest module, then import that module into `AppModule`. Prefer Nest's standard return-value response handling over directly using Express response objects.

Use the official NestJS guidance for [modules](https://docs.nestjs.com/modules), [providers and dependency injection](https://docs.nestjs.com/providers), and [controllers](https://docs.nestjs.com/controllers).

Use the [Wildberries API information documentation](https://dev.wildberries.ru/en/docs/openapi/api-information) as the reference for Wildberries API details.

## Commands

Use pnpm. CI uses Node.js `22.22.3` and pnpm `10.27.0`.

| Purpose | Command |
| --- | --- |
| Install dependencies | `pnpm install` |
| Build | `pnpm build` |
| Start | `pnpm start` |
| Start with watch mode | `pnpm start:dev` |
| Lint source and tests | `pnpm lint` |
| Format source and tests | `pnpm format` |
| Run unit tests | `pnpm test` |
| Run one unit spec | `pnpm exec vitest run src/app.controller.spec.ts` |
| Run one named unit test | `pnpm exec vitest run src/app.controller.spec.ts -t "test name"` |
| Run e2e tests | `pnpm test:e2e` |
| Run one named e2e test | `pnpm exec vitest run --config vitest.config.e2e.ts test/app.e2e-spec.ts -t "test name"` |
| Run coverage | `pnpm test:cov` |

CI installs with `pnpm install --frozen-lockfile`, runs unit and e2e tests, then builds.

## Code and test conventions

- TypeScript is strict and uses Node's `NodeNext` module resolution. Include `.js` extensions in relative TypeScript imports (for example, `import { AppModule } from './app.module.js'`).
- Nest controllers and providers use decorators and constructor injection; register providers in the owning module so Nest can resolve them.
- Unit tests use `*.spec.ts`; e2e tests use `*.e2e-spec.ts`. Vitest globals are enabled, and the e2e suite uses `vitest.config.e2e.ts`.
- Oxlint runs type-aware checks over `src/` and `test/`; floating promises are errors.
- Prettier uses single quotes and trailing commas.
