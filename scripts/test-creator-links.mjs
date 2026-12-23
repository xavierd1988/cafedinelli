import assert from "node:assert/strict";
import { creatorName, creatorOfSession, noteCreatorSale, withCreator } from "../lib/creatorLinks.js";

assert.equal(creatorName("Weird-Wide-Web"), "weird-wide-web");
for (const bad of ["", null, "-a", "a-", "a b", "a;b", "a/b", "x".repeat(41)]) assert.equal(creatorName(bad), null);

const link = "https://buy.stripe.com/test_abc123";
assert.equal(withCreator(link, null), link);
assert.equal(withCreator(link, "bad;name"), link);
assert.equal(withCreator(null, "sam"), null);
assert.equal(withCreator(link, "sam"), `${link}?client_reference_id=creator_sam`);

assert.equal(creatorOfSession({ client_reference_id: "creator_sam" }), "sam");
assert.equal(creatorOfSession({ client_reference_id: "other_sam" }), null);
assert.equal(creatorOfSession({}), null);

// One alert per payment, none for a sale without a creator.
const kept = new Map();
const store = { async set(key, value, { nx }) { assert.ok(key.startsWith("cafe:")); if (nx && kept.has(key)) return null; kept.set(key, value); return "OK"; } };
const alerts = [];
const alert = async (message) => { alerts.push(message); };
const session = { id: "cs_test_1", created: 1798000000, client_reference_id: "creator_sam" };
assert.equal(await noteCreatorSale(store, session, "month", alert), true);
assert.equal(await noteCreatorSale(store, session, "month", alert), false);
assert.equal(await noteCreatorSale(store, { id: "cs_test_2", created: 1 }, "month", alert), false);
assert.deepEqual(alerts, [{ title: "Creator sale: sam", body: "$9.99 month paid through /c/sam" }]);
console.log("creator link tests ok");
