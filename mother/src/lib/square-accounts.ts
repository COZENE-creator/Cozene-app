import { query, queryOne, transaction } from "./db";
import { seal, open } from "./secret-box";
import { listLocations, normalizeEnvironment, type SquareCreds, type SquareEnvironment, type SquareLocation } from "./square";

/**
 * Square accounts saved in Mother (会計 page). One is active per store; it is
 * used for importing bills, the webhook and in-app orders. With no saved
 * account the SQUARE_* env vars are used, as before.
 */

export type ActiveSquare = SquareCreds & {
  /** null = env vars. */
  accountId: string | null;
  label: string;
  locationId: string | null;
  webhookKey: string | null;
};

export type SquareAccountInfo = {
  id: string;
  label: string;
  environment: SquareEnvironment;
  token_hint: string;
  has_webhook_key: boolean;
  location_id: string | null;
  location_name: string | null;
  is_active: boolean;
  /** false when the token can't be decrypted (the server's secret changed). */
  readable: boolean;
};

type Row = {
  id: string;
  store_id: string;
  label: string;
  environment: SquareEnvironment;
  access_token_enc: string;
  token_hint: string;
  webhook_key_enc: string | null;
  location_id: string | null;
  location_name: string | null;
  is_active: boolean;
};

/** The env-var account, if the server has one configured. */
export function envSquare(): Omit<ActiveSquare, "locationId"> | null {
  const token = process.env.SQUARE_ACCESS_TOKEN?.trim();
  if (!token) return null;
  return {
    token,
    environment: normalizeEnvironment(process.env.SQUARE_ENVIRONMENT),
    accountId: null,
    label: "env",
    webhookKey: process.env.SQUARE_WEBHOOK_SIGNATURE_KEY?.trim() || null,
  };
}

function fromRow(r: Row): ActiveSquare | null {
  const token = open(r.access_token_enc);
  if (!token) return null;
  return {
    token,
    environment: r.environment,
    accountId: r.id,
    label: r.label,
    locationId: r.location_id,
    webhookKey: open(r.webhook_key_enc),
  };
}

/** Credentials the store uses now: its active saved account, else the env vars. */
export async function activeSquare(storeId: string): Promise<ActiveSquare | null> {
  const row = await queryOne<Row>(`SELECT * FROM square_accounts WHERE store_id = $1 AND is_active`, [storeId]);
  if (row) return fromRow(row);
  const env = envSquare();
  if (!env) return null;
  const store = await queryOne<{ square_location_id: string | null }>(
    `SELECT square_location_id FROM stores WHERE id = $1`, [storeId]
  );
  return { ...env, locationId: store?.square_location_id ?? null };
}

/**
 * Who may have signed a webhook: every store's active account with a signature
 * key, then the env vars (store found from the event's location).
 */
export async function webhookAccounts(): Promise<(ActiveSquare & { storeId: string | null })[]> {
  const rows = await query<Row>(`SELECT * FROM square_accounts WHERE is_active AND webhook_key_enc IS NOT NULL`);
  const out: (ActiveSquare & { storeId: string | null })[] = [];
  for (const r of rows) {
    const a = fromRow(r);
    if (a?.webhookKey) out.push({ ...a, storeId: r.store_id });
  }
  const env = envSquare();
  if (env?.webhookKey) out.push({ ...env, locationId: null, storeId: null });
  return out;
}

export async function listAccounts(storeId: string): Promise<SquareAccountInfo[]> {
  const rows = await query<Row>(
    `SELECT * FROM square_accounts WHERE store_id = $1 ORDER BY is_active DESC, created_at`, [storeId]
  );
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    environment: r.environment,
    token_hint: r.token_hint,
    has_webhook_key: Boolean(r.webhook_key_enc),
    location_id: r.location_id,
    location_name: r.location_name,
    is_active: r.is_active,
    readable: open(r.access_token_enc) !== null,
  }));
}

