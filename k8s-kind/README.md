> **Archived.** ProjectY now runs on k3s: see [../k8s/README.md](../k8s/README.md). This folder is the local kind setup, kept for reference.

# ProjectY on Kubernetes with kind (learning log)

A local cluster built one step at a time with [kind](https://kind.sigs.k8s.io) (Kubernetes inside Docker). Plain YAML, with Kustomize
(built into `kubectl`) to apply it. Nothing here replaces `compose.yaml`; this is a second way to run the same stack.

```
k8s-kind/
├── cluster/kind-config.yaml    the cluster: 1 control plane + 2 workers, localhost:8080 -> the ingress node
├── base/                       one folder per workload: mailpit, redis, postgres, kafka, platform, work, plus
│                               ingress.yaml (the gateway routes). The Angular apps are NOT in the cluster.
├── overlays/dev/               the variant for kind; `kubectl apply -k k8s-kind/overlays/dev` applies everything
├── ingress/traefik/            the gateway itself (own namespace): `kubectl apply -k k8s-kind/ingress/traefik`
├── addons/metrics-server/      CPU and memory numbers for `kubectl top` and the autoscaler
└── verify.sh                   end-to-end check through the gateway (sign up, project, task, cache, logout, 429)
```

From nothing to a running stack (a few minutes; nothing is built)
```
kind create cluster --config k8s-kind/cluster/kind-config.yaml
kubectl apply -k k8s-kind/ingress/traefik
kubectl apply -k k8s-kind/addons/metrics-server
kubectl apply -k k8s-kind/overlays/dev
k8s-kind/verify.sh                                  the API is now at http://localhost:8080 (see Step 9 for the Angular apps)
```
Platform and Work are not built here: their Deployments name the images that CI publishes to Docker Hub
(`yuvaraj1102003/projecty-platform-service:production` and `...-work-service:production`). Every push to `PROJECTY_PRODUCTION`
builds and pushes them (`docker-publish.yml` in each service repo), so the cluster runs what was last released. Kubernetes pulls
the image itself when a pod starts; `imagePullPolicy: Always` is used because `production` is a moving tag. To pin a release use
the `:sha-<commit>` tag. After a new release, `kubectl -n projecty rollout restart deploy/platform-service deploy/work-service`
pulls it. If the repositories were private the cluster would need an image pull secret.

Trying code that is not released yet: build it and point a Deployment at it for the test (a change you would not commit):
```
docker build --network host -t projecty/work-service:dev work-service
kind load docker-image projecty/work-service:dev --name projecty
kubectl -n projecty set image deploy/work-service work-service=projecty/work-service:dev
kubectl -n projecty patch deploy/work-service --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/imagePullPolicy","value":"IfNotPresent"}]'
```
`--network host` on `docker build`: during a build Docker hands the container your host's resolver, which on this machine
lists IPv6-only DNS servers the build network cannot reach, so Maven and npm fail with "Unknown host". Running containers
fall back to 8.8.4.4 and work, which made the failure confusing. The host network uses the working resolver. `kubectl apply -k
k8s-kind/overlays/dev` puts the Docker Hub image back.

Stop and start without losing anything: `docker stop projecty-control-plane projecty-worker projecty-worker2` and `docker start ...`.
Throw it all away: `kind delete cluster --name projecty`.

Everyday commands
```
kind create cluster --config k8s-kind/cluster/kind-config.yaml     create (takes about a minute)
kind delete cluster --name projecty                           delete everything and start over
kubectl kustomize k8s-kind/overlays/dev                            print what would be applied
kubectl apply -k k8s-kind/overlays/dev                             apply it
kubectl -n projecty get pods,svc                              what is running
kubectl -n projecty describe pod <name>                       why a pod is not Ready (read the Events at the bottom)
kubectl -n projecty logs deploy/<name>                        logs
kubectl -n projecty port-forward svc/<name> <local>:<port>    open a Service from your machine
```
`kubectl` talks to whichever cluster the current context points at (`kubectl config current-context` should say `kind-projecty`).
Note: kind installs a newer Kubernetes than the `kubectl` binary on this machine (v1.37 vs v1.34). Basic commands work; if one
behaves oddly, upgrade `kubectl`.

## Step 0: the cluster
- A **cluster** is a set of machines (**nodes**). The **control plane** decides, the **workers** run the containers.
  Here every node is a Docker container, so `docker ps` shows `projecty-control-plane`, `projecty-worker`, `projecty-worker2`.
- The port mapping in `kind-config.yaml` lets your machine reach the control-plane node on `localhost:8080` (used from Step 7).
- Pods get addresses from `10.244.0.0/16`; Services get virtual addresses from `10.96.0.0/12`.

## Step 1: Mailpit (the first workload)
- A **Pod** is one or more containers that run together. You rarely create one directly.
- A **Deployment** says "keep N copies of this pod running". It creates a **ReplicaSet**, and the ReplicaSet creates the pods.
  Delete a pod and the ReplicaSet makes a new one (about 2 seconds here). Change the image and the Deployment rolls pods one by one.
- **Labels** (`app: mailpit`) are tags. A **selector** picks objects by label. The Deployment finds its pods that way, and so does the Service.
- A **Service** is a stable name and virtual IP in front of the pods that are **Ready**. Inside the cluster it is just `mailpit`
  (full name `mailpit.projecty.svc.cluster.local`). This is the service discovery: pods come and go, the name stays.
- **Probes**: readiness decides whether a pod receives traffic, liveness decides whether it is restarted.
- **Requests and limits**: the scheduler reserves the request; a pod using more memory than its limit is killed.

Try it
```
kubectl -n projecty port-forward svc/mailpit 8025:8025      then open http://localhost:8025
kubectl -n projecty delete pod -l app=mailpit               watch a new one appear: kubectl -n projecty get pods -w
kubectl -n projecty scale deploy/mailpit --replicas=3       three pods behind the same Service name
kubectl -n projecty get endpoints mailpit                   the pod addresses the Service currently sends to
```

## Step 2: Redis
- A **ConfigMap** holds configuration as data. Here `redis.conf` is mounted as a file at `/etc/redis/redis.conf` through a
  **volume**, and the container is started with it (`maxmemory 128mb`, `volatile-lru`, nothing saved to disk: it is a cache).
- An **exec probe** runs a command in the container (`redis-cli ping`); exit code 0 means healthy.
- **ConfigMap changes do not restart pods.** Edit the file, `kubectl apply`, then `kubectl rollout restart deploy/redis`.
- Proof: `redis-cli -h redis config get maxmemory` from a throw-away pod printed `134217728` (128 MB), so the file was read.

## Step 3: Postgres
- A **Secret** is a ConfigMap for sensitive values. It is only base64, not encrypted: these are the local-only values from
  `compose.yaml`; real credentials come from a secrets manager, never from git.
- A **StatefulSet** is a Deployment for things that keep data: stable pod names (`postgres-0`) and one volume per pod, created
  from `volumeClaimTemplates`. A **PersistentVolumeClaim** asks for storage; the `standard` **StorageClass** (kind's local-path
  provisioner) creates the volume when the pod is first scheduled, and it stays on that node.
- A **headless Service** (`clusterIP: None`) has no virtual address; DNS returns the pod directly. StatefulSets need one.
- The init script (`CREATE DATABASE work`) is a ConfigMap mounted into `/docker-entrypoint-initdb.d`. It only runs when the
  data directory is first created, exactly like the Compose volume.
- Proof: both databases exist; a row written to `work` was still there after `kubectl delete pod postgres-0`.
- Postgres and Kafka are pinned to `projecty-worker` by a patch in `overlays/dev` (their volume lives on one node), which
  leaves `projecty-worker2` free to be drained in Step 8.

## Step 4: Kafka
- Same single-node KRaft broker as Compose. The one real change is the **advertised listener**: Kafka tells every client where
  to reconnect after the first contact. In Compose that was `localhost` or `kafka:29092`; here it is the pod's own DNS name
  `kafka-0.kafka.projecty.svc.cluster.local`, which works from every pod.
- `enableServiceLinks: false` on every pod. Kubernetes otherwise injects `KAFKA_PORT=tcp://10.96.x.x:9092` for a Service named
  `kafka`, and the Kafka image treats every `KAFKA_*` variable as broker configuration.
- `fsGroup: 1000` makes the volume writable for the image's user. A **startup probe** gives the broker up to 3 minutes before
  the readiness and liveness probes begin.
- Proof: from a pod of the same image, `kafka-broker-api-versions.sh --bootstrap-server kafka:9092` answered with the advertised
  name; a scratch topic was created and removed.

## Step 5: Platform
- **Images** come from Docker Hub: the Deployment's `image:` is the one CI publishes (`:production` = latest release,
  `:sha-<commit>` = a fixed build) and Kubernetes pulls it when a pod starts. Running unreleased code means building it and
  loading it into the nodes with `kind load docker-image` (see the top of this file).
