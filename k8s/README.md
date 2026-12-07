# ProjectY on Kubernetes (k3s)

The same stack as `compose.yaml`, on [k3s](https://k3s.io): a small, certified Kubernetes that runs on real servers and can
span several of them. Plain YAML, applied with Kustomize (built into `kubectl`). The earlier local kind version is archived in
[`../k8s-kind/`](../k8s-kind/README.md) (it holds the step-by-step learning log: Pods, Services, probes, drills).

```
k8s/
├── cluster/server-config.yaml   /etc/rancher/k3s/config.yaml for the first server (tls-san, storage node label)
├── cluster/agent-config.yaml    the same file for every extra server (server URL and token)
├── base/                        one folder per workload: mailpit, redis, postgres, kafka, platform, work, notification, plus
│                                ingress.yaml (the gateway routes). The Angular apps are NOT in the cluster.
├── overlays/dev/                the k3s variant: Postgres and Kafka pinned to the node labelled projecty/storage=true
├── overlays/codespace/          dev plus CORS and cookie settings for apps hosted on another site (e.g. Vercel)
└── verify.sh                    end-to-end check through the gateway (sign up, project, task, cache, logout, 429)
```

k3s already includes what kind needed extra folders for: **Traefik** (the gateway, ports 80 and 443, IngressClass `traefik`),
**metrics-server** (for `kubectl top` and the Work autoscaler), the **local-path** storage class and a **service load
balancer** that publishes Traefik on every node. So there is no `ingress/` or `addons/` folder here.

> Status: written for real servers and **not yet run on a live k3s cluster**. Expect to adjust small things on first run.

## 1. First server (control plane)
```
sudo mkdir -p /etc/rancher/k3s
sudo cp k8s/cluster/server-config.yaml /etc/rancher/k3s/config.yaml    # edit tls-san first
curl -sfL https://get.k3s.io | sh -
sudo k3s kubectl get nodes                                             # Ready after about 30 seconds
```
Open on the server's firewall: 80 and 443 (users), 6443 (API server, only to your machine and the agents).
To use `kubectl` from your laptop: copy `/etc/rancher/k3s/k3s.yaml`, replace `127.0.0.1` with the server address, and
`export KUBECONFIG=...`.

## 2. More servers (optional, this is the multi-node part)
```
sudo cat /var/lib/rancher/k3s/server/node-token                        # on the first server
# on each extra server: fill k8s/cluster/agent-config.yaml, copy it to /etc/rancher/k3s/config.yaml, then
curl -sfL https://get.k3s.io | K3S_URL=https://<server-ip>:6443 K3S_TOKEN=<token> sh -s - agent
kubectl get nodes
```
Nodes need to reach each other on 8472/udp (flannel) and the agent must reach 6443. Stateless pods (Platform, Work, Redis,
Mailpit) spread across nodes by themselves. Postgres and Kafka keep a volume on one node (next step), so they do not.

## 3. Deploy
```
kubectl label node <the node that keeps the data> projecty/storage=true     (the first server already has it from server-config.yaml)
# edit PROJECTY_TOKEN_ISSUER in base/platform/configmap.yaml and base/work/configmap.yaml: the public URL of the gateway
kubectl apply -k k8s/overlays/dev            (or k8s/overlays/codespace for apps on another site)
kubectl -n projecty get pods,svc
BASE=http://<server-ip> k8s/verify.sh        (needs curl, jq, python3, kubectl)
```
- `PROJECTY_TOKEN_ISSUER` ends up in every access token (`iss`) and Work checks it, so both ConfigMaps must hold the same,
  real address users reach the gateway on (for example `https://api.example.com`). The default `http://localhost` only works
  when you call the gateway from the server itself. `overlays/codespace` also lists the allowed frontend origins; edit them too.
- Images come from Docker Hub (`yuvaraj1102003/projecty-platform-service:production` and `...-work-service:production`, `...-notification-service:production`),
  published by CI on every push to `PROJECTY_PRODUCTION`. `imagePullPolicy: Always`, so a restart pulls the latest:
  `kubectl -n projecty rollout restart deploy/platform-service deploy/work-service`. Pin a release with the `:sha-<commit>` tag.
  A private repository would need an image pull secret.
- If Postgres or Kafka stay `Pending`, no node has the label: `kubectl describe pod postgres-0` shows it in Events.

## The Automation service
`base/automation` (API and worker Deployments from one image, HPA, PDB), `base/mongo` (single-node replica set, no auth yet) and `base/automation-redis` (the queue).
- **Why its own Redis:** the shared `redis` evicts keys (`volatile-lru`, 128 MB), which would silently lose queued runs. The queue needs `noeviction` and an append-only file.
- **Images:** `yuvaraj1102003/projecty-automation-service:production`, built by CI like the others. It also needs a Platform image with Flyway V11 (the `AUTOMATION_*` permissions): until both are published the Automation pods start but members get 403.
- **Routes:** `/api/automation`, `/webhook` and `/webhook-test` go to it (see `base/ingress.yaml`); `/health`, `/metrics` stay inside the cluster. Webhook nodes show addresses built from `PUBLIC_BASE_URL` in `automation-config`: set it to the gateway's public address.
- **Data on one node:** Mongo and the queue are StatefulSets, so the dev overlay pins them to the node labelled `projecty/storage=true` like Postgres and Kafka.
- Scale: `kubectl -n projecty scale deploy/automation-worker --replicas=3` (the HPA owns it normally). A worker that is stopped finishes its runs for up to 60 seconds; a run that is cut off is marked "interrupted".

## Everyday commands
```
kubectl kustomize k8s/overlays/dev                            print what would be applied
kubectl apply -k k8s/overlays/dev                             apply it
kubectl -n projecty get pods,svc                              what is running
kubectl -n projecty describe pod <name>                       why a pod is not Ready (Events at the bottom)
kubectl -n projecty logs deploy/<name>                        logs
kubectl -n projecty port-forward svc/<name> <local>:<port>    open a Service from your machine (e.g. mailpit 8025)
kubectl -n kube-system get pods                               Traefik, metrics-server, CoreDNS (k3s's own)
sudo systemctl status k3s        (server)   k3s-agent (agents)   the k3s service itself
/usr/local/bin/k3s-uninstall.sh  (server)   k3s-agent-uninstall.sh   remove k3s from a machine
```

## What differs from kind
| | kind (archived) | k3s |
|---|---|---|
| Nodes | Docker containers on one machine | real servers, joined with a token |
| Gateway | own Traefik manifests, `localhost:8080` via a port mapping | bundled Traefik on ports 80/443 of every node |
| Storage class | `standard` | `local-path` (volume stays on the node where the pod first ran) |
| Metrics | `addons/metrics-server` with `--kubelet-insecure-tls` | bundled |
| Own code | `kind load docker-image` | push the image to a registry (Docker Hub) and restart |
| Client address | hidden by the port mapping | kept when Traefik uses `externalTrafficPolicy: Local`; Platform already trusts `X-Forwarded-For` |

## Rate limits and the client address
Login is limited per client address (10 a minute). The bundled service load balancer may show every request as coming from a
node address. If limits look shared between users, set `externalTrafficPolicy: Local` on the `traefik` Service in `kube-system`
(through a `HelmChartConfig`, because k3s manages that chart) and check `X-Forwarded-For` reaches Platform.

## Not here yet
TLS (Traefik + cert-manager or Let's Encrypt), a registry and CI that deploys, replicated storage (Longhorn, so Postgres can
move between servers), HA control plane (3 servers with embedded etcd), NetworkPolicies, real secrets management (the Secrets
here hold the local-only values from `compose.yaml`), monitoring, Helm. Multi-cluster (separate clusters linked together) is a
later step; one k3s cluster across servers does not need it.

**Notification.** `base/notification` sends email; `/api/notifications` is routed to it before `/api`. Before real use replace
`PROJECTY_SERVICE_KEY` and `PROJECTY_SECRETS_ENCRYPTION_KEY` in `base/notification/secret.yaml` (`openssl rand -base64 32`), and never
change the encryption key afterwards. On an existing cluster the `notification` database is not created by the init script: run
`kubectl -n projecty exec statefulset/postgres -- psql -U projecty -d platform -c "CREATE DATABASE notification"`.
