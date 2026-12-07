#!/bin/bash
# End-to-end check of the stack through the gateway (default http://localhost). Needs curl, jq, python3 and kubectl (pointing at the k3s cluster; run it on the server or with its kubeconfig).
#   k8s/verify.sh                run everything
#   BASE=http://<server-ip> k8s/verify.sh
# It signs up a throw-away user (the verification mail is read from Mailpit through a port-forward), signs in, creates a
# portal, a project and a task, and checks routing, cookies, caching, logout and rate limiting. Each run creates new data.
set -u
BASE=${BASE:-http://localhost}
NS=projecty
TMP=$(mktemp -d)
JAR=$TMP/jar
PASS=0
FAIL=0

ok()   { PASS=$((PASS + 1)); printf '  PASS  %s\n' "$1"; }
bad()  { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected $3, got $2)"; fi; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

kubectl -n $NS port-forward svc/mailpit 18025:8025 >/dev/null 2>&1 &
PF=$!
trap 'kill $PF 2>/dev/null; rm -rf "$TMP"' EXIT
sleep 2

EMAIL="e2e-$(date +%s)@example.com"
PASSWORD='Str0ng-Passw0rd-2026'

echo "== routing"
check "/api/me without token reaches Platform (401)" "$(code $BASE/api/me)" 401
check "/api/work/projects without token reaches Work (401)" "$(code $BASE/api/work/projects)" 401
check "/api/notifications/settings/email without token reaches Notification (401)" "$(code $BASE/api/notifications/settings/email)" 401
# Only /api is routed to the backends. Anything else must not return backend content (today the gateway answers 404; if a
# static frontend is ever put behind it, that would answer with its own page), so the check is on the content, not the code.
not_backend() { # path, pattern that only the backend would return
  local body; body=$(curl -s "$BASE$1")
  if echo "$body" | grep -q "$2"; then bad "$1 returns backend content"; else ok "$1 is not served by a backend"; fi
}
check "/api/automation/node-types without token reaches Automation (401)" "$(code $BASE/api/automation/node-types)" 401
check "an unknown webhook address is answered by Automation (404)" "$(code -X POST $BASE/webhook/00000000000000000000000000000000)" 404
not_backend /health/ready '"status"'
not_backend /metrics 'automation_'
not_backend /actuator/health '"status"'
not_backend /actuator/health/readiness '"status"'
not_backend /.well-known/jwks.json '"keys"'

# A previous run's rate-limit test (or any burst of logins) can still be blocking this client: wait until it is not.
until [ "$(code -X POST $BASE/api/auth/login -H 'Content-Type: application/json' -d '{"email":"nobody@example.com","password":"x"}')" != 429 ]; do sleep 5; done

echo "== sign up, verify, sign in"
check "sign up" "$(code -X POST $BASE/api/auth/signup -H 'Content-Type: application/json' \
  -d "{\"fullName\":\"E2E User\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")" 201
TOKEN_LINK=""
for _ in $(seq 1 20); do
  ID=$(curl -s "http://localhost:18025/api/v1/search?query=to:$EMAIL" | jq -r '.messages[0].ID // empty')
  if [ -n "$ID" ]; then
    TOKEN_LINK=$(curl -s "http://localhost:18025/api/v1/message/$ID" | jq -r '.Text' | tr -d '\r' | grep -o 'token=[^ <>"]*' | head -1 | cut -d= -f2-)
    [ -n "$TOKEN_LINK" ] && break
  fi
  sleep 1
done
if [ -n "$TOKEN_LINK" ]; then ok "verification mail arrived in Mailpit"; else bad "verification mail not found"; fi
VTOKEN=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.unquote(sys.argv[1]))' "$TOKEN_LINK")
check "verify email" "$(code -X POST $BASE/api/auth/verify-email -H 'Content-Type: application/json' -d "{\"token\":\"$VTOKEN\"}")" 200
LOGIN=$(curl -s -D $TMP/login.headers -c $JAR -X POST $BASE/api/auth/login -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")
TOKEN=$(echo "$LOGIN" | jq -r '.data.accessToken // empty')
[ -n "$TOKEN" ] && ok "sign in returns an access token" || bad "sign in returned no token: $LOGIN"
grep -i '^set-cookie: py_refresh' $TMP/login.headers | grep -qi 'Path=/api/auth' \
  && ok "py_refresh cookie keeps Path=/api/auth through the gateway" || bad "py_refresh cookie path changed or missing"
AUTH="Authorization: Bearer $TOKEN"
check "/api/me with token" "$(code $BASE/api/me -H "$AUTH")" 200
REFRESH=$(curl -s -b $JAR -c $JAR -X POST $BASE/api/auth/refresh | jq -r '.data.accessToken // empty')
[ -n "$REFRESH" ] && ok "refresh with the cookie returns a new token" || bad "refresh failed"
TOKEN=${REFRESH:-$TOKEN}
AUTH="Authorization: Bearer $TOKEN"

echo "== portal, project, task (Platform then Work)"
SLUG="e2e-$(date +%s)"
PORTAL=$(curl -s -X POST $BASE/api/portals -H "$AUTH" -H 'Content-Type: application/json' -d "{\"name\":\"E2E $SLUG\",\"slug\":\"$SLUG\"}" | jq -r '.data.id // empty')
[ -n "$PORTAL" ] && ok "portal created ($PORTAL)" || bad "portal not created"
PH="X-Portal-Id: $PORTAL"
# The access token lists the portals of the user when it is issued, so ask for a new one now that the portal exists.
TOKEN=$(curl -s -b $JAR -c $JAR -X POST $BASE/api/auth/refresh | jq -r '.data.accessToken // empty')
AUTH="Authorization: Bearer $TOKEN"
check "/api/portal with portal header" "$(code $BASE/api/portal -H "$AUTH" -H "$PH")" 200
# Work learns about the new member through Kafka, so the first Work call may need a few seconds.
WORK=000
for _ in $(seq 1 30); do
  WORK=$(code $BASE/api/work/projects -H "$AUTH" -H "$PH")
  [ "$WORK" = 200 ] && break
  sleep 1
done
check "Work accepts the new member (event from Platform arrived)" "$WORK" 200
KEY="E$(date +%s | tail -c 5)"
PROJECT=$(curl -s -X POST $BASE/api/work/projects -H "$AUTH" -H "$PH" -H 'Content-Type: application/json' \
  -d "{\"name\":\"E2E project\",\"key\":\"$KEY\",\"visibility\":\"PUBLIC\"}" | jq -r '.data.id // empty')
[ -n "$PROJECT" ] && ok "project created ($PROJECT)" || bad "project not created"
TASK=$(curl -s -X POST $BASE/api/work/projects/$PROJECT/tasks -H "$AUTH" -H "$PH" -H 'Content-Type: application/json' \
  -d '{"title":"E2E task"}' | jq -r '.data.id // empty')
[ -n "$TASK" ] && ok "task created ($TASK)" || bad "task not created"
A=$(curl -s $BASE/api/work/tasks/$TASK -H "$AUTH" -H "$PH")
B=$(curl -s $BASE/api/work/tasks/$TASK -H "$AUTH" -H "$PH")
[ "$(echo "$A" | jq -r '.success')" = true ] && [ "$A" = "$B" ] && ok "task detail read twice is identical (second read is a Redis hit)" || bad "task detail differs between reads"
KEYS=$(kubectl -n $NS exec deploy/redis -- redis-cli --scan --pattern "work:resp:task:$PORTAL:*" | wc -l)
[ "$KEYS" -ge 1 ] && ok "Redis holds the cached task detail ($KEYS key)" || bad "no work:resp:task key in Redis"
LISTED=$(curl -s $BASE/api/work/projects -H "$AUTH" -H "$PH" | jq -r --arg id "$PROJECT" '[.data[] | select(.id==$id)] | length')
check "project list shows the new project" "$LISTED" 1

echo "== Automation: workflow, publish, live webhook, run (needs Platform with Flyway V11 and the automation image)"
AUTO=$BASE/api/automation
AUTOH=(-H "$AUTH" -H "$PH" -H 'Content-Type: application/json')
# the member event Platform -> Kafka -> Automation may need a few seconds
AS=000; for _ in $(seq 1 30); do AS=$(code $AUTO/node-types "${AUTOH[@]}"); [ "$AS" = 200 ] && break; sleep 1; done
check "Automation accepts the new member (event from Platform arrived)" "$AS" 200
WFID=$(curl -s -X POST $AUTO/workflows "${AUTOH[@]}" -d '{"name":"E2E workflow"}' | jq -r '.data.id // empty')
[ -n "$WFID" ] && ok "workflow created ($WFID)" || bad "workflow not created"
N1=11111111-1111-4111-8111-111111111111; N2=22222222-2222-4222-8222-222222222222
REV=$(curl -s $AUTO/workflows/$WFID "${AUTOH[@]}" | jq -r '.data.revision')
curl -s -X PUT $AUTO/workflows/$WFID "${AUTOH[@]}" -d "{\"name\":\"E2E workflow\",\"revision\":$REV,\"nodes\":[
  {\"uid\":\"$N1\",\"typeUid\":\"projecty.trigger.webhook\",\"typeVersion\":1,\"name\":\"Webhook\",\"position\":{\"x\":0,\"y\":0},\"parameters\":{\"method\":\"POST\"},\"settings\":{}},
  {\"uid\":\"$N2\",\"typeUid\":\"projecty.code.js\",\"typeVersion\":1,\"name\":\"Double\",\"position\":{\"x\":300,\"y\":0},\"parameters\":{\"code\":\"return { n: input.body.n * 2 };\"},\"settings\":{}}],
  \"connections\":[{\"id\":\"c1\",\"from\":{\"uid\":\"$N1\",\"port\":\"main\"},\"to\":{\"uid\":\"$N2\"}}]}" >/dev/null
LIVEURL=$(curl -s $AUTO/workflows/$WFID "${AUTOH[@]}" | jq -r '.data.nodes[0].computed.liveUrl // empty')
check "publish" "$(curl -s -X POST $AUTO/workflows/$WFID/publish "${AUTOH[@]}" | jq -r '.data.status')" active
check "the live webhook address answers (202)" "$(code -X POST "$BASE/webhook/${LIVEURL##*/}" -H 'Content-Type: application/json' -d '{"n":21}')" 202
RES=""
for _ in $(seq 1 20); do
  EXE=$(curl -s "$AUTO/executions?workflowId=$WFID&mode=live" "${AUTOH[@]}" | jq -r '.data.items[0] | select(.status=="success") | .id // empty')
  [ -n "$EXE" ] && { RES=$(curl -s $AUTO/executions/$EXE/nodes/$N2/runs "${AUTOH[@]}" | jq -r '.data[0].outputs.main.n'); break; }; sleep 1
done
check "a worker ran it and the Code node returned 42" "$RES" 42
curl -s -X POST $AUTO/workflows/$WFID/unpublish "${AUTOH[@]}" >/dev/null

echo "== admin console API"
ADMIN=$(curl -s -X POST $BASE/api/admin/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@projecty.local","password":"projecty-admin-dev"}' | jq -r '.data.accessToken // empty')
[ -n "$ADMIN" ] && ok "platform admin signs in" || bad "admin sign in failed"
check "admin tenants list" "$(code $BASE/api/admin/tenants -H "Authorization: Bearer $ADMIN")" 200

echo "== logout ends the token in both services (Redis denylist)"
check "logout" "$(code -b $JAR -X POST $BASE/api/auth/logout -H "$AUTH")" 200
check "old token rejected by Platform" "$(code $BASE/api/me -H "$AUTH")" 401
check "old token rejected by Work" "$(code $BASE/api/work/projects -H "$AUTH" -H "$PH")" 401

if [ "${SKIP_RATELIMIT:-}" != 1 ]; then
  echo "== rate limit (10 logins per minute per client)"
  LAST=0
  for _ in $(seq 1 12); do
    LAST=$(code -X POST $BASE/api/auth/login -H 'Content-Type: application/json' -d '{"email":"nobody@example.com","password":"wrong"}')
    [ "$LAST" = 429 ] && break
  done
  check "wrong logins end in 429" "$LAST" 429
fi

echo
echo "passed: $PASS   failed: $FAIL"
[ "$FAIL" = 0 ]
