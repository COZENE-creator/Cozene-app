/**
 * Automatic tag rules (Mother → タグ). A tag with a rule is given to every
 * customer the rule matches and taken away when it stops matching; tags
 * without a rule are only set by hand. No database import: the admin form
 * uses these too (the engine is auto-tags.ts).
 */

export type ItemRule = {
  type: "items";
  /** Menu categories (Mother → メニュー), matched by name: "グラスワイン 赤", "肉料理". */
  categories: string[];
  /** For items not on the menu (bottles, specials): any of these words in the item name. */
  keywords: string[];
  /** Keyword matches containing these don't count ("赤ワイン煮込み" is a dish, not a glass). */
  exclude: string[];
  /** How many matching items in total (quantities added up). */
  min_count: number;
  /** Look back this many days; null = all time. */
  days: number | null;
};

export type CheckinTimeRule = {
  type: "checkin_time";
  /** Japan time, HH:MM. to < from wraps past midnight (20:00–05:00). */
  from: string;
  to: string;
  min_count: number;
  days: number | null;
};

export type SpendRule = {
  type: "spend_per_person";
  /** Average spend per person per bill, yen. A shared bill is split by the guests on it. */
  min_amount: number;
  days: number | null;
};

export type RecencyRule = {
  type: "days_since_visit";
  /** Days since the last check-in: min_days ≤ days ≤ max_days (null = no upper limit). */
  min_days: number;
  max_days: number | null;
};

export type TagRule = ItemRule | CheckinTimeRule | SpendRule | RecencyRule;
export type RuleType = TagRule["type"];

type Tr = (ja: string, en: string) => string;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const int = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const optInt = (v: unknown, min: number, max: number) =>
  v === null || v === undefined || v === "" ? null : int(v, min, max, min);
const words = (v: unknown) =>
  Array.from(new Set((Array.isArray(v) ? v : String(v ?? "").split(/[,、\n]/))
    .map((s) => String(s).trim()).filter(Boolean))).slice(0, 60).map((s) => s.slice(0, 40));

/** A valid rule, or null for "no rule" (manual tag). */
export function normalizeRule(raw: unknown): TagRule | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  switch (r.type) {
    case "items": {
      const categories = words(r.categories);
      const keywords = words(r.keywords);
      if (!categories.length && !keywords.length) return null;
      return { type: "items", categories, keywords, exclude: words(r.exclude), min_count: int(r.min_count, 1, 999, 2), days: optInt(r.days, 1, 3650) };
    }
    case "checkin_time": {
      const from = typeof r.from === "string" && HHMM.test(r.from) ? r.from : null;
      const to = typeof r.to === "string" && (HHMM.test(r.to) || r.to === "24:00") ? r.to : null;
      if (!from || !to || from === to) return null;
      return { type: "checkin_time", from, to, min_count: int(r.min_count, 1, 999, 1), days: optInt(r.days, 1, 3650) };
    }
    case "spend_per_person":
      return { type: "spend_per_person", min_amount: int(r.min_amount, 1, 10_000_000, 15000), days: optInt(r.days, 1, 3650) };
    case "days_since_visit": {
      const min_days = int(r.min_days, 0, 3650, 7);
      const max = optInt(r.max_days, 0, 3650);
      return { type: "days_since_visit", min_days, max_days: max !== null && max < min_days ? min_days : max };
    }
    default:
      return null;
  }
}

/** One line for the tag list: "グラスワイン 赤 など 2点以上". */
export function describeRule(rule: TagRule | null, tr: Tr): string {
  if (!rule) return tr("手動", "Manual");
  const period = (d: number | null) => (d ? tr(`（直近${d}日）`, ` (last ${d} days)`) : "");
  switch (rule.type) {
    case "items": {
      const names = Array.from(new Set([...rule.categories, ...rule.keywords]));
      const what = names.slice(0, rule.categories.length + 3).join("・") + (names.length > rule.categories.length + 3 ? tr(" など", "…") : "");
      return tr(`注文：${what} を${rule.min_count}点以上`, `Ordered ${what}: ${rule.min_count}+ items`) + period(rule.days);
    }
    case "checkin_time":
      return tr(`${rule.from}〜${rule.to}にチェックイン ${rule.min_count}回以上`, `Checked in ${rule.from}–${rule.to}, ${rule.min_count}+ times`) + period(rule.days);
    case "spend_per_person":
      return tr(`1人あたり平均 ¥${rule.min_amount.toLocaleString()} 以上`, `Average ¥${rule.min_amount.toLocaleString()}+ per person`) + period(rule.days);
    case "days_since_visit":
      return rule.max_days === null
        ? tr(`最終来店から${rule.min_days}日以上`, `${rule.min_days}+ days since last visit`)
        : tr(`最終来店から${rule.min_days}〜${rule.max_days}日`, `${rule.min_days}–${rule.max_days} days since last visit`);
  }
}

