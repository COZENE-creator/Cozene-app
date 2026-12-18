# Cozene Mother System (Phase 2)

Admin console + backend for Cozene. One Next.js app that:

- **Ingests** LINE check-ins (`/api/checkin`, a drop-in for the Phase-1 Apps Script),
  LINE follow/unfollow (`/api/webhooks/line`), Square orders/payments (`/api/webhooks/square`),
  and in-app orders (`/api/order`).
- **Manages** customers + tags and **sends LINE push** campaigns, recording per-recipient
  delivery results (`/api/push/send`).
- **Collects weekly-special ratings** — after paying, the guest gets a LIFF screen with the
  dish photo and Good / OK / Not good (`/api/specials/current`, `/api/specials/rate`).
  The result drives follow-up push: target guests *by how they rated*, and generate the
  message copy from the result (Compose → "By weekly special rating" → "Draft from result").

Data lives in **PostgreSQL** (`../db/migrations/0001_phase2.sql`).

## Architecture

```
LIFF client (web/)  ──POST /api/checkin──▶  ┌──────────────────────┐
                    ──POST /api/order────▶  │   Next.js (mother/)  │──▶ PostgreSQL
LINE OA  ──webhook──▶ /api/webhooks/line  │   API routes + admin │
Square   ──webhook──▶ /api/webhooks/square│   UI (React)         │──▶ LINE Messaging API (push)
Admin browser ─────▶ /customers /push ... └──────────────────────┘──▶ Square API (fetch/create)
```

Identity model: `users` is keyed on the push-capable LINE `userId` (the LIFF and Messaging API
channels are linked, so it is the same id). `user_identities` maps every source ref
(liff / square / …) to a user so refs without a LINE id (e.g. a Square customer) link later.
See `../db/migrations/0001_phase2.sql` for the full schema.

## Setup

```bash
cd mother
npm install
cp .env.example .env.local          # fill in DB + LINE + Square + admin values

# create the schema + default store
npm run db:migrate                    # applies every db/migrations/*.sql in order
npm run db:seed                       # inserts the store with slug 'store_001'

npm run dev                           # http://localhost:3000
```

Point the LIFF client at this app: in `../web/config.js` set
`ENDPOINT_URL = <host>/api/checkin` and `ORDER_URL = <host>/api/order`. The rating screen
(`../web/rate.html`) derives its endpoints from `ENDPOINT_BASE`, or set
`SPECIAL_CURRENT_URL` / `SPECIAL_RATE_URL` explicitly.

## Environment variables

| Var | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `PGSSL` | set to `require` for managed Postgres needing TLS |
| `LINE_CHANNEL_ACCESS_TOKEN` | Messaging API push (server-only) |
| `LINE_CHANNEL_SECRET` | verify `X-Line-Signature` on the webhook |
| `SQUARE_ACCESS_TOKEN` | fallback only: Square accounts are normally added in Mother → 会計 |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | verify Square webhook signature |
| `SQUARE_WEBHOOK_URL` | exact public webhook URL (part of the signed payload) |
| `SQUARE_ENVIRONMENT` | `sandbox` or `production` |
| `ADMIN_EMAILS`, `ADMIN_PASSWORD` | admin login allowlist + shared password |
| `ADMIN_SESSION_SECRET` | signs the session cookie and the staff reservation reply links |
| `APP_BASE_URL` | public origin for links in staff LINE messages, e.g. `https://app.cozene.jp` (falls back to the request host) |
| `DEFAULT_STORE_SLUG` | store used for single-store webhook/push resolution, and the store the admin console edits |
| `LINE_LOGIN_CHANNEL_IDS` | Mini App: channel ids allowed as ID-token `aud` (comma-separated) |
| `MINIAPP_LIFF_ID` | Mini App LIFF id, prefills the Seat QR page and the Mini App link in guest reservation messages |
| `CONSENT_POLICY_VERSION` | bump when the consent wording changes → guests re-consent |
| `LINE_ID_TOKEN_DEV` | `1` = accept `dev:<userId>` tokens for local testing. **Never in production.** |

## LINE Mini App (Cozene Base pilot, all partner stores)

One Mini App serves every store. The QR on each table opens
`https://miniapp.line.me/<MINIAPP_LIFF_ID>?store=<slug>&table=<no>`; the app is `../web/miniapp/`.

