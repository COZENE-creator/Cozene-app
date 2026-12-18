import { guardApi } from "@/lib/auth-server";
import { ok, fail, readJsonBody } from "@/lib/http";
import { getTr } from "@/lib/lang-server";
import { adminStoreId } from "@/lib/store-admin";
import { query } from "@/lib/db";
import { normalizeRule, PRESET_TAGS } from "@/lib/auto-tag-rules";
import { refreshAutoTags } from "@/lib/auto-tags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = { action?: string; [k: string]: unknown };

const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/**
 * Tags (admin). action:
 *   add_presets                         → create the suggested automatic tags (existing keys are kept)
 *   update  {tag_id, label, description, rule|null} → rename / set or clear the automatic rule
 *   delete  {tag_id}                    → remove the tag from everyone
 *   refresh                             → apply every rule now; returns customers per tag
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

  switch (body.action) {
    case "add_presets": {
      let added = 0;
      for (const [i, p] of PRESET_TAGS.entries()) {
        const r = await query(
          `INSERT INTO tags (store_id, key, label, description, rule, sort_order)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6)
           ON CONFLICT (store_id, key) DO NOTHING RETURNING id`,
          [storeId, p.key, p.label, p.description, JSON.stringify(p.rule), 100 + i]
        );
        added += r.length;
      }
      await refreshAutoTags(storeId, { force: true });
      return ok({ added });
    }

    case "update": {
      const id = str(body.tag_id);
      const label = str(body.label, 60);
      if (!id) return fail("not found", 404);
      if (!label) return fail(tr("表示名を入力してください", "Enter a label"));
      const rule = body.rule === null ? null : normalizeRule(body.rule);
      if (body.rule !== null && !rule) return fail(tr("自動ルールの内容を確認してください", "Check the rule settings"));
      const r = await query(
        `UPDATE tags SET label = $3, description = $4, rule = $5::jsonb WHERE id = $1 AND store_id = $2 RETURNING id`,
        [id, storeId, label, str(body.description, 300), rule ? JSON.stringify(rule) : null]
      );
      if (!r.length) return fail("not found", 404);
      return ok({ counts: await refreshAutoTags(storeId, { force: true }) });
    }

    case "delete": {
      const id = str(body.tag_id);
      const r = await query(`DELETE FROM tags WHERE id = $1 AND store_id = $2 RETURNING id`, [id, storeId]);
      return r.length ? ok() : fail("not found", 404);
    }

    case "refresh":
      return ok({ counts: await refreshAutoTags(storeId, { force: true }) });

    default:
      return fail("unknown action");
  }
}
