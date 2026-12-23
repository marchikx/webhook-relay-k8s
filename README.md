# webhook-relay-k8s

[![ci](https://github.com/marchikx/webhook-relay-k8s/actions/workflows/ci.yml/badge.svg)](https://github.com/marchikx/webhook-relay-k8s/actions/workflows/ci.yml)

A small service packaged for Kubernetes: Dockerfile, Helm chart, a pipeline that installs it into a temporary cluster and breaks it three ways, and a [one-page runbook](RUNBOOK.md).

The service accepts events over HTTP, stores them in Postgres and delivers them to one receiver with retries. The delivery logic is my npm package [`@xmarchik/webhook-relay`](https://github.com/marchikx/webhook-relay).

## What the pipeline checks on every push

| Failure | Measured on 23 December 2026 |
|---|---|
| A pod is killed while it delivers | killed after 7 of 100 events; 100 of 100 delivered, although the receiver also refused 50 calls |
| A release that never becomes ready | refused after 40 s; both old pods kept serving and delivered 10 new events; rollback restored 2 pods |
| The database is gone for over 35 s | pods left the Service, 0 restarts, ready again by themselves; 120 of 120 events delivered in total |

The numbers of each run are in the summary of the [pipeline](https://github.com/marchikx/webhook-relay-k8s/actions/workflows/ci.yml). The script is [`ci/e2e.sh`](ci/e2e.sh).

## Choices in the chart

- Readiness checks the database, liveness does not: a restart would not bring the database back.
- `maxUnavailable: 0`: a bad release never removes a working pod.
- The schema change runs as a Helm hook before the rollout.
- The chart refuses to render without `existingSecret`, so no password ends up in values files.
- Non-root user, read-only file system, no Linux capabilities, no service account token.

## Not covered

This runs in a one-node temporary cluster, not in production. There is no ingress, autoscaling, metrics or alerting, and Postgres in `ci/stand.yaml` is for the test only: use a managed database.

## Install

```bash
kubectl create secret generic relay --from-literal=DATABASE_URL=... --from-literal=HMAC_SECRET=... --from-literal=API_TOKEN=...
helm upgrade --install relay chart --wait --set existingSecret=relay \
  --set image.repository=<registry>/webhook-relay --set image.tag=<tag> --set targetUrl=https://receiver.example/hook
```
