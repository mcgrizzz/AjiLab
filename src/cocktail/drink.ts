// ── Cocktails: the spec and its numbers ──────────────────────────────────────
// A recipe whose frontmatter says `type: cocktail` is a drink. Its
// `method:`, `glass:`, `ice:` and `garnish:` lines describe how it's made and
// served. This module reads them and works out the drink's numbers from its
// ingredients: volume, ABV, sugar and acid, before and after dilution.
//
// What each ingredient is (ABV, sugar, acid) comes from TYPICAL below, matched
// by name: published figures for a typical bottle of each kind (see its
// comment for the source), not your bottle; a Bar page with your own bottles
// will override them. Dilution follows Dave
// Arnold's fits for shaken and stirred drinks (Liquid Intelligence), which
// depend only on the starting ABV. Other methods get no estimate, and the
// numbers are shown before dilution.

import { parseSortableNumber } from "../cooklang.ts";
import type { ComputedMetric, ParsedIngredient, ParsedStep } from "../cooklang.ts";

export interface DrinkProfile {
  abv: number;    // % alcohol by volume
  sugar: number;  // g per 100 mL
  acid: number;   // g per 100 mL (citric/malic equivalent), shown as %
}

export interface DrinkIngredient {
  name: string;
  // mL at the low and high end of the amount; null when it isn't counted.
  ml: [number, number] | null;
  // How the amount was read: a volume, a dash or drop, a rinse (poured out),
  // "top" (no amount), a count (an egg white), or nothing usable.
  measure: "volume" | "small" | "rinse" | "top" | "count" | "none";
  // The table entry it matched ("rye", "lemon juice"), or null.
  matched: string | null;
  profile: DrinkProfile | null;
  // Where the profile came from: figures you entered for this name, or the
  // built-in table.
  source: "yours" | "table" | null;
  // No amount, and named in the garnish line (or a garnish word: twist,
  // wheel, peel…): shown as the garnish, not in the pour list.
  garnish: boolean;
}

export interface DrinkNumbers {
  volume_ml: number;          // before dilution
  abv: number;                // % before dilution
  sugar: number;              // g/100 mL before dilution
  acid: number;               // % before dilution
  dilution: number | null;    // fraction of water added (0.52), null without an estimate
  final_volume_ml: number;
  final_abv: number;
  final_sugar: number;
  final_acid: number;
}

export interface DrinkSpec {
  method: string | null;
  method_key: DrinkMethodKey | null;
  glass: string | null;
  glass_key: string | null;
  glass_label: string | null; // the known glass's name ("rocks glass")
  glass_ml: number | null;    // about how much the glass holds
  glass_up: boolean;          // served without ice (coupe, Nick & Nora, …)
  ice: string | null;
  ice_key: string | null;
  garnish: string | null;
  ingredients: DrinkIngredient[];   // in pour order (first use in the steps)
  // At the low and high end of any ranges in the amounts.
  low: DrinkNumbers | null;
  high: DrinkNumbers | null;
  // "8 : 3 : 3" by name, from the measured (jigger) ingredients.
  ratio: Array<{ name: string; parts: number }>;
  // Ingredients counted as volume only: neither you nor the table know them.
  unknown: string[];
  // Over a glass served up's capacity (90%), or over any glass's.
  overfull: boolean;
}

export type DrinkMethodKey = "shaken" | "stirred" | "built" | "blended" | "swizzled" | "thrown";

// Known values: offered by the editor, and what the maths understands. Your
// own words are allowed anywhere; they're kept and shown, they just don't
// drive an estimate.
export const DRINK_METHODS: Array<{ key: DrinkMethodKey; label: string; aliases: string[] }> = [
  { key: "shaken", label: "shaken", aliases: ["shake", "shaken", "dry shake", "dry shaken", "reverse dry shake", "whip", "whip shake", "whipped", "shaken with egg"] },
  { key: "stirred", label: "stirred", aliases: ["stir", "stirred"] },
  { key: "built", label: "built", aliases: ["build", "built", "built in glass", "built over ice"] },
  { key: "blended", label: "blended", aliases: ["blend", "blended", "frozen"] },
  { key: "swizzled", label: "swizzled", aliases: ["swizzle", "swizzled"] },
  { key: "thrown", label: "thrown", aliases: ["throw", "thrown", "rolled", "roll"] },
];

