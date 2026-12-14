# Repository Guidelines

This file is the single source of truth for AI agents and contributors working in Vemetric (`CLAUDE.md` imports this file).

## Overview

Vemetric is an open-source web and product analytics platform built as a monorepo using Turborepo and Bun. It provides real-time analytics, behavior tracking, custom event tracking, and powerful filtering mechanisms.

## Architecture & Project Structure

### Runnable Services (`apps/`)

- `apps/app`: Vite SPA + Hono API server (port `4000` in dev; Vite dev server with `@hono/vite-dev-server` via `bunx --bun vite`) — single deployable web app + API service.
- `apps/hub`: Bun + Hono event ingestion service (`/e` for events, `/i` for user identification).
- `apps/worker`: Background job processor using BullMQ and Redis.
- `apps/bullboard`: Queue monitoring dashboard.
- `apps/health-check`: Service health monitoring.
- `apps/e2e`: Playwright end-to-end tests.

### Shared Packages (`packages/`)

- `packages/common`: Shared utilities and types.
- `packages/database`: PostgreSQL/Prisma models and migrations (users, projects, organizations, billing).
- `packages/clickhouse`: ClickHouse client, migrations, and time-series analytics schema (events, sessions, devices, page views).
- `packages/queues`: BullMQ job queue abstractions.
- `packages/email`: Transactional email handling.
- `packages/logger`: Centralized logging with Pino (Axiom integration).
- `packages/eslint-config`: Shared ESLint configurations.
- `packages/tsconfig`: Shared TypeScript configuration presets.

Root configs include `turbo.json`, `.env.example`, and `docker-compose.yml` for local services (Docker containerization supported).

### Data Layer & Stack

- **Data stores**: PostgreSQL (relational data via Prisma), ClickHouse (high-volume time-series analytics), Redis (caching and BullMQ job queues).
- **Key technologies**: Bun, React 19 + TypeScript + Vite + Chakra UI v3, Hono + tRPC + Better Auth, TanStack Query + Valtio, TanStack Router, Zod throughout the stack, BullMQ + Redis, Pino + Axiom.
- **Core flow**: Hub collects events (`/e`, `/i`) -> Worker processes via BullMQ queues -> Stored in ClickHouse -> Queried by `app` via tRPC/API and rendered with TanStack Query.
- **Monorepo**: Use workspace dependencies (`workspace:*`) for internal packages.

## Risk Tiers & High-Blast-Radius Paths

Classify every change by the **highest** risk tier it touches. If a change spans multiple tiers (e.g., frontend UI + billing route), treat the entire change as the higher tier.

### Tier 1 — High Blast Radius (explicit flag, automated tests, and human line-by-line review required)

- **Auth, permissions, and org/project isolation**:
  - `apps/app/src/backend/routes/organization.ts`, `projects.ts`, `api-keys.ts`, `account.ts`, `oauth.ts`
  - Better Auth configuration (`apps/app/src/backend/utils/auth.ts`) and tRPC auth/permission procedures (`apps/app/src/backend/utils/trpc.ts`)
  - Public API and MCP auth/isolation middleware (`apps/app/src/backend/api/middleware/auth.ts`, `project.ts`, `rate-limit.ts`, `apps/app/src/backend/mcp/oauth.ts`)
- **Billing, quotas, and Paddle webhooks**:
  - `apps/app/src/backend/routes/billing.ts`, `paddle.ts`
  - Usage, quota, and retention enforcement (`apps/app/src/backend/utils/billing.ts`, `usage.ts`, `paddle.ts`, `retention.ts`)
- **Event ingestion pipeline**:
  - `apps/hub/**`
  - `apps/worker/src/ingestion/**`
- **Database schemas and migrations**:
  - `packages/database/prisma/**`
  - `packages/clickhouse/migrations/**`
- **Public API contracts and privacy/GDPR boundaries**:
  - Public API contracts, schemas, and OpenAPI definitions (`apps/app/src/backend/api/**`)
  - Cookieless tracking, IP handling, and PII boundaries across ingestion, storage, and exports

### Tier 2 — Medium Risk (review plan, query/data shape, and tests)

- Analytics and dashboard backend routes (`apps/app/src/backend/routes/dashboard.ts`, `events.ts`, `filters.ts`, `funnels.ts`, `globe.ts`, `users.ts`, `saved-filters.ts`)
- ClickHouse queries and aggregations (`packages/clickhouse/src/**`)
- Funnels, MCP tools (`apps/app/src/backend/mcp/**`), and background workers (`apps/worker/src/workers/**`, `apps/worker/src/email-sequences/**`)