- **Config** is the same set of environment variables as `compose.yaml`, split in a **ConfigMap** (hosts, issuer, flags) and a
  **Secret** (database user and password), both loaded with `envFrom`. Spring turns `SPRING_DATASOURCE_URL` into
  `spring.datasource.url`, so the application needed no change.
- `PROJECTY_TOKEN_ISSUER=http://localhost:8080` is the address users reach the gateway on. It is stamped into every token
  (`iss`) and Work checks it, so Platform and Work must use the same value.
- **Init containers** replace `depends_on`: the pod waits until Postgres and Kafka accept connections before the app starts.
- **Probes** use Spring Boot's `/actuator/health/liveness` and `/readiness`, which exist automatically on Kubernetes. Readiness
  decides whether the Service sends traffic; liveness decides whether the container is restarted.
- **Requests and limits**: 250m CPU and 384Mi are reserved for scheduling, 1Gi is the ceiling (the JVM uses 75% of it for heap).
- Proof: Flyway created the schema, `/.well-known/jwks.json` answered, the three Platform topics exist with 3 partitions each.

## Step 6: Work, with more than one pod
- A **Service** is the stable name and the discovery: it follows the pods that are **Ready**. `kubectl get endpointslice` shows the
  current list; scale up and the new pod appears when it turns Ready, scale down and it disappears.
