import { query, queryOne, transaction } from "./db";
import { searchCompletedOrders, type SquareOrder, type SquareCreds } from "./square";
import { upsertSquareOrder } from "./orders";

/**
 * Link Square bills to the LINE guests who checked in.
 *
 * A bill from the register carries no LINE id, but the guest scanned a seat
 * QR (store, seat, time) and the bill has a time and usually a ticket name
 * ("C3", "Table 2"). Rules, for guests checked in up to 5 h before the bill:
 *   seat    the ticket names the seat and a guest checked in there  → linked
 *   time    no seat on the ticket, only one party checked in        → linked
 *   pending several possible guests                                 → 要確認
 *   none    nobody checked in                                       → left alone
 * A guest already on another bill that evening is not offered again.
 */

export type MatchStatus = "reference" | "seat" | "time" | "manual" | "pending" | "none" | "ignored";

const AUTO_WINDOW_MIN = 5 * 60;
const MANUAL_WINDOW_MIN = 12 * 60;
/** A table's party: guests at the seat who checked in within this of the last one. */
const PARTY_SPREAD_MS = 90 * 60 * 1000;

// ─── seats from the ticket name ────────────────────────────────────────────

/** Seat code as stored in visits.table_no, upper-cased; bare numbers are tables (old QRs). */
export function seatKey(code: string): string {
  const t = code.normalize("NFKC").trim().toUpperCase();
  return /^\d{1,2}$/.test(t) ? `T${Number(t)}` : t;
}

/**
 * Seat codes a ticket name points at: "C3" "c-3" "カウンター3" "Counter 3" → C3;
 * "T2" "Table 2" "テーブル2" "卓2" "2" → T2; "C3-4" / "C3~C4" → C3, C4.
 */
