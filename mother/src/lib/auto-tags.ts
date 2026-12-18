import { query } from "./db";
import { normalizeRule, type TagRule, type ItemRule } from "./auto-tag-rules";

/**
 * Apply every automatic tag rule of a store (see auto-tag-rules.ts).
 *
 * Rule-given tags are user_tags rows with source = 'rule': added when the rule
 * matches, removed when it stops matching (e.g. "来店から1週間" after the next
 * visit). Tags staff set by hand (source = 'manual') are never touched.
 *
 * Runs after check-ins and Square bills, before a push to a tag, and when the
 * admin opens the tag/customer pages (at most once a minute per store unless
 * forced). Full recompute: a bistro's data fits comfortably in memory.
 */

const DAY = 86_400_000;
const JST_OFFSET_MIN = 9 * 60; // Japan has no daylight saving.
const THROTTLE_MS = 60_000;

const lastRun = new Map<string, number>();
const running = new Map<string, Promise<Record<string, number>>>();

/** Recompute the store's automatic tags. Returns customers per tag id. */
export function refreshAutoTags(storeId: string, opts: { force?: boolean } = {}): Promise<Record<string, number>> {
  const inFlight = running.get(storeId);
  if (inFlight) return inFlight;
  if (!opts.force && Date.now() - (lastRun.get(storeId) ?? 0) < THROTTLE_MS) return Promise.resolve({});
  const p = compute(storeId).finally(() => {
    running.delete(storeId);
    lastRun.set(storeId, Date.now());
  });
  running.set(storeId, p);
  return p;
}

/** Fire and forget (after a check-in or a bill): never fails the caller. */
export function refreshAutoTagsSoon(storeId: string | null | undefined): void {
  if (!storeId) return;
  refreshAutoTags(storeId, { force: true }).catch((e) => console.error("auto tags:", e));
}

/** Refresh the stores that own these tags (before sending to them). */
export async function refreshAutoTagsFor(tagIds: string[]): Promise<void> {
  if (!tagIds.length) return;
  const rows = await query<{ store_id: string }>(`SELECT DISTINCT store_id FROM tags WHERE id = ANY($1::uuid[])`, [tagIds]);
  for (const r of rows) await refreshAutoTags(r.store_id, { force: true });
}

// ─── matching ──────────────────────────────────────────────────────────────

/** Compare names loosely: width, case, spaces and punctuation don't matter. */
export function norm(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[\s・･·\-‐ー—_.,、。/()（）「」'"]/g, "");
}

type MenuIndex = { exact: Map<string, string>; names: [string, string][] };

/** Menu category of an item name from a bill (same name, or one name contains the other). */
function categoryOf(name: string, menu: MenuIndex, cache: Map<string, string | null>): string | null {
  const n = norm(name);
  if (cache.has(n)) return cache.get(n)!;
  let cat = menu.exact.get(n) ?? null;
  if (!cat && n.length >= 4) {
    const hit = menu.names.find(([m]) => m.length >= 4 && (n.includes(m) || m.includes(n)));
    cat = hit?.[1] ?? null;
  }
  cache.set(n, cat);
  return cat;
}

export function itemMatches(rule: ItemRule, itemName: string, category: string | null): boolean {
  const n = norm(itemName);
  if (category) {
    const c = norm(category);
    if (rule.categories.some((rc) => { const r = norm(rc); return r && c.includes(r); })) return true;
  }
  if (!rule.keywords.some((k) => { const w = norm(k); return w && n.includes(w); })) return false;
  return !rule.exclude.some((e) => { const w = norm(e); return w && n.includes(w); });
}

/** Minutes after midnight, Japan time. */
const jstMinute = (d: Date) => (d.getUTCHours() * 60 + d.getUTCMinutes() + JST_OFFSET_MIN) % 1440;
const toMin = (hhmm: string) => (hhmm === "24:00" ? 1440 : Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));
function inWindow(min: number, from: string, to: string): boolean {
  const a = toMin(from);
  const b = toMin(to);
  return a < b ? min >= a && min < b : min >= a || min < b; // wraps past midnight
}

// ─── the recompute ─────────────────────────────────────────────────────────

type Visit = { user_id: string; at: Date };
type Bill = { user_id: string; at: Date; per_person: number };
type Item = { user_id: string; at: Date; name: string; qty: number };