// Capacities are typical, in mL. `up`: served without ice.
export const DRINK_GLASSES: Array<{ key: string; label: string; ml: number; up: boolean; aliases: string[] }> = [
  { key: "coupe", label: "coupe", ml: 180, up: true, aliases: ["coupe", "coupette", "cocktail coupe"] },
  { key: "nick-and-nora", label: "Nick & Nora", ml: 150, up: true, aliases: ["nick & nora", "nick and nora", "nick&nora", "nick + nora"] },
  { key: "martini", label: "martini glass", ml: 210, up: true, aliases: ["martini", "martini glass", "cocktail glass", "v-glass"] },
  { key: "flute", label: "flute", ml: 180, up: true, aliases: ["flute", "champagne flute"] },
  { key: "rocks", label: "rocks glass", ml: 270, up: false, aliases: ["rocks", "rocks glass", "old fashioned", "old fashioned glass", "lowball"] },
  { key: "double-rocks", label: "double rocks glass", ml: 380, up: false, aliases: ["double rocks", "double rocks glass", "double old fashioned", "dof"] },
  { key: "highball", label: "highball", ml: 350, up: false, aliases: ["highball", "highball glass"] },
  { key: "collins", label: "Collins glass", ml: 400, up: false, aliases: ["collins", "collins glass"] },
  { key: "fizz", label: "fizz glass", ml: 240, up: false, aliases: ["fizz", "fizz glass", "delmonico"] },
  { key: "wine", label: "wine glass", ml: 450, up: false, aliases: ["wine", "wine glass"] },
  { key: "julep", label: "julep cup", ml: 350, up: false, aliases: ["julep", "julep cup", "julep tin"] },
  { key: "mug", label: "copper mug", ml: 470, up: false, aliases: ["copper mug", "mule mug", "mug"] },
  { key: "tiki", label: "tiki mug", ml: 470, up: false, aliases: ["tiki", "tiki mug"] },
  { key: "hurricane", label: "hurricane glass", ml: 450, up: false, aliases: ["hurricane", "hurricane glass"] },
  { key: "snifter", label: "snifter", ml: 300, up: false, aliases: ["snifter"] },
];

export const DRINK_ICES: Array<{ key: string; label: string; aliases: string[] }> = [
  { key: "none", label: "none (up)", aliases: ["none", "no ice", "up", "neat", "none (up)"] },
  { key: "cubes", label: "cubes", aliases: ["cubes", "cube", "ice cubes", "rocks", "on the rocks"] },
  { key: "large-cube", label: "large cube", aliases: ["large cube", "big cube", "large rock", "king cube", "sphere", "ice sphere"] },
  { key: "collins-spear", label: "spear", aliases: ["spear", "collins spear", "ice spear"] },
  { key: "crushed", label: "crushed", aliases: ["crushed", "crushed ice"] },
  { key: "pebble", label: "pebble", aliases: ["pebble", "pebble ice", "nugget", "nugget ice"] },
  { key: "cracked", label: "cracked", aliases: ["cracked", "cracked ice"] },
];

// ── Typical ingredient values ──
// From the ingredient table of Cocktail Chemistry's calculator
// (cocktailchemistrylab.com/calculator-ingredients), checked Nov 2026: ABV %,
// sugar g/100 ml, acid g/100 ml. Spirits are taken at 80 proof (40%) unless
// the name says 100 proof or bonded. A few entries are true by definition
// (water, soda, Navy-strength gin at 57%); anything else that table doesn't
// have is left out, so it counts as volume only and the page says so.
// Matched by the most specific whole-word keyword in the ingredient's name
// ("Rittenhouse rye" → rye), bitters first so "orange bitters" isn't juice.
// `generic`: a word that names the family, so a more specific match in the
// same name wins ("rye whiskey" is rye).
type TypicalEntry = { name: string; keys: string[]; profile: DrinkProfile; first?: boolean; generic?: boolean };
const p = (abv: number, sugar = 0, acid = 0): DrinkProfile => ({ abv, sugar, acid });

