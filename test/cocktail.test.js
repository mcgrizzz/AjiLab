import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { parseCooklang } from "../src/cooklang.ts";
import { typicalProfile, dilutionFor, isCocktail } from "../src/cocktail/drink.ts";
import { diffMetrics } from "../src/compare/metric-diff.ts";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const drink = (frontmatter, steps) => parseCooklang(`---\ntype: cocktail\n${frontmatter}\n---\n\n${steps}\n`);
const metric = (parsed, name) => parsed.metrics.find((m) => m.name === name);

test("a recipe is a cocktail only when its frontmatter says so", () => {
  assert.equal(isCocktail({ type: "cocktail" }), true);
  assert.equal(isCocktail({ type: "Cocktail " }), true);
  assert.equal(isCocktail({ type: "bread" }), false);
  assert.equal(isCocktail({}), false);
  const bread = parseCooklang("Mix @flour{500%g} and @water{350%g}.\n");
  assert.equal(bread.drink, undefined);
  assert.ok(!bread.metrics.some((m) => m.drink));
});

test("ingredients match the most specific typical value, by whole words", () => {
  assert.equal(typicalProfile("rye whiskey").matched, "rye");
  assert.equal(typicalProfile("Rittenhouse Rye").matched, "rye");
  assert.equal(typicalProfile("whisky").matched, "whiskey");
  assert.equal(typicalProfile("orange bitters").matched, "orange bitters (Fee Brothers)");
  assert.equal(typicalProfile("aromatic bitters").matched, "bitters (as Angostura)");
  assert.equal(typicalProfile("Angostura bitters").profile.abv, 44.7);
  assert.equal(typicalProfile("fresh lime juice").matched, "lime juice");
  // Whole words: "gin" isn't in "ginger beer" (which the table doesn't have).
  assert.equal(typicalProfile("ginger beer"), null);
  assert.equal(typicalProfile("ginger syrup").matched, "simple syrup (1:1)");
  assert.equal(typicalProfile("rich demerara syrup").matched, "rich simple syrup (2:1)");
  assert.equal(typicalProfile("sweet vermouth").matched, "sweet vermouth");
  assert.equal(typicalProfile("Dolin dry vermouth").matched, "dry vermouth");
  assert.equal(typicalProfile("yellow Chartreuse").matched, "yellow Chartreuse");
  assert.equal(typicalProfile("falernum"), null);
  // Spirits are 80 proof unless the name says otherwise.
  assert.equal(typicalProfile("rye").profile.abv, 40);
  assert.equal(typicalProfile("bonded rye").profile.abv, 50);
  assert.equal(typicalProfile("Rittenhouse rye 100 proof").matched, "rye (100 proof)");
  assert.equal(typicalProfile("honey"), null);
});

test("dilution follows Arnold's fits for shaken and stirred, none otherwise", () => {
  assert.ok(Math.abs(dilutionFor("stirred", 0.388) - 0.447) < 0.01);
  assert.ok(Math.abs(dilutionFor("shaken", 0.23) - 0.52) < 0.01);
  assert.equal(dilutionFor("built", 0.3), null);
  assert.equal(dilutionFor(null, 0.3), null);
});

test("a Manhattan, stirred, finishes near 27% ABV, with its ratio and glass", () => {
  const parsed = drink("method: stirred\nglass: Nick & Nora\nice: none\ngarnish: cherry",
    "Stir @bonded rye{2%oz}, @sweet vermouth{1%oz} and @Angostura bitters{2%dashes} with ice. Strain into a #Nick & Nora{}.");
  const d = parsed.drink;
  assert.equal(d.method_key, "stirred");
  assert.equal(d.glass_key, "nick-and-nora");
  assert.equal(d.ice_key, "none");
  assert.equal(d.garnish, "cherry");
  assert.deepEqual(d.ratio.map((r) => [r.name, r.parts]), [["bonded rye", 2], ["sweet vermouth", 1]]);
  assert.equal(d.ingredients.find((i) => i.name === "Angostura bitters").measure, "small");
  // The list is in pour order, not by amount.
  assert.deepEqual(parsed.ingredient_summary.flat.map((i) => i.name), ["bonded rye", "sweet vermouth", "Angostura bitters"]);
  assert.deepEqual(parsed.ingredient_summary.sections[0].ingredients.map((i) => i.name), ["bonded rye", "sweet vermouth", "Angostura bitters"]);
  const abv = metric(parsed, "ABV");
  assert.equal(abv.drink, "abv");
  assert.ok(abv.value > 26 && abv.value < 28.5, abv.display);
  assert.ok(metric(parsed, "Dilution").value > 40);
  assert.equal(metric(parsed, "Volume").format_unit, "ml");
  assert.equal(d.overfull, false);
});