/** The client's first set of automatic tags (COZENE BASE, Dec 2026). Adjustable afterwards. */
export const PRESET_TAGS: { key: string; label: string; description: string; rule: TagRule }[] = [
  {
    key: "red_wine", label: "赤ワイン好き", description: "赤ワインを2杯以上注文",
    rule: { type: "items", categories: ["グラスワイン 赤"], days: null, min_count: 2,
      keywords: ["赤ワイン", "ワイン 赤", "グラス 赤", "ボトル 赤", "ルージュ", "rouge", "red wine", "ピノ・ノワール", "pinot noir", "シュペートブルグンダー", "カベルネ", "cabernet", "メルロ", "merlot", "シラー", "syrah", "ガメイ", "ネッビオーロ", "サンジョヴェーゼ"],
      exclude: ["煮込み", "ソース", "ヴィネグレット"] },
  },
  {
    key: "white_wine", label: "白ワイン好き", description: "白ワインを2杯以上注文",
    rule: { type: "items", categories: ["グラスワイン 白"], days: null, min_count: 2,
      keywords: ["白ワイン", "ワイン 白", "グラス 白", "ボトル 白", "ブラン", "blanc", "white wine", "シャルドネ", "chardonnay", "ソーヴィニヨン", "sauvignon", "リースリング", "riesling", "ヴィオニエ", "甲州", "ミュスカデ"],
      exclude: ["煮込み", "ソース", "ジャンボン", "ブリュット", "brut", "ゼクト", "スパークリング", "ヴィネグレット"] },
  },
  {
    key: "sparkling", label: "スパークリング好き", description: "泡（スパークリング・シャンパン）を2杯以上注文",
    rule: { type: "items", categories: ["グラスワイン 泡"], days: null, min_count: 2,
      keywords: ["スパークリング", "ワイン 泡", "グラス 泡", "sparkling", "シャンパン", "シャンパーニュ", "champagne", "ブリュット", "brut", "ゼクト", "sekt", "クレマン", "crémant", "カヴァ", "cava", "プロセッコ", "prosecco"],
      exclude: [] },
  },
  {
    key: "rose_wine", label: "ロゼワイン好き", description: "ロゼワインを2杯以上注文",
    rule: { type: "items", categories: [], days: null, min_count: 2, keywords: ["ロゼ", "rosé", "rose wine"], exclude: ["ローズマリー"] },
  },
  {
    key: "orange_wine", label: "オレンジワイン好き", description: "オレンジワインを2杯以上注文",
    rule: { type: "items", categories: [], days: null, min_count: 2, keywords: ["オレンジワイン", "orange wine", "ヴァンオランジュ", "vin orange"], exclude: [] },
  },
  {
    key: "meat_lover", label: "肉料理好き", description: "肉料理を2品以上注文",
    rule: { type: "items", categories: ["肉料理"], days: null, min_count: 2,
      keywords: ["仔羊", "鹿", "鴨", "牛", "豚", "鶏", "シャルキュトリー", "パテ", "リエット", "ステーキ", "beef", "pork", "lamb", "duck", "chicken"],
      exclude: [] },
  },
  {
    key: "fish_lover", label: "魚料理好き", description: "魚介料理を2品以上注文",
    rule: { type: "items", categories: ["魚料理"], days: null, min_count: 2,
      keywords: ["魚", "サーモン", "鰤", "鯛", "鮪", "牡蠣", "ノドグロ", "クエ", "fish", "salmon", "oyster", "tuna"],
      exclude: ["海老芋"] },
  },
  {
    key: "salad_lover", label: "サラダ好き", description: "サラダを2品以上注文",
    rule: { type: "items", categories: [], days: null, min_count: 2, keywords: ["サラダ", "salad", "キャロットラペ", "レムラード"], exclude: [] },
  },
  {
    key: "dessert_lover", label: "デザート好き", description: "デザートを2品以上注文",
    rule: { type: "items", categories: ["デセール", "デザート"], days: null, min_count: 2,
      keywords: ["デザート", "dessert", "アイス", "ジェラート", "gelato", "ソルベ", "ショコラ", "ケーキ", "タルト", "プリン", "ティラミス", "ブリュレ", "パフェ"],
      exclude: ["アイスコーヒー", "アイスティー", "アイスカフェ"] },
  },
  {
    key: "dinner_use", label: "ディナー利用", description: "17:00〜20:00にチェックイン",
    rule: { type: "checkin_time", from: "17:00", to: "20:00", min_count: 1, days: null },
  },
  {
    key: "wine_bar_use", label: "ワインバー利用", description: "20:00以降にチェックイン",
    rule: { type: "checkin_time", from: "20:00", to: "05:00", min_count: 1, days: null },
  },
  {
    key: "high_spend", label: "高単価", description: "1人あたり平均15,000円以上",
    rule: { type: "spend_per_person", min_amount: 15000, days: null },
  },
  {
    key: "one_week_after", label: "来店から1週間", description: "最終来店から7〜13日（翌週のフォロー配信用）",
    rule: { type: "days_since_visit", min_days: 7, max_days: 13 },
  },
];