- 60 requests to `work-service` from a pod were spread 26 / 34 over the two pods (counted from each pod's Tomcat access log, which
  is written to `/tmp` for exactly this purpose). Kubernetes balances per connection, not per request, so it is roughly even.
- Scaled to 3, the consumer group `work-service` gave each of the 3 partitions of `projecty.member` to a different pod. Kafka does
  that, not Kubernetes; with more pods than partitions the extra pods would sit idle.
- Work creates its own topics (`projecty.project`, `.task`, `.tasklist`, `.field`, `.layout`).

## Step 7: Traefik, the gateway
- An **Ingress** is a set of routing rules (a path or host goes to a Service). It does nothing alone; an **ingress controller**
  watches Ingress objects and does the routing. Traefik is the controller here, so it is the API gateway.
- **RBAC** controls what a program may do in the Kubernetes API. Traefik gets a ServiceAccount and a ClusterRole that allow it
  to read Ingresses, Services and **EndpointSlices** (the list of Ready pods behind each Service: this is how it discovers pods).
- kind has no cloud load balancer. The path from your browser is: `localhost:8080` -> published by the `projecty-control-plane`
  container to its port 80 (`kind-config.yaml`) -> `hostPort: 80` of the Traefik pod -> container port 8000. The Traefik pod
  needs a **nodeSelector** for the labelled node and a **toleration** for the control-plane **taint**.
- Routes (`base/ingress.yaml`): `/api/work` -> work-service, `/api` -> platform-service; the longer path wins. Nothing else is
  exposed: `/actuator` and `/.well-known/jwks.json` are not routed to a backend and answer 404 at the gateway (Work reads the
  keys over the cluster network).