async function compute(storeId: string): Promise<Record<string, number>> {
  const tags = (await query<{ id: string; rule: unknown }>(
    `SELECT id, rule FROM tags WHERE store_id = $1 AND rule IS NOT NULL`, [storeId]
  )).map((t) => ({ id: t.id, rule: normalizeRule(t.rule) }));

  // Tags whose rule was removed keep no rule-given rows.
  await query(
    `DELETE FROM user_tags ut USING tags t
      WHERE ut.tag_id = t.id AND t.store_id = $1 AND ut.source = 'rule' AND t.rule IS NULL`,
    [storeId]
  );
  if (!tags.length) return {};

  const need = new Set(tags.map((t) => t.rule?.type));
  const now = Date.now();

  const visits: Visit[] = need.has("checkin_time") || need.has("days_since_visit")
    ? (await query<{ user_id: string; at: string }>(
        `SELECT user_id, checked_in_at AS at FROM visits WHERE store_id = $1 AND user_id IS NOT NULL`, [storeId]
      )).map((v) => ({ user_id: v.user_id, at: new Date(v.at) }))
    : [];

  const bills: Bill[] = need.has("spend_per_person")
    ? (await query<{ user_id: string; at: string; total: string | null; guests: string }>(
        `SELECT og.user_id, COALESCE(o.closed_at, o.ordered_at, o.created_at) AS at, o.total_amount AS total, n.guests
           FROM order_guests og
           JOIN orders o ON o.id = og.order_id
           JOIN (SELECT order_id, count(*) AS guests FROM order_guests GROUP BY order_id) n ON n.order_id = og.order_id
          WHERE o.store_id = $1 AND o.state IS DISTINCT FROM 'CANCELED' AND o.total_amount IS NOT NULL`,
        [storeId]
      )).map((b) => ({ user_id: b.user_id, at: new Date(b.at), per_person: Number(b.total) / Math.max(1, Number(b.guests)) }))
    : [];

  let items: Item[] = [];
  let menu: MenuIndex = { exact: new Map(), names: [] };
  if (need.has("items")) {
    items = (await query<{ user_id: string; at: string; name: string; qty: string | null }>(
      `SELECT og.user_id, COALESCE(o.closed_at, o.ordered_at, o.created_at) AS at, i.name, i.quantity AS qty
         FROM order_items i
         JOIN orders o ON o.id = i.order_id
         JOIN order_guests og ON og.order_id = o.id
        WHERE o.store_id = $1 AND o.state IS DISTINCT FROM 'CANCELED' AND i.name IS NOT NULL`,
      [storeId]
    )).map((i) => ({ user_id: i.user_id, at: new Date(i.at), name: i.name, qty: Number(i.qty ?? 1) || 1 }));
    const rows = await query<{ name: string; category: string }>(
      `SELECT mi.name, mc.label AS category FROM menu_items mi JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE mi.store_id = $1`,
      [storeId]
    );
    for (const r of rows) {
      const n = norm(r.name);
      if (!menu.exact.has(n)) menu.exact.set(n, r.category);
    }
    menu = { exact: menu.exact, names: Array.from(menu.exact.entries()) };
  }
  const catCache = new Map<string, string | null>();

  const counts: Record<string, number> = {};
  for (const t of tags) {
    const users = t.rule ? matchUsers(t.rule, { visits, bills, items, menu, catCache, now }) : new Set<string>();
    await syncTag(storeId, t.id, users);
    counts[t.id] = users.size;
  }
  return counts;
}

function matchUsers(
  rule: TagRule,
  d: { visits: Visit[]; bills: Bill[]; items: Item[]; menu: MenuIndex; catCache: Map<string, string | null>; now: number }
): Set<string> {
  const since = "days" in rule && rule.days ? d.now - rule.days * DAY : -Infinity;
  const tally = new Map<string, number>();
  const add = (u: string, n: number) => tally.set(u, (tally.get(u) ?? 0) + n);
  const over = (min: number) => new Set(Array.from(tally).filter(([, n]) => n >= min).map(([u]) => u));

  switch (rule.type) {
    case "items":
      for (const i of d.items) {
        if (i.at.getTime() >= since && itemMatches(rule, i.name, categoryOf(i.name, d.menu, d.catCache))) add(i.user_id, i.qty);
      }
      return over(rule.min_count);

    case "checkin_time":
      for (const v of d.visits) {
        if (v.at.getTime() >= since && inWindow(jstMinute(v.at), rule.from, rule.to)) add(v.user_id, 1);
      }
      return over(rule.min_count);

    case "spend_per_person": {
      const sum = new Map<string, { total: number; n: number }>();
      for (const b of d.bills) {
        if (b.at.getTime() < since) continue;
        const s = sum.get(b.user_id) ?? { total: 0, n: 0 };
        s.total += b.per_person;
        s.n += 1;
        sum.set(b.user_id, s);
      }
      return new Set(Array.from(sum).filter(([, s]) => s.total / s.n >= rule.min_amount).map(([u]) => u));
    }

    case "days_since_visit": {
      const last = new Map<string, number>();
      for (const v of d.visits) last.set(v.user_id, Math.max(last.get(v.user_id) ?? 0, v.at.getTime()));
      return new Set(Array.from(last).filter(([, t]) => {
        const days = Math.floor((d.now - t) / DAY);
        return days >= rule.min_days && (rule.max_days === null || days <= rule.max_days);
      }).map(([u]) => u));
    }
  }
}

/** Make the rule-given rows of one tag exactly `users` (manual rows stay as they are). */
async function syncTag(storeId: string, tagId: string, users: Set<string>): Promise<void> {
  const ids = Array.from(users);
  await query(
    `DELETE FROM user_tags WHERE tag_id = $1 AND source = 'rule' AND NOT (user_id = ANY($2::uuid[]))`,
    [tagId, ids]
  );
  if (ids.length) {
    await query(
      `INSERT INTO user_tags (store_id, user_id, tag_id, source)
         SELECT $1, u, $2, 'rule' FROM unnest($3::uuid[]) AS u
       ON CONFLICT (user_id, tag_id) DO NOTHING`,
      [storeId, tagId, ids]
    );
  }
}
