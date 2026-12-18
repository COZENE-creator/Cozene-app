import { listTags } from "@/lib/queries";
import { query } from "@/lib/db";
import { adminStoreId } from "@/lib/store-admin";
import { refreshAutoTags } from "@/lib/auto-tags";
import { normalizeRule, PRESET_TAGS } from "@/lib/auto-tag-rules";
import TagManager from "./TagManager";
import { getTr } from "@/lib/lang-server";

export const dynamic = "force-dynamic";

export default async function TagsPage() {
  const tr = getTr();
  const storeId = await adminStoreId();
  // Keep time-based tags ("来店から1週間") current (at most once a minute).
  if (storeId) await refreshAutoTags(storeId);
  const [tags, categories] = await Promise.all([
    listTags(),
    storeId
      ? query<{ label: string }>(`SELECT label FROM menu_categories WHERE store_id = $1 ORDER BY sort_order, label`, [storeId])
      : Promise.resolve([]),
  ]);
  const keys = new Set(tags.map((t) => t.key));

  return (
    <>
      <div className="page-head">
        <div className="titles">
          <h1>{tr("タグ", "Tags")}</h1>
          <p className="sub">
            {tr(
              "顧客を分類して、対象を絞った配信に使います。自動ルールのあるタグは、来店・Squareの会計から自動で付け外しされます。ルールのないタグは顧客ページで手動で付けます。",
              "Segment customers for targeted messages. Tags with a rule are added and removed automatically from visits and Square bills; tags without one are set by hand on the customer page."
            )}
          </p>
        </div>
      </div>
      <TagManager
        tags={tags.map((t) => ({
          id: t.id,
          key: t.key,
          label: t.label,
          description: t.description,
          rule: normalizeRule(t.rule),
          usage: t.usage,
          auto_usage: t.auto_usage,
        }))}
        menuCategories={categories.map((c) => c.label)}
        missingPresets={PRESET_TAGS.filter((p) => !keys.has(p.key)).length}
      />
    </>
  );
}
