#!/usr/bin/env bash
# pg-major-upgrade.sh — move the database of a running email-to-telegram
# compose stack from its Postgres major (16) into a new volume for the next
# major (18), before deploying the release whose docker-compose.yml names it.
#
#   pg-major-upgrade.sh [--yes] [--check]
#
# Run it in the directory of the running stack's docker-compose.yml and .env
# (for another compose file, set COMPOSE_FILE as for docker compose). Without
# --yes it only prints what it would do. With --yes it:
#   1. stops the app (the Cloudflare Worker answers a transient error while the
#      app is down, so sending servers retry: mail is delayed, not lost),
#   2. dumps the roles and the database with the new major's client,
#   3. creates the volume the release's docker-compose.yml names (PGDATA_VOLUME
#      from the environment or .env, default email-to-telegram-pgdata18) and
#      restores into a temporary Postgres 18 container on it, stopping at the
#      first error,
#   4. compares the row count of every table in schema public, the migration
#      head, the roles (passwords and settings included) and the database's
#      own grants and settings,
#   5. marks the volume complete and leaves the app stopped: deploy the
#      release next. The deploy script refuses the release without the mark,
#      or while the app runs again (mail since the dump would be lost).
# With --check as well, it does steps 1-4 into a throwaway volume, removes the
# copy and starts the app again if it was running: a rehearsal that changes
# nothing.
#
# The old volume and the running Postgres are never changed: rollback is
# deploying the previous release. On any failure the app is started again if
# it was running.
set -euo pipefail

NEW_MAJOR=18
NEW_IMAGE="postgres:18-alpine"
DB_SERVICE=postgres
APP_SERVICE=app
# Written into the new volume, "<time the app stopped> <compose project>", when
# the copy starts and once it is verified; deploy-app.sh reads both.
MARK_STARTED=etg-upgrade-started
MARK=etg-upgrade-complete

yes=0 check=0
for arg in "$@"; do
  case "$arg" in
    --yes) yes=1 ;;
    --check) check=1 ;;
    -h | --help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

say() { printf 'pg-major-upgrade: %s\n' "$*" >&2; }
die() { say "ERROR: $*"; exit 1; }

old=$(docker compose ps -q "$DB_SERVICE" 2>/dev/null || true)
[ -n "$old" ] || die "no running '$DB_SERVICE' container for the compose project in $(pwd)"
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$old")
old_version=$(docker exec "$old" postgres --version | awk '{print $3}')
old_major=${old_version%%.*}
[ "$old_major" != "$NEW_MAJOR" ] || die "'$DB_SERVICE' already runs Postgres $old_version; nothing to do"
db_user=$(docker exec "$old" printenv POSTGRES_USER)
db_name=$(docker exec "$old" printenv POSTGRES_DB)
network=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$old" | awk '{print $1}')

