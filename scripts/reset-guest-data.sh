#!/usr/bin/env bash
# Cozene — wipe all guest/test data before go-live.
#
# Deletes every guest-generated record: guests, users, identities, consents,
# visits, orders, payments, reservations, ratings, tag assignments, benefit
# redemptions, push campaigns/deliveries, webhook events.
#
# Keeps all store configuration and content: stores, menu categories/items,
# specials, recommendations (今日のおすすめ), benefits (e.g. first-visit glass),
# tag definitions, reservation availability, uploaded photos (media).
#
# Usage:
#   scripts/reset-guest-data.sh            # uses DATABASE_URL from mother/.env.local
#   DATABASE_URL=postgres://... scripts/reset-guest-data.sh
#
# Takes a backup first (scripts/backup-db.sh), shows row counts, and asks you
# to type RESET before deleting anything.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if [ -z "${DATABASE_URL:-}" ]; then
  ENV_FILE="$ROOT/mother/.env.local"
  [ -f "$ENV_FILE" ] || { echo "DATABASE_URL not set and $ENV_FILE not found" >&2; exit 1; }
  DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"')"
fi
[ -n "$DATABASE_URL" ] || { echo "DATABASE_URL is empty" >&2; exit 1; }
export DATABASE_URL

GUEST_TABLES=(
  special_ratings
  benefit_redemptions
  reservation_events
  reservations
  push_deliveries
  push_campaigns
  user_tags
  payments
  order_guests
  order_items
  orders
  visits
  consents
  user_identities
  users
  guests
  webhook_events
)

echo "Current guest-data row counts:"
for t in "${GUEST_TABLES[@]}"; do
  n="$(psql "$DATABASE_URL" -X -A -t -c "SELECT count(*) FROM $t" 2>/dev/null || echo "missing")"
  printf '  %-22s %s\n' "$t" "$n"
done
echo
echo "Kept untouched: stores, menu_categories, menu_items, specials,"
echo "recommendations, benefits, tags, reservation_availability, media."
echo

printf 'Type RESET to take a backup and permanently delete the rows above: '
read -r answer
[ "$answer" = "RESET" ] || { echo "Aborted — nothing deleted."; exit 1; }

echo "Backing up first..."
"$ROOT/scripts/backup-db.sh"

# One statement so the FK web (users.guest_id -> guests, deliveries -> campaigns,
# redemptions -> visits, ...) truncates atomically; no CASCADE, so if a future
# migration adds a table referencing these, this fails loudly instead of
# silently emptying it — add the new table to GUEST_TABLES.
TABLES_SQL="$(IFS=,; echo "${GUEST_TABLES[*]}")"
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "TRUNCATE TABLE $TABLES_SQL;"

echo "Done. Guest data wiped; store content and settings kept."
echo "Verify in Mother: Customers, Campaigns and Reservations should be empty."
