import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dictionaries, resolveLanguage, setLanguage, t } from "../js/i18n.js";
import { typeLabel, typeObject } from "../js/lines.js";

test("Czech and English have the same texts", () => {
  const cs = Object.keys(dictionaries.cs).sort();
  const en = Object.keys(dictionaries.en).sort();
  assert.deepEqual(cs, en);
});

test("every t() key used in the code exists", () => {
  const files = ["js/app.js", "js/editor.js", "js/lines.js", "index.html"];
  const used = new Set();
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    for (const m of src.matchAll(/\bt\("([\w.]+)"/g)) used.add(m[1]);
    for (const m of src.matchAll(/data-i18n(?:-[\w-]+)?="([\w.]+)"/g)) used.add(m[1]);
  }
  const missing = [...used].filter((k) => !(k in dictionaries.en));
  assert.deepEqual(missing, []);
  assert.ok(used.size > 100, `found ${used.size} keys`);
});

test("automatic language: device Czech or English, otherwise Czech", () => {
  assert.equal(resolveLanguage("auto", ["en-GB", "cs"]), "en");
  assert.equal(resolveLanguage("auto", ["cs-CZ"]), "cs");
  assert.equal(resolveLanguage("auto", ["de-DE", "en-US"]), "en");
  assert.equal(resolveLanguage("auto", ["de-DE"]), "cs");
  assert.equal(resolveLanguage("auto", []), "cs");
  assert.equal(resolveLanguage("en", ["cs"]), "en");
});

test("placeholders, plurals and vehicle types", () => {
  setLanguage("cs");
  assert.equal(t("walk.min", { n: 3 }), "Pěšky 3 min");
  assert.equal(t("map.live", { n: 1 }), "1 vozidlo živě");
  assert.equal(t("map.live", { n: 3 }), "3 vozidla živě");
  assert.equal(t("map.live", { n: 12 }), "12 vozidel živě");
  assert.equal(typeLabel(2), "Vlak");
  assert.equal(t("hint.leave", { leave: "15:32", type: typeObject(7), dep: "15:40" }), "Vyrazte v 15:32 na lanovku v 15:40");
  setLanguage("en");
  assert.equal(t("map.live", { n: 1 }), "1 vehicle live");
  assert.equal(typeLabel("tram"), "Tram");
  assert.equal(t("hint.leave", { leave: "15:32", type: typeObject(2), dep: "15:40" }), "Leave at 15:32 for the train at 15:40");
  setLanguage("cs");
});
