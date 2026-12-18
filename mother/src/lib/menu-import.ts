import { query, transaction } from "@/lib/db";
import { translateToEnglish } from "@/lib/translate";

/**
 * Menu CSV import (admin → Menu → CSV取り込み).
 *
 * The browser decodes and splits the file; this module maps the header,
 * validates each line, compares it with the current menu and applies it in one
 * transaction. Items are matched by name, so an item keeps its photo and
 * English text when its Japanese text is unchanged.
 *
 * Columns (any order; Japanese or English header):
 *   カテゴリ | 品名 | 説明 | 税込価格 | 備考
 */

export type ImportMode = "replace" | "merge";

type Field = "category" | "name" | "description" | "price" | "note";

const HEADER_ALIASES: Record<Field, string[]> = {
  category: ["カテゴリ", "カテゴリー", "分類", "category"],
  name: ["品名", "品目", "商品名", "メニュー名", "料理名", "name", "item"],
  description: ["説明", "内容", "description"],
  price: ["税込価格", "価格", "値段", "金額", "price"],
  note: ["備考", "価格の補足", "補足", "note", "notes", "price_note"],
};

/** 備考 meant for staff (e.g. "要確認…"): kept out of the guest menu. */
const INTERNAL_NOTE = /要確認|社内|internal/i;

export const MAX_ROWS = 1000;

export type ImportRow = {
  line: number; // line in the CSV file (header = 1)
  category: string;
  name: string;
  description: string | null;
  price: number | null;
  price_note: string | null;
};

export type Issue = { line: number | null; message_ja: string; message_en: string };

const issue = (line: number | null, ja: string, en: string): Issue => ({ line, message_ja: ja, message_en: en });

const clean = (v: unknown) => (typeof v === "string" ? v.replace(/ /g, " ").trim() : "");

/** "¥1,800" / "１８００円" → 1800; "" → null; anything else → NaN. */
function parsePrice(raw: string): number | null {
  const s = raw
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[¥￥,，円\s]/g, "");
  if (!s) return null;
  return /^\d{1,9}$/.test(s) ? Number(s) : NaN;
}

/** Header + cells from the browser → validated rows. Errors block the import; warnings don't. */
export function readRows(header: unknown, cells: unknown): { rows: ImportRow[]; errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const rows: ImportRow[] = [];

  if (!Array.isArray(header) || !Array.isArray(cells)) {
    errors.push(issue(null, "CSVを読み込めませんでした", "Could not read the CSV"));
    return { rows, errors, warnings };
  }
  const head = header.map((h) => clean(h).replace(/^﻿/, "").toLowerCase());
  const col = {} as Record<Field, number>;
  for (const f of Object.keys(HEADER_ALIASES) as Field[]) {
    col[f] = head.findIndex((h) => HEADER_ALIASES[f].some((a) => a.toLowerCase() === h));
  }
  if (col.category < 0 || col.name < 0) {
    errors.push(issue(1,
      "1行目に「カテゴリ」と「品名」の列が必要です（例：カテゴリ,品名,説明,税込価格,備考）",
      "Line 1 needs \"カテゴリ\" (category) and \"品名\" (name) columns, e.g. カテゴリ,品名,説明,税込価格,備考"));
    return { rows, errors, warnings };
  }
  if (cells.length > MAX_ROWS) {
    errors.push(issue(null, `一度に取り込めるのは${MAX_ROWS}行までです`, `Up to ${MAX_ROWS} lines per import`));
    return { rows, errors, warnings };
  }

  const get = (r: unknown[], f: Field) => (col[f] >= 0 ? clean(r[col[f]]) : "");
  const seen = new Map<string, number>();

  cells.forEach((r, i) => {
    const line = i + 2;
    if (!Array.isArray(r) || r.every((c) => !clean(c))) return; // blank line
    const category = get(r, "category");
    const name = get(r, "name");
    if (!category) return void errors.push(issue(line, "カテゴリが空です", "Category is empty"));
    if (!name) return void errors.push(issue(line, "品名が空です", "Name is empty"));
    if (category.length > 100 || name.length > 200) {
      return void errors.push(issue(line, "カテゴリまたは品名が長すぎます", "Category or name is too long"));
    }
    const description = get(r, "description").slice(0, 1000) || null;

    let note = get(r, "note") || null;
    if (note && INTERNAL_NOTE.test(note)) {
      warnings.push(issue(line, `「${name}」の備考は社内メモとして扱い、お客様には表示しません：${note}`,
        `The note on "${name}" looks internal, so guests won't see it: ${note}`));
      note = null;
    }

    const rawPrice = get(r, "price");
    let price = parsePrice(rawPrice);
    if (Number.isNaN(price)) {
      warnings.push(issue(line, `「${name}」の価格「${rawPrice}」は数字ではないため、価格の補足として表示します`,
        `The price "${rawPrice}" for "${name}" isn't a number, so it's shown as a price note`));
      price = null;
      note = note ? `${rawPrice} ${note}` : rawPrice;
    }

    const dup = seen.get(name);
    if (dup) warnings.push(issue(line, `「${name}」は${dup}行目にもあります`, `"${name}" is also on line ${dup}`));
    else seen.set(name, line);

    rows.push({ line, category, name, description, price, price_note: note ? note.slice(0, 200) : null });
  });

  if (!rows.length && !errors.length) errors.push(issue(null, "取り込む品目がありません", "No items to import"));
  return { rows, errors, warnings };
}