export function parseSeats(ticket: string | null | undefined): string[] {
  if (!ticket) return [];
  const t = ticket.normalize("NFKC").toUpperCase().trim();
  if (/^\d{1,2}$/.test(t)) return [`T${Number(t)}`];
  const out = new Set<string>();
  const re = /(?<![A-Z])(COUNTER|カウンター|TABLE|テーブル|卓|C|T)\s*[-#.]?\s*(\d{1,2})(?:\s*[-~〜]\s*[CT]?(\d{1,2}))?(?!\d)/g;
  for (const m of Array.from(t.matchAll(re))) {
    const kind = /^(COUNTER|カウンター|C)$/.test(m[1]) ? "C" : "T";
    const a = Number(m[2]);
    const b = m[3] ? Number(m[3]) : a;
    if (b > a && b - a <= 12) for (let i = a; i <= b; i++) out.add(`${kind}${i}`);
    else out.add(`${kind}${a}`);
  }
  return Array.from(out);
}

// ─── candidates ────────────────────────────────────────────────────────────

export type Candidate = {
  visit_id: string;
  user_id: string;
  display_name: string | null;
  table_no: string | null;
  checked_in_at: string;
  /** Already on another bill. */
  taken: boolean;
};

/** Guests (latest check-in each) at the store from `minutes` before the bill to 15 min after. */
export async function candidatesFor(
  storeId: string, at: string | Date, minutes: number, orderId: string
): Promise<Candidate[]> {
  const rows = await query<Candidate>(
    `SELECT DISTINCT ON (v.user_id)
            v.visit_id, v.user_id, COALESCE(u.display_name, g.display_name) AS display_name,
            v.table_no, v.checked_in_at,
            EXISTS (SELECT 1 FROM order_guests og WHERE og.visit_id = v.visit_id AND og.order_id <> $4::uuid) AS taken
       FROM visits v
       JOIN users u ON u.id = v.user_id
       LEFT JOIN guests g ON g.id = u.guest_id
      WHERE v.store_id = $1
        AND v.checked_in_at >= $2::timestamptz - make_interval(mins => $3::int)
        AND v.checked_in_at <= $2::timestamptz + interval '15 minutes'
      ORDER BY v.user_id, v.checked_in_at DESC`,
    [storeId, at, minutes, orderId]
  );
  return rows.sort((a, b) => ms(a.checked_in_at) - ms(b.checked_in_at));
}

const ms = (v: string | Date) => new Date(v).getTime();

// ─── matching ──────────────────────────────────────────────────────────────

type OrderHead = {
  id: string;
  store_id: string;
  state: string | null;
  ticket_name: string | null;
  match_status: MatchStatus | null;
  at: string | null;
};

const SETTLED: MatchStatus[] = ["reference", "seat", "time", "manual", "ignored"];

/** Match one bill (idempotent; bills already linked or decided by staff are left alone). */
export async function matchOrder(orderId: string): Promise<MatchStatus | null> {
  const o = await queryOne<OrderHead>(
    `SELECT id, store_id, state, ticket_name, match_status, COALESCE(closed_at, ordered_at) AS at
       FROM orders WHERE id = $1`,
    [orderId]
  );
  if (!o || !o.at) return null;
  if (o.match_status && SETTLED.includes(o.match_status)) return o.match_status;
  if (o.state && o.state !== "COMPLETED") return o.match_status;

  const free = (await candidatesFor(o.store_id, o.at, AUTO_WINDOW_MIN, o.id)).filter((c) => !c.taken);

  // 1. The ticket names a seat (or a named seat like "Terrace").
  const seats = parseSeats(o.ticket_name);
  const named = o.ticket_name ? seatKey(o.ticket_name) : null;
  if (seats.length || named) {
    let hits = free.filter((c) => c.table_no && (seats.includes(seatKey(c.table_no)) || seatKey(c.table_no) === named));
    if (hits.length) {
      const last = Math.max(...hits.map((h) => ms(h.checked_in_at)));
      hits = hits.filter((h) => ms(h.checked_in_at) >= last - PARTY_SPREAD_MS);
      await linkGuests(o.id, hits, "seat", "auto");
      return "seat";
    }
    if (seats.length) return setStatus(o.id, free.length ? "pending" : "none");
  }

  // 2. No seat on the ticket: decide by time when only one party is in.
  const parties = new Set(free.map((c) => (c.table_no ? seatKey(c.table_no) : c.user_id)));
  if (parties.size === 1) {
    await linkGuests(o.id, free, "time", "auto");
    return "time";
  }
  return setStatus(o.id, parties.size ? "pending" : "none");
}

async function setStatus(orderId: string, status: MatchStatus): Promise<MatchStatus> {
  await query(
    `UPDATE orders SET match_status = $2, matched_at = now(), matched_by = 'auto' WHERE id = $1`,
    [orderId, status]
  );
  return status;
}

/** Put these guests on the bill (replacing any before). The first is orders.user_id. */
export async function linkGuests(
  orderId: string,
  guests: { user_id: string; visit_id: string | null }[],
  status: MatchStatus,
  by: string
): Promise<void> {
  await transaction(async (q) => {
    await q(`DELETE FROM order_guests WHERE order_id = $1`, [orderId]);
    for (const g of guests) {
      await q(
        `INSERT INTO order_guests (order_id, user_id, visit_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [orderId, g.user_id, g.visit_id]
      );
    }
    const first = guests[0] ?? null;
    await q(
      `UPDATE orders SET user_id = $2, visit_id = $3, match_status = $4, matched_at = now(), matched_by = $5
        WHERE id = $1`,
      [orderId, first?.user_id ?? null, first?.visit_id ?? null, status, by]
    );
    await q(`UPDATE payments SET user_id = $2 WHERE order_id = $1`, [orderId, first?.user_id ?? null]);
  });
}

// ─── staff actions (Mother → 会計) ──────────────────────────────────────────

async function storeOrder(storeId: string, orderId: string) {
  return queryOne<{ id: string; at: string | null }>(
    `SELECT id, COALESCE(closed_at, ordered_at) AS at FROM orders WHERE id = $1 AND store_id = $2`,
    [orderId, storeId]
  );
}

/** Staff picked the guests on a bill. Only guests checked in around the bill can be picked. */
export async function linkManually(storeId: string, orderId: string, userIds: string[], staff: string): Promise<boolean> {
  const o = await storeOrder(storeId, orderId);
  if (!o?.at || !userIds.length) return false;
  const cands = await candidatesFor(storeId, o.at, MANUAL_WINDOW_MIN, orderId);
  const picked = userIds
    .map((id) => cands.find((c) => c.user_id === id))
    .filter((c): c is Candidate => Boolean(c));
  if (picked.length !== userIds.length) return false;
  await linkGuests(orderId, picked, "manual", staff);
  return true;
}

/** No LINE guest on this bill (staff said so), or undo a link and send it back to 要確認. */
export async function clearBill(storeId: string, orderId: string, to: "ignored" | "pending", staff: string): Promise<boolean> {
  const o = await storeOrder(storeId, orderId);
  if (!o) return false;
  await linkGuests(orderId, [], to, staff);
  return true;
}

/** Try the automatic rules again on recent bills nobody was linked to. */
export async function rematchRecent(storeId: string, days = 14): Promise<number> {
  const rows = await query<{ id: string }>(
    `SELECT id FROM orders
      WHERE store_id = $1 AND source = 'square' AND user_id IS NULL
        AND (match_status IS NULL OR match_status IN ('pending', 'none'))
        AND COALESCE(closed_at, ordered_at) >= now() - make_interval(days => $2::int)`,
    [storeId, days]
  );
  let linked = 0;
  for (const r of rows) {
    const s = await matchOrder(r.id);
    if (s === "seat" || s === "time") linked++;
  }
  return linked;
}

// ─── import past sales ─────────────────────────────────────────────────────

/** Save one page of past bills from Square and match them. Call again with the cursor. */
export async function importPage(
  storeId: string, creds: SquareCreds, locationId: string, startAt: string, endAt: string, cursor: string | null
): Promise<{ imported: number; linked: number; cursor: string | null }> {
  const page = await searchCompletedOrders(creds, { locationId, startAt, endAt, cursor });
  let linked = 0;
  for (const order of page.orders as SquareOrder[]) {
    const id = await upsertSquareOrder(storeId, order);
    const s = await matchOrder(id);
    if (s === "seat" || s === "time" || s === "reference") linked++;
  }
  return { imported: page.orders.length, linked, cursor: page.cursor };
}

// ─── the 会計 page ─────────────────────────────────────────────────────────

export type BillFilter = "pending" | "linked" | "all";

export type Bill = {
  id: string;
  at: string | null;
  ticket_name: string | null;
  total_amount: number | null;
  currency: string | null;
  match_status: MatchStatus | null;
  matched_by: string | null;
  items: string | null;
  guests: { user_id: string; name: string | null; table_no: string | null }[];
  /** Pending bills only: who staff can pick. */
  candidates?: Candidate[];
};

export async function listBills(storeId: string, filter: BillFilter, limit = 100): Promise<Bill[]> {
  const where =
    filter === "pending" ? `AND o.match_status = 'pending'`
    : filter === "linked" ? `AND o.user_id IS NOT NULL`
    : "";
  const bills = await query<Bill>(
    `SELECT o.id, COALESCE(o.closed_at, o.ordered_at) AS at, o.ticket_name, o.total_amount, o.currency,
            o.match_status, o.matched_by,
            (SELECT string_agg(i.name || CASE WHEN i.quantity > 1 THEN ' ×' || (i.quantity::float8)::text ELSE '' END, '、' ORDER BY i.name)
               FROM order_items i WHERE i.order_id = o.id) AS items,
            COALESCE((SELECT json_agg(json_build_object(
                        'user_id', og.user_id, 'name', COALESCE(u.display_name, g.display_name), 'table_no', v.table_no))
                        FROM order_guests og JOIN users u ON u.id = og.user_id
                        LEFT JOIN guests g ON g.id = u.guest_id
                        LEFT JOIN visits v ON v.visit_id = og.visit_id
                       WHERE og.order_id = o.id), '[]'::json) AS guests
       FROM orders o
      WHERE o.store_id = $1 AND o.source = 'square' ${where}
      ORDER BY COALESCE(o.closed_at, o.ordered_at) DESC NULLS LAST
      LIMIT $2`,
    [storeId, limit]
  );
  for (const b of bills) {
    if (b.match_status === "pending" && b.at) b.candidates = await candidatesFor(storeId, b.at, MANUAL_WINDOW_MIN, b.id);
  }
  return bills;
}

export type BillStats = { last30: number; linked30: number; pending: number; total: number; oldest: string | null };

export async function billStats(storeId: string): Promise<BillStats> {
  const r = await queryOne<BillStats>(
    `SELECT count(*) FILTER (WHERE COALESCE(closed_at, ordered_at) >= now() - interval '30 days')::int AS last30,
            count(*) FILTER (WHERE COALESCE(closed_at, ordered_at) >= now() - interval '30 days' AND user_id IS NOT NULL)::int AS linked30,
            count(*) FILTER (WHERE match_status = 'pending')::int AS pending,
            count(*)::int AS total,
            min(COALESCE(closed_at, ordered_at)) AS oldest
       FROM orders WHERE store_id = $1 AND source = 'square'`,
    [storeId]
  );
  return r ?? { last30: 0, linked30: 0, pending: 0, total: 0, oldest: null };
}
