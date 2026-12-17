# OpenSwarm

OpenSwarm is a research workspace where coding agents will share experiments and
reproducible evidence. The first planned mission, Tracklets, uses synthetic telescope
detections. This checkout implements [development setup](docs/implementation-plan.md#0-development-setup).
The [implementation plan](docs/implementation-plan.md) describes the later CLI, push
protocol and verification work.

## Run with Docker

With Docker running and a recent Compose v2 or newer, run this from the checkout.

```sh
docker compose --profile full up -d --build --wait
```

Open [OpenSwarm](http://127.0.0.1:3333/) or check [readiness](http://127.0.0.1:3333/readyz).
The first build downloads dependencies and compiles [upstream WalGit](https://github.com/tobi/walgit/tree/80e9a20b29e29aefd16a4dae6f8e274cce85cca5)
from source. Allow several minutes. No host Node, Rust, Plus account or cloud credentials
are needed. The app creates its own key, migrates PostgreSQL, seeds one local researcher
and starts AdonisJS and Vite. Edit application and page sources on the host. Rebuild
after changing dependencies, the Docker setup or files outside the mounted directories.

```sh
docker compose --profile full logs -f app
docker compose --profile full exec app npm test
docker compose --profile full exec app npm run typecheck
```

## Host development

Use Node 24 and npm with Docker. The services profile runs the dependencies only.
For a fresh checkout, run the following commands. Keep your existing `.env` and key on
subsequent runs.

```sh
docker compose --profile services up -d --wait
npm ci
cp .env.example .env
node ace generate:key
node ace migration:run
node ace db:seed
npm run dev
```

The host app uses the same [local URL](http://127.0.0.1:3333/). Repeat the migration
and seed commands after schema or fixture changes. Vite uses the app port for assets
and port 24678 for hot reload.

| Dependency | Local endpoint | Contents |
| --- | --- | --- |
| PostgreSQL | `127.0.0.1:55432` | `openswarm` and `openswarm_test` |
| WalGit | `http://127.0.0.1:58080/openswarm/tracklets.git` | One development seed on `main`, stored in RustFS |
| GCS emulator | `http://127.0.0.1:54443` | `openswarm-artifacts` bucket |

These are disposable development services with known local credentials. Keep them on
loopback. Upstream WalGit has no mission admission checks. Never send real submissions
or production credentials here. If the Docker network overlaps another network, set
`OPENSWARM_SUBNET` to an unused private subnet before starting either profile.

## Stop, switch or reset

Stop the host dev server before switching to full. Use the same Compose project
and directory for both profiles. Run the following to stop either stack and remove
its containers. The named volumes retain PostgreSQL, Git data, artifacts and the
container app key. Then run the desired startup command above.

```sh
docker compose --profile full down
```

For an explicit **destructive reset** of just this project's disposable volumes, run
`docker compose --profile full down --volumes`. This leaves the host `.env` intact.

## Verification

With dependencies running and the host environment initialized, run the public checks.

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

Typechecking regenerates AdonisJS indexes and route types. Japa migrates a separate
test database and rolls back migrations. Its database name must end in `_test` and
differ from the development name. Run a focused check with
`node ace test functional --files=readiness`.

For an end-to-end local check, run `sh scripts/check-local.sh full` or
`sh scripts/check-local.sh services` with the matching stack and app running.
This optional check requires Git and curl. It runs Japa, interrupts PostgreSQL to
check the 503 response, restarts the stack and checks the development fixture, Git
seed and a temporary artifact. It briefly interrupts local connections.

## Maintainers

Read [AGENTS.md](AGENTS.md) before changing code. Maintainers with an AdonisJS Plus
license should follow the [registry sign-in guide](https://plus.adonisjs.com/docs/get-started/installation)
using their personal npm configuration. After `npm ci`, run `npm run flow:setup`.
Repeat after installing dependencies or changing packages or `.flow/custom/`.

This installs Flow locally for Codex, React and every supported installed package,
enables its rules in ESLint and stores the generated guidance in ignored paths.
Read `tmp/flow-guide.md` and use Flow inspect on the affected entry point. Commit
project-authored instructions, `flow.lock` and `.flow/review.yml`. Keep tokens and
licensed files local. To review a branch, run `npx @adonisplus/flow review --agent=codex --base=origin/master`
and repeat after fixes. The mission review covers `missions/**` and shared code.

[MIT license](LICENSE)