// ─── plan ──────────────────────────────────────────────────────────────────

type Q = <R extends Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>;

type CatRow = { id: string; key: string; label: string };
type ItemRow = {
  id: string;
  category_id: string;
  name: string;
  description: string | null;
  price: number | null;
  price_note: string | null;
  is_available: boolean;
};

export type Plan = {
  categories: { add: string[]; keep: string[]; remove: string[] };
  items: {
    add: { name: string; category: string }[];
    update: { name: string; category: string; changes: string[] }[];
    same: number;
    remove: { name: string; category: string }[];
  };
};

type Match = { row: ImportRow; existing: ItemRow | null; changes: string[]; textChanged: boolean };

async function buildPlan(q: Q, storeId: string, rows: ImportRow[], mode: ImportMode) {
  const cats = await q<CatRow>(`SELECT id, key, label FROM menu_categories WHERE store_id = $1`, [storeId]);
  const items = await q<ItemRow>(
    `SELECT id, category_id, name, description, price::int AS price, price_note, is_available
       FROM menu_items WHERE store_id = $1 ORDER BY sort_order, created_at`,
    [storeId]
  );
  const catLabel = new Map(cats.map((c) => [c.id, c.label]));
  const catOrder = Array.from(new Set(rows.map((r) => r.category)));
  const csvCats = new Set(catOrder);

  const byName = new Map<string, ItemRow[]>();
  for (const it of items) byName.set(it.name, [...(byName.get(it.name) ?? []), it]);

  const matches: Match[] = rows.map((row) => {
    const existing = byName.get(row.name)?.shift() ?? null;
    if (!existing) return { row, existing, changes: [], textChanged: true };
    const changes: string[] = [];
    if (catLabel.get(existing.category_id) !== row.category) changes.push("category");
    if ((existing.description ?? null) !== row.description) changes.push("description");
    if ((existing.price ?? null) !== row.price) changes.push("price");
    if ((existing.price_note ?? null) !== row.price_note) changes.push("price_note");
    if (!existing.is_available) changes.push("shown");
    const textChanged = changes.includes("description") || changes.includes("price_note");
    return { row, existing, changes, textChanged };
  });

  const matchedIds = new Set(matches.map((m) => m.existing?.id).filter(Boolean));
  const leftover = mode === "replace" ? items.filter((it) => !matchedIds.has(it.id)) : [];
  const removeCats = mode === "replace" ? cats.filter((c) => !csvCats.has(c.label)) : [];

  const plan: Plan = {
    categories: {
      add: catOrder.filter((l) => !cats.some((c) => c.label === l)),
      keep: catOrder.filter((l) => cats.some((c) => c.label === l)),
      remove: removeCats.map((c) => c.label),
    },
    items: {
      add: matches.filter((m) => !m.existing).map((m) => ({ name: m.row.name, category: m.row.category })),
      update: matches
        .filter((m) => m.existing && m.changes.length)
        .map((m) => ({ name: m.row.name, category: m.row.category, changes: m.changes })),
      same: matches.filter((m) => m.existing && !m.changes.length).length,
      remove: leftover.map((it) => ({ name: it.name, category: catLabel.get(it.category_id) ?? "" })),
    },
  };
  return { plan, cats, catOrder, matches, leftover, removeCats };
}

export async function previewImport(storeId: string, rows: ImportRow[], mode: ImportMode): Promise<Plan> {
  const q: Q = (text, params) => query(text, params ?? []) as never;
  return (await buildPlan(q, storeId, rows, mode)).plan;
}

