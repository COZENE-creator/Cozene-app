"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { adminPost } from "@/lib/admin-fetch";
import type { MenuCategory } from "@/lib/miniapp";
import { useTr } from "../../LangProvider";

type Issue = { line: number | null; message_ja: string; message_en: string };
type Plan = {
  categories: { add: string[]; keep: string[]; remove: string[] };
  items: {
    add: { name: string; category: string }[];
    update: { name: string; category: string; changes: string[] }[];
    same: number;
    remove: { name: string; category: string }[];
  };
};
type Preview = { errors: Issue[]; warnings: Issue[]; plan: Plan | null; count: number };
type Mode = "replace" | "merge";

const BATCH = 15;

/** UTF-8 first; Excel in Japan often saves Shift_JIS. */
function decode(buf: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("shift_jis").decode(buf);
  }
}

/** RFC 4180 CSV: quoted fields, "" escapes, commas and line breaks inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const csvCell = (v: string | number | null | undefined) => {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export default function MenuImport({ menu, canTranslate }: { menu: MenuCategory[]; canTranslate: boolean }) {
  const router = useRouter();
  const tr = useTr();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [table, setTable] = useState<{ header: string[]; rows: string[][] } | null>(null);
  const [mode, setMode] = useState<Mode>("replace");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");

  const msg = (i: Issue) => (i.line ? tr(`${i.line}行目：`, `Line ${i.line}: `) : "") + tr(i.message_ja, i.message_en);

  async function runPreview(t: { header: string[]; rows: string[][] }, m: Mode) {
    setBusy(tr("確認中…", "Checking…"));
    setErr("");
    const res = await adminPost<Preview>("/api/admin/menu/import", { action: "preview", ...t, mode: m });
    setBusy("");
    if (!res.ok || !res.data) return setErr(res.error ?? tr("確認できませんでした", "Could not check the file"));
    setPreview(res.data);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setDone("");
    setFileName(file.name);
    const cells = parseCsv(decode(await file.arrayBuffer()));
    if (cells.length < 2) {
      setErr(tr("CSVに品目の行がありません", "The CSV has no item lines"));
      return;
    }
    const t = { header: cells[0], rows: cells.slice(1) };
    setTable(t);
    runPreview(t, mode);
  }

  function changeMode(m: Mode) {
    setMode(m);
    if (table) runPreview(table, m);
  }

  function close() {
    setTable(null);
    setPreview(null);
    setErr("");
  }

  async function apply() {
    if (!table || !preview?.plan) return;
    const p = preview.plan;
    if (mode === "replace" && p.items.remove.length &&
        !confirm(tr(`${p.items.remove.length}品目がメニューから削除されます。取り込みますか？`, `${p.items.remove.length} items will be deleted from the menu. Import?`))) return;

    setBusy(tr("取り込み中…", "Importing…"));
    setErr("");
    const res = await adminPost<{ translate: { item_ids: string[]; category_ids: string[] } }>(
      "/api/admin/menu/import", { action: "apply", ...table, mode });
    if (!res.ok || !res.data) {
      setBusy("");
      return setErr(res.error ?? tr("取り込めませんでした", "Could not import"));
    }

    // English for new and changed items, a few at a time.
    const { item_ids, category_ids } = res.data.translate;
    let translateNote = "";
    if (canTranslate && (item_ids.length || category_ids.length)) {
      const batches = Math.max(Math.ceil(item_ids.length / BATCH), Math.ceil(category_ids.length / BATCH));
      for (let b = 0; b < batches; b++) {
        setBusy(tr(`英語に翻訳中… ${b + 1}/${batches}`, `Translating to English… ${b + 1}/${batches}`));
        const t = await adminPost("/api/admin/menu/import", {
          action: "translate",
          item_ids: item_ids.slice(b * BATCH, (b + 1) * BATCH),
          category_ids: category_ids.slice(b * BATCH, (b + 1) * BATCH),
        });
        if (!t.ok) {
          translateNote = tr(
            "（英語の自動翻訳は途中で止まりました。残りは各品目の「編集」から翻訳できます）",
            " (English auto-translate stopped partway; translate the rest from each item's Edit.)");
          break;
        }
      }
    } else if (item_ids.length) {
      translateNote = tr("（英語版は各品目の「編集」から追加してください）", " (Add English from each item's Edit.)");
    }

    setBusy("");
    setDone(tr(`メニューを取り込みました。`, "Menu imported.") + translateNote);
    close();
    router.refresh();
  }

  function exportCsv() {
    const lines = [["カテゴリ", "品名", "説明", "税込価格", "備考"].join(",")];
    for (const c of menu) {
      for (const i of c.items) {
        lines.push([c.label, i.name, i.description, i.price, i.price_note].map(csvCell).join(","));
      }
    }
    const blob = new Blob(["﻿" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `menu_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const p = preview?.plan;

  return (
    <>
      <div className="actions">
        <button className="btn btn-secondary" onClick={exportCsv}>{tr("CSVをダウンロード", "Download CSV")}</button>
        <button className="btn btn-primary" onClick={() => fileRef.current?.click()} disabled={!!busy}>{tr("CSVで取り込む", "Import CSV")}</button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={onFile} />
      </div>

      {(done || (busy && !table)) && (
        <div className="alert ok" style={{ marginTop: 12 }}>{busy || done}</div>
      )}

      {table && (
        <div className="modal-backdrop" onClick={() => !busy && close()}>
          <div className="card pad modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
            <div className="card-title">{tr("CSVの取り込み", "Import CSV")} <span className="muted">· {fileName}</span></div>

            <div className="field">
              <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="radio" style={{ width: "auto" }} checked={mode === "replace"} onChange={() => changeMode("replace")} disabled={!!busy} />
                {tr("メニューを入れ替える（CSVにない品目・カテゴリは削除）", "Replace the menu (delete items and categories not in the CSV)")}
              </label>
              <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="radio" style={{ width: "auto" }} checked={mode === "merge"} onChange={() => changeMode("merge")} disabled={!!busy} />
                {tr("追加・更新のみ（CSVにない品目はそのまま）", "Add and update only (keep items not in the CSV)")}
              </label>
            </div>

            {preview && preview.errors.length > 0 && (
              <div className="alert err">
                <div style={{ fontWeight: 600 }}>{tr("エラーがあるため取り込めません。CSVを直して選び直してください。", "There are errors, so nothing can be imported. Fix the CSV and choose it again.")}</div>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{preview.errors.slice(0, 20).map((i, k) => <li key={k}>{msg(i)}</li>)}</ul>
              </div>
            )}

            {p && (
              <>
                <p style={{ margin: "4px 0 10px" }}>
                  {tr(`${preview!.count}品目・${p.categories.add.length + p.categories.keep.length}カテゴリ`, `${preview!.count} items in ${p.categories.add.length + p.categories.keep.length} categories`)}
                </p>
                <ul style={{ margin: "0 0 10px", paddingLeft: 18 }}>
                  <li>{tr(`追加：${p.items.add.length}品目`, `New: ${p.items.add.length} items`)}</li>
                  <li>{tr(`変更：${p.items.update.length}品目`, `Changed: ${p.items.update.length} items`)}</li>
                  <li>{tr(`変更なし：${p.items.same}品目`, `Unchanged: ${p.items.same} items`)}</li>
                  {mode === "replace" && <li style={p.items.remove.length ? { color: "var(--danger, #c8323a)" } : undefined}>{tr(`削除：${p.items.remove.length}品目`, `Deleted: ${p.items.remove.length} items`)}</li>}
                  <li>{tr(`新しいカテゴリ：${p.categories.add.length}`, `New categories: ${p.categories.add.length}`)}{p.categories.add.length > 0 && <span className="muted"> — {p.categories.add.join("、")}</span>}</li>
                  {mode === "replace" && p.categories.remove.length > 0 && (
                    <li>{tr(`削除するカテゴリ：${p.categories.remove.length}`, `Categories deleted: ${p.categories.remove.length}`)}<span className="muted"> — {p.categories.remove.join("、")}</span></li>
                  )}
                </ul>
                {mode === "replace" && p.items.remove.length > 0 && (
                  <details style={{ marginBottom: 10 }}>
                    <summary>{tr("削除される品目を見る", "See items to be deleted")}</summary>
                    <ul className="muted" style={{ paddingLeft: 18 }}>{p.items.remove.map((i, k) => <li key={k}>{i.category} · {i.name}</li>)}</ul>
                  </details>
                )}
                {p.items.update.length > 0 && (
                  <details style={{ marginBottom: 10 }}>
                    <summary>{tr("変更される品目を見る", "See changed items")}</summary>
                    <ul className="muted" style={{ paddingLeft: 18 }}>{p.items.update.map((i, k) => <li key={k}>{i.category} · {i.name}</li>)}</ul>
                  </details>
                )}
              </>
            )}

            {preview && preview.warnings.length > 0 && (
              <div className="alert" style={{ background: "#fff7e6", border: "1px solid #f3d9a4" }}>
                <div style={{ fontWeight: 600 }}>{tr("確認してください", "Please check")}</div>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{preview.warnings.map((i, k) => <li key={k}>{msg(i)}</li>)}</ul>
              </div>
            )}

            {p && <p className="muted" style={{ fontSize: 13 }}>{tr(
              "品名が同じ品目は写真と英語版を引き継ぎます。" + (canTranslate ? "新しい品目と説明が変わった品目は自動で英語に翻訳します。" : ""),
              "Items with the same name keep their photo and English text." + (canTranslate ? " New items and items with changed text are translated to English automatically." : ""))}</p>}

            {err && <div className="alert err">{err}</div>}
            <div className="form-actions">
              <button className="btn btn-primary" onClick={apply} disabled={!!busy || !p || (preview?.errors.length ?? 0) > 0}>{busy || tr("取り込む", "Import")}</button>
              <button className="btn btn-ghost" onClick={close} disabled={!!busy}>{tr("キャンセル", "Cancel")}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
