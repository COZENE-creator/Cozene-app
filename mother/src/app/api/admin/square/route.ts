import { guardApi, currentAdmin } from "@/lib/auth-server";
import { ok, fail, readJsonBody } from "@/lib/http";
import { getTr } from "@/lib/lang-server";
import { adminStoreId } from "@/lib/store-admin";
import { query, queryOne } from "@/lib/db";
import { squareConfigured, listLocations } from "@/lib/square";
import { importPage, linkManually, clearBill, rematchRecent } from "@/lib/square-match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = { action?: string; [k: string]: unknown };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * Square bills (admin). action:
 *   set_location {location_id}          → which Square location is this store
 *   import       {from, cursor?}        → one page of past bills since `from` (YYYY-MM-DD, Japan);
 *                                          call again with the returned cursor until it is null
 *   rematch                             → run the automatic rules again on the last 14 days
 *   link         {order_id, user_ids[]} → staff picked the guests on a bill
 *   ignore       {order_id}             → no LINE guest on this bill
 *   unlink       {order_id}             → undo a link; back to 要確認
 */
export async function POST(req: Request) {
  const unauth = guardApi();
  if (unauth) return unauth;
  const tr = getTr();

  let body: Body;
  try {
    body = await readJsonBody<Body>(req);
  } catch {
    return fail(tr("リクエストの内容が正しくありません", "invalid body"));
  }
  const storeId = await adminStoreId();
  if (!storeId) return fail(tr("店舗が設定されていません", "No store configured"), 500);
  const staff = currentAdmin() ?? "staff";
  const notFound = () => fail(tr("会計が見つかりません", "Bill not found"), 404);

  try {
    switch (body.action) {
      case "set_location": {
        if (!squareConfigured()) return fail(tr("Squareが接続されていません", "Square is not connected"));
        const id = str(body.location_id);
        const locations = await listLocations();
        if (!id || !locations.some((l) => l.id === id)) return fail(tr("店舗（ロケーション）を選んでください", "Choose a location"));
        await query(`UPDATE stores SET square_location_id = $2, updated_at = now() WHERE id = $1`, [storeId, id]);
        return ok();
      }

      case "import": {
        if (!squareConfigured()) return fail(tr("Squareが接続されていません", "Square is not connected"));
        const from = str(body.from);
        if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return fail(tr("開始日を選んでください", "Choose a start date"));
        const store = await queryOne<{ square_location_id: string | null }>(
          `SELECT square_location_id FROM stores WHERE id = $1`, [storeId]
        );
        if (!store?.square_location_id) return fail(tr("先にSquareの店舗（ロケーション）を選んでください", "Choose the Square location first"));
        const startAt = new Date(`${from}T00:00:00+09:00`).toISOString();
        const r = await importPage(storeId, store.square_location_id, startAt, new Date().toISOString(), str(body.cursor));
        return ok(r);
      }

      case "rematch":
        return ok({ linked: await rematchRecent(storeId) });

      case "link": {
        const orderId = str(body.order_id);
        const userIds = Array.isArray(body.user_ids) ? body.user_ids.filter((u): u is string => typeof u === "string") : [];
        if (!orderId) return notFound();
        if (!userIds.length) return fail(tr("お客様を選んでください", "Choose at least one guest"));
        if (!(await linkManually(storeId, orderId, userIds, staff))) return fail(tr("この会計には紐付けできません", "Could not link this bill"));
        return ok();
      }

      case "ignore":
      case "unlink": {
        const orderId = str(body.order_id);
        if (!orderId || !(await clearBill(storeId, orderId, body.action === "ignore" ? "ignored" : "pending", staff))) return notFound();
        return ok();
      }

      default:
        return fail("unknown action");
    }
  } catch (err) {
    // Square's own message ("Square 401: ...") helps staff fix a wrong token.
    return fail(err instanceof Error ? err.message : String(err), 502);
  }
}
