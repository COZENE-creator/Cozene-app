import { corsOptions, json, bad, authGuest, consentedMember, type GuestBody } from "@/lib/guest-api";
import { redeemBenefit, getStaffPinHash, getBenefits } from "@/lib/miniapp";
import { syncFriendship } from "@/lib/guests";
import { verifyPin, pinLocked, notePinFailure, clearPinFailures } from "@/lib/pin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = corsOptions;

type Body = GuestBody & { benefit?: string; pin?: string };

/**
 * Staff confirm a benefit by typing the store PIN on the guest's phone.
 * Once per guest, enforced by the database.
 *
 * POST /api/app/redeem  { store, id_token, benefit: "first_visit_glass", pin }
 */
export async function POST(req: Request) {
  const auth = await authGuest<Body>(req);
  if ("error" in auth) return auth.error;
  const { ctx, body } = auth;

  const benefitKey = String(body.benefit || "").trim();
  if (!benefitKey) return bad("benefit is required");

  const limiterKey = `${ctx.storeId}:${ctx.guestId}`;
  if (pinLocked(limiterKey)) return json(429, { ok: false, error: "pin_locked" });

  const store = await getStaffPinHash(ctx.storeId);
  if (!store?.staff_pin_hash) return bad("pin_not_set", 409);
  if (!verifyPin(String(body.pin || ""), store.staff_pin_hash)) {
    notePinFailure(limiterKey);
    return json(403, { ok: false, error: "wrong_pin" });
  }
  clearPinFailures(limiterKey);

  const member = await consentedMember(ctx);
  if ("error" in member) return member.error;

  // Friend-only reward: ask LINE now (the guest may have just added us).
  // If LINE can't be asked (no channel token), don't hold the guest's glass hostage.
  const benefit = (await getBenefits(ctx.storeId, ctx.guestId, member.userId)).find((b) => b.key === benefitKey);
  if (benefit?.requires_friend && (await syncFriendship(member.userId, ctx.lineUserId)) === false) {
    return bad("friend_required", 409);
  }

  const result = await redeemBenefit({
    storeId: ctx.storeId,
    guestId: ctx.guestId,
    userId: member.userId,
    benefitKey,
  });
  if (!result.ok) return bad(result.error, 409);
  return json(200, { ok: true, benefit: benefitKey, redeemed_at: result.redeemed_at });
}
