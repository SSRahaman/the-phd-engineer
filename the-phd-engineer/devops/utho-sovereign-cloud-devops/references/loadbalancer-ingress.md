# Native LoadBalancer + NGINX Ingress on UKC

Anchored to `github.com/uthoplatforms/examples` (`README.md`,
`utho-kubernetes-controller-lb.md`, `nginx-deployment-*.yaml`) and
`github.com/uthoplatforms/utho-app-operator-helm`, source read 2026-07-18. Two
distinct patterns exist in Utho's own docs — a **CRD-managed** path (the modern,
recommended one) and an **older manual** path — both are documented below because
you will hit both in the wild.

## Table of contents
- [Two ways external traffic reaches a Service](#two-ways-external-traffic-reaches-a-service)
- [Install the operator](#install-the-operator)
- [The UthoApplication CRD reference](#the-uthoapplication-crd-reference)
- [Network load balancer example](#network-load-balancer-example)
- [Application load balancer example](#application-load-balancer-example)
- [Checking status](#checking-status)
- [The manual/legacy path: Service type LoadBalancer](#the-manuallegacy-path-service-type-loadbalancer)
- [NGINX Ingress Controller on top](#nginx-ingress-controller-on-top)
- [An Ingress resource](#an-ingress-resource)
- [TLS options](#tls-options)
- [External-IP troubleshooting](#external-ip-troubleshooting)
- [Sources](#sources)

## Two ways external traffic reaches a Service

1. **`UthoApplication` CRD**, reconciled by the `utho-app-operator` Helm
   chart/controller (docs also call the underlying component the
   `utho-cloud-controller-manager`). You declare a `UthoApplication`, the operator
   provisions a real Utho load balancer and reports its state via
   `kubectl get UthoApplication`. This is the richer, actively-documented path — it
   supports both **network** and **application** LB types, target groups, ACLs, and
   health checks.
2. **Manual `Service type: LoadBalancer`**, where you provision the Utho LB yourself
   (API/console), add the node pool (or specific node IPs) as its backend on the
   NodePort your Service exposes, and — if fronting an Ingress controller — patch the
   controller's Service with the LB's IP so it stops reporting `Pending`. This is the
   pattern in the examples repo's top-level `README.md` ("UKC Service Expose to
   Loadbalancer" / "UKC Kubernetes Cluster (UKC) Load Balancer" sections) and predates
   the CRD.

Prefer (1) for anything new. Know (2) exists because you'll find it in older Utho
guides and because it's the fallback if the operator isn't installed.

**Hard constraint on (1):** per `utho-app-operator-helm`'s own README, the operator
"won't be able to function properly on any standard Kubernetes cluster — you need to
have an Utho Kubernetes Cluster." It is not a generic cloud-controller-manager you
can point at self-managed Kubernetes on Utho VMs; it only reconciles against a
UKC-provisioned cluster.

## Install the operator

```bash
helm repo add utho-operator https://uthoplatforms.github.io/utho-app-operator-helm/
helm repo update

# API_KEY is your Utho PAT (same one from cli-sdk-pat-auth.md) — treat it as a secret,
# don't put it in a committed values.yaml in plaintext.
helm install utho-app-operator utho-operator/utho-app-operator-chart \
  --version 0.1.5 --set API_KEY=<YOUR_API_KEY> --set image.tag=0.1.4 \
  -n utho-operator --create-namespace
```

`--version 0.1.5` / `image.tag=0.1.4` are the values pinned in the current upstream
doc at review time — **confirm the latest chart/image tags before installing**, this
is exactly the kind of version-sensitive detail that goes stale fastest.

The chart installs **two** CRD kinds — `UthoApplication` (load balancers/target
groups, this file's focus) and `UthoDNS` (DNS record management from inside the
cluster) — plus the operator Deployment, its ServiceAccount, and cluster-scoped
RBAC. `UthoDNS` is out of scope for this file; treat it as "verify against current
Utho docs" if you need in-cluster DNS record management.

## The UthoApplication CRD reference

`apiVersion: apps.utho.com/v1alpha1`, `kind: UthoApplication`. Full field reference,
copied from the operator doc's own CRD tables:

**`spec`** — `loadBalancer` (`LoadBalancer`), `targetGroups` (`[]TargetGroup`, only
used by `type: application`).

**`LoadBalancer`**

| Field | Description | Example |
|---|---|---|
| `frontend` | `Frontend`, optional | — |
| `type` | `string`, default `application` | `application` \| `network` |
| `dcslug` | `string` — same zone slugs as everywhere else | `innoida` |
| `name` | `string` | `my-lb` |
| `aclRule` | `[]ACLRule`, optional | — |

**`Frontend`**

| Field | Description | Example |
|---|---|---|
| `name` | `string` | `test-fe` |
| `algorithm` | `string` | `roundrobin` \| `leastconn` |
| `protocol` | `string` | `http` \| `https` (also `tcp` — used in the network-LB example below) |
| `port` | `int64` | `80` \| `443` |
| `certificateName` | `string`, optional | `test-name` |
| `redirectHttps` | `bool`, optional | `0`/`1` |
| `cookie` | `bool`, optional | `0`/`1` |

**`ACLRule`** / **`ACLData`** (optional, `type: application` only in practice)

| Field | Description | Example |
|---|---|---|
| `name` | `string` | `test-rule` |
| `conditionType` | `string` | `http_user_agent`, `http_referer`, `url_path`, `http_method`, `query_string`, `http_header` |
| `value` (`ACLData`) `.type` | same enum as `conditionType` | — |
| `value.data` | `[]string` | `["/"]` |

**`TargetGroup`**

| Field | Description | Example |
|---|---|---|
| `name` | `string` | `test-tg` |
| `protocol` | `HTTP` \| `TCP` \| `HTTPS` \| `UDP` | — |
| `health_check_path` | `string` | `/healthz` |
| `health_check_protocol` | `HTTP` \| `TCP` \| `HTTPS` \| `UDP` | — |
| `health_check_interval` | `int64` (seconds) | `30` |
| `health_check_timeout` | `int64` (seconds) | `5` |
| `healthy_threshold` | `int64` | `3` |
| `unhealthy_threshold` | `int64` | `2` |
| `port` | `int64` — the **node's exposed NodePort** the LB forwards to | `80` |

These field names line up with `utho_target_group`'s Terraform schema
(`references/terraform-provider-utho.md`) — same shape, different plane (IaaS
Terraform state vs. in-cluster CRD).

## Network load balancer example

Simple L4 pass-through — one frontend port, backend is every node on the configured
`backendPort` (a NodePort):

```yaml
apiVersion: apps.utho.com/v1alpha1
kind: UthoApplication
metadata:
  name: nl-lb
spec:
  loadBalancer:
    name: nl-lb
    dcslug: inmumbaizone2
    # Available dcslug values: innoida, inmumbaizone2, inbangalore, defra1, uslosangeles
    backendPort: 30088   # the NodePort your Service exposes
    frontend:
      name: nl-lb
      algorithm: roundrobin
      protocol: tcp
      port: 80            # public port the LB listens on
    type: network
```

## Application load balancer example

L7, with explicit target groups and ACL-based routing:

```yaml
apiVersion: apps.utho.com/v1alpha1
kind: UthoApplication
metadata:
  name: ap-lb
  namespace: dev
spec:
  loadBalancer:
    name: ap-lb
    dcslug: innoida
    type: application
    frontend:
      name: ap-lb
      algorithm: roundrobin
      protocol: tcp
      port: 80
    advancedRoutingRules:
      - aclName: ap-lb
        routeCondition: true
        targetGroupNames:
          - ap-lb
  targetGroups:
    - name: ap-lb
      protocol: TCP
      port: 30088                    # NodePort the LB forwards to
      health_check_protocol: TCP
      health_check_path: /
      health_check_interval: 30
      health_check_timeout: 5
      healthy_threshold: 2
      unhealthy_threshold: 3
```

## Checking status

```bash
kubectl get UthoApplication
# NAME    PHASE     LOAD-BALANCER-IP   LOAD-BALANCER-TYPE   FRONTEND-PORT   AGE
# nl-lb   RUNNING   111.111.111.111    network              80              2h

kubectl describe UthoApplication <name>   # event stream — read this when PHASE never reaches RUNNING
```

An empty `LOAD-BALANCER-IP` means provisioning is still in flight — that's normal for
the first minute or two; only treat it as broken once `kubectl describe` shows a
reconciliation error in the event stream.

## The manual/legacy path: Service type LoadBalancer

Without the operator (or for a plain `Service`, not a `UthoApplication`), Kubernetes'
own `type: LoadBalancer` has no Utho controller to fulfill it — it sits `Pending`
until something writes an external IP onto it. Utho's own `nginx-deployment-loadbalancer.yaml`
example shows the field, with the IP as a placeholder you fill in yourself:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: nginx-service
spec:
  type: LoadBalancer
  loadBalancerIP: 1.2.3.4   # substitute the real external IP of a LB you provisioned separately
  selector:
    app: nginx
  ports:
    - port: 80
      targetPort: 80
```

The documented manual workflow (from the examples repo's `README.md`):

1. Deploy your workload as a `NodePort` Service first (`nginx-deployment-service.yaml`
   is the literal Utho example: `type: NodePort`, `nodePort: 30001`).
2. Provision the load balancer out-of-band — REST API
   (`utho.com/api-docs/#api-Load-Balancer-addloadbalancer`) or the console.
3. Add a backend to that LB: either point it at the cluster's **node pool** directly,
   or add the worker nodes' external IPs manually, with the Service's `nodePort` as
   the backend port.
4. If an Ingress controller's Service also needs `type: LoadBalancer` to stop showing
   `Pending`, patch it with the LB's real IP in both `externalIPs` and
   `loadBalancerIP` — see the next section.

## NGINX Ingress Controller on top

Utho's own example installs vanilla upstream `ingress-nginx` (not a Utho fork), pinned
to a specific release in their doc:

```bash
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.10.0/deploy/static/provider/cloud/deploy.yaml
```

`controller-v1.10.0` is the tag in Utho's own guide at review time — check the current
[ingress-nginx releases](https://github.com/kubernetes/ingress-nginx/releases) before
reusing this verbatim; don't assume it's still current.

That manifest's `ingress-nginx-controller` Service comes up `type: LoadBalancer` and
will sit `Pending` without the operator. Utho's doc has you patch it directly with the
IP of an LB you provisioned in step 2 above, so it "will not be in pending mode":

```yaml
apiVersion: v1
kind: Service
metadata:
  name: ingress-nginx-controller
  namespace: ingress-nginx
  labels:
    app.kubernetes.io/component: controller
    app.kubernetes.io/instance: ingress-nginx
    app.kubernetes.io/name: ingress-nginx
    app.kubernetes.io/part-of: ingress-nginx
    app.kubernetes.io/version: 1.10.0
spec:
  type: LoadBalancer
  externalTrafficPolicy: Local
  ipFamilies: [IPv4]
  ipFamilyPolicy: SingleStack
  externalIPs:
    - <PUBLIC_IP>        # the real public IP of your Utho load balancer
  loadBalancerIP: <PUBLIC_IP>
  selector:
    app.kubernetes.io/component: controller
    app.kubernetes.io/instance: ingress-nginx
    app.kubernetes.io/name: ingress-nginx
  ports:
    - name: http
      port: 80
      targetPort: http
      protocol: TCP
      appProtocol: http
    - name: https
      port: 443
      targetPort: https
      protocol: TCP
      appProtocol: https
```

If you're on the CRD path instead, skip this patch — wire the ingress controller's
NodePort into a `UthoApplication` `targetGroups[].port` (application type) the same
way you would any other backend Service, and let the operator manage the LB.

## An Ingress resource

Not from Utho's docs (they stop at controller install) — standard `networking.k8s.io`
Ingress, host-routed to a backend Service, once `ingress-nginx` is up via either path
above:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: app
  annotations:
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
spec:
  ingressClassName: nginx
  tls:
    - hosts: ["app.example.com"]
      secretName: app-tls
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: app
                port:
                  number: 80
```

## TLS options

Two layers, don't conflate them:

- **At the Utho LB (`UthoApplication` `Frontend`)** — `certificateName` (string) +
  `redirectHttps` (bool) fields exist on the CRD schema, implying you upload/reference
  a certificate object by name and the LB terminates TLS before traffic reaches the
  cluster. The upload/attach flow itself (likely the SDK's SSL service, seen in the
  service list in `cli-sdk-pat-auth.md`) was **not** confirmed in the docs reviewed
  for this file — **verify against current Utho docs / API** before depending on
  LB-terminated TLS.
- **At ingress-nginx (`spec.tls` + a Secret, as in the Ingress example above)** — the
  standard, provider-agnostic Kubernetes pattern; pair with `cert-manager` +
  Let's Encrypt if you want automated issuance. This is generic Kubernetes knowledge,
  not something this skill verified against Utho-specific docs, but it composes
  cleanly with either LB path above since the LB (network type, or application type
  without a cert) just passes TCP/HTTP through to the ingress controller.

## External-IP troubleshooting

- `UthoApplication`: `kubectl get UthoApplication` shows `PHASE` and
  `LOAD-BALANCER-IP`; `kubectl describe UthoApplication <name>` surfaces the
  operator's reconciliation event stream — read it first when `PHASE` is stuck.
- Plain `Service type: LoadBalancer` (no operator): it will **never** self-resolve —
  there is no controller watching it. Either install the operator and migrate to
  `UthoApplication`, or keep patching `loadBalancerIP`/`externalIPs` manually per the
  legacy path.
- Either way, confirm the backend health independently — a `RUNNING`/populated-IP LB
  with 502s downstream usually means the target group's `health_check_path` or
  `port` (NodePort) doesn't match what the Service/Ingress controller actually
  exposes.

## Sources

- https://github.com/uthoplatforms/examples — `README.md` ("UKC Service Expose to Loadbalancer", "UKC Load Balancer" sections), `utho-kubernetes-controller-lb.md` (full CRD reference + worked examples), `nginx-deployment-loadbalancer.yaml`, `nginx-deployment-service.yaml`
- https://github.com/uthoplatforms/utho-app-operator-helm — chart install, CRD list (`UthoApplication`, `UthoDNS`), UKC-only constraint
- Referenced but not independently resolvable at review time: `utho-cloud-controller-manager` — cited by Utho's own doc as a source of "more examples" at `github.com/uthoplatforms/utho-cloud-controller-manager`, which 404s against the current `uthoplatforms` org listing. Treat the `utho-app-operator-helm` chart as the current, working installation path and **verify** the controller-manager repo's name/location if you need its source directly.
- Load balancer REST API: https://utho.com/api-docs/#api-Load-Balancer-addloadbalancer