- Dashboard (dev only): `kubectl -n traefik port-forward deploy/traefik 9000:8080`, then http://localhost:9000/dashboard/.
- Proof: `k8s-kind/verify.sh` passes 26 checks through the gateway: sign up with the mail read from Mailpit, sign in, the `py_refresh`
  cookie keeps `Path=/api/auth`, refresh, portal, the event reaching Work through Kafka, project and task, the second task read
  served from Redis, admin sign-in, logout ending the token in both services, and 429 after too many logins.
- A token lists the user's portals when it is issued, so after creating a portal you refresh it (the script does).
- Known local limit: kind's port mapping hides the real client address, so every request looks like one client and the
  per-client rate limit (10 logins a minute) counts all of them together. Real clusters keep the client address with
  `externalTrafficPolicy: Local` or a proxy protocol.

## Step 8: scaling and resilience
Changes: `maxUnavailable: 0` and `maxSurge: 1` (start a new pod and wait for Ready before stopping an old one), a `preStop`
sleep of 10 s (the gateway needs a moment to stop sending to a pod that is leaving) with graceful shutdown and a 45 s grace
period, **PodDisruptionBudgets** (at least one pod always available), Platform at 2 replicas (its signing key is stored in the
database, so both pods publish the same key), and a **HorizontalPodAutoscaler** for Work (2 to 3 pods, target 40% of the CPU
request, metrics-server with `--kubelet-insecure-tls` because kind's kubelets use self-signed certificates).

Drills. A loop sent `/api/me` (Platform) and a project read (Work), both authenticated, about 10 times a second through the gateway:
| Drill | Requests | Failures |
|---|---|---|
| Baseline, nothing disturbed | 114 | 0 |
| Delete one Work pod and one Platform pod | 920 | 0 |
| `rollout restart` of Work, then of Platform | 2400 | 0 |
| `kubectl drain projecty-worker2` (Platform, Work and Redis moved to the other worker) | 2068 | 0 |
- The HPA scaled Work from 2 to 3 on its own the first time a replacement pod started: a JVM uses several CPU cores while it
  starts, far above 40% of a 250m request. A deliberate load test (16 loops from 4 pods) took it to 3 within 15 seconds with the
  pods at 1 to 2 cores; it scaled back to 2 after a quiet minute. Lesson: JVM start-up bursts can trigger a scale-up, so
  production setups tune the target, the stabilisation windows or the startup behaviour.
- After `kubectl uncordon` nothing moves back by itself: Kubernetes only places pods when they are created. All pods stayed on
  `projecty-worker` until the next restart.

## Step 9: the frontends stay outside the cluster
Decision: the Angular apps are static files, so in a normal production they are hosted separately (a CDN or static host) and
the cluster runs only the API. They are not Deployments here. (An earlier version of this step ran them as nginx pods behind
the gateway, routed by host name; it worked, and was removed on purpose.)
- **What a frontend needs to know is one address: the gateway.** The Angular code calls relative `/api/...` paths, so a proxy or
  rewrite on the frontend's host forwards `/api` to the gateway. For `ng serve` that is `proxy.conf.json` in `frontend/` and
  `admin-console/`, which now holds one entry, `{"/api": {"target": "http://localhost:8080"}}`. The gateway decides Platform or
  Work by path, so the frontend does not know there are two services.
  ```
  cd frontend       && npx ng serve        # http://localhost:4200
  cd admin-console  && npx ng serve        # http://localhost:4300
  ```
  Consequence: `ng serve` now needs the gateway (the kind cluster) running. Services started with `mvnw` or Compose are no
  longer reached by `ng serve` directly, because 8081 and 8082 are no longer in the proxy file.
- **The backend needs to know the frontend's address too**, in one place: `PROJECTY_FRONTEND_URL` (`k8s-kind/base/platform/configmap.yaml`,
  `http://localhost:4200` here) goes into the links of verification and invitation emails.
