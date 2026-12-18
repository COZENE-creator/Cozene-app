"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { IconTag } from "../../icons";
import { useTr } from "../../LangProvider";
import { adminPost } from "@/lib/admin-fetch";
import { describeRule, type TagRule, type RuleType } from "@/lib/auto-tag-rules";

type Tag = {
  id: string; key: string; label: string; description: string | null;
  rule: TagRule | null; usage: number; auto_usage: number;
};

/** Form state for the rule editor: every field as text, whatever the type. */
type Draft = {
  id: string; label: string; description: string; type: RuleType | "manual";
  categories: string[]; keywords: string; exclude: string; min_count: string; days: string;
  from: string; to: string; min_amount: string; min_days: string; max_days: string;
};

function toDraft(t: Tag): Draft {
  const r = t.rule;
  return {
    id: t.id, label: t.label, description: t.description ?? "", type: r?.type ?? "manual",
    categories: r?.type === "items" ? r.categories : [],
    keywords: r?.type === "items" ? r.keywords.join(", ") : "",
    exclude: r?.type === "items" ? r.exclude.join(", ") : "",
    min_count: r && "min_count" in r ? String(r.min_count) : "2",
    days: r && "days" in r && r.days ? String(r.days) : "",
    from: r?.type === "checkin_time" ? r.from : "17:00",
    to: r?.type === "checkin_time" ? r.to : "20:00",
    min_amount: r?.type === "spend_per_person" ? String(r.min_amount) : "15000",
    min_days: r?.type === "days_since_visit" ? String(r.min_days) : "7",
    max_days: r?.type === "days_since_visit" && r.max_days !== null ? String(r.max_days) : "",
  };
}

function ruleFrom(d: Draft): Record<string, unknown> | null {
  const days = d.days.trim() ? Number(d.days) : null;
  switch (d.type) {
    case "manual": return null;
    case "items": return { type: "items", categories: d.categories, keywords: d.keywords, exclude: d.exclude, min_count: Number(d.min_count), days };
    case "checkin_time": return { type: "checkin_time", from: d.from, to: d.to, min_count: Number(d.min_count), days };
    case "spend_per_person": return { type: "spend_per_person", min_amount: Number(d.min_amount), days };
    case "days_since_visit": return { type: "days_since_visit", min_days: Number(d.min_days), max_days: d.max_days.trim() ? Number(d.max_days) : null };
  }
}

