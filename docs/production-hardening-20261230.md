# Editor production hardening — 2026-12-30

## Database rollout (before the application deploy)

Apply `db/operations/20261230_editor_projects_lockdown.sql` using the database owner/migration role. It is idempotent and preserves configured limits on reapplication. The application deliberately fails closed (`unavailable`) if the reservation RPC is absent or inaccessible; no paid plan, voice-over, or BGM request is sent.

The migration removes direct browser mutations of `editor_projects`, retains authenticated owner-only SELECT, and preserves service-role access. It also adds service-managed daily attempt limits and an atomic reservation RPC. Attempts are not refunded after provider errors or uncertain outcomes.

Default per-user UTC-day limits in `public.editor_harness_limits`:

- `plan`: 30
- `vo`: 15
- `bgm`: 15

An administrator can update `daily_limit` for an action using the database owner or service role. Zero disables that action. Counters are independent per user/action/UTC date and coordinated across server processes. Suspended profiles and banned/deleted auth accounts are denied before reservation/provider dispatch.

Run `db/tests/editor-projects-lockdown.sql` with psql against a disposable database containing the app schema. The test runs in a rolled-back transaction and reapplies the migration twice. It verifies grants, RLS ownership, denied browser writes, account denials, daily caps, and configurable limits.

## Dependency advisories

The lockfile patches all high/critical advisories reported by `bun audit` during this change:

- Undici 6.29.2 for the direct dependency and Docker SDK (parent-scoped override; newer JSDOM retains its own compatible Undici).
- `ws` 8.23.0 override.
- JSDOM 31.3.0, which uses patched `parse5` 8.1.1 or newer. CI uses Node 24.

Four lower-severity advisory records remain in the audited development/build dependency graph: three moderate (`esbuild` development-server exposure and `semver` 6/7 range parsing) and one low (`minimatch` cache-key weighting). They are not high/critical exceptions. Keep development servers inaccessible to untrusted clients; resolve these separately with compatible upstream tooling updates. Re-run `bun audit` as advisory data changes.

## Verification scope

No live paid providers are called by the unit tests. SQL verification can be performed in isolated PostgreSQL; it does not apply the migration to production. A push to `main` triggers the existing deploy workflow, which now type-checks and lints before build/deploy. The SQL migration is not automatically applied by that workflow.