const TYPICAL: TypicalEntry[] = [
  // Bitters (dashes): checked before everything else.
  { name: "Angostura bitters", keys: ["angostura"], profile: p(44.7, 4.2), first: true },
  { name: "Peychaud's bitters", keys: ["peychaud", "peychaud's"], profile: p(35, 5), first: true },
  { name: "orange bitters (Fee Brothers)", keys: ["orange bitters", "fee brothers"], profile: p(9, 12.5), first: true },
  { name: "bitters (as Angostura)", keys: ["bitters", "aromatic bitters"], profile: p(44.7, 4.2), first: true, generic: true },
  // Spirits, at 80 proof.
  { name: "vodka", keys: ["vodka"], profile: p(40) },
  { name: "gin", keys: ["gin", "london dry gin", "old tom"], profile: p(40) },
  { name: "Plymouth gin", keys: ["plymouth", "plymouth gin"], profile: p(41.2) },
  { name: "Navy-strength gin", keys: ["navy strength gin", "navy-strength gin", "navy strength"], profile: p(57) },
  { name: "rye", keys: ["rye"], profile: p(40) },
  { name: "bourbon", keys: ["bourbon"], profile: p(40) },
  { name: "Scotch", keys: ["scotch"], profile: p(40) },
  { name: "Japanese whisky", keys: ["japanese whisky"], profile: p(40) },
  { name: "whiskey", keys: ["whiskey", "whisky"], profile: p(40), generic: true },
  { name: "rum", keys: ["rum", "rhum"], profile: p(40) },
  { name: "151-proof rum", keys: ["151", "overproof rum", "overproof"], profile: p(75.5) },
  { name: "cachaça", keys: ["cachaça", "cachaca"], profile: p(40) },
  { name: "tequila", keys: ["tequila", "blanco", "reposado"], profile: p(40) },
  { name: "mezcal", keys: ["mezcal"], profile: p(40) },
  { name: "brandy", keys: ["brandy", "cognac", "armagnac", "calvados", "pisco", "applejack"], profile: p(40) },
  { name: "absinthe", keys: ["absinthe"], profile: p(60) },
  // Fortified wine and wine.
  { name: "sweet vermouth", keys: ["sweet vermouth", "rosso vermouth", "red vermouth", "carpano antica", "vermouth di torino"], profile: p(16.5, 16, 0.6) },
  { name: "Dolin Rouge", keys: ["dolin rouge"], profile: p(16, 13, 0.6) },
  { name: "dry vermouth", keys: ["dry vermouth", "vermouth", "french vermouth"], profile: p(17.5, 3, 0.6) },
  { name: "blanc vermouth", keys: ["blanc vermouth", "bianco vermouth", "dolin blanc"], profile: p(16, 13, 0.6) },
  { name: "Lillet Blanc", keys: ["lillet"], profile: p(17, 9.5, 0.6) },
  { name: "red wine", keys: ["red wine", "cabernet sauvignon", "cabernet"], profile: p(14.5, 0.2, 0.6) },
  // Liqueurs and amari.
  { name: "triple sec", keys: ["triple sec", "cointreau", "curaçao", "curacao", "orange liqueur"], profile: p(40, 25) },
  { name: "Grand Marnier", keys: ["grand marnier"], profile: p(40, 21.4) },
  { name: "Campari", keys: ["campari"], profile: p(24, 24) },
  { name: "Aperol", keys: ["aperol"], profile: p(11, 24) },
  { name: "Suze", keys: ["suze"], profile: p(20, 16) },
  { name: "Amer Picon", keys: ["amer picon", "picon"], profile: p(15, 20) },
  { name: "Averna", keys: ["averna"], profile: p(29, 16) },
  { name: "Amaro CioCiaro", keys: ["ciociaro"], profile: p(30, 16) },
  { name: "amaro (as Averna)", keys: ["amaro", "amari"], profile: p(29, 16), generic: true },
  { name: "Fernet-Branca", keys: ["fernet", "fernet-branca", "fernet branca"], profile: p(39, 8) },
  { name: "Jägermeister", keys: ["jägermeister", "jagermeister", "jäger", "jager"], profile: p(35, 13.6) },
  { name: "Bénédictine", keys: ["bénédictine", "benedictine"], profile: p(40, 24.5) },
  { name: "Drambuie", keys: ["drambuie"], profile: p(40, 30) },
  { name: "green Chartreuse", keys: ["green chartreuse", "chartreuse"], profile: p(55, 25) },
  { name: "yellow Chartreuse", keys: ["yellow chartreuse"], profile: p(40, 31.2) },
  { name: "maraschino", keys: ["maraschino", "luxardo"], profile: p(32, 35) },
  { name: "cherry liqueur", keys: ["cherry liqueur", "cherry heering", "heering"], profile: p(24, 36) },
  { name: "elderflower liqueur", keys: ["st-germain", "st germain", "elderflower liqueur", "elderflower"], profile: p(20, 37) },
  { name: "crème de cacao", keys: ["crème de cacao", "creme de cacao", "cacao"], profile: p(24, 39.5) },
  { name: "crème de violette", keys: ["crème de violette", "creme de violette", "violette"], profile: p(20, 37.5) },
  { name: "amaretto", keys: ["amaretto"], profile: p(24, 41) },
  { name: "coffee liqueur (as Kahlúa)", keys: ["coffee liqueur", "kahlúa", "kahlua"], profile: p(20, 49.1) },
  { name: "Mr Black", keys: ["mr black", "mr. black"], profile: p(25, 25.1) },
  // Syrups (no alcohol). A name ending in "syrup" with no better match is
  // taken as 1:1 simple syrup, or rich when it says so.
  { name: "simple syrup (1:1)", keys: ["simple syrup", "simple", "sugar syrup", "demerara syrup", "gomme"], profile: p(0, 61.5) },
  { name: "rich simple syrup (2:1)", keys: ["rich simple syrup", "rich syrup", "rich demerara syrup", "2:1 syrup", "rich simple"], profile: p(0, 80) },
  { name: "honey syrup", keys: ["honey syrup"], profile: p(0, 61.5) },
  { name: "agave syrup", keys: ["agave syrup", "agave nectar", "agave"], profile: p(0, 61.5) },
  { name: "maple syrup", keys: ["maple syrup", "maple"], profile: p(0, 87.5) },
  { name: "grenadine", keys: ["grenadine"], profile: p(0, 66.6) },
  { name: "orgeat", keys: ["orgeat"], profile: p(0, 61.5) },
  { name: "commercial orgeat", keys: ["commercial orgeat"], profile: p(0, 85.5) },
  { name: "cream of coconut", keys: ["cream of coconut", "coco lopez", "coco lópez"], profile: p(0, 44) },
  // Juices.
  { name: "lime juice", keys: ["lime juice", "lime"], profile: p(0, 1.6, 6) },
  { name: "lemon juice", keys: ["lemon juice", "lemon"], profile: p(0, 1.6, 6) },
  { name: "grapefruit juice", keys: ["grapefruit juice", "grapefruit"], profile: p(0, 10.4, 2.4) },
  { name: "orange juice", keys: ["orange juice"], profile: p(0, 12.4, 0.8) },
  { name: "pineapple juice", keys: ["pineapple juice", "pineapple"], profile: p(0, 6, 0.9) },
  { name: "cranberry juice", keys: ["cranberry juice", "cranberry"], profile: p(0, 13.3, 3.6) },
  { name: "strawberry juice", keys: ["strawberry juice"], profile: p(0, 8, 1.5) },
  { name: "Concord grape juice", keys: ["concord grape juice", "grape juice"], profile: p(0, 18, 0.5) },
  { name: "apple juice (Granny Smith)", keys: ["apple juice", "granny smith"], profile: p(0, 13, 0.9) },
  { name: "Honeycrisp apple juice", keys: ["honeycrisp"], profile: p(0, 13.8, 0.7) },
  // Mixers and others.
  { name: "soda water", keys: ["soda water", "club soda", "soda", "seltzer", "sparkling water"], profile: p(0) },
  { name: "tonic water", keys: ["tonic water", "tonic", "schweppes"], profile: p(0, 9) },
  { name: "Fever-Tree tonic", keys: ["fever-tree", "fever tree"], profile: p(0, 8) },
  { name: "water", keys: ["water"], profile: p(0), generic: true },
  { name: "coconut water", keys: ["coconut water"], profile: p(0, 6) },
  { name: "espresso", keys: ["espresso", "cold brew"], profile: p(0, 0, 1.5) },
  { name: "egg white", keys: ["egg white", "aquafaba"], profile: p(0) },
  { name: "cream", keys: ["cream", "heavy cream"], profile: p(0) },
];

