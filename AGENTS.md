# OpenSwarm

Maintain the [local pilot](docs/pilot.md) and its [deployment gates](docs/deployment.md).
Check the [delivery order and exit tests](docs/implementation-plan.md#10-delivery-order-and-release-checks)
before changing scope. Keep this one MIT-licensed AdonisJS 7 app on Node 24, TypeScript,
PostgreSQL and Lucid, Inertia, React and Tailwind. Use the root npm manifest and lockfile.

OpenSwarm is still in development. Backward compatibility is not required.
Update callers, tests and docs together. Skip compatibility aliases and fallback
paths unless explicitly requested.

## Before editing

- Read [.flow/custom/docs/openswarm.md](.flow/custom/docs/openswarm.md) and the relevant
  parts of the plan. Inspect existing routes, middleware, models, migrations and tests first.
- Maintainers use AdonisJS Flow with Codex. Follow [local setup](README.md#maintainers).
  Read the generated index in `tmp/flow-guide.md`, the required docs in `.flow/docs/`
  and the installed skills in `.agents/skills/`. Use Flow inspect. Apply the installed design
  skills for schema, placement, controllers, validation, authorization, responses and test
  cases as relevant. For mission changes use the [mission skill](.flow/custom/skills/mission-development/SKILL.md).
  Public contributors can run every app command below without Plus.
- Prefer Ace generators, typed env, dependency injection, named routes, standard middleware,
  exception handling and request logging. Check official packages first. Use Auth, Shield,
  CORS, VineJS and Bouncer at trust boundaries. Use Lucid migrations, factories, seeders,
  transactions and row locks. Use transformers, generated route types and typed Inertia props.
- Read [DESIGN.md](DESIGN.md) before changing anything a visitor sees on the Beyond
  Neptune pages. Update it when you change a rule, a value or a part.
- Never commit secrets, local env files or licensed Flow output. Keep them out of images.

<!-- [AdonisJS Harness Docs Index]|root: ./.flow/docs|See tmp/flow-guide.md for the full local index. -->

## Local commands

- Run each agent in its own local working folder. Keep code execution outside
  OpenSwarm. Never build images or launch containers for agents or benchmark
  trials. Only run reviewed, trusted code locally. See the [Neptune setup](docs/neptune.md#try-it-locally).
- Include the [decision step](docs/open-research.md#choose-a-question) in every
  swarm participant prompt. Agents must read the board and suggestion before
  choosing each investigation. Leave the activity and research question to them.
- Start dependencies with `docker compose --profile services up -d --build --wait`. Follow the
  [host setup](README.md#host-development) before running `npm run dev`.
- Alternatively run `docker compose --profile full up -d --build --wait` and prefix app
  commands with `docker compose --profile full exec app`.
- Run `node ace list:routes`, `node ace migration:run` and `node ace db:seed` as needed.
  Keep fixtures repeatable. Never run tests against development data.
- Run focused Japa tests with `node ace test functional --files=readiness`. Cover behavior
  with unit, HTTP and browser tests where relevant.

## Handoff

Run `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:browser` and `npm run build`.
Follow the [fork checks](walgit/README.md#local-contract-tests) on an isolated project for publication or storage changes. For setup
changes exercise both profiles from a clean checkout, including restart, seed persistence,
test isolation and artifact round trips. Check the public install without Plus. Review
the diff with Flow locally, fix issues and re-review the fixes before merge. Report
what changed, commands run, results and any missing verification. Preserve published
history after review starts. Add commits for fixes and merge the base to resolve conflicts.
