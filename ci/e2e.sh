#!/usr/bin/env bash
# Installs the chart into the current cluster and checks three failures. Any mismatch stops the script.
set -euo pipefail
cd "$(dirname "$0")/.."

RELAY='app.kubernetes.io/component=server'
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"

note() { echo "== $1"; echo "- $1" >> "$SUMMARY"; }
fail() { echo "FAILED: $1" >&2; exit 1; }
stat() { kubectl exec deploy/receiver -- wget -qO- http://127.0.0.1:8080/stats | jq -r ".$1"; }
sql() { kubectl exec postgres-0 -- psql -qtA -U relay -c "$1"; }
restarts() { kubectl get pods -l "$RELAY" -o json | jq '[.items[].status.containerStatuses[]?.restartCount] | add'; }
deploy() { helm upgrade --install relay chart --set existingSecret=relay --set targetUrl=http://receiver:8080/hook \
  --set image.tag=ci --set leaseMs=5000 --wait "$@"; }

send() { # name, count
  kubectl delete pod "send-$1" --ignore-not-found > /dev/null
  kubectl run "send-$1" --image=node:22-alpine --restart=Never --overrides="$(jq -n --arg p "$1" --arg c "$2" '{spec:{
    containers:[{name:"send",image:"node:22-alpine",command:["node","/ci/send.mjs"],volumeMounts:[{name:"ci",mountPath:"/ci"}],
      env:[{name:"PREFIX",value:$p},{name:"COUNT",value:$c},{name:"RELAY_URL",value:"http://relay/events"},
           {name:"API_TOKEN",valueFrom:{secretKeyRef:{name:"relay",key:"API_TOKEN"}}}]}],
    volumes:[{name:"ci",configMap:{name:"ci"}}]}}')" > /dev/null
}

redriven=0
wait_unique() { # expected
  for _ in $(seq 40); do
    [ "$(stat unique)" = "$1" ] && return 0
    # The real pause before a retry is 5 minutes; the test moves it to now instead of waiting.
    sql "UPDATE outbox_messages SET next_attempt_at = 0 WHERE status = 'pending'"
    # Events that ran out of attempts wait for a person; this is the command from the runbook.
    dead=$(sql "SELECT count(*) FROM outbox_messages WHERE status = 'dead'")
    if [ "$dead" -gt 0 ]; then
      kubectl exec deploy/relay -- node app/redrive.mjs --send
      redriven=$((redriven + dead))
    fi
    sleep 2
  done
  sql "SELECT status, attempt_count, last_error, count(*) FROM outbox_messages GROUP BY 1, 2, 3"
  fail "expected $1 delivered events, got $(stat unique)"
}

pass=$(openssl rand -hex 16)
kubectl create secret generic postgres --from-literal=POSTGRES_USER=relay --from-literal=POSTGRES_PASSWORD="$pass"
kubectl create secret generic relay --from-literal=DATABASE_URL="postgresql://relay:$pass@postgres:5432/relay" \
  --from-literal=HMAC_SECRET="$(openssl rand -hex 32)" --from-literal=API_TOKEN="$(openssl rand -hex 32)"
kubectl create configmap ci --from-file=ci/receiver.mjs --from-file=ci/send.mjs
kubectl apply -f ci/stand.yaml
kubectl rollout status statefulset/postgres --timeout=120s
kubectl rollout status deploy/receiver --timeout=120s

deploy --timeout 120s
kubectl rollout status deploy/relay --timeout=60s
note "installed: $(kubectl get deploy relay -o jsonpath='{.status.readyReplicas}') of 2 pods ready"

# 1. A pod dies while it is delivering.
send crash 100
until [ "$(stat unique)" -ge 5 ]; do sleep 0.5; done
kubectl delete "$(kubectl get pods -l "$RELAY" -o name | head -1)" --grace-period=0 --force
at_kill=$(stat unique)
[ "$at_kill" -lt 100 ] || fail "the pod was killed too late to prove anything"
kubectl rollout status deploy/relay --timeout=60s
wait_unique 100
[ "$redriven" -ge 1 ] || fail "the refused event never reached the dead list"
note "pod killed after $at_kill of 100 events: 100 of 100 delivered; the receiver answered 503 to $(stat rejected) calls, $redriven events ran out of attempts and were sent again by hand, $(stat repeats) arrived twice"

# 2. A release that never becomes ready.
before=$(kubectl get pods -l "$RELAY" --field-selector=status.phase=Running -o name | sort)
if deploy --set probes.readinessPath=/ready --timeout 40s; then fail "the broken release was accepted"; fi
for pod in $before; do kubectl wait --for=condition=Ready "$pod" --timeout=5s; done
send broken 10
wait_unique 110
helm rollback relay --wait --timeout 60s
[ "$(kubectl get deploy relay -o jsonpath='{.status.readyReplicas}')" = 2 ] || fail "rollback did not restore 2 pods"
note "broken release refused after 40 s: both old pods kept serving, 10 of 10 new events delivered, rollback restored 2 pods"

# 3. The database goes away.
restarts_before=$(restarts)
kubectl scale statefulset/postgres --replicas=0
kubectl wait --for=condition=Ready=false pod -l "$RELAY" --timeout=60s
sleep 35 # longer than three liveness periods
[ "$(restarts)" = "$restarts_before" ] || fail "pods were restarted because of the database"
kubectl scale statefulset/postgres --replicas=1
kubectl rollout status statefulset/postgres --timeout=60s
kubectl wait --for=condition=Ready pod -l "$RELAY" --timeout=60s
send database 10
wait_unique 120
[ "$(sql "SELECT count(*) FROM outbox_messages WHERE status <> 'delivered'")" = 0 ] || fail "events left behind"
note "database stopped for over 35 s: pods left the Service, 0 restarts, ready again by themselves, 120 of 120 events delivered in total"
