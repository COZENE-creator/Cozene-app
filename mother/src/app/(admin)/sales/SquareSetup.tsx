"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost } from "@/lib/admin-fetch";
import type { SquareAccountInfo } from "@/lib/square-accounts";
import { useTr } from "../../LangProvider";

type Env = "production" | "sandbox";

type Props = {
  accounts: SquareAccountInfo[];
  /** No saved account, but the server's env file has one. */
  envFallback: { environment: Env; hasWebhookKey: boolean } | null;
  active: { accountId: string | null; environment: Env; locationId: string | null; hasWebhookKey: boolean } | null;
  /** Locations of the active account. */
  locations: { id: string; name: string }[];
  squareError: string | null;
  /** Oldest bill already saved, formatted. */
  oldest: string | null;
  webhookUrl: string;
};

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86400000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }); // YYYY-MM-DD
}

const blankAccount = { label: "", environment: "production" as Env, token: "", webhook_key: "" };

/** Square accounts (add, switch, delete), the store's location, and importing past bills. */
export default function SquareSetup({ accounts, envFallback, active, locations, squareError, oldest, webhookUrl }: Props) {
  const tr = useTr();
  const router = useRouter();
  const [loc, setLoc] = useState(active?.locationId ?? (locations.length === 1 ? locations[0].id : ""));
  const [from, setFrom] = useState(daysAgo(90));
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [progress, setProgress] = useState("");
  const [draft, setDraft] = useState<typeof blankAccount | null>(null);
  const [draftErr, setDraftErr] = useState("");
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [keyValue, setKeyValue] = useState("");

  const envBadge = (e: Env) => (
    <span className={`badge ${e === "production" ? "ok" : "warn"}`}>{e === "production" ? tr("本番", "Live") : tr("テスト環境", "Sandbox")}</span>
  );

  async function post(action: string, body: Record<string, unknown>, okText?: string) {
    setBusy(action);
    setMsg(null);
    const res = await adminPost("/api/admin/square", { action, ...body });
    setBusy("");
    if (!res.ok) {
      setMsg({ kind: "err", text: res.error ?? "error" });
      return false;
    }
    if (okText) setMsg({ kind: "ok", text: okText });
    router.refresh();
    return true;
  }

  async function saveAccount() {
    if (!draft) return;
    setBusy("add");
    setDraftErr("");
    const res = await adminPost<{ locations: number }>("/api/admin/square", { action: "add_account", ...draft });
    setBusy("");
    if (!res.ok) return setDraftErr(res.error ?? "error");
    setDraft(null);
    setMsg({ kind: "ok", text: tr("Squareアカウントを確認して保存しました。", "Square account checked and saved.") });
    router.refresh();
  }

  async function runImport() {
    setBusy("import");
    setMsg(null);
    let cursor: string | null = null;
    let imported = 0;
    let linked = 0;
    do {
      setProgress(tr(`取り込み中… ${imported}件`, `Importing… ${imported}`));
      const res: { ok: boolean; error?: string; data?: { imported: number; linked: number; cursor: string | null } } =
        await adminPost("/api/admin/square", { action: "import", from, cursor });
      if (!res.ok || !res.data) {
        setBusy("");
        setProgress("");
        return setMsg({ kind: "err", text: tr(`${imported}件まで取り込みました。エラー：`, `Imported ${imported}. Error: `) + (res.error ?? "") });
      }
      imported += res.data.imported;
      linked += res.data.linked;
      cursor = res.data.cursor;
    } while (cursor);
    setBusy("");
    setProgress("");
    setMsg({ kind: "ok", text: tr(`${imported}件の会計を取り込み、${linked}件をお客様に紐付けました。`, `Imported ${imported} bills; ${linked} linked to a guest.`) });
    router.refresh();
  }

  async function rematch() {
    setBusy("rematch");
    setMsg(null);
    const res = await adminPost<{ linked: number }>("/api/admin/square", { action: "rematch" });
    setBusy("");
    if (!res.ok) return setMsg({ kind: "err", text: res.error ?? "error" });
    setMsg({ kind: "ok", text: tr(`${res.data?.linked ?? 0}件を新たに紐付けました。`, `${res.data?.linked ?? 0} more bills linked.`) });
    router.refresh();
  }

  return (
    <div className="card pad" style={{ marginBottom: 16 }}>
      <div className="card-title" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span>{tr("Squareアカウント", "Square accounts")}</span>
        <button className="btn btn-secondary btn-sm" onClick={() => { setDraftErr(""); setDraft(blankAccount); }}>
          {tr("＋ アカウントを追加", "+ Add account")}
        </button>
      </div>

      {/* Saved accounts; the active one is used for everything. */}
      {accounts.length === 0 && !envFallback && (
        <p className="muted" style={{ marginTop: 0 }}>{tr(
          "まだSquareアカウントがありません。「＋ アカウントを追加」からアクセストークンを登録してください。",
          "No Square account yet. Use \"+ Add account\" to save an access token."
        )}</p>
      )}
      {envFallback && (
        <div className="kv">
          <span>{tr("サーバーの設定ファイル（.env）", "Server env file")} {envBadge(envFallback.environment)} <span className="badge ok">{tr("使用中", "In use")}</span></span>
          <span className="muted" style={{ fontSize: 13 }}>{tr("アカウントを追加すると、そちらが優先されます", "A saved account takes over from this")}</span>
        </div>
      )}
      {accounts.map((a) => (
        <div key={a.id} className="kv" style={{ alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
          <span>
            <strong>{a.label}</strong> {envBadge(a.environment)}{" "}
            {a.is_active && <span className="badge ok">{tr("使用中", "In use")}</span>}
            <span className="muted" style={{ display: "block", fontSize: 13 }}>
              {tr("トークン", "Token")} ••••{a.token_hint}
              {" · "}{a.location_name ?? tr("ロケーション未選択", "No location")}
              {" · "}{a.has_webhook_key ? tr("Webhook署名キー登録済み", "Webhook key saved") : tr("Webhook署名キー未登録", "No webhook key")}
            </span>
            {!a.readable && <span className="alert err" style={{ display: "block", marginTop: 4 }}>{tr(
              "トークンを読み取れません（サーバーの秘密鍵が変わりました）。削除して登録し直してください。",
              "Can't read this token (the server's secret changed). Delete and add it again."
            )}</span>}
          </span>
          <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {!a.is_active && (
              <button className="btn btn-primary btn-sm" disabled={!!busy}
                onClick={() => post("activate", { account_id: a.id }, tr(`「${a.label}」に切り替えました。`, `Switched to "${a.label}".`))}>
                {tr("このアカウントを使う", "Use this account")}
              </button>
            )}
            <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => { setKeyFor(a.id); setKeyValue(""); }}>
              {a.has_webhook_key ? tr("署名キーを変更", "Change webhook key") : tr("署名キーを登録", "Add webhook key")}
            </button>
            <button className="btn btn-ghost btn-sm" disabled={!!busy}
              onClick={() => confirm(tr(`「${a.label}」を削除しますか？取り込み済みの会計は残ります。`, `Delete "${a.label}"? Imported bills stay.`))
                && post("delete_account", { account_id: a.id }, tr("削除しました。", "Deleted."))}>
              {tr("削除", "Delete")}
            </button>
          </span>
          {keyFor === a.id && (
            <span style={{ display: "flex", gap: 6, width: "100%", flexWrap: "wrap" }}>
              <input type="password" autoComplete="off" value={keyValue} onChange={(e) => setKeyValue(e.target.value)}
                placeholder={tr("Webhookの署名キーを貼り付け", "Paste the webhook signature key")} style={{ flex: 1, minWidth: 220 }} />
              <button className="btn btn-primary btn-sm" disabled={!!busy || !keyValue.trim()}
                onClick={async () => { if (await post("set_webhook_key", { account_id: a.id, webhook_key: keyValue.trim() }, tr("署名キーを保存しました。", "Webhook key saved."))) setKeyFor(null); }}>
                {tr("保存", "Save")}
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => setKeyFor(null)}>{tr("閉じる", "Close")}</button>
            </span>
          )}
        </div>
      ))}

      {active && (
        <p className="muted" style={{ fontSize: 13 }}>
          {tr("SquareのWebhook通知URL：", "Square webhook notification URL: ")}
          <code style={{ userSelect: "all" }}>{webhookUrl}</code>
          {!active.hasWebhookKey && <span style={{ display: "block" }}>{tr(
            "署名キーが未登録のため、新しい会計は自動で届きません（過去の取り込みは使えます）。",
            "No webhook key yet, so new bills won't arrive automatically (importing still works)."
          )}</span>}
        </p>
      )}

      {squareError && <div className="alert err">{tr("Squareに接続できません：", "Can't reach Square: ")}{squareError}</div>}

      {active && locations.length > 0 && (
        <div className="field" style={{ maxWidth: 480 }}>
          <label htmlFor="sqLoc">{tr("Squareの店舗（ロケーション）", "Square location")}</label>
          <div style={{ display: "flex", gap: 8 }}>
            <select id="sqLoc" value={loc} onChange={(e) => setLoc(e.target.value)}>
              <option value="">{tr("選んでください", "Choose…")}</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            {loc !== (active.locationId ?? "") && (
              <button className="btn btn-primary" onClick={() => post("set_location", { location_id: loc }, tr("保存しました。", "Saved."))} disabled={!!busy || !loc}>
                {tr("保存", "Save")}
              </button>
            )}
          </div>
        </div>
      )}

      {active?.locationId && (
        <>
          <div className="field" style={{ maxWidth: 480 }}>
            <label htmlFor="sqFrom">{tr("過去の会計を取り込む（この日から今日まで）", "Import past bills (from this day to today)")}</label>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input id="sqFrom" type="date" value={from} max={daysAgo(0)} onChange={(e) => setFrom(e.target.value)} style={{ width: "auto" }} />
              <button className="btn btn-primary" onClick={runImport} disabled={!!busy || !from}>
                {busy === "import" ? tr("取り込み中…", "Importing…") : tr("取り込む", "Import")}
              </button>
              <button className="btn btn-secondary" onClick={rematch} disabled={!!busy}>
                {busy === "rematch" ? tr("照合中…", "Matching…") : tr("もう一度照合", "Match again")}
              </button>
            </div>
            <span className="muted" style={{ fontSize: 13 }}>
              {oldest
                ? tr(`保存済みの最も古い会計：${oldest}。同じ会計を取り込み直しても重複しません。`, `Oldest saved bill: ${oldest}. Re-importing never duplicates.`)
                : tr("同じ会計を取り込み直しても重複しません。", "Re-importing never duplicates.")}
            </span>
          </div>
          {progress && <p className="muted">{progress}</p>}
        </>
      )}

      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

      {draft && (
        <div className="modal-backdrop" onClick={() => busy !== "add" && setDraft(null)}>
          <div className="card pad modal" onClick={(e) => e.stopPropagation()} style={{ textAlign: "left" }}>
            <div className="card-title">{tr("Squareアカウントを追加", "Add a Square account")}</div>
            <p className="muted" style={{ marginTop: 0 }}>{tr(
              "developer.squareup.com → アプリ → 「本番」に切り替え → 認証情報（Credentials）でアクセストークンをコピーします。保存前にSquareで確認し、暗号化して保存します。",
              "developer.squareup.com → your app → switch to Production → Credentials → copy the access token. It is checked with Square, then saved encrypted."
            )}</p>
            <div className="field">
              <label htmlFor="saLabel">{tr("名前", "Name")}</label>
              <input id="saLabel" value={draft.label} maxLength={60} onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                placeholder={tr("例：COZENE BASE 本番", "e.g. COZENE BASE live")} />
            </div>
            <div className="field">
              <label>{tr("環境", "Environment")}</label>
              <div style={{ display: "flex", gap: 16 }}>
                {(["production", "sandbox"] as const).map((e) => (
                  <label key={e} style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: 400 }}>
                    <input type="radio" checked={draft.environment === e} onChange={() => setDraft({ ...draft, environment: e })} style={{ width: "auto" }} />
                    {e === "production" ? tr("本番", "Live (production)") : tr("テスト環境（Sandbox）", "Sandbox")}
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <label htmlFor="saToken">{tr("アクセストークン", "Access token")}</label>
              <input id="saToken" type="password" autoComplete="off" value={draft.token} onChange={(e) => setDraft({ ...draft, token: e.target.value.trim() })} />
            </div>
            <div className="field">
              <label htmlFor="saKey">{tr("Webhook署名キー", "Webhook signature key")} <span className="muted">{tr("（任意・あとで登録可）", "(optional, can add later)")}</span></label>
              <input id="saKey" type="password" autoComplete="off" value={draft.webhook_key} onChange={(e) => setDraft({ ...draft, webhook_key: e.target.value.trim() })} />
              <span className="muted" style={{ fontSize: 13 }}>{tr(
                `Square → Webhooks → サブスクリプションで、通知URLに ${webhookUrl} を設定すると表示されます。`,
                `Shown in Square → Webhooks → Subscriptions once the notification URL is ${webhookUrl}.`
              )}</span>
            </div>
            {draftErr && <div className="alert err">{draftErr}</div>}
            <div className="form-actions">
              <button className="btn btn-primary" onClick={saveAccount} disabled={busy === "add" || !draft.label.trim() || !draft.token}>
                {busy === "add" ? tr("確認中…", "Checking…") : tr("確認して保存", "Check and save")}
              </button>
              <button className="btn btn-ghost" onClick={() => setDraft(null)} disabled={busy === "add"}>{tr("閉じる", "Close")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