/** "冷前菜 / Entrées froides" → "entrees_froides"; Japanese-only labels → "". */
function slug(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

/** Apply in one transaction. Returns what still needs an English translation. */
export async function applyImport(
  storeId: string,
  rows: ImportRow[],
  mode: ImportMode
): Promise<{ plan: Plan; translate: { item_ids: string[]; category_ids: string[] } }> {
  return transaction(async (q) => {
    const { plan, cats, catOrder, matches, leftover, removeCats } = await buildPlan(q as Q, storeId, rows, mode);

    // Categories: keep existing ones (same label), create the rest, in CSV order.
    const removing = new Set(removeCats.map((c) => c.id));
    const usedKeys = new Set(cats.filter((c) => !removing.has(c.id)).map((c) => c.key));
    // Categories being replaced are deleted only at the end (their items move first), so
    // free their keys now: a new "デセール / Desserts" may reuse the old "desserts" key.
    if (removeCats.length) {
      await q(
        `UPDATE menu_categories SET key = '__old_' || id::text WHERE store_id = $1 AND id = ANY($2::uuid[])`,
        [storeId, removeCats.map((c) => c.id)]
      );
    }
    const catId = new Map<string, string>();
    const newCategoryIds: string[] = [];
    let n = 1;
    for (const [i, label] of catOrder.entries()) {
      const sort = (i + 1) * 10;
      const existing = cats.find((c) => c.label === label);
      if (existing) {
        await q(`UPDATE menu_categories SET sort_order = $3 WHERE id = $1 AND store_id = $2`, [existing.id, storeId, sort]);
        catId.set(label, existing.id);
        continue;
      }
      let key = slug(label);
      while (!key || usedKeys.has(key)) key = `cat_${n++}`;
      usedKeys.add(key);
      const [created] = await q<{ id: string }>(
        `INSERT INTO menu_categories (store_id, key, label, sort_order) VALUES ($1, $2, $3, $4) RETURNING id`,
        [storeId, key, label, sort]
      );
      catId.set(label, created.id);
      newCategoryIds.push(created.id);
    }

    // Items: update matches, insert new ones; sort order follows the CSV within each category.
    const position = new Map<string, number>();
    const itemIds: string[] = [];
    for (const m of matches) {
      const cid = catId.get(m.row.category)!;
      const sort = ((position.get(cid) ?? 0) + 1) * 10;
      position.set(cid, sort / 10);
      const r = m.row;
      if (m.existing) {
        await q(
          `UPDATE menu_items
              SET category_id = $3, description = $4, price = $5, price_note = $6, sort_order = $7,
                  is_available = true,
                  translations = CASE WHEN $8::boolean THEN translations - 'en' ELSE translations END,
                  updated_at = now()
            WHERE id = $1 AND store_id = $2`,
          [m.existing.id, storeId, cid, r.description, r.price, r.price_note, sort, m.textChanged]
        );
        if (m.textChanged) itemIds.push(m.existing.id);
      } else {
        const [created] = await q<{ id: string }>(
          `INSERT INTO menu_items (store_id, category_id, name, description, price, price_note, sort_order, is_available)
             VALUES ($1, $2, $3, $4, $5, $6, $7, true) RETURNING id`,
          [storeId, cid, r.name, r.description, r.price, r.price_note, sort]
        );
        itemIds.push(created.id);
      }
    }

    // Replace mode: drop items and categories that are no longer in the CSV.
    // Matched items have already moved to their new category, so this only removes leftovers.
    if (leftover.length) {
      await q(`DELETE FROM menu_items WHERE store_id = $1 AND id = ANY($2::uuid[])`, [storeId, leftover.map((it) => it.id)]);
    }
    if (removeCats.length) {
      await q(`DELETE FROM menu_categories WHERE store_id = $1 AND id = ANY($2::uuid[])`, [storeId, removeCats.map((c) => c.id)]);
    }

    return { plan, translate: { item_ids: itemIds, category_ids: newCategoryIds } };
  });
}

// ─── English translation, in small batches ─────────────────────────────────

export const TRANSLATE_BATCH = 15;

export async function translateBatch(storeId: string, itemIds: string[], categoryIds: string[]): Promise<void> {
  const items = itemIds.length
    ? await query<{ id: string; name: string; description: string | null; price_note: string | null }>(
        `SELECT id, name, description, price_note FROM menu_items WHERE store_id = $1 AND id = ANY($2::uuid[])`,
        [storeId, itemIds]
      )
    : [];
  const cats = categoryIds.length
    ? await query<{ id: string; label: string }>(
        `SELECT id, label FROM menu_categories WHERE store_id = $1 AND id = ANY($2::uuid[])`,
        [storeId, categoryIds]
      )
    : [];

  const texts: Record<string, string> = {};
  items.forEach((it, i) => {
    texts[`i${i}_name`] = it.name;
    if (it.description) texts[`i${i}_description`] = it.description;
    if (it.price_note) texts[`i${i}_price_note`] = it.price_note;
  });
  cats.forEach((c, i) => (texts[`c${i}_label`] = c.label));
  const en = await translateToEnglish(texts);

  for (const [i, it] of items.entries()) {
    const t: Record<string, string> = {};
    for (const f of ["name", "description", "price_note"]) {
      const v = en[`i${i}_${f}`]?.trim();
      if (v) t[f] = v;
    }
    await query(
      `UPDATE menu_items SET translations = jsonb_set(translations, '{en}', $3::jsonb), updated_at = now()
        WHERE id = $1 AND store_id = $2`,
      [it.id, storeId, JSON.stringify(t)]
    );
  }
  for (const [i, c] of cats.entries()) {
    const label = en[`c${i}_label`]?.trim();
    if (!label) continue;
    await query(
      `UPDATE menu_categories SET translations = jsonb_set(translations, '{en}', $3::jsonb) WHERE id = $1 AND store_id = $2`,
      [c.id, storeId, JSON.stringify({ label })]
    );
  }
}
