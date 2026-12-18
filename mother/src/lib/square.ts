import crypto from "crypto";

// Square API client + webhook signature verification. Every call takes the
// credentials to use: the store's active account saved in Mother (会計 page),
// or the SQUARE_* env vars when none is saved (see square-accounts.ts).

const SQUARE_VERSION = "2024-06-04";

export type SquareEnvironment = "production" | "sandbox";
export type SquareCreds = { token: string; environment: SquareEnvironment };

/** "production" when the value says so (tolerates Production, quotes, CRLF). */
export function normalizeEnvironment(v: string | null | undefined): SquareEnvironment {
  return (v ?? "").replace(/["'\s]/g, "").toLowerCase() === "production" ? "production" : "sandbox";
}

function apiBase(env: SquareEnvironment): string {
  // SQUARE_API_BASE: tests point this at a local fake Square.
  if (process.env.SQUARE_API_BASE) return process.env.SQUARE_API_BASE;
  return env === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
}

/**
 * Verify the Square webhook signature.
 * Square signs base64(HMAC-SHA256(signatureKey, notificationUrl + rawBody)).
 * The notification URL must EXACTLY match what's configured in Square.
 */
export function verifySquareSignature(rawBody: string, signature: string | null, key: string | null, url: string): boolean {
  if (!key || !url || !signature) return false;
  const expected = crypto.createHmac("sha256", key).update(url + rawBody).digest("base64");
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

function headers(c: SquareCreds) {
  return {
    Authorization: `Bearer ${c.token}`,
    "Square-Version": SQUARE_VERSION,
    "Content-Type": "application/json",
  };
}

async function squareGet<T>(c: SquareCreds, path: string): Promise<T | null> {
  const res = await fetch(`${apiBase(c.environment)}${path}`, { headers: headers(c) });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

async function squarePost<T>(c: SquareCreds, path: string, body: unknown): Promise<T | null> {
  const res = await fetch(`${apiBase(c.environment)}${path}`, {
    method: "POST",
    headers: headers(c),
    body: JSON.stringify(body),
  });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

// ─── Types (only the fields we consume) ───────────────────────────────────
export type SquareMoney = { amount?: number; currency?: string };
export type SquareLineItem = {
  uid?: string;
  name?: string;
  variation_name?: string;
  quantity?: string;
  base_price_money?: SquareMoney;
  total_money?: SquareMoney;
  catalog_object_id?: string;
};
export type SquareOrder = {
  id: string;
  location_id?: string;
  reference_id?: string;
  /** Name staff gave the ticket at the register ("C3", "Table 2"): how bills find their seat. */
  ticket_name?: string;
  state?: string;
  total_money?: SquareMoney;
  created_at?: string;
  closed_at?: string;
  line_items?: SquareLineItem[];
};
export type SquarePayment = {
  id: string;
  order_id?: string;
  location_id?: string;
  amount_money?: SquareMoney;
  status?: string;
  created_at?: string;
};

export function retrieveOrder(c: SquareCreds, orderId: string) {
  return squareGet<{ order?: SquareOrder }>(c, `/v2/orders/${orderId}`).then((r) => r?.order ?? null);
}

export function retrievePayment(c: SquareCreds, paymentId: string) {
  return squareGet<{ payment?: SquarePayment }>(c, `/v2/payments/${paymentId}`).then(
    (r) => r?.payment ?? null
  );
}

/**
 * Create an order in Square with `reference_id` set to the LINE userId so the
 * resulting order.* webhook auto-links back to the Cozene customer. Used by the
 * in-app ordering flow (M5).
 */
export function createOrder(c: SquareCreds, input: {
  locationId: string;
  referenceId: string;
  idempotencyKey: string;
  lineItems: { name: string; quantity: string; amount: number; currency: string }[];
}) {
  return squarePost<{ order?: SquareOrder }>(c, `/v2/orders`, {
    idempotency_key: input.idempotencyKey,
    order: {
      location_id: input.locationId,
      reference_id: input.referenceId,
      line_items: input.lineItems.map((li) => ({
        name: li.name,
        quantity: li.quantity,
        base_price_money: { amount: li.amount, currency: li.currency },
      })),
    },
  }).then((r) => r?.order ?? null);
}

// ─── Reading the store's sales (admin) ─────────────────────────────────────

/** Like squarePost/squareGet, but throws Square's own error text (shown to staff). */
async function squareCall<T>(c: SquareCreds, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${apiBase(c.environment)}${path}`, {
    method,
    headers: headers(c),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as
    | (T & { errors?: { code?: string; detail?: string }[] })
    | null;
  if (!res.ok || !data) {
    const e = data?.errors?.[0];
    throw new Error(`Square ${res.status}: ${e?.detail ?? e?.code ?? "request failed"}`);
  }
  return data;
}

export type SquareLocation = { id: string; name?: string; status?: string };

export async function listLocations(c: SquareCreds): Promise<SquareLocation[]> {
  const r = await squareCall<{ locations?: SquareLocation[] }>(c, "GET", "/v2/locations");
  return r.locations ?? [];
}

/**
 * One page of completed bills closed in [startAt, endAt), oldest first.
 * Pass the returned cursor back for the next page (null = done).
 */
export async function searchCompletedOrders(c: SquareCreds, input: {
  locationId: string;
  startAt: string;
  endAt: string;
  cursor?: string | null;
  limit?: number;
}): Promise<{ orders: SquareOrder[]; cursor: string | null }> {
  const r = await squareCall<{ orders?: SquareOrder[]; cursor?: string }>(c, "POST", "/v2/orders/search", {
    location_ids: [input.locationId],
    cursor: input.cursor ?? undefined,
    limit: input.limit ?? 100,
    query: {
      filter: {
        state_filter: { states: ["COMPLETED"] },
        date_time_filter: { closed_at: { start_at: input.startAt, end_at: input.endAt } },
      },
      sort: { sort_field: "CLOSED_AT", sort_order: "ASC" },
    },
  });
  return { orders: r.orders ?? [], cursor: r.cursor ?? null };
}
