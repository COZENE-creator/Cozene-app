"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { IconCheck } from "../../../icons";
import { toggleTagAction } from "./actions";
import { useTr } from "../../../LangProvider";

type Tag = { id: string; label: string };

export default function TagAssign({
  userId,
  allTags,
  assigned,
  ruleTagIds = [],
}: {
  userId: string;
  allTags: Tag[];
  assigned: string[];
  /** Given by an automatic rule: shown, but not toggled here (the rule would put it back). */
  ruleTagIds?: string[];
}) {
  const router = useRouter();
  const tr = useTr();
  const [, startTransition] = useTransition();
  const [current, setCurrent] = useState<Set<string>>(new Set(assigned));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The server is the source of truth: re-sync when revalidation sends new
  // props, otherwise useState keeps the first render's value and goes stale.
  const assignedKey = assigned.join(",");
  useEffect(() => {
    setCurrent(new Set(assigned));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignedKey]);

  async function toggle(tagId: string) {
    if (ruleTagIds.includes(tagId)) {
      setError(tr(
        "このタグは自動ルールで付いています。外すにはタグページでルールを変更してください。",
        "This tag comes from an automatic rule. Change the rule on the Tags page to remove it."
      ));
      return;
    }
    const isOn = current.has(tagId);
    setBusy(tagId);
    setError(null);

    // Optimistic: the chip reacts on click, the action reconciles right after.
    setCurrent((prev) => {
      const next = new Set(prev);
      if (isOn) next.delete(tagId);
      else next.add(tagId);
      return next;
    });

    try {
      const res = await toggleTagAction(userId, tagId, isOn ? "unassign" : "assign");
      if (!res.ok) {
        // Roll back — the write did not happen.
        setCurrent((prev) => {
          const next = new Set(prev);
          if (isOn) next.add(tagId);
          else next.delete(tagId);
          return next;
        });
        setError(res.error);
        if (res.unauthorized) router.push("/login");
        return;
      }
      // revalidatePath in the action already invalidated /customers and /tags;
      // refresh pulls the new payload for this route without a manual reload.
      startTransition(() => router.refresh());
    } catch (err) {
      setCurrent((prev) => {
        const next = new Set(prev);
        if (isOn) next.add(tagId);
        else next.delete(tagId);
        return next;
      });
      const msg = err instanceof Error ? err.message : String(err);
      setError(tr(`保存できませんでした: ${msg}`, `Could not save: ${msg}`));
    } finally {
      setBusy(null);
    }
  }

  if (allTags.length === 0)
    return <div className="muted">{tr("タグがまだありません。タグページで作成してください。", "No tags defined yet. Create some on the Tags page.")}</div>;

  return (
    <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {allTags.map((t) => {
          const on = current.has(t.id);
          const auto = ruleTagIds.includes(t.id);
          return (
            <button
              key={t.id}
              className={`chip-toggle ${on ? "on" : ""}`}
              disabled={busy === t.id}
              onClick={() => toggle(t.id)}
              title={auto ? tr("自動ルールで付与", "Given by an automatic rule") : undefined}
            >
              {on ? <IconCheck style={{ width: 14, height: 14 }} /> : "+"} {t.label}
              {auto && <span style={{ fontSize: 11, opacity: 0.75 }}> · {tr("自動", "auto")}</span>}
            </button>
          );
        })}
      </div>
      {error && (
        <div className="muted" role="alert" style={{ marginTop: 10, color: "var(--danger, #c0392b)" }}>
          {error}
        </div>
      )}
    </>
  );
}