test("the numbers come in pour order, and what can't be measured isn't counted", () => {
  const parsed = drink("method: built\nglass: highball\nice: cubes",
    "Build @gin{2%oz} over ice in a #highball{}. Top with @soda water{top}. Rinse with @absinthe{1%rinse}. Garnish with @lime wedge{1}.");
  const d = parsed.drink;
  assert.deepEqual(d.ingredients.map((i) => [i.name, i.measure]),
    [["gin", "volume"], ["soda water", "top"], ["absinthe", "rinse"], ["lime wedge", "none"]]);
  // Built: no dilution estimate, so no Dilution and the gin is all there is.
  assert.equal(metric(parsed, "Dilution"), undefined);
  assert.equal(metric(parsed, "ABV").display, "40%");
});

test("a range gives a range, a too-big drink says so, and your own metric wins", () => {
  const ranged = drink("method: shaken\nglass: coupe", "Shake @gin{1.5-2%oz}, @lime juice{1%oz} and @simple syrup{3/4%oz}.");
  assert.ok(metric(ranged, "ABV").range);
  assert.match(metric(ranged, "ABV").display, /^\d+(\.\d)?-\d+(\.\d)?%$/);
  const big = drink("method: shaken\nglass: coupe", "Shake @gin{4%oz}, @lime juice{2%oz} and @simple syrup{2%oz}.");
  assert.equal(big.drink.overfull, true);
  const own = drink("method: stirred\nmetric.ABV: gin.ml / 2 | %", "Stir @gin{60%ml} and @dry vermouth{20%ml}.");
  assert.equal(own.metrics.filter((m) => m.name === "ABV").length, 1);
  assert.equal(metric(own, "ABV").drink, undefined);
});

test("unknown words are kept and shown, but don't drive an estimate", () => {
  const parsed = drink("method: rolled gently\nglass: jam jar", "Mix @mystery liqueur{1%oz} and @gin{1%oz}.");
  const d = parsed.drink;
  assert.equal(d.method, "rolled gently");
  assert.equal(d.method_key, "thrown");
  assert.equal(d.glass, "jam jar");
  assert.equal(d.glass_key, null);
  assert.equal(d.ingredients[0].profile, null);
  assert.equal(d.ingredients[0].measure, "volume");
});

test("compare carries which metrics are a drink's, so the client can show oz", () => {
  const a = drink("method: stirred", "Stir @gin{2%oz} and @dry vermouth{1%oz}.");
  const b = drink("method: stirred", "Stir @gin{2.5%oz} and @dry vermouth{0.5%oz}.");
  const changes = diffMetrics(a.metrics, b.metrics);
  assert.equal(changes.find((c) => c.name === "Volume").drink, "volume");
  assert.equal(changes.find((c) => c.name === "ABV").kind, "changed");
});

function client() {
  const context = vm.createContext({});
  vm.runInContext(read("../public/js/units.js"), context);
  vm.runInContext(read("../public/js/cooklang-render.js"), context);
  vm.runInContext(read("../public/js/drinks.js"), context);
  return { Units: vm.runInContext("Units", context), Drinks: vm.runInContext("Drinks", context) };
}

test("in a drink, jigger amounts show in oz or ml; spoons and dashes stay", () => {
  const { Units } = client();
  const oz = { overrides: {}, drink: "oz" };
  const ml = { overrides: {}, drink: "ml" };
  // Written in oz: as written in oz, converted (to the nearest 2.5) in ml.
  assert.equal(Units.present("2", "oz", 1, oz, "rye").text, "2 oz");
  assert.equal(Units.present("1/2", "oz", 1, oz, "lemon juice").text, "½ oz");
  assert.equal(Units.present("3/4", "oz", 1, ml, "lemon juice").text, "22.5 ml");
  assert.equal(Units.present("2", "oz", 1, ml, "rye").text, "60 ml");
  // Written in ml: in oz to the nearest eighth.
  assert.equal(Units.present("60", "ml", 1, oz, "rye").text, "2 oz");
  assert.equal(Units.present("20", "ml", 1, oz, "lime").text, "⅝ oz");
  assert.equal(Units.present("3", "cl", 1, oz, "gin").text, "1 oz");
  // Scaled for two drinks.
  assert.equal(Units.present("3/4", "oz", 2, oz, "lemon juice").text, "1½ oz");
  // Not jigger measures.
  assert.equal(Units.present("1", "tsp", 1, ml, "sugar"), null);
  // Outside a drink, oz is still a weight.
  assert.equal(Units.present("2", "oz", 1, { overrides: { rye: "ml" } }, "rye"), null);
  // The picker offers volumes for a drink's oz.
  assert.ok(Units.alternatives("2", "oz", 1, oz, "rye").some((o) => o.unitKey === "ml"));
});

test("a drink's volume metric reads in the reader's unit", () => {
  const { Drinks } = client();
  const parsed = drink("method: stirred", "Stir @gin{2%oz} and @dry vermouth{1%oz}.");
  const volume = metric(parsed, "Volume");
  assert.match(Drinks.metricDisplay(volume), /oz$/);
  assert.equal(Drinks.metricDisplay(metric(parsed, "ABV")), metric(parsed, "ABV").display);
  assert.equal(Drinks.displayText("90 ml", "volume"), "3 oz");
  assert.equal(Drinks.displayText("27%", "abv"), "27%");
});

