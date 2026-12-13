"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost } from "@/lib/admin-fetch";
import type { FirstVisitBenefit } from "@/lib/store-admin";
import { useTr } from "../../LangProvider";

/** The first-visit reward on the member card: its wording, or switch it off. */
export default function BenefitForm({ benefit }: { benefit: FirstVisitBenefit | null }) {
  const router = useRouter();
  const tr = useTr();
  const en = benefit?.translations?.en ?? {};
  const [b, setB] = useState({
    title: benefit?.title ?? "",
    description: benefit?.description ?? "",
    en_title: en.title ?? "",
    en_description: en.description ?? "",
    is_active: benefit ? benefit.is_active : false,
    requires_friend: benefit ? benefit.requires_friend : true,
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const set = (k: keyof typeof b) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setB({ ...b, [k]: e.target.value });

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await adminPost("/api/admin/store/benefit", b);
    setBusy(false);
    if (!res.ok) return setMsg({ kind: "err", text: res.error ?? tr("保存できませんでした", "Could not save") });
    setMsg({ kind: "ok", text: tr("保存しました。", "Saved.") });
    router.refresh();
  }

  return (
    <div style={{ maxWidth: 640 }}>
      <p className="muted" style={{ marginBottom: 14 }}>
        {tr(
          "初めてチェックインしたお客様の会員証に表示され、スタッフがPINで確認すると1回だけ使えます。",
          "Shown on the member card after a guest's first check-in; staff confirm it once with the PIN."
        )}
      </p>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 14 }}>
        <input type="checkbox" checked={b.is_active} onChange={(e) => setB({ ...b, is_active: e.target.checked })} style={{ width: "auto" }} />
        {tr("初回来店特典を表示する", "Offer a first-visit reward")}
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: 14 }}>
        <input type="checkbox" checked={b.requires_friend} onChange={(e) => setB({ ...b, requires_friend: e.target.checked })} style={{ width: "auto", marginTop: 4 }} />
        <span>
          {tr("LINEで友だち追加したお客様だけに特典を出す", "Only for guests who add us as a LINE friend")}
          <span className="muted" style={{ display: "block", fontSize: 13 }}>{tr(
            "チェックイン後、「友だち追加で特典を受け取る」画面が表示されます。友だち追加すると特典のパスが出ます。",
            "After check-in, guests see \"Add us as a friend to get your reward\". The pass appears once they add."
          )}</span>
        </span>
      </label>
      <div className="field">
        <label htmlFor="bTitle">{tr("特典の名前", "Reward name")}</label>
        <input id="bTitle" value={b.title} onChange={set("title")} maxLength={80} placeholder={tr("例：グラスワイン1杯サービス", "e.g. グラスワイン1杯サービス")} />
      </div>
      <div className="field">
        <label htmlFor="bDesc">{tr("説明", "Description")}</label>
        <textarea id="bDesc" rows={2} value={b.description} onChange={set("description")} maxLength={300} />
      </div>
      <div className="field">
        <label htmlFor="bTitleEn">{tr("特典の名前（英語）", "Reward name (English)")}</label>
        <input id="bTitleEn" value={b.en_title} onChange={set("en_title")} maxLength={80} />
      </div>
      <div className="field">
        <label htmlFor="bDescEn">{tr("説明（英語）", "Description (English)")}</label>
        <textarea id="bDescEn" rows={2} value={b.en_description} onChange={set("en_description")} maxLength={300} />
      </div>
      <button className="btn btn-primary" onClick={save} disabled={busy || !b.title.trim()}>
        {busy ? tr("保存中…", "Saving…") : tr("保存", "Save")}
      </button>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
    </div>
  );
}
