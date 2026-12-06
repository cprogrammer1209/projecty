# ProjectY

A personal, production-grade project management application modeled on **Zoho Projects** (including the 2026 "Infinity" release).

**Goals, in priority order:**
1. **Finish it.** Ship a complete, usable product, not a pile of half-built modules.
2. **Learn along the way:** multi-tenancy, microservices, event-driven design, Angular, and Spring Boot at production depth.

**Stack:** Angular (frontend) and Spring Boot microservices (backend). Four services: Platform, Work, Notification, and Automation. See [Architecture Overview](docs/04-architecture-overview.md).

---

## Get the code

The app repos (`frontend`, `admin-console`, `platform-service`, `work-service`) are git submodules, so clone with `--recurse-submodules`:

```bash
git clone --recurse-submodules https://github.com/cprogrammer1209/projecty.git
cd projecty
```

Already cloned without it? Run `git submodule update --init --recursive`. To pull the latest of everything later: `git pull --recurse-submodules && git submodule update --remote` (the second command moves each app to its newest `master`).

---

## Run locally

Prerequisites: Docker, Java 21, Node 22.

```bash
docker compose up -d                              # Postgres :5432, Mailpit :8025, Kafka :9092, Kafka UI :8088
cd platform-service && ./mvnw spring-boot:run     # Platform service :8081
cd work-service && ./mvnw spring-boot:run         # Work service :8082 (projects); start Platform first
cd frontend && npm start                          # Angular :4200
cd admin-console && npm start                     # Admin console :4300
```

| What | URL | Login |
|---|---|---|
| App | http://localhost:4200 | — |
| API docs | http://localhost:4500 | public (no login); static site in `api-docs/` |
| Admin console | http://localhost:4300 | `admin@projecty.local` / `projecty-admin-dev` (created at first start) |
| Platform health | http://localhost:8081/actuator/health | — |
| API docs (Swagger UI) | http://localhost:8081/swagger-ui.html | Authorize with a token from `/api/auth/login` |
| Work health | http://localhost:8082/actuator/health | — |
| Work API docs (Swagger UI) | http://localhost:8082/swagger-ui.html | Authorize with the same Platform token |
| Mailpit (local inbox) | http://localhost:8025 | — |
| Kafka (events, see [docs/07-events.md](docs/07-events.md)) | localhost:9092 | — |
| Redpanda Console (browse topics and messages) | http://localhost:8088 | — |

Local credentials are for development only. To reset all data: `docker compose down -v`.

### Everything in Docker

```bash
docker compose --profile apps up --build -d       # infrastructure plus platform-service, work-service, frontend, admin-console
```

Same URLs and ports as above (the Angular apps are served by nginx, which proxies `/api` and `/api/work`). Stop host-run copies first, because the ports are the same. Plain `docker compose up -d` still starts only the infrastructure.

### On Kubernetes (k3s)

The same images run on a k3s cluster (one or several servers) behind k3s's bundled Traefik gateway: `k8s/README.md` has the steps, `k8s/verify.sh` checks the whole stack end to end. The API is then at `http://<server-ip>` (the gateway, port 80). The earlier local kind setup is archived in `k8s-kind/`. The Angular apps are not in the cluster: run them with `ng serve` in `frontend/` and `admin-console/`: `API_GATEWAY_URL` (a shell variable or a `.env` file, see `.env.example`) is the gateway address the browser calls directly; `npm start` writes it into `public/config.json`. The services must allow the app's origin (CORS) and, for an app on another site, a `SameSite=None` refresh cookie (`k8s/overlays/codespace`). The Angular Docker images read the same variable when the container starts. It does not replace Compose; use one or the other, not both at once (memory).

## Branches, releases and production

- `PROJECTY_DEV` is where daily work happens. `PROJECTY_PRODUCTION` is the release branch.
- A pull request into `PROJECTY_PRODUCTION` builds the Docker image (no push). Merging it runs `.github/workflows/docker-publish.yml`, which pushes `<user>/projecty-<repo>:production` and `:<sha>` to Docker Hub. Each of the four app repos needs the secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`.
- Production runs from `compose.prod.yaml` (Codespace or any Docker host): `cp .env.prod.example .env`, fill it in, then `docker compose -f compose.prod.yaml pull && docker compose -f compose.prod.yaml up -d`. Add `--profile frontends` to serve the Angular apps from containers too.
- The frontends are hosted on Vercel. Each has a `vercel.json` that rewrites `/api` to the backend URL: replace `REPLACE-WITH-CODESPACE-NAME` with the Codespace name and make ports 8081 and 8082 public. A Codespace stops when idle and its URL changes if recreated, so treat it as staging.

Work has its own database, `work`. On a fresh volume `docker/postgres/init/01-create-work-db.sql` creates it; on an existing volume run `docker compose exec postgres psql -U projecty -d platform -c "CREATE DATABASE work"` once.

## Documentation map

Read these in order. Business requirements come first; technical design starts once they are agreed.

| # | Document | What it answers |
|---|---|---|
| 1 | [Product Vision & Scope](docs/01-product-vision.md) | Why we're building this, for whom, and what "complete" means |
| 2 | [Glossary](docs/02-glossary.md) | Shared domain vocabulary (portal, phase, layout, blueprint, etc.) |
| 3 | [Roadmap & Build Order](docs/03-roadmap.md) | 24 modules, 7 phases, release milestones, progress tracker |
| 4 | [Architecture Overview](docs/04-architecture-overview.md) | The 4-service decision and module-to-service mapping (technical detail comes later) |
| 5 | [Business Requirements](docs/requirements/README.md) | One requirements document per module: user stories, rules, acceptance criteria |
| 6 | [Implementation Plan: M0](docs/05-implementation-plan.md) | Decisions taken and the vertical slices to build M0 |
| 7 | [Architecture](ARCHITECTURE.md) + [ProjectY additions](docs/06-backend-architecture.md) | Mandatory code structure for every Spring service and new feature |

## Current status

- [x] Feature map collected (Zoho Projects feature set)
- [x] Build order agreed (24 steps, 7 phases)
- [x] Service decomposition agreed (4 services)
- [ ] Business requirements reviewed and signed off (Phase 0 continues alongside implementation)
- [x] Identity: own auth in Platform (Keycloak considered and dropped)
- [x] Scaffolded: `frontend/` (Angular 20), `platform-service/` (Spring Boot 4.1, Java 21)
- [x] Slice 0: dev environment (Docker Compose with Postgres, Mailpit)
- [x] Slice 1: backend auth (signup, verify, login, refresh, logout, reset) and first portal
- [x] Slice 2: Angular auth screens (sign in, sign up, verify, reset, create portal, portal picker)
- [x] Slice 2b: Admin console (`admin-console/`) with audited support impersonation
- [x] Slice 3: Tenant isolation, portal settings, personal time zone, app shell with portal switcher
- [x] Slice 4: Users and profiles (invites, 4 system profiles, permissions, deactivation)
- [ ] **Slice 5: Audit and events** (audit everything, outbox) ← *next*. See the [Implementation Plan](docs/05-implementation-plan.md)

## Working agreement

- **Requirements before code.** Each module's requirements doc is reviewed before its technical design starts.
- **Tiers keep scope honest.** Every feature is tagged `MVP`, `V1`, or `LATER`. Build `MVP` across Phases 0–1 first; see the [roadmap](docs/03-roadmap.md#release-milestones).
- **Cross-cutting definition of done** applies to every module after Phase 0: permission-checked, emits domain events, writes audit entries, triggers notifications where relevant, and is searchable where relevant.