| Guest sees | Login? | Backed by |
|---|---|---|
| Home: store name + "scan your seat QR" (in-app scanner → check-in); hours, access, address, phone below the menu | no (login when checking in) | `GET /api/app/store` ← Mother **Store** page |
| Menu (wine by the glass, food, desserts) | no | `GET /api/app/store` ← Mother **Menu** page |
| Consent: store data use (required) + partner sharing (optional) | yes | `POST /api/app/consent` → `consents` |
| Check-in: table (from QR), party size, timestamp | yes | `POST /api/app/checkin` → `visits` |
| First-visit reward (wording editable or switched off in **Store → 初回来店特典**), staff confirm with PIN, once per guest | yes | `POST /api/app/redeem` → `benefit_redemptions` |
| Member card: visit count | yes | `POST /api/app/me` |
| 本日のおすすめ (top of the Menu tab): today-only or until removed | no | `GET /api/app/store` ← Mother **本日のおすすめ** |
| 予約 tab: ○/△/× availability calendar (staff set it in Mother **予約**); request (date, time, party, name, phone, note) | yes | `POST /api/app/reservations` |
| New requests → LINE message to the staff accounts chosen in **予約 → 予約の受付設定**, with a reply link (`/r/<id>?u=&t=`, no login) to confirm / suggest another time / decline from a phone. The guest gets each reply on LINE and can book a suggested time in one tap. Every step → `reservation_events`, shown on **予約** and the customer page | yes | `/api/reservations/reply`, `/api/admin/reservations` |
| Check-in: only during opening hours (**店舗情報 → チェックインの受付時間**), once per guest per business day (days change at 05:00); a re-scan the same day updates table/party | yes | `POST /api/app/checkin` (error `outside_hours`) |
| Member rewards (free text, e.g. "1st visit: a glass of wine, 3rd visit: special glass") on the member card; empty = hidden | no | `GET /api/app/store` ← Mother **Store** → 会員特典 |
| LINE 友だち追加 button on the check-in sheet and member card (hidden there once the guest is a friend) | no | Mother **Store** → LINE友だち追加リンク |
| Privacy policy (`../privacy.html`) | no | `GET /privacy` — linked from the consent sheet and member page |

**Identity.** The client sends `liff.getIDToken()`, never a bare userId; the server verifies it
with LINE (`src/lib/line-login.ts`). All stores live under one LINE provider, so the userId is
the same person everywhere → `guests` (cross-store) ← `users.guest_id` (per store). Nothing is
recorded against a store until the guest agrees to store data use.

**Languages.** Both apps are Japanese by default with an English switch. Mother: 日本語 / EN in
the sidebar and on the login page (cookie `cz_lang`); text sits next to where it is used as
`tr("顧客", "Customers")` — `getTr()` (`src/lib/lang-server.ts`) in server components and route
handlers, `useTr()` (`src/app/LangProvider.tsx`) in client components. Mini App: guests switch to English in the tab bar (remembered per
phone). Interface text is in `../web/miniapp/miniapp.js` (`STRINGS`). Store, menu and benefit
text: the regular columns hold Japanese, English sits in each row's `translations` jsonb
(`../db/migrations/0004_i18n.sql`) and falls back to Japanese when missing. Mother → Store / Menu
have English fields and an **Auto-translate from Japanese** button (`/api/admin/translate`,
Claude API) that is enabled when `ANTHROPIC_API_KEY` is set. To add a language: add it to
`LANGUAGES` in `src/lib/i18n.ts` and a `STRINGS` block in `miniapp.js`.

**Rules.** Re-scanning within 3 h updates the same visit (no inflated visit counts). The free
glass is available during the guest's first visit at that store (6 h window) and can be
redeemed once (DB unique key). Wrong PINs: 5 per guest per 15 min (in-memory — move to the DB
before running more than one instance). Push campaigns skip guests who declined data use.

**LINE setup (one-time).**
1. In the Cozene provider (the one that owns the Messaging API channel), create a **LINE MINI
   App** channel. Endpoint URL = `<pages-url>/miniapp/`. Scopes: `openid`, `profile`. Turn on
   **Scan QR** (Web app settings) so the Home tab can open the camera (`liff.scanCodeV2`).
2. Put its channel id in `LINE_LOGIN_CHANNEL_IDS` and its LIFF id in `MINIAPP_LIFF_ID` (here) and
   in the `MINIAPP_LIFF_ID` repo variable (GitHub Pages build).
3. Mother → **Store**: fill the profile, set the **staff PIN**. → **Menu**: replace the
   placeholder items. → **Seat QR**: enter the counter seats and tables, save, print one QR per
   seat. Guests scan it with the LINE camera or from the Mini App's Home tab.
4. Unverified Mini Apps can be used by guests right away; apply for LINE verification when ready
   (review takes weeks — start early).

**Adding a store.** Insert a `stores` row (slug), its menu and a `first_visit_glass` benefit
(see `../db/seed.sql`), and print its QRs. Same Mini App, same LIFF id. The admin console
currently edits the `DEFAULT_STORE_SLUG` store — a store switcher is the next step for multi-store.

**Local test without LINE.** Run Mother with `LINE_ID_TOKEN_DEV=1`, set `DEV_USER_ID` in
`../web/config.js`, serve `../web` (`../scripts/dev.sh --no-tunnel`) and open
`http://localhost:8080/miniapp/?store=cozene-base&table=1`.