# The volume name the release's compose file will use, as Compose resolves it:
# this compose file if it already names it, then PGDATA_VOLUME from the
# environment, then from .env (parsed as Compose does), then the default.
volume_from="docker compose config"
NEW_VOLUME=$(docker compose config 2>/dev/null | awk -v key="pgdata${NEW_MAJOR}:" '
  /^volumes:/ { v = 1; next }
  /^[^ ]/ { v = 0 }
  v && /^  [^ ]/ { k = ($1 == key) }
  v && k && $1 == "name:" { print $2; exit }') || NEW_VOLUME=""
if [ -z "$NEW_VOLUME" ] && [ -n "${PGDATA_VOLUME:-}" ]; then
  volume_from=environment
  NEW_VOLUME=$PGDATA_VOLUME
fi
if [ -z "$NEW_VOLUME" ] && [ -f .env ]; then
  volume_from=.env
  NEW_VOLUME=$(awk -v sq="'" -v dq='"' '
    {
      sub(/\r$/, "")
      line = $0
      sub(/^[ \t]*/, "", line)
      sub(/^export[ \t]+/, "", line)
      eq = index(line, "=")
      if (eq == 0) next
      name = substr(line, 1, eq - 1)
      sub(/[ \t]+$/, "", name)
      if (name != "PGDATA_VOLUME") next
      value = substr(line, eq + 1)
      sub(/^[ \t]+/, "", value)
      q = substr(value, 1, 1)
      if (q == sq || q == dq) {
        value = substr(value, 2)
        end = index(value, q)
        if (end > 0) value = substr(value, 1, end - 1)
      } else {
        sub(/[ \t]+#.*$/, "", value)
        sub(/[ \t]+$/, "", value)
      }
      found = value
    }
    END { print found }' .env)
fi
if [ -z "$NEW_VOLUME" ]; then
  volume_from=default
  NEW_VOLUME=email-to-telegram-pgdata18
fi
if [ "$check" = 1 ]; then
  new_volume="${NEW_VOLUME}-check"
else
  new_volume="$NEW_VOLUME"
fi
temp="${project}-pg-upgrade"

if docker volume inspect "$new_volume" >/dev/null 2>&1; then
  die "volume $new_volume already exists; if it is a failed or old attempt, remove it (docker volume rm $new_volume) and run again"
fi

say "project $project: Postgres $old_version ($old) -> $NEW_IMAGE in volume $new_volume (name from $volume_from)"
say "database $db_name, owner $db_user, network $network$([ "$check" = 1 ] && echo ', rehearsal (--check)')"
if [ "$yes" != 1 ]; then
  say "dry run; pass --yes to stop the app, dump, restore and verify"
  exit 0
fi

# Before the app stops: a slow or failed pull, or a password that no longer
# works, must not cause an outage.
say "pulling $NEW_IMAGE"
docker pull -q "$NEW_IMAGE" >/dev/null
# The passwords reach the helper containers through `docker run -e NAME`
# (inherited from this environment), never on a command line or in a file.
PGPASSWORD=$(docker exec "$old" printenv POSTGRES_PASSWORD)
POSTGRES_PASSWORD=$PGPASSWORD
export PGPASSWORD POSTGRES_PASSWORD

docker run --rm --network "$network" -e PGPASSWORD "$NEW_IMAGE" \
  psql -h "$DB_SERVICE" -U "$db_user" -d "$db_name" -tAc 'select 1' >/dev/null ||
  die "cannot log in as $db_user with the $DB_SERVICE container's POSTGRES_PASSWORD (changed since with ALTER ROLE? then set POSTGRES_PASSWORD in .env to the current one and run docker compose up -d $DB_SERVICE). Nothing changed."

work=$(mktemp -d)
app_stopped=0 done_ok=0
cleanup() {
  docker rm -f "$temp" >/dev/null 2>&1 || true
  if [ "$check" = 1 ]; then docker volume rm "$new_volume" >/dev/null 2>&1 || true; fi
  rm -rf "$work"
  if [ "$app_stopped" = 1 ] && { [ "$done_ok" != 1 ] || [ "$check" = 1 ]; }; then
    say "starting $APP_SERVICE again on the old database"
    docker compose start "$APP_SERVICE" >&2 || say "ERROR: could not start $APP_SERVICE; run: docker compose start $APP_SERVICE"
  fi
}
trap cleanup EXIT

counts() { # container -> "name count" lines
  docker exec -e PGPASSWORD "$1" psql -U "$db_user" -d "$db_name" -tA -F ' ' -c "
    select 'drizzle.__drizzle_migrations', count(*)::text from drizzle.__drizzle_migrations
    union all
    select 'migration_head', coalesce(max(created_at), 0)::text from drizzle.__drizzle_migrations
    union all
    select 'roles', count(*)::text from pg_roles where rolname !~ '^pg_'
    union all
    select 'roles_digest', md5(string_agg(concat_ws(':', a.rolname, a.rolpassword, a.rolsuper, a.rolcanlogin,
      array_to_string(r.rolconfig, ',')), ';' order by a.rolname))
    from pg_authid a join pg_roles r on r.oid = a.oid where a.rolname !~ '^pg_'
    union all
    select 'database_acl', coalesce(datacl::text, 'default') from pg_database where datname = current_database()
    union all
    select 'database_settings', coalesce(string_agg(coalesce(r.rolname, '*') || ':' || array_to_string(s.setconfig, ','), ';'
      order by coalesce(r.rolname, '*') || ':' || array_to_string(s.setconfig, ',')), 'none')
    from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole
    where s.setdatabase = (select oid from pg_database where datname = current_database())" &&
  docker exec -e PGPASSWORD "$1" psql -U "$db_user" -d "$db_name" -tA -c "
    select format('select %L, count(*) from %I.%I', schemaname || '.' || tablename, schemaname, tablename)
    from pg_tables where schemaname = 'public' order by 1" |
  while IFS= read -r q; do
    docker exec -e PGPASSWORD "$1" psql -U "$db_user" -d "$db_name" -tA -F ' ' -c "$q"
  done
}

# Started again on failure or after --check only if it runs now.
if [ -n "$(docker compose ps -q --status running "$APP_SERVICE" 2>/dev/null)" ]; then
  say "stopping $APP_SERVICE"
  app_stopped=1
  docker compose stop "$APP_SERVICE"
else
  say "$APP_SERVICE is not running; it stays stopped"
fi
# deploy-app.sh refuses the copy if the app started again after this time.
stopped_at=$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)

say "dumping roles and database with the $NEW_IMAGE client"
# Every role with its SCRAM verifier, settings and memberships (etg_monitor
# included); initdb already created the owner, so only its CREATE is dropped.
docker run --rm --network "$network" -e PGPASSWORD "$NEW_IMAGE" \
  pg_dumpall -h "$DB_SERVICE" -U "$db_user" --roles-only |
  grep -vE "^CREATE ROLE \"?${db_user}\"?;" >"$work/roles.sql"
# To a file, not a pipe: pg_restore needs the archive's data offsets. With
# --create the archive also carries the database's own grants and settings.
docker run --rm --network "$network" -e PGPASSWORD -v "$work:/dump" "$NEW_IMAGE" \
  pg_dump -h "$DB_SERVICE" -U "$db_user" -d "$db_name" --create --format=custom -f /dump/db.dump
say "dump: $(du -h "$work/db.dump" | cut -f1)"

say "creating $new_volume and initializing Postgres $NEW_MAJOR"
docker volume create "$new_volume" >/dev/null
# Until the complete mark is written, deploy-app.sh treats the volume as a
# failed copy.
docker run --rm --network none -v "$new_volume:/v" --entrypoint sh "$NEW_IMAGE" \
  -c "echo '$stopped_at $project' > /v/$MARK_STARTED"
# POSTGRES_DB=postgres: initdb creates no application database, the restore
# creates it as it was.
docker run -d --name "$temp" -e POSTGRES_USER="$db_user" -e POSTGRES_DB=postgres \
  -e POSTGRES_PASSWORD -v "$new_volume:/var/lib/postgresql" -v "$work:/dump:ro" "$NEW_IMAGE" >/dev/null
# Over TCP: the entrypoint's init-time server listens only on the socket, so
# this waits for the final server.
ready=0
for _ in $(seq 120); do
  if docker exec "$temp" pg_isready -h 127.0.0.1 -U "$db_user" -d postgres -q 2>/dev/null; then ready=1; break; fi
  sleep 1
done
[ "$ready" = 1 ] || die "temporary Postgres $NEW_MAJOR did not start"

say "restoring"
# Over the socket (trusted in the image): the roles may change the owner's
# password to the one the old cluster had.
docker exec -i "$temp" \
  psql -U "$db_user" -d postgres -q -v ON_ERROR_STOP=1 <"$work/roles.sql" >/dev/null
docker exec "$temp" \
  pg_restore -U "$db_user" -d postgres --create --exit-on-error /dump/db.dump

say "comparing row counts, roles, database grants and settings, and migration head"
counts "$old" | sort >"$work/old.txt"
counts "$temp" | sort >"$work/new.txt"
if ! diff -u "$work/old.txt" "$work/new.txt" >&2; then
  die "counts differ; the old database is untouched, $new_volume holds an unmarked partial copy"
fi
say "identical: $(grep -c '^public\.' "$work/old.txt") tables, head $(awk '$1 == "migration_head" {print $2}' "$work/old.txt")"

docker exec "$temp" sh -c "echo '$stopped_at $project' > /var/lib/postgresql/$MARK"
docker stop "$temp" >/dev/null
done_ok=1
if [ "$check" = 1 ]; then
  say "rehearsal passed; the copy is removed"
else
  say "done; $APP_SERVICE stays stopped: deploy the Postgres $NEW_MAJOR release now"
  say "(to abort instead: docker compose start $APP_SERVICE && docker volume rm $new_volume)"
fi
