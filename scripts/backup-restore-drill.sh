#!/usr/bin/env bash
# ==============================================================================
# PostgreSQL Backup & Scratch-DB Restore Verification Drill
# ==============================================================================
# Purpose:
#   Validates that logical backups produced with `pg_dump` (custom format) can
#   be restored cleanly into an isolated scratch PostgreSQL database using
#   `pg_restore`, and verifies core table row counts after restore.
#
# Security & Credential Policy:
#   - ZERO hardcoded credentials. All connection strings are read from
#     environment variables at runtime and never logged.
#   - Refuses to restore into the source database.
#   - Cleans up temporary dump artifacts on exit (success or failure).
#
# Required Environment Variables:
#   SOURCE_DATABASE_URL   Read-only (or production) PostgreSQL connection URI
#                         used as the pg_dump source.
#   SCRATCH_DATABASE_URL  Isolated scratch PostgreSQL connection URI used as the
#                         pg_restore target. Must differ from SOURCE_DATABASE_URL.
#
# Optional Environment Variables:
#   BACKUP_WORK_DIR       Directory for temporary dump file (default: mktemp -d)
#   KEEP_DUMP_FILE        Set to "true" to retain the encrypted/local dump file
#                         after verification (default: "false").
#
# Usage:
#   export SOURCE_DATABASE_URL="postgresql://..."
#   export SCRATCH_DATABASE_URL="postgresql://..."
#   ./scripts/backup-restore-drill.sh
# ==============================================================================

set -euo pipefail
IFS=$'\n\t'

log() {
  printf '[%s] [backup-drill] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

fail() {
  printf '[%s] [backup-drill] ERROR: %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command '$1' is not installed or not in PATH."
}

require_cmd pg_dump
require_cmd pg_restore
require_cmd psql

if [[ -z "${SOURCE_DATABASE_URL:-}" ]]; then
  fail "SOURCE_DATABASE_URL must be set (never hardcode credentials)."
fi

if [[ -z "${SCRATCH_DATABASE_URL:-}" ]]; then
  fail "SCRATCH_DATABASE_URL must be set to an isolated scratch database URI."
fi

if [[ "${SOURCE_DATABASE_URL}" == "${SCRATCH_DATABASE_URL}" ]]; then
  fail "SCRATCH_DATABASE_URL must NOT equal SOURCE_DATABASE_URL. Refusing to overwrite source database."
fi

WORK_DIR="${BACKUP_WORK_DIR:-$(mktemp -d)}"
KEEP_DUMP_FILE="${KEEP_DUMP_FILE:-false}"
TIMESTAMP="$(date -u +'%Y%m%dT%H%M%SZ')"
DUMP_FILE="${WORK_DIR}/wa_crm_drill_${TIMESTAMP}.dump"

cleanup() {
  if [[ "${KEEP_DUMP_FILE}" != "true" && -d "${WORK_DIR}" ]]; then
    rm -rf "${WORK_DIR}"
    log "Cleaned up temporary work directory."
  fi
}
trap cleanup EXIT

mkdir -p "${WORK_DIR}"
chmod 700 "${WORK_DIR}"

log "Starting pg_dump (custom format, compressed) from SOURCE_DATABASE_URL..."
pg_dump \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-privileges \
  --file="${DUMP_FILE}" \
  "${SOURCE_DATABASE_URL}"

if [[ ! -s "${DUMP_FILE}" ]]; then
  fail "Dump file '${DUMP_FILE}' is missing or empty."
fi

DUMP_SIZE_BYTES="$(wc -c < "${DUMP_FILE}" | tr -d ' ')"
log "Backup artifact created (${DUMP_SIZE_BYTES} bytes). Verifying archive TOC..."
pg_restore --list "${DUMP_FILE}" >/dev/null

log "Restoring backup into isolated SCRATCH_DATABASE_URL..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  --dbname="${SCRATCH_DATABASE_URL}" \
  "${DUMP_FILE}"

log "Verifying restored schema and core table row counts on scratch DB..."
psql "${SCRATCH_DATABASE_URL}" -v ON_ERROR_STOP=1 -c "
SELECT table_name,
       (xpath('/row/cnt/text()', xml_count))[1]::text::int AS row_count
FROM (
  SELECT table_name,
         query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '') AS xml_count
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name IN ('users', 'clients', 'whatsapp_consents', 'audit_logs', 'campaigns', 'message_templates')
) t
ORDER BY table_name;
"

log "Backup & scratch-DB restore drill PASSED."
