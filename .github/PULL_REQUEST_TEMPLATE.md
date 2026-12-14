## Risk Tier

- [ ] Tier 1 — High blast radius (auth/permissions/isolation, billing/quotas/Paddle, ingestion, DB schemas/migrations, public API contracts/privacy)
- [ ] Tier 2 — Medium risk (analytics/dashboard routes, ClickHouse queries, funnels, MCP tools, background workers)
- [ ] Tier 3 — Low risk (UI tweaks, styling, copy, isolated refactors, docs)

<!-- If Tier 1, list the exact Tier 1 paths touched: -->

**Tier 1 paths touched:** None

## What Changed & Why

<!-- Brief summary of what this PR does and why -->

Closes # <!-- optional issue number -->

## Verification

<!-- Exact commands/tests actually run and tests added or updated -->

- [ ] `bun lint`, `bun run tsc`, and `bun run test` pass
- [ ] Relevant integration tests run (`bun run test:integration` / ingestion state tests, if applicable)
- [ ] Automated tests added or updated (required for Tier 1 changes)

## Needs Human Eyes

<!-- List the specific files, functions, or decisions that warrant human review — focus on the highest-risk spots (or "None") -->

<!-- Screenshots (if applicable): -->
