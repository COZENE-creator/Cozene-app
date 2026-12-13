import { guardApi } from "@/lib/auth-server";
import { ok, fail, readJsonBody } from "@/lib/http";
import { getTr } from "@/lib/lang-server";
import { adminStoreId, saveFirstVisitBenefit } from "@/lib/store-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

/** Rewrite or switch off the first-visit reward shown on the member card (admin). */
export async function POST(req: Request) {
  const unauth = guardApi();
  if (unauth) return unauth;
  const tr = getTr();

  let body: {
    title?: string; description?: string; en_title?: string; en_description?: string;
    is_active?: boolean; requires_friend?: boolean;
  };
  try {
    body = await readJsonBody(req);
  } catch {
    return fail(tr("リクエストの内容が正しくありません", "invalid body"));
  }
  const title = text(body.title, 80);
  if (!title) return fail(tr("特典の名前を入力してください", "Enter the reward's name"));
  const description = text(body.description, 300) || null;
  const en: Record<string, string> = {};
  const enTitle = text(body.en_title, 80);
  const enDescription = text(body.en_description, 300);
  if (enTitle) en.title = enTitle;
  if (enDescription) en.description = enDescription;

  const storeId = await adminStoreId();
  if (!storeId) return fail(tr("店舗が設定されていません", "No store configured"), 500);
  await saveFirstVisitBenefit(storeId, {
    title,
    description,
    translations: Object.keys(en).length ? { en } : {},
    is_active: body.is_active !== false,
    requires_friend: body.requires_friend !== false,
  });
  return ok();
}