- **No CORS is needed** because the browser only talks to its own origin and the proxy makes the call. If the Angular code called
  the gateway directly from another domain, the services' `projecty.cors.allowed-origins` would have to list that origin.
- Proof: through both dev servers started with plain `ng serve`, `/api/me`, `/api/work/projects`, `/api/admin/auth/me` return 401 from the right service,
  a user and an admin sign in (the refresh cookies keep their paths), a token works and refresh works; Traefik's access log shows
  each call routed to `platform-service` or `work-service`.
- **Direct calls (current).** The browser calls the gateway itself, so the Network tab shows `https://<gateway>/api/...`.
  The address is `API_GATEWAY_URL` (shell or a `.env` file, see `.env.example`). `npm start` and `npm run build` run
  `scripts/write-config.mjs`, which writes `public/config.json`; the app fetches it at startup (`ApiConfig`) and one interceptor
  (`apiBaseInterceptor`) prefixes every `/api/...` call and sets `withCredentials`. The Docker image does the same at container
  start (`docker/40-write-config.sh`) and no longer proxies `/api`. Unset means "this site", so `proxy.conf.js` still works.
  Because the browser now makes cross-origin calls, the services must allow the app's origin
  (`PROJECTY_CORS_ALLOWED_ORIGINS`, set in the ConfigMaps; the codespace overlay adds the hosted origins), and the refresh cookie must
  be allowed across sites: `SameSite=Strict` is neither stored nor sent between different sites, so a hosted app on another domain
  loses its session on reload. Platform now has the settings `projecty.refresh-cookie.same-site` and
  `projecty.admin.refresh-cookie-same-site` (default Strict). `kubectl apply -k k8s-kind/overlays/codespace` sets `None` with `Secure`
  (HTTPS only; Safari and Firefox may still block third-party cookies; one domain for app and API avoids that).
  Environment variable names: `PROJECTY_REFRESHCOOKIE_SAMESITE` and `PROJECTY_REFRESHCOOKIE_SECURE` for the customer cookie, but
  `PROJECTY_ADMIN_REFRESH_COOKIE_SAME_SITE` and `PROJECTY_ADMIN_REFRESH_COOKIE_SECURE` for the admin one; the underscored customer
  names are ignored without any error. Checked live: with the settings the cookies came back `Secure; SameSite=None`.
  Checked in a real browser (page on localhost:4200, gateway on localhost:8080): every request, including the CORS preflights, went to
  the gateway; signing in through the form worked and a reload restored the session from the cookie.
- **Older description (proxy mode), still valid when `API_GATEWAY_URL` is unset:** the address is an environment variable, `API_GATEWAY_URL`, so no fixed URL lives in the Angular repos:
  - `ng serve`: `proxy.conf.js` reads it (default `http://localhost:8080`), for example
    `API_GATEWAY_URL=https://api.example.com npx ng serve`.
  - Docker image: nginx fills `API_GATEWAY_URL` into its template when the container starts and sends every `/api` call there
    (a full URL). nginx used to have two variables, `PLATFORM_UPSTREAM` and `WORK_UPSTREAM`, because it did the routing itself;
    the gateway does that now, so one is enough. The Compose files set it (`compose.yaml` defaults to the cluster's gateway at
    `host.docker.internal:8080`; `compose.prod.yaml` reads it from `.env`). Compose has no gateway of its own, so the Compose
    Angular containers need the cluster running (or another gateway); a Traefik container in Compose would make it standalone.
  - A browser never sees an environment variable. A variable is read when a process starts (Node, nginx) or at build time.
  - Static hosts such as Vercel read variables at build time and their rewrite rules are fixed text, so the usual way is a
    prebuild script that writes the rewrite file (for Vercel `vercel.json`: `/api/:path*` to the gateway) from the variable. That is
    not built here (it cannot be checked without the host and that set-up is temporary); `vercel.json` is unchanged.

## Things this setup does not have yet
TLS, a registry and CI that deploys, canary releases, NetworkPolicies, resource quotas, real secrets management, monitoring,
Helm, a cloud cluster. Each is a good next step.