/** Keep stores.square_location_id on the active account's location (older lookups use it). */
async function syncStoreLocation(storeId: string): Promise<void> {
  await query(
    `UPDATE stores SET square_location_id =
       COALESCE((SELECT location_id FROM square_accounts WHERE store_id = $1 AND is_active), square_location_id),
       updated_at = now()
     WHERE id = $1`,
    [storeId]
  );
}

/**
 * Save a new account after checking the token with Square. Becomes active if
 * the store has none yet. Throws Square's error text when the token is wrong.
 */
export async function addAccount(
  storeId: string,
  input: { label: string; environment: SquareEnvironment; token: string; webhookKey: string | null },
  staff: string
): Promise<{ id: string; locations: SquareLocation[] }> {
  const locations = (await listLocations({ token: input.token, environment: input.environment }))
    .filter((l) => l.status !== "INACTIVE");
  const only = locations.length === 1 ? locations[0] : null;
  const hasActive = await queryOne(`SELECT 1 FROM square_accounts WHERE store_id = $1 AND is_active`, [storeId]);
  const row = await queryOne<{ id: string }>(
    `INSERT INTO square_accounts
       (store_id, label, environment, access_token_enc, token_hint, webhook_key_enc,
        location_id, location_name, is_active, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [storeId, input.label, input.environment, seal(input.token), input.token.slice(-4),
     input.webhookKey ? seal(input.webhookKey) : null, only?.id ?? null, only?.name ?? null, !hasActive, staff]
  );
  await syncStoreLocation(storeId);
  return { id: row!.id, locations };
}

/** Switch the store to this account. */
export async function activateAccount(storeId: string, id: string): Promise<boolean> {
  return transaction(async (q) => {
    const found = await q(`SELECT 1 FROM square_accounts WHERE id = $1 AND store_id = $2`, [id, storeId]);
    if (!found.length) return false;
    await q(`UPDATE square_accounts SET is_active = false, updated_at = now() WHERE store_id = $1 AND is_active AND id <> $2`, [storeId, id]);
    await q(`UPDATE square_accounts SET is_active = true, updated_at = now() WHERE id = $1`, [id]);
    await q(
      `UPDATE stores SET square_location_id = COALESCE((SELECT location_id FROM square_accounts WHERE id = $2), square_location_id),
              updated_at = now() WHERE id = $1`,
      [storeId, id]
    );
    return true;
  });
}

export async function deleteAccount(storeId: string, id: string): Promise<boolean> {
  const r = await query(`DELETE FROM square_accounts WHERE id = $1 AND store_id = $2 RETURNING id`, [id, storeId]);
  return r.length > 0;
}

/** Add or replace the webhook signature key (often copied after the account is saved). */
export async function setWebhookKey(storeId: string, id: string, webhookKey: string | null): Promise<boolean> {
  const r = await query(
    `UPDATE square_accounts SET webhook_key_enc = $3, updated_at = now() WHERE id = $1 AND store_id = $2 RETURNING id`,
    [id, storeId, webhookKey ? seal(webhookKey) : null]
  );
  return r.length > 0;
}

/** Which Square location is this store. accountId null = the env-var account. */
export async function setLocation(storeId: string, accountId: string | null, location: SquareLocation): Promise<void> {
  if (accountId) {
    await query(
      `UPDATE square_accounts SET location_id = $3, location_name = $4, updated_at = now() WHERE id = $1 AND store_id = $2`,
      [accountId, storeId, location.id, location.name ?? null]
    );
    await syncStoreLocation(storeId);
  } else {
    await query(`UPDATE stores SET square_location_id = $2, updated_at = now() WHERE id = $1`, [storeId, location.id]);
  }
}

/** The URL to paste into Square → Webhooks (it is part of what Square signs). */
export function squareWebhookUrl(baseUrl: string): string {
  return process.env.SQUARE_WEBHOOK_URL?.trim() || `${baseUrl.replace(/\/+$/, "")}/api/webhooks/square`;
}
