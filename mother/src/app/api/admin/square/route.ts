import { guardApi, currentAdmin } from "@/lib/auth-server";
import { ok, fail, readJsonBody } from "@/lib/http";
import { getTr } from "@/lib/lang-server";
import { adminStoreId } from "@/lib/store-admin";
import { listLocations, normalizeEnvironment } from "@/lib/square";
import { importPage, linkManually, clearBill, rematchRecent } from "@/lib/square-match";
import { refreshAutoTagsSoon } from "@/lib/auto-tags";
import {
  activeSquare, addAccount, activateAccount, deleteAccount, setWebhookKey, setLocation,
} from "@/lib/square-accounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = { action?: string; [k: string]: unknown };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * Square accounts and bills (admin). action:
 *   add_account  {label, environment, token, webhook_key?} → check the token with Square, save it
 *                                          (encrypted); active if the store has none yet
 *   activate     {account_id}           → use this account from now on
 *   delete_account {account_id}
 *   set_webhook_key {account_id, webhook_key}
 *   set_location {location_id}          → which Square location is this store (active account)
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
      case "add_account": {
        const label = str(body.label)?.slice(0, 60);
        const token = str(body.token);
        if (!label) return fail(tr("名前を入力してください", "Enter a name"));
        if (!token || token.length < 20) return fail(tr("アクセストークンを貼り付けてください", "Paste the access token"));
        try {
          const r = await addAccount(storeId, {
            label,
            environment: normalizeEnvironment(str(body.environment)),
            token,
            webhookKey: str(body.webhook_key),
          }, staff);
          return ok({ id: r.id, locations: r.locations.length });
        } catch (e) {
          return fail(tr("Squareでトークンを確認できませんでした。本番／テストの選択とトークンを確認してください。", "Square did not accept this token. Check the token and Live/Sandbox.")
            + ` (${e instanceof Error ? e.message : String(e)})`);
        }
      }

      case "activate":
        return (await activateAccount(storeId, str(body.account_id) ?? "")) ? ok() : fail("not found", 404);

      case "delete_account":
        return (await deleteAccount(storeId, str(body.account_id) ?? "")) ? ok() : fail("not found", 404);

      case "set_webhook_key":
        return (await setWebhookKey(storeId, str(body.account_id) ?? "", str(body.webhook_key))) ? ok() : fail("not found", 404);

      case "set_location": {
        const square = await activeSquare(storeId);
        if (!square) return fail(tr("Squareが接続されていません", "Square is not connected"));
        const id = str(body.location_id);
        const location = (await listLocations(square)).find((l) => l.id === id);
        if (!location) return fail(tr("店舗（ロケーション）を選んでください", "Choose a location"));
        await setLocation(storeId, square.accountId, location);
        return ok();
      }

      case "import": {
        const square = await activeSquare(storeId);
        if (!square) return fail(tr("Squareが接続されていません", "Square is not connected"));
        const from = str(body.from);
        if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return fail(tr("開始日を選んでください", "Choose a start date"));
        if (!square.locationId) return fail(tr("先にSquareの店舗（ロケーション）を選んでください", "Choose the Square location first"));
        const startAt = new Date(`${from}T00:00:00+09:00`).toISOString();
        const r = await importPage(storeId, square, square.locationId, startAt, new Date().toISOString(), str(body.cursor));
        if (!r.cursor) refreshAutoTagsSoon(storeId);
        return ok(r);
      }

      case "rematch": {
        const linked = await rematchRecent(storeId);
        refreshAutoTagsSoon(storeId);
        return ok({ linked });
      }

      case "link": {
        const orderId = str(body.order_id);
        const userIds = Array.isArray(body.user_ids) ? body.user_ids.filter((u): u is string => typeof u === "string") : [];
        if (!orderId) return notFound();
        if (!userIds.length) return fail(tr("お客様を選んでください", "Choose at least one guest"));
        if (!(await linkManually(storeId, orderId, userIds, staff))) return fail(tr("この会計には紐付けできません", "Could not link this bill"));
        refreshAutoTagsSoon(storeId);
        return ok();
      }

      case "ignore":
      case "unlink": {
        const orderId = str(body.order_id);
        if (!orderId || !(await clearBill(storeId, orderId, body.action === "ignore" ? "ignored" : "pending", staff))) return notFound();
        refreshAutoTagsSoon(storeId);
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
