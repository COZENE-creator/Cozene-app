import Anthropic from "@anthropic-ai/sdk";
import { guardApi } from "@/lib/auth-server";
import { ok, fail, readJsonBody } from "@/lib/http";
import { getTr } from "@/lib/lang-server";
import { adminStoreId } from "@/lib/store-admin";
import { readRows, previewImport, applyImport, translateBatch, TRANSLATE_BATCH, type ImportMode } from "@/lib/menu-import";
import { TranslateNotConfigured } from "@/lib/translate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = {
  action?: string;
  header?: unknown;
  rows?: unknown;
  mode?: unknown;
  item_ids?: unknown;
  category_ids?: unknown;
};

const UUID = /^[0-9a-f-]{36}$/i;
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && UUID.test(x)) : []);

/**
 * Menu CSV import (admin).
 *   preview   {header, rows, mode} → {errors, warnings, plan}
 *   apply     {header, rows, mode} → {plan, translate: {item_ids, category_ids}}
 *   translate {item_ids, category_ids} → English for up to TRANSLATE_BATCH items per call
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

  if (body.action === "translate") {
    const itemIds = ids(body.item_ids).slice(0, TRANSLATE_BATCH);
    const categoryIds = ids(body.category_ids).slice(0, TRANSLATE_BATCH);
    try {
      await translateBatch(storeId, itemIds, categoryIds);
      return ok();
    } catch (err) {
      if (err instanceof TranslateNotConfigured) {
        return fail(tr("サーバーで自動翻訳が設定されていません（ANTHROPIC_API_KEY）。", "Auto-translate is not set up on the server (ANTHROPIC_API_KEY)."), 503);
      }
      console.error("[menu import translate]", err);
      if (err instanceof Anthropic.RateLimitError) return fail(tr("翻訳が混み合っています。", "Translation is busy."), 503);
      return fail(tr("英語の翻訳に失敗しました。", "English translation failed."), 502);
    }
  }

  if (body.action !== "preview" && body.action !== "apply") return fail(tr("不明な操作です", "Unknown action"));
  const mode: ImportMode = body.mode === "merge" ? "merge" : "replace";
  const { rows, errors, warnings } = readRows(body.header, body.rows);

  if (body.action === "preview") {
    const plan = errors.length ? null : await previewImport(storeId, rows, mode);
    return ok({ errors, warnings, plan, count: rows.length });
  }

  if (errors.length) return fail(tr("CSVにエラーがあるため取り込めません", "The CSV has errors, so nothing was imported"));
  try {
    const out = await applyImport(storeId, rows, mode);
    return ok(out);
  } catch (err) {
    console.error("[menu import]", err);
    return fail(tr("取り込みに失敗しました。メニューは変更されていません。", "The import failed. The menu was not changed."), 500);
  }
}