## Backups

`scripts/backup-db.sh` dumps the PostgreSQL database (`DATABASE_URL` in `.env.local`) to
`~/backups/cozene-YYYYMMDD-HHMM.sql.gz`, keeps 14 days, and also copies each dump to S3 when
`BACKUP_S3_URI` is set. Run it daily from cron:

```
0 4 * * * /home/ubuntu/cozene/scripts/backup-db.sh >> /home/ubuntu/backups/backup.log 2>&1
```

Restore steps are in the script header.

## Register the webhooks

- **LINE**: Messaging API channel → Webhook URL = `<host>/api/webhooks/line`, enable "Use webhook".
- **Square**: Developer Dashboard → Webhooks → subscribe `order.created`, `order.updated`,
  `payment.created`, `payment.updated`; Notification URL = `<host>/api/webhooks/square`
  (must equal `SQUARE_WEBHOOK_URL`).

## Square bills ↔ LINE guests (Mother → 会計)

Register bills carry no LINE id, so Mother links each completed bill to the guests who
checked in (migration `0011_square_matching.sql`, logic in `src/lib/square-match.ts`):

- **Seat**: the Square ticket name names the seat (`C3`, `Table 2`, `テーブル2`, `C3-4`) and a
  guest checked in there in the 5 h before → linked (a table's party shares the bill).
- **Time**: no seat on the ticket and only one party checked in → linked.
- Otherwise **要確認**: staff tick the guests on the 会計 page, or mark 該当なし.

Setup (no env file needed): Mother → 会計 → **＋ アカウントを追加** → name, Live/Sandbox, the
access token (checked with Square, stored AES-GCM encrypted in `square_accounts`, never sent to
the browser) and the webhook signature key. Paste the notification URL shown on the page into
Square → Webhooks. Several accounts can be saved; **このアカウントを使う** switches the active
one (imports, webhook, in-app orders). Choose the location → import past bills from a start
date (re-importing never duplicates). Ask staff to name each ticket after the seat. Customer
spend splits a shared bill equally across its guests.

The `SQUARE_*` env vars still work as a fallback for a store with no saved account. The
encryption key is `SETTINGS_SECRET`, else `ADMIN_SESSION_SECRET`; changing it makes saved
tokens unreadable (the page says so: delete and add them again).

## Automatic tags (Mother → タグ)

A tag can have a rule (migration `0013_auto_tags.sql`, rules in `src/lib/auto-tag-rules.ts`,
engine in `src/lib/auto-tags.ts`). Customers who match get it (`user_tags.source = 'rule'`) and
lose it when they stop matching; tags set by hand (`'manual'`) are never touched.

- **Ordered**: bill items whose Mother menu category (e.g. グラスワイン 赤, 肉料理) or name keywords
  match, minus exclude words (「赤ワイン煮込み」 is a dish), N items or more.
- **Check-in time** (Japan time, may wrap midnight), **spend per person** (bill ÷ guests on it,
  averaged), **days since last visit** (e.g. 7–13: removed on the next visit).
- 「おすすめの自動タグを追加」 adds the COZENE BASE set (wines, meat/fish/salad/dessert, dinner,
  wine bar, high spend, one week after). Each is editable.
- Recomputed after each check-in and Square bill, before a push to a tag, and when the tag or
  customer pages open (at most once a minute). No cron needed.

## Verification (per milestone)

- **M1** – `POST /api/checkin` with a `text/plain` JSON body → one new `visits` row +
  `{ok, visit_id, checked_in_at}`. (Scanning the Phase-1 QR does this end-to-end.)
- **M2** – add/remove the OA as a friend → a `users` row toggles `is_friend`; replaying the
  same webhook does not duplicate (dedup via `webhook_events`).
- **M3** – Compose → send to "All friends" → LINE push arrives, a `push_deliveries` row per
  recipient shows `sent`/`failed` with the LINE request id on `/push/[id]`.
- **M4** – Square sandbox order + payment → `orders`/`order_items`/`payments` upsert; replays
  are idempotent.
- **M5** – place an in-app order (`web/order.html`) → Square order created with `reference_id`,
  the webhook auto-links `orders.user_id`; assign a tag and send a "By tag" campaign.

Guards verified without a DB (routing, CORS, LINE/Square signature checks, admin auth): all pass.
The DB-backed flows above require a running Postgres.

## Build order / status

M1–M5 are implemented (see the repo plan). Deferred to Phase 3+: scheduled sends (the
`scheduled_at` column exists; no cron worker yet), Claude auto-tagging (`user_tags.source`
+ `confidence` already present), content-match delivery, and a segment-rule builder
(audience is `all` / `tag` today).
