// Supabase never runs Lua: lib/supabaseStore.js recognizes each known script by
// a SHA-256 of its text (whitespace removed) and maps it to a fixed SQL
// operation in migration/cafe-store-schema.sql. Editing a script in a store,
// even one character, therefore breaks that feature in production with
// "Unsupported Café storage script". This check fails first, before deploying.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { identifyStorageScript } from "../lib/supabaseStore.js";

const lib = new URL("../lib/", import.meta.url);
const sql = await fs.readFile(new URL("../migration/cafe-store-schema.sql", import.meta.url), "utf8");
const sqlOperations = new Set([...sql.matchAll(/op NOT IN \(([^)]*)\)/g)]
  .flatMap(([, list]) => [...list.matchAll(/'([a-z_]+)'/g)].map(([, name]) => name)));
assert.ok(sqlOperations.size > 0, "The SQL schema lists its supported script operations");

const found = [];
for (const name of (await fs.readdir(lib)).filter((file) => /\.(c|m)?js$/.test(file)).sort()) {
  const source = await fs.readFile(new URL(name, lib), "utf8");
  const scripts = [];
  // Inline scripts: .eval(`...`), .eval("...") or .eval('...').
  for (const [, , script] of source.matchAll(/\.eval\(\s*([`"'])([\s\S]*?)\1/g)) scripts.push(script);
  // Named scripts: const NAME = `...`; later passed as .eval(NAME, ...).
  for (const [, identifier] of source.matchAll(/\.eval\(\s*([A-Za-z_$][\w$]*)\s*,/g)) {
    const definition = source.match(new RegExp(`\\b${identifier}\\s*=\\s*([\`"'])([\\s\\S]*?)\\1`));
    assert.ok(definition, `${name}: cannot find the storage script ${identifier}`);
    scripts.push(definition[2]);
  }
  for (const script of scripts) {
    let operation;
    assert.doesNotThrow(() => { operation = identifyStorageScript(script); },
      `${name}: a storage script changed. Restore it, or add its new fingerprint to lib/supabaseStore.js and the matching SQL operation.`);
    assert.ok(sqlOperations.has(operation), `${name}: ${operation} is missing from cafe.redis_script in the SQL schema`);
    found.push(`${name}:${operation}`);
  }
}
assert.ok(found.length >= 6, `Expected the known storage scripts, found ${found.length}`);
console.log(`Storage script fingerprints match Supabase for ${found.length} scripts: ${found.join(", ")}.`);
