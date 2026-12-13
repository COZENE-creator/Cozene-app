"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost } from "@/lib/admin-fetch";
import { RESERVATION_SOURCE } from "@/lib/reservation-labels";
import { useTr } from "../../LangProvider";

export type ManualDraft = {
  id?: string;
  date: string;
  time: string;
  party_size: string;
  name: string;
  phone: string;
  note: string;
  source: string;
};

const SOURCES = ["phone", "instagram", "walk_in", "other"] as const;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());

/**
 * Bookings that came by phone, Instagram DM or in person: staff add them here so
 * every reservation is in one list (and counts on the calendar). Saved as
 * confirmed; no LINE message is sent.
 */
export default function ManualReservation({
  times,
  existing,
}: {
  times: string[];
  existing?: ManualDraft;
}) {
  const router = useRouter();
  const tr = useTr();
  const blank: ManualDraft = { date: today(), time: times[0] ?? "19:00", party_size: "2", name: "", phone: "", note: "", source: "phone" };
  const [draft, setDraft] = useState<ManualDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const set = (k: keyof ManualDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setDraft((d) => (d ? { ...d, [k]: e.target.value } : d));

  async function save() {
    if (!draft) return;
    setBusy(true);
    setErr("");
    const res = await adminPost("/api/admin/reservations", {
      action: draft.id ? "manual_update" : "manual_create",
      ...draft,
      party_size: Number(draft.party_size),
    });
    setBusy(false);
    if (!res.ok) return setErr(res.error ?? tr("保存できませんでした", "Could not save"));
    setDraft(null);
    router.refresh();
  }

  async function cancelBooking() {
    if (!existing?.id || !confirm(tr(`${existing.name}様の予約をキャンセルしますか？`, `Cancel ${existing.name}'s reservation?`))) return;
    setBusy(true);
    const res = await adminPost("/api/admin/reservations", { action: "manual_cancel", id: existing.id });
    setBusy(false);
    if (!res.ok) return alert(res.error ?? tr("キャンセルできませんでした", "Could not cancel"));
    router.refresh();
  }

  return (
    <>
      {existing ? (
        <>
          <button className="btn btn-secondary btn-sm" onClick={() => { setErr(""); setDraft(existing); }}>{tr("変更", "Edit")}</button>{" "}
          <button className="btn btn-ghost btn-sm" onClick={cancelBooking} disabled={busy}>{tr("キャンセル", "Cancel")}</button>
        </>
      ) : (
        <button className="btn btn-primary" onClick={() => { setErr(""); setDraft(blank); }}>{tr("＋ 予約を追加", "+ Add reservation")}</button>
      )}

      {draft && (
        <div className="modal-backdrop" onClick={() => !busy && setDraft(null)}>
          <div className="card pad modal" onClick={(e) => e.stopPropagation()} style={{ textAlign: "left" }}>
            <div className="card-title">{draft.id ? tr("予約を変更", "Edit reservation") : tr("予約を追加", "Add reservation")}</div>
            <p className="muted" style={{ marginTop: 0 }}>{tr(
              "電話・Instagram・店頭で受けた予約を登録します。確定として保存され、お客様へのLINE送信はありません。",
              "For bookings taken by phone, Instagram or in person. Saved as confirmed; nothing is sent on LINE."
            )}</p>
            <div className="field">
              <label>{tr("受付方法", "Received via")}</label>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                {SOURCES.map((s) => (
                  <label key={s} style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: 400 }}>
                    <input type="radio" name="source" style={{ width: "auto" }} checked={draft.source === s} onChange={() => setDraft({ ...draft, source: s })} />
                    {tr(RESERVATION_SOURCE[s].ja, RESERVATION_SOURCE[s].en)}
                  </label>
                ))}
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: 10 }}>
              <div className="field">
                <label>{tr("日付", "Date")}</label>
                <input type="date" value={draft.date} min={today()} onChange={set("date")} />
              </div>
              <div className="field">
                <label>{tr("時間", "Time")}</label>
                <input type="time" value={draft.time} onChange={set("time")} list="manual-times" step={300} />
                <datalist id="manual-times">{times.map((t) => <option key={t} value={t} />)}</datalist>
              </div>
              <div className="field">
                <label>{tr("人数", "Party")}</label>
                <select value={draft.party_size} onChange={set("party_size")}>
                  {Array.from({ length: 30 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>{tr(`${n}名`, String(n))}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label>{tr("お名前", "Name")}</label>
              <input value={draft.name} onChange={set("name")} maxLength={60} placeholder={tr("例：山田様", "e.g. Yamada")} autoFocus />
            </div>
            <div className="field">
              <label>{tr("電話番号・Instagram", "Phone or Instagram")} <span className="muted">{tr("（任意）", "(optional)")}</span></label>
              <input value={draft.phone} onChange={set("phone")} maxLength={30} placeholder={tr("090-1234-5678 / @cozene_guest", "090-1234-5678 / @cozene_guest")} />
            </div>
            <div className="field">
              <label>{tr("メモ", "Notes")} <span className="muted">{tr("（任意）", "(optional)")}</span></label>
              <textarea value={draft.note} onChange={set("note")} maxLength={500} rows={2} placeholder={tr("例：カウンター希望、誕生日", "e.g. counter seats, birthday")} />
            </div>
            {err && <div className="alert err">{err}</div>}
            <div className="form-actions">
              <button className="btn btn-primary" onClick={save} disabled={busy || !draft.name.trim() || !draft.date || !draft.time}>
                {busy ? tr("保存中…", "Saving…") : draft.id ? tr("変更を保存", "Save changes") : tr("予約を登録", "Add reservation")}
              </button>
              <button className="btn btn-ghost" onClick={() => setDraft(null)} disabled={busy}>{tr("閉じる", "Close")}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