test("the garnish is said once, and what nobody knows is listed", () => {
  const parsed = drink("method: shaken\nglass: coupe\ngarnish: lemon wheel",
    "Shake @bourbon{2%oz}, @crème de cassis{1/2%oz} and @lemon juice{1/2%oz}.\n\nGarnish with a @lemon wheel{}.");
  const d = parsed.drink;
  assert.equal(d.ingredients.find((i) => i.name === "lemon wheel").garnish, true);
  assert.equal(d.ingredients.find((i) => i.name === "bourbon").garnish, false);
  assert.deepEqual(d.unknown, ["crème de cassis"]);
  // Without a garnish line, a garnish word does it.
  const twist = drink("method: stirred", "Stir @gin{2%oz}. Express an @orange twist{}.");
  assert.equal(twist.drink.ingredients.find((i) => i.name === "orange twist").garnish, true);
});

test("your figures for an ingredient win over the table, by its whole name", async () => {
  const { setBarProfiles } = await import("../src/cocktail/drink.ts");
  try {
    setBarProfiles([{ name: "Crème de Cassis", abv: 15, sugar: 35, acid: 0 }, { name: "rye", abv: 50, sugar: 0, acid: 0 }]);
    const parsed = drink("method: shaken", "Shake @bourbon{2%oz} and @crème de cassis{1/2%oz}.");
    const cassis = parsed.drink.ingredients.find((i) => i.name === "crème de cassis");
    assert.equal(cassis.source, "yours");
    assert.equal(cassis.profile.sugar, 35);
    assert.deepEqual(parsed.drink.unknown, []);
    assert.equal(typicalProfile("rye").profile.abv, 50);
    // Only the whole name: "rye whiskey" still uses the table.
    assert.equal(typicalProfile("rye whiskey").source, "table");
  } finally {
    setBarProfiles([]);
  }
});

test("the Editor's spec form edits the text in place, keeping the method's words", () => {
  const { Drinks } = client();
  let t = "---\ntype: cocktail\nmethod: shaken\n---\n\nShake @bourbon{2%oz}, @cassis{1/2%oz}, @lemon juice{1/2%oz}(fresh) and @Angostura bitters{1%dash} with ice.\n\nGarnish with a @lemon wheel{}.\n";
  assert.equal(Drinks.isCocktailText(t), true);
  assert.equal(Drinks.isCocktailText("Mix @flour{1%cup}."), false);
  assert.deepEqual(JSON.parse(JSON.stringify(Drinks.rows(t).map((r) => [r.name, r.qty, r.unit, r.note]))),
    [["bourbon", "2", "oz", null], ["cassis", "1/2", "oz", null], ["lemon juice", "1/2", "oz", "fresh"], ["Angostura bitters", "1", "dash", null], ["lemon wheel", "", "", null]]);
  const line = (text) => text.split("\n").find((l) => l.startsWith("Shake"));
  t = Drinks.edit.set(t, 1, { qty: "3/4" });
  assert.equal(line(t), "Shake @bourbon{2%oz}, @cassis{3/4%oz}, @lemon juice{1/2%oz}(fresh) and @Angostura bitters{1%dash} with ice.");
  t = Drinks.edit.move(t, 1, -1);
  assert.equal(line(t), "Shake @cassis{3/4%oz}, @bourbon{2%oz}, @lemon juice{1/2%oz}(fresh) and @Angostura bitters{1%dash} with ice.");
  t = Drinks.edit.remove(t, 3);
  assert.equal(line(t), "Shake @cassis{3/4%oz}, @bourbon{2%oz} and @lemon juice{1/2%oz}(fresh) with ice.");
  t = Drinks.edit.add(t, { name: "egg white", qty: "1", unit: "" });
  assert.equal(line(t), "Shake @cassis{3/4%oz}, @bourbon{2%oz}, @lemon juice{1/2%oz}(fresh) and @egg white{1} with ice.");
  // The garnish is in a list of its own: it can't move into the pour.
  assert.equal(Drinks.edit.canMove(t, 4, -1), false);
  assert.match(t, /Garnish with a @lemon wheel\{\}\./);
  assert.equal(Drinks.edit.set("Top with @soda{2%oz}.", 0, { unit: "top" }), "Top with @soda{top}.");
  assert.equal(Drinks.edit.add("---\ntype: cocktail\n---\n", { name: "gin", qty: "2", unit: "oz" }, "stirred"), "---\ntype: cocktail\n---\n\nStir @gin{2%oz} with ice.\n");
});

test("a drink's sheet says how it's served in a sentence", () => {
  const { Drinks } = client();
  const served = (fm) => Drinks.serviceSentence(drink(fm, "Mix @gin{2%oz}.").drink);
  assert.equal(served("method: shaken\nglass: coupe\nice: none"), "Shaken and strained into a coupe, served up.");
  assert.equal(served("method: stirred\nglass: rocks\nice: large cube"), "Stirred and strained into a rocks glass, over a large cube.");
  assert.equal(served("method: built\nglass: highball\nice: cubes"), "Built in a highball, over ice.");
  assert.equal(served("glass: jam jar"), "In a jam jar.");
});
