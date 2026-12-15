"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost } from "@/lib/admin-fetch";
import { useTr } from "../../LangProvider";

type Props = {
  configured: boolean;
  environment: "production" | "sandbox";
  locations: { id: string; name: string }[];
  locationId: string | null;
  squareError: string | null;
  /** Oldest bill already saved, formatted. */
  oldest: string | null;
};

function daysAgo(n: number): string {
  const d = new Date(Date.now() - n * 86400000);
  return d.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }); // YYYY-MM-DD
}

/** Square connection status, which location is this store, and importing past bills. */
export default function SquareSetup({ configured, environment, locations, locationId, squareError, oldest }: Props) {
  const tr = useTr();
  const router = useRouter();
  const [loc, setLoc] = useState(locationId ?? (locations.length === 1 ? locations[0].id : ""));
  const [from, setFrom] = useState(daysAgo(90));
  const [busy, setBusy] = useState<"" | "loc" | "import" | "rematch">("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [progress, setProgress] = useState("");

  if (!configured) {
    return (
      <div className="card pad" style={{ marginBottom: 16 }}>
        <div className="card-title">{tr("Squareは未接続です", "Square is not connected")}</div>
        <p className="muted" style={{ margin: 0 }}>{tr(
          "サーバーの設定ファイルに SQUARE_ACCESS_TOKEN（本番用）と SQUARE_ENVIRONMENT=production を設定し、再起動してください。手順は mother/README.md にあります。",
          "Set SQUARE_ACCESS_TOKEN (production) and SQUARE_ENVIRONMENT=production in the server's config file and restart. Steps are in mother/README.md."
        )}</p>
      </div>
    );
  }

  async function saveLocation() {
    setBusy("loc");
    setMsg(null);
    const res = await adminPost("/api/admin/square", { action: "set_location", location_id: loc });
    setBusy("");
    if (!res.ok) return setMsg({ kind: "err", text: res.error ?? "error" });
    setMsg({ kind: "ok", text: tr("保存しました。", "Saved.") });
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
    setMsg({ kind: "ok", text: tr(
      `${imported}件の会計を取り込み、${linked}件をお客様に紐付けました。`,
      `Imported ${imported} bills; ${linked} linked to a guest.`
    ) });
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
      <div className="card-title">
        {tr("Square連携", "Square connection")}{" "}
        <span className={`badge ${environment === "production" ? "ok" : "warn"}`}>
          {environment === "production" ? tr("本番", "Live") : tr("テスト環境", "Sandbox")}
        </span>
      </div>

      {squareError && <div className="alert err">{tr("Squareに接続できません：", "Can't reach Square: ")}{squareError}</div>}

      {locations.length > 0 && (
        <div className="field" style={{ maxWidth: 480 }}>
          <label htmlFor="sqLoc">{tr("Squareの店舗（ロケーション）", "Square location")}</label>
          <div style={{ display: "flex", gap: 8 }}>
            <select id="sqLoc" value={loc} onChange={(e) => setLoc(e.target.value)}>
              <option value="">{tr("選んでください", "Choose…")}</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            {loc !== (locationId ?? "") && (
              <button className="btn btn-primary" onClick={saveLocation} disabled={!!busy || !loc}>{tr("保存", "Save")}</button>
            )}
          </div>
        </div>
      )}

      {locationId && (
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
                : tr("同じ会計を取り込み直しても重複しません。新しい会計はその都度自動で届きます。", "Re-importing never duplicates. New bills arrive automatically.")}
            </span>
          </div>
          {progress && <p className="muted">{progress}</p>}
        </>
      )}

      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
    </div>
  );
}
