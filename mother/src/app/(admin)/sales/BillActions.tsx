"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost } from "@/lib/admin-fetch";
import { useTr } from "../../LangProvider";

type Cand = { user_id: string; label: string; taken: boolean };

/** 要確認: staff tick the guests who were on this bill, or say nobody was. */
export function BillPick({ orderId, candidates }: { orderId: string; candidates: Cand[] }) {
  const tr = useTr();
  const router = useRouter();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function send(action: "link" | "ignore") {
    setBusy(true);
    setErr("");
    const res = await adminPost("/api/admin/square", { action, order_id: orderId, user_ids: picked });
    setBusy(false);
    if (!res.ok) return setErr(res.error ?? tr("保存できませんでした", "Could not save"));
    router.refresh();
  }

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <div style={{ marginTop: 6 }}>
      {candidates.length === 0 && <div className="muted">{tr("この時間に来店したお客様はいません", "No guests checked in around this time")}</div>}
      {candidates.map((c) => (
        <label key={c.user_id} style={{ display: "flex", gap: 6, alignItems: "flex-start", margin: "4px 0", fontSize: 13 }}>
          <input type="checkbox" checked={picked.includes(c.user_id)} onChange={() => toggle(c.user_id)} style={{ width: "auto", marginTop: 3 }} />
          <span>
            {c.label}
            {c.taken && <span className="muted"> · {tr("別の会計に紐付け済み", "on another bill")}</span>}
          </span>
        </label>
      ))}
      <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
        {candidates.length > 0 && (
          <button className="btn btn-primary btn-sm" onClick={() => send("link")} disabled={busy || !picked.length}>
            {tr("紐付ける", "Link")}
          </button>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => send("ignore")} disabled={busy}>
          {tr("該当なし", "No guest")}
        </button>
      </div>
      {err && <div className="alert err">{err}</div>}
    </div>
  );
}

/** Undo a link (wrong guest): the bill goes back to 要確認. */
export function BillUnlink({ orderId }: { orderId: string }) {
  const tr = useTr();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function unlink() {
    if (!confirm(tr("この紐付けを解除して「要確認」に戻しますか？", "Remove this link and send the bill back to To check?"))) return;
    setBusy(true);
    const res = await adminPost("/api/admin/square", { action: "unlink", order_id: orderId });
    setBusy(false);
    if (!res.ok) return alert(res.error ?? "error");
    router.refresh();
  }

  return (
    <button className="btn btn-ghost btn-sm" style={{ marginTop: 4, paddingLeft: 0 }} onClick={unlink} disabled={busy}>
      {tr("解除", "Unlink")}
    </button>
  );
}
