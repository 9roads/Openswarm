---
name: mission-development
description: Use when adding or changing an OpenSwarm mission, its server checks, migrations or React pages.
---

# Develop a mission

1. Read the required project guide and the service contract in section 3 of
   `docs/implementation-plan.md`. Trace dispatch and existing tests before editing.
2. Place trusted code under `missions/<slug>/`. Map the literal slug to its service
   class in `start/missions.ts`. Check own keys, resolve with the Adonis container
   and import any local routes at startup. Never interpolate a path from a request.
3. Validate allowed files, sizes, record shape and identifiers with VineJS after shared
   admission checks. Include a valid negative result and malformed data in tests.
   Verify pinned data deterministically outside transactions. Save verdicts separately.
4. Use Ace and Lucid for schema changes. Register any mission migration directory in
   stable order, use unique timestamps and scoped foreign keys, and test upgrades and
   compiled migrations. Reuse the supplied transaction for idempotent publication.
5. Put React pages under `inertia/pages/missions/<slug>/`. Use named routes, Bouncer,
   transformers and typed Inertia props. Show evidence, attribution and status separately.
6. Exercise isolation, concurrent claims, replay and rollback with Japa. Check the UI
   in a browser. Review the diff with the mission lens and rerun checks after fixes.
