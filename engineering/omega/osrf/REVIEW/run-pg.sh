#!/usr/bin/env bash
# Optional local replay in two new disposable clusters. Never take a DB URL.
set -euo pipefail
umask 077
test "$#" = 3
here=$(cd "$(dirname "$0")" && pwd -P)
export ADAPTER SAMPLE W O
ADAPTER=$(cd "$1" && pwd -P)
SAMPLE=$(cd "$2" && pwd -P)
W=$(cd "$3" && pwd -P)
O="$W/pg-evidence"
unset NODE_OPTIONS NODE_PATH PYTHONPATH PYTHONHOME PGDATA PGHOST PGUSER PGPORT PGPASSWORD PGSERVICE PGSERVICEFILE KRATT_INFERENCE_TEST_DATABASE_URL
export GIT_NO_REPLACE_OBJECTS=1 GIT_ALLOW_PROTOCOL=
test "$(node -v)" = v22.24.0
test "$(postgres --version)" = 'postgres (PostgreSQL) 17.12'
test "$(git -C "$ADAPTER" rev-parse HEAD)" = aae36491e8289060e16313fd7f758d18a2f5cc84
test -z "$(git -C "$ADAPTER" status --porcelain --untracked-files=all)"
test "$(cd "$ADAPTER" && node -p 'require("pg/package.json").version')" = 8.23.1
cmp "$here/../NATIVE_RUNTIME/source.json" "$SAMPLE/source.json"
mkdir -m 700 "$O" "$O/TEST_EVIDENCE" "$O/RECOVERY_EVIDENCE"
python3 -E -s -B "$here/pgcheck.py" base
python3 -E -s -B "$here/pgcheck.py" native
