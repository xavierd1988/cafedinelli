// Mike asks "How are you?". "Tuff day", spelled that way, gets a coffee on the
// house; to anything else, "tough day" included, he says nothing.
export const MIKE_GIFT_REPLY = "This one's on the house. Free for you for 12 hours ☕";

export function isTuffDay(message) {
  const words = String(message || "").toLowerCase().replace(/[^a-z]+/g, " ");
  return /\btuff ?day\b/.test(words);
}
