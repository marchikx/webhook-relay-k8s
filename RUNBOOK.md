# Runbook

Release name `relay`, two pods. Every case below is reproduced by [`ci/e2e.sh`](ci/e2e.sh).

First look, in this order:

```bash
kubectl get pods -l app.kubernetes.io/instance=relay
helm history relay
kubectl logs -l app.kubernetes.io/component=server --tail=50 --prefix
```

## 1. A pod died, or events are missing at the receiver

**Looks like:** fewer pods than expected; the receiver says some events never came.

**What happens by itself:** the other pod takes over the events of the dead one when their lease runs out (`leaseMs`, 15 s by default). A refused delivery is tried again after 5 minutes, then after 10, 20 and 40.

**What needs you:** events that failed 5 times, or were answered with a 4xx other than 408 and 429, stop and wait. List them with the reason, fix the receiver, then send them again:

```bash
kubectl exec deploy/relay -- node app/redrive.mjs          # list
kubectl exec deploy/relay -- node app/redrive.mjs --send   # send again
```

The same event can arrive twice. The receiver must ignore an `x-webhook-id` it has already processed.

## 2. A release does not become ready

**Looks like:** `helm upgrade --wait` ends with a timeout; one new pod is `0/1 Running`; the old pods are still there.

**Urgency:** low. The old pods keep serving.

```bash
kubectl describe pod <new pod>     # the Events section names the failing probe or the missing image
helm rollback relay --wait
```

Rollback does not undo a schema change. The hook only adds, so the previous version keeps working with the new schema.

## 3. The database is unavailable

**Looks like:** all pods `0/1 Running` with 0 restarts; senders get connection errors; logs say `delivery loop paused`.

**Do not** restart the pods: that does not help and adds noise.

1. Bring the database back.
2. `kubectl wait --for=condition=Ready pod -l app.kubernetes.io/component=server --timeout=60s`: the pods return by themselves.
3. Events accepted before the outage are in the database and go out. Events that senders could not hand over were never accepted, so the senders must repeat them. Repeating is safe: each `x-event-id` is stored once.
