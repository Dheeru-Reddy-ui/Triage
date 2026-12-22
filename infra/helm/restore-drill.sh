#!/bin/sh
# Run in a disposable, network-isolated PostgreSQL container as the postgres OS user.
set -eu
export PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres
work=$(mktemp -d)
initdb -D "$work/source" --auth-local=trust --auth-host=reject >/dev/null
start() { pg_ctl -D "$work/$1" -o "-k /tmp -c listen_addresses='' -p $2" -l "$work/$1.log" -w start; }
start source 5432
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE triage_owner LOGIN;
CREATE DATABASE triage OWNER triage_owner;
CREATE ROLE triage_app LOGIN NOBYPASSRLS;
CREATE ROLE triage_copilot NOLOGIN NOBYPASSRLS;
GRANT triage_copilot TO triage_owner WITH ADMIN OPTION;
GRANT triage_app TO triage_owner;
SQL
export PGDATABASE=triage
for file in /schema/*.sql; do
  PGUSER=triage_owner psql -Xq -v ON_ERROR_STOP=1 -f "$file" >/dev/null
done
psql -Xq -v ON_ERROR_STOP=1 -c "CREATE TABLE recovery_probe (id int primary key, data text); INSERT INTO recovery_probe SELECT n,md5(n::text) FROM generate_series(1,1000) n;"
probe() { psql -XAtq -v ON_ERROR_STOP=1 -c "SELECT count(*),md5(string_agg(data,',' ORDER BY id)),(SELECT relforcerowsecurity FROM pg_class WHERE oid='review_jobs'::regclass) FROM recovery_probe"; }
before=$(probe)
pg_basebackup -D "$work/recovered" --checkpoint=fast --wal-method=stream
pg_verifybackup "$work/recovered"
psql -Xq -v ON_ERROR_STOP=1 -c "INSERT INTO recovery_probe VALUES (1001,'after backup')"
test "$(probe)" != "$before"
pg_ctl -D "$work/source" -w stop
export PGPORT=5433
start recovered 5433
after=$(probe)
test "$before" = "$after"
case "$after" in 1000\|*\|t) echo "PASS restored $after";; *) exit 1;; esac
pg_ctl -D "$work/recovered" -w stop
