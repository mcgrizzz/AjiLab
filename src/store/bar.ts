import { sql } from "../db.ts";
import { barKey, setBarProfiles } from "../cocktail/drink.ts";

// ── Your bar: figures for an ingredient ─────────────────────────────────────
// ABV, sugar and acid you enter for an ingredient the built-in table doesn't
// know (or know well enough), by name. A cocktail's numbers use them first
// (src/cocktail/drink.ts). This is the start of a Bar page; for now they're
// entered from a cocktail's page.

export interface BarIngredient {
  name: string;
  abv: number;     // %
  sugar: number;   // g per 100 ml
  acid: number;    // g per 100 ml
  updated_at: string;
}

export class BarError extends Error {
  constructor(message: string, readonly status: 400 | 404) {
    super(message);
    this.name = "BarError";
  }
}

function figure(raw: unknown, label: string, max: number): number {
  const value = raw === undefined || raw === null || raw === "" ? 0 : Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > max) throw new BarError(`${label} is a number from 0 to ${max}.`, 400);
  return Math.round(value * 100) / 100;
}

type Row = { name: string; abv: number; sugar: number; acid: number; updated_at: Date };
const toRecord = (r: Row): BarIngredient => ({ name: r.name, abv: Number(r.abv), sugar: Number(r.sugar), acid: Number(r.acid), updated_at: r.updated_at.toISOString() });

export async function listBar(): Promise<BarIngredient[]> {
  const rows = await sql<Row[]>`SELECT name, abv, sugar, acid, updated_at FROM bar_ingredients ORDER BY lower(name)`;
  return rows.map(toRecord);
}

// Load them into the cocktail maths: at boot and after each change.
export async function loadBar(): Promise<void> {
  setBarProfiles(await listBar());
}

export async function saveBarIngredient(rawName: unknown, input: { abv?: unknown; sugar?: unknown; acid?: unknown }): Promise<BarIngredient> {
  const name = String(rawName ?? "").replace(/\s+/g, " ").trim();
  if (!name || name.length > 80) throw new BarError("An ingredient needs a name of at most 80 characters.", 400);
  const abv = figure(input.abv, "ABV", 100);
  const sugar = figure(input.sugar, "Sugar", 100);
  const acid = figure(input.acid, "Acid", 20);
  const [row] = await sql<Row[]>`
    INSERT INTO bar_ingredients (name_key, name, abv, sugar, acid)
    VALUES (${barKey(name)}, ${name}, ${abv}, ${sugar}, ${acid})
    ON CONFLICT (name_key) DO UPDATE SET name = EXCLUDED.name, abv = EXCLUDED.abv, sugar = EXCLUDED.sugar, acid = EXCLUDED.acid, updated_at = now()
    RETURNING name, abv, sugar, acid, updated_at`;
  await loadBar();
  return toRecord(row);
}

export async function deleteBarIngredient(rawName: unknown): Promise<void> {
  const result = await sql`DELETE FROM bar_ingredients WHERE name_key = ${barKey(String(rawName ?? ""))}`;
  if (result.count === 0) throw new BarError("No figures saved for that ingredient.", 404);
  await loadBar();
}