// "Bonded", "100 proof", "bottled in bond": a spirit at 50%.
const HUNDRED_PROOF = /\b(100[ -]?proof|bonded|bottled[ -]in[ -]bond|bib)\b/;

const SYRUP_1_1 = TYPICAL.find((e) => e.name === "simple syrup (1:1)")!;
const SYRUP_2_1 = TYPICAL.find((e) => e.name === "rich simple syrup (2:1)")!;

function normalizeName(name: string): string {
  return String(name || "").toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
}

// Whole words only: "gin" in "ginger beer" doesn't count.
function hasWords(name: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}])${escaped}($|[^\\p{L}])`, "u").test(name);
}

// ── Your own figures ──
// Entered on the page for an ingredient the table doesn't know (or to
// correct it), kept in the bar_ingredients table (src/store/bar.ts), which
// loads them here at boot and after each change. They win over the table,
// matched on the whole name.
const yours = new Map<string, { name: string; profile: DrinkProfile }>();

export function barKey(name: string): string {
  return normalizeName(name);
}

export function setBarProfiles(rows: Array<{ name: string; abv: number; sugar: number; acid: number }>): void {
  yours.clear();
  for (const row of rows) yours.set(barKey(row.name), { name: row.name, profile: p(row.abv, row.sugar, row.acid) });
}

export function typicalProfile(name: string): { matched: string; profile: DrinkProfile; source: "yours" | "table" } | null {
  const n = normalizeName(name);
  if (!n) return null;
  const own = yours.get(n);
  if (own) return { matched: own.name, profile: own.profile, source: "yours" };
  const rank = (m: { entry: TypicalEntry; key: string }) => (m.entry.first ? 2000 : 0) + (m.entry.generic ? 0 : 1000) + m.key.length;
  let best: { entry: TypicalEntry; key: string } | null = null;
  for (const entry of TYPICAL) {
    for (const key of entry.keys) {
      const match = { entry, key };
      if (hasWords(n, key) && (!best || rank(match) > rank(best))) best = match;
    }
  }
  if (!best && /\bsyrup\b/.test(n)) best = { entry: /\brich\b|2:1/.test(n) ? SYRUP_2_1 : SYRUP_1_1, key: "syrup" };
  if (!best) return null;
  const { profile } = best.entry;
  if (profile.abv === 40 && profile.sugar === 0 && HUNDRED_PROOF.test(n)) return { matched: `${best.entry.name} (100 proof)`, profile: { ...profile, abv: 50 }, source: "table" };
  return { matched: best.entry.name, profile, source: "table" };
}

// ── Amounts ──
const ML_PER_OZ = 29.5735;
const VOLUME_ML: Record<string, number> = {
  ml: 1, milliliter: 1, milliliters: 1, millilitre: 1, millilitres: 1,
  cl: 10, centiliter: 10, centiliters: 10, centilitre: 10, centilitres: 10,
  l: 1000, liter: 1000, liters: 1000, litre: 1000, litres: 1000,
  // In a drink, ounces are fluid ounces.
  oz: ML_PER_OZ, ounce: ML_PER_OZ, ounces: ML_PER_OZ, "fl oz": ML_PER_OZ, floz: ML_PER_OZ, "fluid ounce": ML_PER_OZ, "fluid ounces": ML_PER_OZ,
  tsp: 4.92892, teaspoon: 4.92892, teaspoons: 4.92892,
  tbsp: 14.7868, tablespoon: 14.7868, tablespoons: 14.7868,
  cup: 236.588, cups: 236.588,
};
// Measured with a spoon or bottle, not a jigger: counted, left out of the ratio.
const SMALL_ML: Record<string, number> = {
  barspoon: 5, barspoons: 5, "bar spoon": 5, "bar spoons": 5, bsp: 5,
  dash: 0.9, dashes: 0.9,
  drop: 0.05, drops: 0.05,
  pinch: 0, pinches: 0,
  spritz: 0.5, spritzes: 0.5, mist: 0.5,
};
const RINSE = new Set(["rinse", "rinses", "wash"]);
const TOP = new Set(["top", "top up", "to top", "splash", "fill"]);
// One of these, counted, is a known volume.
const COUNT_ML: Record<string, number> = { "egg white": 30, aquafaba: 30 };

function unitWord(units: string): string {
  return String(units || "").toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
}

// [low, high] for an amount; "2 dashes" (unit inside the quantity) splits.
function readAmount(ing: ParsedIngredient): { nums: [number, number] | null; unit: string } {
  let quantity = ing.quantity;
  let unit = unitWord(ing.units);
  if (!unit && typeof quantity === "string") {
    const m = quantity.trim().match(/^([\d\s./½¼¾⅓⅔⅛⅜⅝⅞–-]+?)\s*([A-Za-z][A-Za-z .]*)$/);
    if (m) { quantity = m[1].trim(); unit = unitWord(m[2]); }
  }
  if (ing.range && Number.isFinite(ing.range.min) && Number.isFinite(ing.range.max)) {
    return { nums: [ing.range.min, ing.range.max], unit };
  }
  const single = parseSortableNumber(quantity);
  if (single !== null) return { nums: [single, single], unit };
  const range = String(quantity ?? "").trim().match(/^(.+?)\s*[-–]\s*(.+)$/);
  if (range) {
    const lo = parseSortableNumber(range[1]);
    const hi = parseSortableNumber(range[2]);
    if (lo !== null && hi !== null) return { nums: [lo, hi], unit };
  }
  return { nums: null, unit };
}

function drinkIngredient(ing: ParsedIngredient): DrinkIngredient {
  const typical = typicalProfile(ing.name);
  const base = { name: ing.name, matched: typical?.matched ?? null, profile: typical?.profile ?? null, source: typical?.source ?? null, garnish: false };
  const { nums, unit } = readAmount(ing);
  if (RINSE.has(unit)) return { ...base, ml: [0, 0], measure: "rinse" };
  if (TOP.has(unit) || (!nums && TOP.has(normalizeName(String(ing.quantity ?? ""))))) return { ...base, ml: null, measure: "top" };
  if (!nums) return { ...base, ml: null, measure: "none" };
  const scaled = (per: number): [number, number] => [nums[0] * per, nums[1] * per];
  if (VOLUME_ML[unit] !== undefined) return { ...base, ml: scaled(VOLUME_ML[unit]), measure: "volume" };
  if (SMALL_ML[unit] !== undefined) return { ...base, ml: scaled(SMALL_ML[unit]), measure: "small" };
  if (!unit) {
    const per = COUNT_ML[normalizeName(typical?.matched || ing.name)] ?? COUNT_ML[normalizeName(ing.name)];
    if (per !== undefined) return { ...base, ml: scaled(per), measure: "count" };
  }
  return { ...base, ml: null, measure: "none" };
}

// Fraction of water added by chilling with ice, from the starting ABV
// (as a fraction). Arnold's fits; null for methods without one.
export function dilutionFor(method: DrinkMethodKey | null, abv: number): number | null {
  const a = Math.max(0, Math.min(abv, 1));
  if (method === "shaken") return -1.567 * a * a + 1.742 * a + 0.203;
  if (method === "stirred") return -1.21 * a * a + 1.246 * a + 0.145;
  return null;
}

function numbersAt(ingredients: DrinkIngredient[], end: 0 | 1, method: DrinkMethodKey | null): DrinkNumbers | null {
  let volume = 0;
  let alcohol = 0;
  let sugar = 0;
  let acid = 0;
  for (const ing of ingredients) {
    if (!ing.ml) continue;
    const ml = ing.ml[end];
    volume += ml;
    if (!ing.profile) continue;
    alcohol += (ml * ing.profile.abv) / 100;
    sugar += (ml * ing.profile.sugar) / 100;
    acid += (ml * ing.profile.acid) / 100;
  }
  if (!(volume > 0)) return null;
  const abv = (alcohol / volume) * 100;
  const dilution = dilutionFor(method, abv / 100);
  const finalVolume = volume * (1 + (dilution ?? 0));
  const per100 = (amount: number, v: number) => (amount / v) * 100;
  return {
    volume_ml: volume,
    abv,
    sugar: per100(sugar, volume),
    acid: per100(acid, volume),
    dilution,
    final_volume_ml: finalVolume,
    final_abv: per100(alcohol, finalVolume),
    final_sugar: per100(sugar, finalVolume),
    final_acid: per100(acid, finalVolume),
  };
}

// "8 : 3 : 3": parts of the jigger-measured ingredients, scaled up by the
// smallest whole number that makes them all near-whole, else to a tenth.
function ratioOf(ingredients: DrinkIngredient[]): Array<{ name: string; parts: number }> {
  const measured = ingredients.filter((i) => i.measure === "volume" && i.ml && i.ml[0] > 0);
  if (measured.length < 2) return [];
  const mids = measured.map((i) => (i.ml![0] + i.ml![1]) / 2);
  const smallest = Math.min(...mids);
  const relative = mids.map((m) => m / smallest);
  for (let k = 1; k <= 12; k++) {
    const scaled = relative.map((r) => r * k);
    if (scaled.every((v) => Math.abs(v - Math.round(v)) <= 0.04 * Math.max(1, v))) {
      return measured.map((i, n) => ({ name: i.name, parts: Math.round(scaled[n]) }));
    }
  }
  return measured.map((i, n) => ({ name: i.name, parts: Math.round(relative[n] * 10) / 10 }));
}

function findKnown<T extends { key: string; aliases: string[] }>(list: T[], value: string | null): T | null {
  const n = normalizeName(value || "");
  if (!n) return null;
  return list.find((item) => item.aliases.includes(n) || normalizeName(item.key) === n)
    // "stirred, then strained": the first known word wins.
    || list.find((item) => item.aliases.some((a) => hasWords(n, a)))
    || null;
}

// A garnish: named in the garnish line, or, with none, called a twist,
// wheel, peel and so on.
const GARNISH_WORDS = /\b(twist|wheel|wedge|peel|zest|sprig|leaf|leaves|slice|cherry|cherries|olive|olives|onion|swath|expressed)\b/;
function isGarnish(name: string, garnishLine: string): boolean {
  const n = normalizeName(name);
  if (!n) return false;
  if (garnishLine) return garnishLine.includes(n) || n.includes(garnishLine);
  return GARNISH_WORDS.test(n);
}

export function isCocktail(metadata: Record<string, string> | null | undefined): boolean {
  return normalizeName(metadata?.type || metadata?.Type || "") === "cocktail";
}

// Ingredients in pour order: their first use in the steps, then any the
// steps don't mention (a list-only ingredient).
function pourOrder(flat: ParsedIngredient[], steps: ParsedStep[][]): ParsedIngredient[] {
  const byName = new Map(flat.map((i) => [normalizeName(i.name), i]));
  const out: ParsedIngredient[] = [];
  const seen = new Set<string>();
  for (const step of steps || []) {
    for (const token of step) {
      if (token.type !== "ingredient" || !token.name) continue;
      const key = normalizeName(token.name);
      const ing = byName.get(key);
      if (ing && !seen.has(key)) { seen.add(key); out.push(ing); }
    }
  }
  for (const ing of flat) if (!seen.has(normalizeName(ing.name))) out.push(ing);
  return out;
}

export function drinkSpec(
  metadata: Record<string, string>,
  flat: ParsedIngredient[],
  steps: ParsedStep[][],
): DrinkSpec | null {
  if (!isCocktail(metadata)) return null;
  const field = (name: string) => {
    const v = metadata[name] ?? metadata[name[0].toUpperCase() + name.slice(1)];
    return v != null && String(v).trim() ? String(v).trim() : null;
  };
  const method = field("method");
  const glass = field("glass");
  const ice = field("ice");
  const methodKnown = findKnown(DRINK_METHODS, method);
  const glassKnown = findKnown(DRINK_GLASSES, glass);
  const iceKnown = findKnown(DRINK_ICES, ice);
  // Optional ingredients are left out of the numbers: the drink as specced.
  const garnishLine = normalizeName(field("garnish") || "");
  const ingredients = pourOrder(flat, steps)
    .map((ing) => ({ ing, drink: drinkIngredient(ing) }))
    .map(({ ing, drink }) => (ing.optional ? { ...drink, ml: null, measure: "none" as const } : drink))
    .map((drink) => (drink.measure === "none" && isGarnish(drink.name, garnishLine) ? { ...drink, garnish: true } : drink));
  const methodKey = methodKnown?.key ?? null;
  const low = numbersAt(ingredients, 0, methodKey);
  const high = numbersAt(ingredients, 1, methodKey);
  const glassMl = glassKnown?.ml ?? null;
  const finalHigh = high?.final_volume_ml ?? 0;
  const overfull = !!glassKnown && finalHigh > (glassKnown.up ? 0.9 : 1) * glassKnown.ml;
  return {
    method,
    method_key: methodKey,
    glass,
    glass_key: glassKnown?.key ?? null,
    glass_label: glassKnown?.label ?? null,
    glass_ml: glassMl,
    glass_up: glassKnown?.up ?? false,
    ice,
    ice_key: iceKnown?.key ?? null,
    garnish: field("garnish"),
    ingredients,
    low,
    high,
    ratio: ratioOf(ingredients),
    unknown: ingredients.filter((i) => i.ml && i.ml[1] > 0 && !i.profile).map((i) => i.name),
    overfull,
  };
}

// ── As metrics ──
// The numbers join the recipe's metrics, so the chips, Compare, a test's
// cooks table and print all show them. `drink` marks them for the client,
// which shows volume in the reader's oz or mL. A metric of your own with the
// same name wins.
export const DRINK_METRIC_NAMES = { volume: "Volume", abv: "ABV", sugar: "Sugar", acid: "Acid", dilution: "Dilution" };

function trimmed(v: number, digits: number): string {
  const s = v.toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

export function drinkMetrics(spec: DrinkSpec, existing: ComputedMetric[]): ComputedMetric[] {
  const { low, high } = spec;
  if (!low || !high) return [];
  const taken = new Set(existing.map((m) => m.name.trim().toLowerCase()));
  const out: ComputedMetric[] = [];
  const add = (
    key: keyof typeof DRINK_METRIC_NAMES,
    pick: (n: DrinkNumbers) => number | null,
    unit: string,
    digits: number,
    formula: string,
  ) => {
    const name = DRINK_METRIC_NAMES[key];
    if (taken.has(name.toLowerCase())) return;
    const a = pick(low);
    const b = pick(high);
    if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b)) return;
    const min = Math.min(a, b);
    const max = Math.max(a, b);
    const text = (v: number) => trimmed(v, digits);
    const shown = text(min) === text(max) ? text(min) : `${text(min)}-${text(max)}`;
    const display = unit === "%" ? `${shown}%` : `${shown} ${unit}`;
    const metric: ComputedMetric = { name, formula, format_unit: unit, hidden: false, value: min, display, error: null, drink: key };
    if (text(min) !== text(max)) metric.range = { min, max };
    out.push(metric);
  };
  const diluted = low.dilution !== null;
  const after = diluted ? "after dilution" : "no dilution estimate for this method";
  add("volume", (n) => n.final_volume_ml, "ml", 0, `finished volume (${after})`);
  add("abv", (n) => n.final_abv, "%", 1, `alcohol by volume (${after})`);
  add("sugar", (n) => n.final_sugar, "g/100 ml", 1, `sugar per 100 ml (${after})`);
  add("acid", (n) => n.final_acid, "%", 2, `acid, g per 100 ml (${after})`);
  if (diluted) add("dilution", (n) => (n.dilution === null ? null : n.dilution * 100), "%", 0, `water from ice, as a share of the undiluted drink (${spec.method_key})`);
  return out;
}