export default function TagManager({ tags, menuCategories, missingPresets }: { tags: Tag[]; menuCategories: string[]; missingPresets: number }) {
  const router = useRouter();
  const tr = useTr();
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftErr, setDraftErr] = useState("");

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy("create");
    setErr("");
    const res = await fetch("/api/tags", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, label, description }),
    });
    const data = await res.json();
    setBusy("");
    if (data.ok) {
      setKey(""); setLabel(""); setDescription("");
      router.refresh();
    } else {
      setErr(data.error || tr("タグを作成できませんでした", "Failed to create tag"));
    }
  }

  async function post(action: string, body: Record<string, unknown>, okText: (d: Record<string, unknown>) => string) {
    setBusy(action);
    setMsg(null);
    const res = await adminPost<Record<string, unknown>>("/api/admin/tags", { action, ...body });
    setBusy("");
    if (!res.ok) { setMsg({ kind: "err", text: res.error ?? "error" }); return false; }
    setMsg({ kind: "ok", text: okText(res.data ?? {}) });
    router.refresh();
    return true;
  }

  async function saveDraft() {
    if (!draft) return;
    setBusy("update");
    setDraftErr("");
    const res = await adminPost("/api/admin/tags", { action: "update", tag_id: draft.id, label: draft.label, description: draft.description, rule: ruleFrom(draft) });
    setBusy("");
    if (!res.ok) return setDraftErr(res.error ?? "error");
    setDraft(null);
    setMsg({ kind: "ok", text: tr("保存して、自動タグを更新しました。", "Saved; automatic tags updated.") });
    router.refresh();
  }

  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => draft && setDraft({ ...draft, [k]: e.target.value });
  const toggleCat = (c: string) => draft && setDraft({
    ...draft, categories: draft.categories.includes(c) ? draft.categories.filter((x) => x !== c) : [...draft.categories, c],
  });

  return (
    <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        {missingPresets > 0 && (
          <button className="btn btn-primary" disabled={!!busy}
            onClick={() => post("add_presets", {}, (d) => tr(`おすすめの自動タグを${d.added}件追加しました。`, `Added ${d.added} suggested tags.`))}>
            {tr(`＋ おすすめの自動タグを追加（${missingPresets}件）`, `+ Add suggested automatic tags (${missingPresets})`)}
          </button>
        )}
        <button className="btn btn-secondary" disabled={!!busy}
          onClick={() => post("refresh", {}, () => tr("自動タグを最新の来店・会計で更新しました。", "Automatic tags updated from the latest visits and bills."))}>
          {busy === "refresh" ? tr("更新中…", "Updating…") : tr("自動タグを今すぐ更新", "Update automatic tags now")}
        </button>
      </div>
      {msg && <div className={`alert ${msg.kind}`} style={{ marginBottom: 14 }}>{msg.text}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 300px", gap: 24, alignItems: "start" }} className="tags-grid">
        <div className="card table-card">
          <table>
            <thead><tr>
              <th>{tr("タグ", "Tag")}</th><th>{tr("付け方", "How it's given")}</th>
              <th className="num">{tr("顧客", "Customers")}</th><th></th>
            </tr></thead>
            <tbody>
              {tags.length === 0 && (
                <tr><td colSpan={4}>
                  <div className="empty"><IconTag /><div className="t">{tr("まだタグはありません", "No tags yet")}</div><div>{tr("「おすすめの自動タグを追加」から始められます。", "Start with \"Add suggested automatic tags\".")}</div></div>
                </td></tr>
              )}
              {tags.map((t) => (
                <tr key={t.id}>
                  <td style={{ verticalAlign: "top" }}>
                    <span className="tag-chip">{t.label}</span>
                    {t.description && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{t.description}</div>}
                  </td>
                  <td style={{ verticalAlign: "top", fontSize: 13 }}>
                    <span className={`badge ${t.rule ? "ok" : "neutral"}`}>{t.rule ? tr("自動", "Auto") : tr("手動", "Manual")}</span>
                    {t.rule && <div className="muted" style={{ marginTop: 4 }}>{describeRule(t.rule, tr)}</div>}
                  </td>
                  <td className="num cell-strong" style={{ verticalAlign: "top" }}>
                    {t.usage}
                    {t.rule && t.usage !== t.auto_usage && <div className="muted" style={{ fontSize: 12, fontWeight: 400 }}>{tr(`うち手動 ${t.usage - t.auto_usage}`, `${t.usage - t.auto_usage} by hand`)}</div>}
                  </td>
                  <td style={{ verticalAlign: "top", whiteSpace: "nowrap" }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => { setDraftErr(""); setDraft(toDraft(t)); }}>{tr("編集", "Edit")}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form className="card pad" onSubmit={create}>
          <div className="card-title">{tr("新しいタグ（手動）", "New tag (manual)")}</div>
          <div className="field">
            <label htmlFor="label">{tr("表示名", "Label")}</label>
            <input id="label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={tr("誕生日月", "Birthday month")} />
          </div>
          <div className="field">
            <label htmlFor="key">{tr("キー", "Key")} <span className="muted">{tr("（英数字）", "(letters/numbers)")}</span></label>
            <input id="key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="birthday_month" />
          </div>
          <div className="field">
            <label htmlFor="desc">{tr("説明", "Description")} <span className="muted">{tr("（任意）", "(optional)")}</span></label>
            <input id="desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy === "create" || !key || !label} style={{ width: "100%" }}>
            {busy === "create" ? tr("保存中…", "Saving…") : tr("タグを作成", "Create tag")}
          </button>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>{tr("作成後「編集」で自動ルールを付けられます。", "Add an automatic rule afterwards with Edit.")}</p>
          {err && <div className="alert err">{err}</div>}
        </form>
      </div>

      {draft && (
        <div className="modal-backdrop" onClick={() => busy !== "update" && setDraft(null)}>
          <div className="card pad modal" onClick={(e) => e.stopPropagation()} style={{ textAlign: "left", maxWidth: 560 }}>
            <div className="card-title">{tr("タグを編集", "Edit tag")}</div>
            <div className="field">
              <label>{tr("表示名", "Label")}</label>
              <input value={draft.label} onChange={set("label")} maxLength={60} />
            </div>
            <div className="field">
              <label>{tr("説明", "Description")}</label>
              <input value={draft.description} onChange={set("description")} maxLength={300} />
            </div>
            <div className="field">
              <label>{tr("付け方", "How it's given")}</label>
              <select value={draft.type} onChange={(e) => {
                const type = e.target.value as Draft["type"];
                // Sensible minimums: one evening visit counts; "lover" needs 2 items.
                setDraft({ ...draft, type, min_count: type === "checkin_time" ? "1" : type === "items" ? "2" : draft.min_count });
              }}>
                <option value="manual">{tr("手動のみ", "By hand only")}</option>
                <option value="items">{tr("自動：注文した料理・ドリンク", "Auto: what they ordered")}</option>
                <option value="checkin_time">{tr("自動：チェックインの時間帯", "Auto: check-in time")}</option>
                <option value="spend_per_person">{tr("自動：1人あたりの利用金額", "Auto: spend per person")}</option>
                <option value="days_since_visit">{tr("自動：最終来店からの日数", "Auto: days since last visit")}</option>
              </select>
            </div>

            {draft.type === "items" && (
              <>
                <div className="field">
                  <label>{tr("メニューのカテゴリ", "Menu categories")}</label>
                  {menuCategories.length === 0 && <div className="muted">{tr("メニューにカテゴリがありません", "No menu categories yet")}</div>}
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {Array.from(new Set([...menuCategories, ...draft.categories])).map((c) => (
                      <button type="button" key={c} className={`chip-toggle ${draft.categories.includes(c) ? "on" : ""}`} onClick={() => toggleCat(c)}>{c}</button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label>{tr("キーワード（メニューにない品名用・カンマ区切り）", "Keywords (for items not on the menu, comma-separated)")}</label>
                  <input value={draft.keywords} onChange={set("keywords")} placeholder={tr("ピノ・ノワール, カベルネ", "pinot noir, cabernet")} />
                </div>
                <div className="field">
                  <label>{tr("除外する言葉", "Exclude words")}</label>
                  <input value={draft.exclude} onChange={set("exclude")} placeholder={tr("煮込み, ソース", "stew, sauce")} />
                  <span className="muted" style={{ fontSize: 12 }}>{tr("例：「赤ワイン煮込み」は料理なので赤ワインに数えない", "e.g. a red-wine stew is a dish, not a glass of red")}</span>
                </div>
                <div style={{ display: "flex", gap: 12 }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("何点以上", "At least (items)")}</label>
                    <input type="number" min={1} value={draft.min_count} onChange={set("min_count")} />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("期間（日・空欄=全期間）", "Period (days, blank = all)")}</label>
                    <input type="number" min={1} value={draft.days} onChange={set("days")} />
                  </div>
                </div>
              </>
            )}

            {draft.type === "checkin_time" && (
              <>
                <div style={{ display: "flex", gap: 12 }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("開始", "From")}</label>
                    <input type="time" value={draft.from} onChange={set("from")} />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("終了（この時刻の前まで）", "Until (before)")}</label>
                    <input type="time" value={draft.to} onChange={set("to")} />
                  </div>
                </div>
                <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>{tr("日本時間。終了が開始より早いと日付をまたぎます（20:00〜05:00）。", "Japan time. An end before the start runs past midnight (20:00–05:00).")}</p>
                <div style={{ display: "flex", gap: 12 }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("何回以上", "At least (visits)")}</label>
                    <input type="number" min={1} value={draft.min_count} onChange={set("min_count")} />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("期間（日・空欄=全期間）", "Period (days, blank = all)")}</label>
                    <input type="number" min={1} value={draft.days} onChange={set("days")} />
                  </div>
                </div>
              </>
            )}

            {draft.type === "spend_per_person" && (
              <div style={{ display: "flex", gap: 12 }}>
                <div className="field" style={{ flex: 1 }}>
                  <label>{tr("1人あたり平均（円）以上", "Average per person (¥) at least")}</label>
                  <input type="number" min={1} step={1000} value={draft.min_amount} onChange={set("min_amount")} />
                </div>
                <div className="field" style={{ flex: 1 }}>
                  <label>{tr("期間（日・空欄=全期間）", "Period (days, blank = all)")}</label>
                  <input type="number" min={1} value={draft.days} onChange={set("days")} />
                </div>
              </div>
            )}
            {draft.type === "spend_per_person" && (
              <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>{tr("Squareの会計を、その会計に紐付いたお客様の人数で割って計算します。", "Each Square bill is divided by the number of guests linked to it.")}</p>
            )}

            {draft.type === "days_since_visit" && (
              <>
                <div style={{ display: "flex", gap: 12 }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("最終来店から（日）", "From (days)")}</label>
                    <input type="number" min={0} value={draft.min_days} onChange={set("min_days")} />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label>{tr("まで（日・空欄=上限なし）", "To (days, blank = no limit)")}</label>
                    <input type="number" min={0} value={draft.max_days} onChange={set("max_days")} />
                  </div>
                </div>
                <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>{tr("次に来店すると自動で外れます。", "Removed automatically when they visit again.")}</p>
              </>
            )}

            {draftErr && <div className="alert err">{draftErr}</div>}
            <div className="form-actions">
              <button className="btn btn-primary" onClick={saveDraft} disabled={busy === "update" || !draft.label.trim()}>
                {busy === "update" ? tr("保存中…", "Saving…") : tr("保存", "Save")}
              </button>
              <button className="btn btn-ghost" onClick={() => setDraft(null)} disabled={busy === "update"}>{tr("閉じる", "Close")}</button>
              <button className="btn btn-ghost" style={{ marginLeft: "auto", color: "var(--danger, #c0392b)" }} disabled={!!busy}
                onClick={async () => {
                  if (!confirm(tr(`「${draft.label}」を削除しますか？すべてのお客様から外れます。`, `Delete "${draft.label}"? It is removed from every customer.`))) return;
                  if (await post("delete", { tag_id: draft.id }, () => tr("削除しました。", "Deleted."))) setDraft(null);
                }}>
                {tr("削除", "Delete")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