### Tier 3 — Low Risk (verify behavior)

- Frontend UI tweaks, styling, copy, isolated refactors, documentation, and non-runtime changes.

## Build, Test, and Development Commands

Use Bun and Turborepo from the repo root:

```bash
bun install                 # Install workspace dependencies
bun dev                     # Start all services except health-check (app on port 4000)
bun run build               # Build all apps and packages
bun lint                    # Run ESLint across the monorepo (max warnings: 0)
bun run tsc                 # Typecheck all apps and packages
bun run test                # Run unit tests across all packages
bun run test:integration    # Run integration tests (app, hub)
bun run e2e                 # Run Playwright E2E tests
bun run e2e:ui              # Run Playwright E2E tests in UI mode
bun run format              # Format ts/tsx/md files with Prettier
```

Run tests for a single workspace with `cd apps/<app> && bun run test` or `bun --filter <workspace> test`.

## Coding Style & Naming Conventions

- TypeScript is the default across the stack; keep types strict and explicit.
- Formatting uses Prettier (`bun run format`) for `ts`/`tsx`/`md`.
- Linting uses the shared ESLint config with `--max-warnings 0`.
- Test files are colocated and named `*.test.ts` or `*.test.tsx` (`*.integration.test.ts` for integration tests).

## Testing Guidelines

- **Unit tests**: Vitest across all packages (with React Testing Library + jsdom for the frontend).
- **Integration tests**: `bun run test:integration` (or `bun --filter app test:integration`, `bun --filter hub test:integration`).
- **Ingestion state integration tests** (`apps/worker`, `packages/clickhouse`): require `INGESTION_STATE_TESTS=1`, disposable ClickHouse and PostgreSQL databases named `vm_concurrency_test_*` (with migrations applied), and the test Redis on port `16389` (`docker compose --profile test up -d redis-test`); pass `CLICKHOUSE_DB`, `DATABASE_URL`, and `REDIS_URL` accordingly. These tests clear their tables.
- **Ingestion tools** (`scripts/ingestion`): compare two versions' analytics results, load test, and benchmark queries; see its README.
- **E2E tests**: live in `apps/e2e` and run via Playwright (also run automatically in CI on every PR).
- Prefer adding tests alongside the feature or bug fix, matching existing patterns.

## Definition of Done (Before Handoff)

Before finishing a task or opening a PR:

1. **Always run** `bun lint`, `bun run tsc`, and `bun run test` and confirm they pass.
2. **Run relevant integration tests** whenever touching backend routes, `apps/hub`, `apps/worker`, or `packages/clickhouse` (and ingestion state integration tests when touching ingestion state or ClickHouse concurrency behavior). If local backing services are unavailable, explicitly note what could not be run.
3. **Tier 1 test requirement**: Changes touching Tier 1 paths **must** add or update automated tests covering the changed behavior (e.g., auth/tenant isolation, quota/webhook handling, ingestion invariants, or API contract guarantees).
4. **Never weaken tests**: Do not relax assertions, delete failing tests, or skip checks just to make CI pass. If an existing test changes because requirements legitimately changed, call it out explicitly in the handoff.

## Review-Ready Handoff / PR Summary

Keep every handoff and PR description scannable so reviewers can focus where it matters most (aligned with `.github/PULL_REQUEST_TEMPLATE.md`):

- **Risk tier**: `Tier 1`, `Tier 2`, or `Tier 3` — explicitly list any Tier 1 paths touched (or `None`).
- **What changed & why**: Concise summary of the change and key design decisions.
- **Verification**: Exact commands and tests actually run, plus new/updated tests added.
- **Needs human eyes**: The specific files, functions, or edge cases that warrant human review — focus on the highest-risk spots (or `None` for straightforward Tier 3 changes).

## Commit & Pull Request Guidelines

- Commit messages are short, descriptive, and often sentence case (e.g., "Add configurable key prefix for avatar storage").
- PRs should include a clear description, risk tier, verification steps, and link to any relevant issues.
- First-time contributors must sign the CLA at `license/CLA.md`.

## Security & Configuration Tips

- Use `.env.example` as the template for local configuration.
- Report vulnerabilities following `SECURITY.md` rather than opening public issues.
