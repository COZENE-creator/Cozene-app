import Link from "next/link";
import { adminStoreId } from "@/lib/store-admin";
import { headers } from "next/headers";
import { listLocations, type SquareLocation } from "@/lib/square";
import { activeSquare, envSquare, listAccounts, squareWebhookUrl } from "@/lib/square-accounts";
import { listBills, billStats, type BillFilter, type MatchStatus } from "@/lib/square-match";
import { money, datetime } from "@/lib/format";
import { seatLabel } from "@/lib/seat-label";
import { getTr } from "@/lib/lang-server";
import { IconCoin, IconCheck, IconUsers } from "../../icons";
import SquareSetup from "./SquareSetup";
import { BillPick, BillUnlink } from "./BillActions";

export const dynamic = "force-dynamic";

const STATUS: Record<MatchStatus, { ja: string; en: string; badge: string }> = {
  reference: { ja: "アプリ注文", en: "In-app order", badge: "ok" },
  seat: { ja: "席で自動", en: "By seat", badge: "ok" },
  time: { ja: "時間で自動", en: "By time", badge: "ok" },
  manual: { ja: "手動", en: "Manual", badge: "ok" },
  pending: { ja: "要確認", en: "To check", badge: "warn" },
  none: { ja: "チェックインなし", en: "No check-in", badge: "neutral" },
  ignored: { ja: "該当なし", en: "No guest", badge: "neutral" },
};

export default async function SalesPage({ searchParams }: { searchParams: { f?: string } }) {
  const tr = getTr();
  const storeId = await adminStoreId();
  if (!storeId) return <p>{tr("店舗が設定されていません", "No store configured")}</p>;

  const [accounts, active] = await Promise.all([listAccounts(storeId), activeSquare(storeId)]);
  const env = envSquare();
  let locations: SquareLocation[] = [];
  let squareError: string | null = null;
  if (active) {
    try {
      locations = (await listLocations(active)).filter((l) => l.status !== "INACTIVE");
    } catch (e) {
      squareError = e instanceof Error ? e.message : String(e);
    }
  }
  // The URL to paste into Square → Webhooks.
  const h = headers();
  const base = process.env.APP_BASE_URL?.trim()
    || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? "app.cozene.jp"}`;

  const stats = await billStats(storeId);
  const filter: BillFilter =
    searchParams.f === "linked" || searchParams.f === "all" || searchParams.f === "pending"
      ? searchParams.f
      : stats.pending > 0 ? "pending" : "all";
  const bills = await listBills(storeId, filter);
  const pct = stats.last30 ? Math.round((stats.linked30 / stats.last30) * 100) : 0;

  return (
    <>
      <div className="page-head">
        <div className="titles">
          <h1>{tr("会計（Square）", "Bills (Square)")}</h1>
          <p className="sub">{tr(
            "Squareの会計を、LINEでチェックインしたお客様に結びつけます。結びついた会計は顧客ページの履歴と利用金額に入ります。",
            "Links Square bills to the guests who checked in with LINE. Linked bills appear in each customer's activity and spend."
          )}</p>
        </div>
      </div>

      <SquareSetup
        accounts={accounts}
        envFallback={!accounts.length && env ? { environment: env.environment, hasWebhookKey: Boolean(env.webhookKey) } : null}
        active={active ? {
          accountId: active.accountId,
          environment: active.environment,
          locationId: active.locationId,
          hasWebhookKey: Boolean(active.webhookKey),
        } : null}
        locations={locations.map((l) => ({ id: l.id, name: l.name ?? l.id }))}
        squareError={squareError}
        oldest={stats.oldest ? datetime(stats.oldest) : null}
        webhookUrl={squareWebhookUrl(base)}
      />

      <div className="stat-grid">
        <div className="stat">
          <div className="l"><IconCoin /> {tr("直近30日の会計", "Bills, last 30 days")}</div>
          <div className="n">{stats.last30}</div>
        </div>
        <div className="stat">
          <div className="l"><IconUsers /> {tr("お客様と紐付け", "Linked to a guest")}</div>
          <div className="n accent">{stats.linked30} <small className="muted">({pct}%)</small></div>
        </div>
        <div className="stat">
          <div className="l"><IconCheck /> {tr("要確認", "To check")}</div>
          <div className="n">{stats.pending}</div>
        </div>
      </div>

      <p className="muted" style={{ margin: "0 0 14px" }}>{tr(
        "ヒント：Squareでチケット名を席番号（C3、T2 など）にすると、その席でチェックインしたお客様に自動で紐付きます。",
        "Tip: name the Square ticket after the seat (C3, T2…) and the bill links to the guest who checked in there."
      )}</p>

      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        {([
          ["pending", tr(`要確認 (${stats.pending})`, `To check (${stats.pending})`)],
          ["linked", tr("紐付け済み", "Linked")],
          ["all", tr("すべて", "All")],
        ] as const).map(([f, label]) => (
          <Link key={f} href={`/sales?f=${f}`} className={`btn btn-sm ${filter === f ? "btn-primary" : "btn-secondary"}`}>{label}</Link>
        ))}
      </div>

      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>{tr("日時", "When")}</th><th>{tr("チケット", "Ticket")}</th><th>{tr("内容", "Items")}</th>
              <th className="num">{tr("金額", "Total")}</th><th>{tr("お客様", "Guests")}</th>
            </tr>
          </thead>
          <tbody>
            {bills.length === 0 && (
              <tr><td colSpan={5}><div className="empty">
                <IconCoin />
                <div className="t">{filter === "pending" ? tr("確認が必要な会計はありません", "Nothing to check") : tr("まだ会計はありません", "No bills yet")}</div>
                <div>{tr("Squareを接続すると、会計が自動で届きます。", "Bills arrive automatically once Square is connected.")}</div>
              </div></td></tr>
            )}
            {bills.map((b) => {
              const st = b.match_status ? STATUS[b.match_status] : null;
              return (
                <tr key={b.id}>
                  <td className="muted" style={{ whiteSpace: "nowrap", verticalAlign: "top" }}>{datetime(b.at)}</td>
                  <td style={{ verticalAlign: "top" }}>{b.ticket_name || <span className="muted">—</span>}</td>
                  <td style={{ verticalAlign: "top", maxWidth: 320 }}>{b.items || <span className="muted">—</span>}</td>
                  <td className="num" style={{ verticalAlign: "top" }}>{b.total_amount != null ? money(Number(b.total_amount), b.currency ?? "JPY") : "—"}</td>
                  <td style={{ verticalAlign: "top", minWidth: 220 }}>
                    {st && <span className={`badge ${st.badge}`}>{tr(st.ja, st.en)}</span>}
                    {b.guests.length > 0 && (
                      <div style={{ marginTop: 6 }}>
                        {b.guests.map((g) => (
                          <div key={g.user_id}>
                            <Link href={`/customers/${g.user_id}`}>{g.name || tr("不明", "Unknown")}</Link>
                            {g.table_no && <span className="muted"> · {seatLabel(g.table_no, tr)}</span>}
                          </div>
                        ))}
                        <BillUnlink orderId={b.id} />
                      </div>
                    )}
                    {b.match_status === "pending" && (
                      <BillPick
                        orderId={b.id}
                        candidates={(b.candidates ?? []).map((c) => ({
                          user_id: c.user_id,
                          label: [
                            c.display_name || tr("不明", "Unknown"),
                            c.table_no ? seatLabel(c.table_no, tr) : null,
                            tr(`${datetime(c.checked_in_at)} 来店`, `in ${datetime(c.checked_in_at)}`),
                          ].filter(Boolean).join(" · "),
                          taken: c.taken,
                        }))}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
