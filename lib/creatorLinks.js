// Creator links: https://www.dinelliscafe.com/c/weird-wide-web
// A creator shares their own link. Their visitors get the ads' free 12 hours;
// if one of them then pays within 30 days, the name travels with the Stripe
// payment (client_reference_id) and the owner gets an alert with the sale.
// Any name works, so a new creator needs no code; the owner only pays the
// creators they made a deal with.
export const CREATOR_COOKIE = "cafe_creator";
export const CREATOR_COOKIE_SECONDS = 30 * 24 * 3600;
const REFERENCE_PREFIX = "creator_";
const SALE_PREFIX = "cafe:creator:v1:sale:";
const SALE_SECONDS = 400 * 24 * 3600;

export function creatorName(value) {
  const name = String(value || "").toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(name) ? name : null;
}

// The payment link, carrying the creator's name when there is one.
export function withCreator(link, name) {
  const creator = creatorName(name);
  if (!link || !creator) return link;
  const url = new URL(link);
  url.searchParams.set("client_reference_id", REFERENCE_PREFIX + creator);
  return url.toString();
}

// Which creator brought this paid Checkout Session, or null.
export function creatorOfSession(session) {
  const reference = String(session?.client_reference_id || "");
  return reference.startsWith(REFERENCE_PREFIX) ? creatorName(reference.slice(REFERENCE_PREFIX.length)) : null;
}

const PLAN_LABELS = { coffee: "$2 coffee", month: "$9.99 month", year: "$39.99 year" };

// Tells the owner about a creator's sale, once per payment even if the buyer
// reopens the return page. Returns true when an alert was sent now.
export async function noteCreatorSale(store, session, plan, alert) {
  const creator = creatorOfSession(session);
  if (!creator || !session.id) return false;
  const first = await store.set(SALE_PREFIX + session.id, { creator, plan, at: Number(session.created) * 1000 }, { ex: SALE_SECONDS, nx: true });
  if (!first) return false;
  await alert({ title: `Creator sale: ${creator}`, body: `${PLAN_LABELS[plan] || plan} paid through /c/${creator}` });
  return true;
}
