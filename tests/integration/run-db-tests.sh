#!/usr/bin/env bash
# Applies the real migrations to a throwaway PostgreSQL container and runs the RLS tests.
# Requires Docker. Uses the postgres image already present locally, or pulls it.
set -euo pipefail

IMAGE="${WISHLY_TEST_PG_IMAGE:-postgres:18-alpine}"
NAME="wishly-db-test-$$"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test "$IMAGE" >/dev/null

# The official image starts a temporary server to run its setup scripts, then restarts the real one.
# pg_isready can succeed during that temporary phase, so wait for the init-complete message in the
# container log AND a successful query. Fail loudly if it never happens (CI once hid this by carrying on).
wait_until_ready() {
  for _ in $(seq 1 120); do
    if docker logs "$NAME" 2>&1 | grep -q "PostgreSQL init process complete" \
       && docker exec "$NAME" psql -U postgres -tAc 'select 1' >/dev/null 2>&1; then
      sleep 2 # let the final server settle, then confirm it still answers
      docker exec "$NAME" psql -U postgres -tAc 'select 1' >/dev/null 2>&1 && return 0
    fi
    sleep 1
  done
  echo "PostgreSQL did not become ready. Last container log lines:" >&2
  docker logs "$NAME" 2>&1 | tail -40 >&2
  return 1
}
wait_until_ready

run_sql() { docker exec -i "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -q -f - < "$1"; }

run_sql "$ROOT/tests/integration/db/00_supabase_shim.sql"
for migration in "$ROOT"/supabase/migrations/*.sql; do run_sql "$migration"; done
run_sql "$ROOT/tests/integration/db/10_rls_tests.sql"
run_sql "$ROOT/tests/integration/db/20_sharing_tests.sql"
run_sql "$ROOT/tests/integration/db/30_reservation_tests.sql"

# ---------------------------------------------------------------------------
# Concurrency: many separate sessions, each a different signed-in friend, race for one gift.
# Each session sets its own login claims and runs reserve_gift as the authenticated role.
# ---------------------------------------------------------------------------
psql_q() { docker exec -i "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

psql_q -c "insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000f1')" \
       -c "insert into public.wishlists (owner_id, title) values ('00000000-0000-0000-0000-0000000000f1', 'Race')" \
       -c "insert into public.wishlist_items (wishlist_id, title) select id, 'Contested' from public.wishlists where title = 'Race'"
TOKEN=$(psql_q -c "select share_token from public.wishlists where title = 'Race'")
ITEM=$(psql_q -c "select id from public.wishlist_items where title = 'Contested'")

# 24 friends, created once. Friends are numbered 01..24 so their ids are deterministic.
FRIENDS=$(seq -f '00000000-0000-0000-0000-0000000001%02g' 1 24)
for uid in $FRIENDS; do psql_q -c "insert into auth.users (id) values ('$uid')"; done

racer() { # $1 = user id; prints the reserve_gift outcome for that session
  docker exec -i "$NAME" psql -U postgres -qtA \
    -c "select set_config('request.jwt.claims', json_build_object('sub','$1','role','authenticated')::text, false)" \
    -c "set role authenticated" \
    -c "select public.reserve_gift('$TOKEN', '$ITEM')" 2>&1
}

race() { # $1 = list of user ids to race; prints outcome counts
  local out; out="$(mktemp -d)"
  local i=0
  for uid in $1; do
    i=$((i+1)); racer "$uid" > "$out/$i" &
  done
  wait
  cat "$out"/* | grep -E "created|already_yours|conflict|not_found|sign_in_required|own_list|ERROR" | sort | uniq -c | sed 's/^ *//'
  rm -rf "$out"
}

reset_race() { psql_q -c "delete from public.reservations"; }

echo "Race 1: 24 different friends, one gift"
reset_race
RESULT1="$(race "$FRIENDS")"; echo "$RESULT1"
CREATED=$(echo "$RESULT1" | awk '$2=="created"{print $1}')
[ "${CREATED:-0}" = "1" ] || { echo "TEST FAILED: expected exactly 1 created, got '${CREATED:-0}'"; exit 1; }
[ "$(psql_q -c 'select count(*) from public.reservations')" = "1" ] || { echo "TEST FAILED: expected exactly 1 reservation row"; exit 1; }
echo "$RESULT1" | grep -q ERROR && { echo "TEST FAILED: a racing session raised an error"; exit 1; }

echo "Race 2: 24 retries from the SAME friend (idempotent)"
reset_race
SAME=$(for _ in $(seq 1 24); do echo "00000000-0000-0000-0000-000000000101"; done)
RESULT2="$(race "$SAME")"; echo "$RESULT2"
CREATED=$(echo "$RESULT2" | awk '$2=="created"{print $1}')
CONFLICTS=$(echo "$RESULT2" | awk '$2=="conflict"{print $1}')
[ "${CREATED:-0}" = "1" ] && [ -z "${CONFLICTS:-}" ] || { echo "TEST FAILED: same-friend retries must yield one 'created' and no conflicts"; exit 1; }

echo "Concurrency tests passed."
