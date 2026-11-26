import * as Diff from "diff";
import { DRINK_METHODS, DRINK_GLASSES, DRINK_ICES } from "./cocktail/drink.ts";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { Hono } from "hono";
import { parseCooklang, annotateCookLogDiff, annotateIngredientSummaryDiff, applyStepDeviation, updateStepQuantity, insertNoteAfterStep, deleteStep as deleteCooklangStep, insertStepAfterStep, insertStepInSection, insertSectionNote, renameSection, insertRecipeNote, resolveDeviationMarkers, scaleCooklangText, normalizeScale } from "./cooklang.ts";
import { buildInlineDiffLines, diffStepBlocks, diffMetadata, diffMetrics, classifyCookLogVsSource, synthesizePromotedRecipe, diffIngredients } from "./compare.ts";
import type { TemperatureRounding } from "./compare/step-diff.ts";
import {
  applyBranchSync,
  attachCookPhoto,
  attachRecipeImage,
  collectUnresolvedReferences,
  createCookLog,
  cookLogSourceAtLogScale,
  cookLogTextAtRecipeScale,
  createRecipe,
  createRecipeBranch,
  deleteCookLog,
  deleteRecipe,
  deleteRecipeImage,
  deleteVersion,
  enrichRecipeReferences,
  forkCookLogToDraft,
  getCookLog,
  forkBranchHeadToDraft,
  forkVersionToDraft,
  restoreDraftSnapshot,
  undoDraftBeta,
  saveTest,
  updateTesting,
  setTestOpen,
  AdoptConflictError,
  TestFixedError,
  FolderError,
  BarError,
  listBar,
  saveBarIngredient,
  deleteBarIngredient,
  listFolders,
  createFolder,
  updateFolder,
  deleteFolder,
  setFolderRecipes,
  setRecipeFolders,
  setRecipeIcon,
  recordPrint,
  previewAdopt,
  getRecipeBranch,
  getRecipeBySlug,
  getVersionByString,
  listBacklinks,
  listBranchCookLogs,
  listRecipeBranches,
  listRecipeImages,
  listRecipes,
  listVersionCookLogs,
  previewBranchSync,
  promoteCookLog,
  promoteCookLogWithText,
  readRecipeImage,
  releaseDraft,
  releaseVersion,
  setRecipeThumbnail,
  updateCookLog,
  updateDraft,
  updateDraftNotes,
  updateRecipeTitle,
  updateVersionContent,
  updateVersionNotes,
} from "./recipe-store.ts";

const api = new Hono();
const allowedImageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAIN_BRANCH = "main";

// A failed release/adopt as a response: a merge conflict is 409 with the
// conflicting lines, so the client can say where.
function releaseError(c: any, error: any, fallback: string) {
  if (error instanceof AdoptConflictError) {
    return c.json({ error: "conflict", message: error.message, conflicts: error.conflicts }, 409);
  }
  const message = error?.message || fallback;
  if (message === "cook log not found") return c.json({ error: message }, 404);
  return c.json({ error: message }, message === "version already exists" ? 409 : 400);
}

// An edit to a fixed test is a 409: the client should offer a new test.
function editError(c: any, error: any) {
  if (error instanceof TestFixedError) return c.json({ error: "test is fixed", message: error.message }, 409);
  const message = error?.message || "update failed";
  return c.json({ error: message }, message === "version not found" ? 404 : 400);
}

// A refused folder or icon change carries its own status.
async function folderAction(c: any, action: () => Promise<unknown>, status = 200) {
  try {
    return c.json(await action(), status);
  } catch (error: any) {
    if (error instanceof FolderError) return c.json({ error: error.message }, error.status);
    throw error;
  }
}

async function readImageUpload(c: any) {
  const formData = await c.req.formData();
  const file = formData.get("image") as File | null;
  if (!file) return { error: "image required" };
  if (!allowedImageTypes.includes(file.type)) return { error: "unsupported image type" };
  return {
    file,
    buffer: Buffer.from(await file.arrayBuffer()),
    version: String(formData.get("version") || "").trim() || null,
  };
}

function activeBranch(c: any): string {
  return c.req.param("branch") || MAIN_BRANCH;
}

async function resolveCompareOperand(recipe: any, branch: string, key: string): Promise<any | null> {
  if (key.startsWith("cooklog-source:")) {
    const log = await getCookLog(recipe.slug, key.slice("cooklog-source:".length), branch);
    if (!log) return null;
    // At the log's scale, so a 2× cook compares against the source × 2.
    return { cooklang_text: cookLogSourceAtLogScale(log), status: "cook-log-source", scale: log.scale };
  }
  if (key.startsWith("cooklog:")) {
    const log = await getCookLog(recipe.slug, key.slice("cooklog:".length), branch);
    if (!log) return null;
    return { cooklang_text: log.cooklang_text || "", status: "cook-log", scale: log.scale };
  }
  if (key === "draft") return recipe.draft || null;
  return recipe.versions.find((version: any) => version.version_string === key) || null;
}

async function compareVersions(recipe: any, branch: string, fromStr: string, toStr: string, temperatureUnit: "C" | "F" | null = null, temperatureRounding: TemperatureRounding = "tenth") {
  const fromV = await resolveCompareOperand(recipe, branch, fromStr);
  const toV = await resolveCompareOperand(recipe, branch, toStr);
  if (!fromV || !toV) return null;

  const textDiff = Diff.createTwoFilesPatch(fromStr, toStr, fromV.cooklang_text || "", toV.cooklang_text || "", "", "", { context: 3 });
  const fromParsed = parseCooklang(fromV.cooklang_text || "");
  const toParsed = parseCooklang(toV.cooklang_text || "");

  return {
    from: { version: fromStr, status: fromV.status },
    to: { version: toStr, status: toV.status },
    text_diff: textDiff,
    text_diff_lines: buildInlineDiffLines(textDiff),
    // Per-name totals, so an ingredient used in several steps compares as one.
    ingredient_diff: diffIngredients(fromParsed.ingredient_summary?.flat || [], toParsed.ingredient_summary?.flat || []),
    metric_changes: diffMetrics(fromParsed.metrics, toParsed.metrics),
    metadata_changes: diffMetadata(fromV.cooklang_text || "", toV.cooklang_text || ""),
    step_changes: diffStepBlocks(fromV.cooklang_text || "", toV.cooklang_text || "", { temperatureUnit, temperatureRounding }),
    step_count_from: fromParsed.steps.length,
    step_count_to: toParsed.steps.length,
  };
}

function installBranchRoutes(prefix: string, includeRecipeCrud = false) {
  if (includeRecipeCrud) {
    api.get("/recipes", async (c) => c.json(await listRecipes(c.req.query("q"), c.req.query("folder") || undefined)));

    api.post("/recipes", async (c) => {
      const body = await c.req.json();
      if (!body.title?.trim()) return c.json({ error: "title required" }, 400);
      return c.json(await createRecipe(body.title.trim()), 201);
    });

    // Parse text that isn't a recipe yet (an imported recipe, before it's
    // created). Recipe text goes through `${prefix}/draft/parse`.
    api.post("/parse", async (c) => {
      const body = await c.req.json().catch(() => ({}));
      return c.json(parseCooklang(String(body.cooklang_text || "")));
    });

    // The methods, glasses and ice the cocktail maths knows, offered by the
    // Editor's drink fields (your own words are allowed too).
    api.get("/cocktail/vocabulary", (c) => c.json({
      methods: DRINK_METHODS.map((m) => m.label),
      glasses: DRINK_GLASSES.map((g) => g.label),
      ices: DRINK_ICES.map((i) => i.label),
    }));

    api.get("/recipes/:slug", async (c) => {
      const recipe = await getRecipeBySlug(c.req.param("slug"), MAIN_BRANCH);
      if (!recipe) return c.json({ error: "not found" }, 404);
      return c.json(recipe);
    });

    api.put("/recipes/:slug", async (c) => {
      const recipe = await getRecipeBySlug(c.req.param("slug"), MAIN_BRANCH);
      if (!recipe) return c.json({ error: "not found" }, 404);
      const body = await c.req.json();
      // The icon and folders first: a new title can change the slug.
      return folderAction(c, async () => {
        const out: Record<string, unknown> = { ok: true, slug: recipe.slug };
        if (body.icon !== undefined) out.icon = await setRecipeIcon(recipe.slug, body.icon);
        if (body.folder_ids !== undefined) out.folder_ids = await setRecipeFolders(recipe.slug, body.folder_ids);
        if (body.title?.trim()) Object.assign(out, await updateRecipeTitle(recipe.slug, body.title.trim()));
        return out;
      });
    });

    api.delete("/recipes/:slug", async (c) => {
      if (!(await getRecipeBySlug(c.req.param("slug"), MAIN_BRANCH))) return c.json({ error: "not found" }, 404);
      await deleteRecipe(c.req.param("slug"));
      return c.json({ ok: true });
    });

    api.get("/recipes/:slug/branches", async (c) => {
      if (!(await getRecipeBySlug(c.req.param("slug"), MAIN_BRANCH))) return c.json({ error: "not found" }, 404);
      return c.json(await listRecipeBranches(c.req.param("slug")));
    });

    api.post("/recipes/:slug/branches", async (c) => {
      if (!(await getRecipeBySlug(c.req.param("slug"), MAIN_BRANCH))) return c.json({ error: "not found" }, 404);
      const body = await c.req.json();
      if (!body.name?.trim()) return c.json({ error: "name required" }, 400);
      if (!body.source_version?.trim()) return c.json({ error: "source_version required" }, 400);
      try {
        return c.json(await createRecipeBranch(c.req.param("slug"), {
          name: body.name.trim(),
          source_version: body.source_version.trim(),
        }), 201);
      } catch (error: any) {
        return c.json({ error: error?.message || "branch create failed" }, 400);
      }
    });

    api.get("/recipes/:slug/branches/:branch", async (c) => {
      const recipe = await getRecipeBranch(c.req.param("slug"), c.req.param("branch"));
      if (!recipe) return c.json({ error: "not found" }, 404);
      return c.json(recipe);
    });
  }

  api.get(`${prefix}/draft`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    if (!recipe.draft) return c.json({ error: "no draft" }, 404);
    return c.json(recipe.draft);
  });

  api.put(`${prefix}/draft`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json();
    const baseline = recipe.draft || recipe.source_version || recipe.versions[0] || { cooklang_text: "", tags: "[]" };
    const nextText = body.cooklang_text ?? baseline.cooklang_text ?? "";
    const result = await updateDraft(c.req.param("slug"), {
      cooklang_text: nextText,
      tags: body.tags ?? JSON.parse(baseline.tags || "[]"),
    }, { advance_beta: body.advance_beta === true }, activeBranch(c));
    const unresolved = await collectUnresolvedReferences(await enrichRecipeReferences(parseCooklang(nextText)));
    return c.json({
      ...result,
      warnings: unresolved.length ? { unresolved_references: unresolved } : undefined,
    });
  });

  api.post(`${prefix}/draft/fork`, async (c) => {
    try {
      return c.json(await forkBranchHeadToDraft(c.req.param("slug"), activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "fork failed" }, 400);
    }
  });

  // Undo "Save as new beta". Body: { version_string, previous_beta_version }.
  api.post(`${prefix}/draft/undo-beta`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const versionString = String(body?.version_string || "").trim();
    if (!versionString) return c.json({ error: "version_string required" }, 400);
    try {
      return c.json(await undoDraftBeta(c.req.param("slug"), versionString, body?.previous_beta_version ? String(body.previous_beta_version) : null, activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "undo failed" }, 400);
    }
  });

  // Undo for draft-replacing actions (fork version / branch head / cook log).
  api.post(`${prefix}/draft/restore`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    try {
      return c.json(await restoreDraftSnapshot(c.req.param("slug"), await c.req.json(), activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "restore failed" }, 400);
    }
  });

  api.put(`${prefix}/draft/notes`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json();
    await updateDraftNotes(recipe.slug, body.notes || "", activeBranch(c));
    return c.json({ ok: true });
  });

  api.post(`${prefix}/draft/parse`, async (c) => {
    const body = await c.req.json();
    // Optional scale: parse the text at that scale and return the scaled
    // text (what a new cook at that scale starts from).
    const scale = body.scale !== undefined ? normalizeScale(body.scale) : 1;
    const text = scale === 1 ? String(body.cooklang_text || "") : scaleCooklangText(String(body.cooklang_text || ""), scale);
    const parsed: any = await enrichRecipeReferences(parseCooklang(text));
    if (body.scale !== undefined) parsed.cooklang_text = text;
    // Optional cook-log diff annotation: when the caller supplies the source
    // recipe text, walk paired steps and mutate per-token diff fields onto
    // `parsed.steps` so the renderer can show "was X" chips.
    if (typeof body.source_cooklang_text === "string" && body.source_cooklang_text) {
      // A log cooked at 2× is compared with the source × 2.
      const sourceParsed = parseCooklang(scaleCooklangText(body.source_cooklang_text, normalizeScale(body.source_scale ?? 1)));
      annotateCookLogDiff(parsed.steps, sourceParsed.steps);
      annotateIngredientSummaryDiff(parsed.ingredient_summary, sourceParsed.ingredient_summary);
    }
    return c.json(parsed);
  });

  api.get(`${prefix}/versions`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    return c.json((recipe.versions || []).filter((version) => !version.is_draft));
  });

  api.get(`${prefix}/versions/:version`, async (c) => {
    const version = await getVersionByString(c.req.param("slug"), c.req.param("version"), activeBranch(c));
    if (!version) return c.json({ error: "version not found" }, 404);
    return c.json(version);
  });

  // Reset the working copy to a version or test. Body (optional): { testing }.
  api.post(`${prefix}/versions/:version/fork`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      await forkVersionToDraft(c.req.param("slug"), c.req.param("version"), activeBranch(c), { testing: body?.testing });
    } catch (error: any) {
      return c.json({ error: error?.message || "version not found" }, 404);
    }
    return c.json({ ok: true });
  });

  api.put(`${prefix}/versions/:version`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const version = await getVersionByString(recipe.slug, c.req.param("version"), activeBranch(c));
    if (!version) return c.json({ error: "version not found" }, 404);
    if (version.is_draft) return c.json({ error: "use draft endpoint" }, 400);
    const body = await c.req.json();
    try {
      await updateVersionContent(
        recipe.slug,
        version.version_string!,
        body.cooklang_text ?? version.cooklang_text,
        body.tags ?? JSON.parse(version.tags || "[]"),
        activeBranch(c),
      );
    } catch (error: any) {
      return editError(c, error);
    }
    return c.json({ ok: true });
  });

  api.put(`${prefix}/versions/:version/notes`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    if (!(await getVersionByString(recipe.slug, c.req.param("version"), activeBranch(c)))) return c.json({ error: "version not found" }, 404);
    const body = await c.req.json();
    try {
      await updateVersionNotes(recipe.slug, c.req.param("version"), body.notes || "", activeBranch(c));
    } catch (error: any) {
      return editError(c, error);
    }
    return c.json({ ok: true });
  });

  api.delete(`${prefix}/versions/:version`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    try {
      await deleteVersion(recipe.slug, c.req.param("version"), activeBranch(c));
    } catch (error: any) {
      const message = error?.message || "version not found";
      return c.json({ error: message }, message === "cannot delete draft" ? 400 : 404);
    }
    return c.json({ ok: true });
  });

  // A sheet went on paper. Body: { version, scale }. The working copy can't
  // be printed; the client saves it as a test first.
  api.post(`${prefix}/prints`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(await recordPrint(c.req.param("slug"), String(body?.version || ""), Number(body?.scale ?? 1), activeBranch(c), body?.display));
    } catch (error: any) {
      const message = error?.message || "print failed";
      return c.json({ error: message }, message === "version not found" ? 404 : 400);
    }
  });

  // Save the working copy as the next test. Body: { testing, close_source }:
  // close_source closes the test it was started from as followed.
  api.post(`${prefix}/tests`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(await saveTest(c.req.param("slug"), { testing: body?.testing, close_source: body?.close_source === true }, activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "save failed" }, 400);
    }
  });

  // A test's Testing line. Body: { testing }.
  api.put(`${prefix}/versions/:version/testing`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(await updateTesting(c.req.param("slug"), c.req.param("version"), String(body?.testing ?? ""), activeBranch(c)));
    } catch (error: any) {
      const message = error?.message || "update failed";
      return c.json({ error: message }, message === "version not found" ? 404 : 400);
    }
  });

  // Would adopting this test merge cleanly into the current version?
  api.get(`${prefix}/versions/:version/adopt-preview`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    try {
      return c.json(await previewAdopt(c.req.param("slug"), c.req.param("version"), activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "preview failed" }, 404);
    }
  });

  // Stop testing ({ open: false }) or reopen ({ open: true }).
  api.post(`${prefix}/versions/:version/open`, async (c) => {
    if (!(await getRecipeBySlug(c.req.param("slug"), activeBranch(c)))) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(await setTestOpen(c.req.param("slug"), c.req.param("version"), body?.open !== false, activeBranch(c)));
    } catch (error: any) {
      const message = error?.message || "update failed";
      return c.json({ error: message }, message === "version not found" ? 404 : 400);
    }
  });

  // Make the next version: adopt a test (source_version), release the working
  // copy without testing (no source_version / "draft"), or re-release an old
  // version. A test made from an older version is merged into the current
  // one; a conflict is a 409. Old clients may send status: "beta" for the
  // working copy, which now saves a test.
  api.post(`${prefix}/release`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json();
    const { version_string, changelog, source_version } = body;
    const status = body.status || "released";
    const fromDraft = !source_version || source_version === "draft";
    if (status === "beta" && fromDraft) {
      try {
        const saved = await saveTest(recipe.slug, { testing: changelog }, activeBranch(c));
        return c.json({ ok: true, version_string: saved.version_string });
      } catch (error: any) {
        return c.json({ error: error?.message || "save failed" }, 400);
      }
    }
    if (status !== "released") return c.json({ error: "invalid status" }, 400);
    if (!version_string?.trim()) return c.json({ error: "version_string required" }, 400);
    try {
      let result;
      let sourceText = "";
      if (source_version && source_version !== "draft") {
        result = await releaseVersion(recipe.slug, source_version, {
          version_string: version_string.trim(), changelog,
        }, activeBranch(c));
        sourceText = recipe.versions.find((v) => v.version_string === source_version)?.cooklang_text || "";
      } else {
        result = await releaseDraft(recipe.slug, {
          version_string: version_string.trim(), changelog,
        }, activeBranch(c));
        sourceText = recipe.draft?.cooklang_text || "";
      }
      const unresolved = await collectUnresolvedReferences(await enrichRecipeReferences(parseCooklang(sourceText)));
      return c.json({
        ...result,
        warnings: unresolved.length ? { unresolved_references: unresolved } : undefined,
      });
    } catch (error: any) {
      return releaseError(c, error, "release failed");
    }
  });

  api.get(`${prefix}/compare`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const fromStr = c.req.query("from");
    const toStr = c.req.query("to");
    if (!fromStr || !toStr) return c.json({ error: "from and to required" }, 400);
    // ?temp=C|F shows step temperatures in the reader's chosen unit, and
    // ?round=whole|five rounds the converted ones as the reader likes.
    const temp = c.req.query("temp");
    const round = c.req.query("round");
    const result = await compareVersions(recipe, activeBranch(c), fromStr, toStr, temp === "C" || temp === "F" ? temp : null,
      round === "whole" || round === "five" ? round : "tenth");
    if (!result) return c.json({ error: "version not found" }, 404);
    return c.json(result);
  });

  api.get(`${prefix}/images`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const version = c.req.query("version");
    try {
      return c.json(await listRecipeImages(recipe.slug, version || null, activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "version not found" }, 404);
    }
  });

  api.post(`${prefix}/images`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const upload = await readImageUpload(c);
    if ("error" in upload) return c.json({ error: upload.error }, 400);
    try {
      return c.json(await attachRecipeImage(recipe.slug, {
        filename: upload.file.name,
        mime_type: upload.file.type,
        data: upload.buffer,
        version_string: upload.version,
      }, activeBranch(c)), 201);
    } catch (error: any) {
      return c.json({ error: error?.message || "version not found" }, 404);
    }
  });

  api.get(`${prefix}/cook-logs`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    return c.json(await listBranchCookLogs(recipe.slug, activeBranch(c)));
  });

  api.get(`${prefix}/versions/:version/cook-logs`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    return c.json(await listVersionCookLogs(recipe.slug, c.req.param("version"), activeBranch(c)));
  });

  api.post(`${prefix}/cook-logs`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const rawSource = body && typeof body === "object" ? body.source : null;
    const sourceKind = rawSource && rawSource.kind === "draft" ? "draft" : "version";
    const source = sourceKind === "draft"
      ? { kind: "draft" as const }
      : { kind: "version" as const, version_string: String(rawSource?.version_string || "") };
    if (source.kind === "version" && !source.version_string) {
      return c.json({ error: "source.version_string required for version source" }, 400);
    }
    try {
      return c.json(await createCookLog(recipe.slug, source, {
        cooked_at: body.cooked_at,
        outcome: body.outcome,
        what_worked: body.what_worked,
        problems_found: body.problems_found,
        changes_to_try_next: body.changes_to_try_next,
        freeform_notes: body.freeform_notes,
        cooklang_text: body.cooklang_text,
        tags: Array.isArray(body.tags) ? body.tags : undefined,
        intended: body.intended,
        display: body.display,
        scale: body.scale,
      }, activeBranch(c)), 201);
    } catch (error: any) {
      return c.json({ error: error?.message || "cook log create failed" }, 400);
    }
  });

  api.post(`${prefix}/versions/:version/cook-logs`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(await createCookLog(recipe.slug, { kind: "version", version_string: c.req.param("version") }, {
        cooked_at: body.cooked_at,
        outcome: body.outcome,
        what_worked: body.what_worked,
        problems_found: body.problems_found,
        changes_to_try_next: body.changes_to_try_next,
        freeform_notes: body.freeform_notes,
        cooklang_text: body.cooklang_text,
        tags: Array.isArray(body.tags) ? body.tags : undefined,
        intended: body.intended,
        display: body.display,
        scale: body.scale,
      }, activeBranch(c)), 201);
    } catch (error: any) {
      return c.json({ error: error?.message || "cook log create failed" }, 400);
    }
  });

  api.get(`${prefix}/cook-logs/:id`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const log = await getCookLog(recipe.slug, c.req.param("id"), activeBranch(c));
    if (!log) return c.json({ error: "cook log not found" }, 404);
    return c.json(log);
  });

  // A photo of the cook. multipart/form-data with field `image`; returns the
  // cook, with its photos. Delete one with DELETE /images/:id.
  api.post(`${prefix}/cook-logs/:id/photos`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const upload = await readImageUpload(c);
    if ("error" in upload) return c.json({ error: upload.error }, 400);
    try {
      return c.json(await attachCookPhoto(recipe.slug, c.req.param("id"), {
        filename: upload.file.name || "photo", mime_type: upload.file.type, data: upload.buffer,
      }, activeBranch(c)), 201);
    } catch (error: any) {
      const message = error?.message || "upload failed";
      return c.json({ error: message }, message === "cook log not found" ? 404 : 400);
    }
  });

  api.put(`${prefix}/cook-logs/:id`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(await updateCookLog(recipe.slug, c.req.param("id"), {
        cooked_at: body.cooked_at,
        outcome: body.outcome,
        what_worked: body.what_worked,
        problems_found: body.problems_found,
        changes_to_try_next: body.changes_to_try_next,
        freeform_notes: body.freeform_notes,
        cooklang_text: body.cooklang_text,
        tags: Array.isArray(body.tags) ? body.tags : undefined,
        intended: body.intended,
      }, activeBranch(c)));
    } catch (error: any) {
      const message = error?.message || "cook log update failed";
      return c.json({ error: message }, message === "cook log not found" ? 404 : 400);
    }
  });

  // Step-level surgical mutations on a cook log's cooklang_text. The action
  // dispatch keeps the surface small while letting the UI hit one endpoint for
  // deviation markers, inline notes, and step deletion.
  api.post(`${prefix}/cook-logs/:id/step-action`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const sectionIndex = Number(body?.section_index);
    const stepNumber = Number(body?.step_number);
    const action = String(body?.action || "");
    if (!Number.isFinite(sectionIndex) || !Number.isFinite(stepNumber)) {
      return c.json({ error: "section_index and step_number required" }, 400);
    }
    const log = await getCookLog(recipe.slug, c.req.param("id"), activeBranch(c));
    if (!log) return c.json({ error: "cook log not found" }, 404);
    const before = log.cooklang_text || "";
    let next = before;
    if (action === "set-deviation") {
      // Only "skipped" is user-toggleable. "added" is set by insert-step-after
      // (auto-prepended `!+ `); "modified" was retired in favor of diffing.
      const deviation = body?.deviation;
      const allowed = deviation === null || deviation === "skipped";
      if (!allowed) return c.json({ error: "invalid deviation" }, 400);
      next = applyStepDeviation(before, sectionIndex, stepNumber, deviation);
    } else if (action === "insert-note") {
      const note = String(body?.note || "").trim();
      if (!note) return c.json({ error: "note required" }, 400);
      next = insertNoteAfterStep(before, sectionIndex, stepNumber, note);
    } else if (action === "insert-step-after") {
      const content = String(body?.content || "").trim();
      if (!content) return c.json({ error: "content required" }, 400);
      next = insertStepAfterStep(before, sectionIndex, stepNumber, content);
    } else if (action === "delete") {
      next = deleteCooklangStep(before, sectionIndex, stepNumber);
    } else if (action === "update-quantity") {
      const kind = String(body?.token_kind || "");
      const tokenIndex = Number(body?.token_index);
      const newQuantity = String(body?.new_quantity ?? "");
      const newUnits = String(body?.new_units ?? "");
      const kindOk = kind === "ingredient" || kind === "timer" || kind === "inlineQuantity" || kind === "noteQuantity";
      if (!kindOk || !Number.isFinite(tokenIndex) || tokenIndex < 0) {
        return c.json({ error: "token_kind + token_index required" }, 400);
      }
      next = updateStepQuantity(before, sectionIndex, stepNumber, kind as any, tokenIndex, newQuantity, newUnits);
    } else {
      return c.json({ error: "unknown action" }, 400);
    }
    if (next === before) return c.json({ error: "step not found" }, 404);
    try {
      return c.json(await updateCookLog(recipe.slug, c.req.param("id"), { cooklang_text: next }, activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "step action failed" }, 400);
    }
  });

  api.post(`${prefix}/cook-logs/:id/section-action`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const sectionIndex = Number(body?.section_index);
    const action = String(body?.action || "");
    if (!Number.isFinite(sectionIndex)) return c.json({ error: "section_index required" }, 400);
    const log = await getCookLog(recipe.slug, c.req.param("id"), activeBranch(c));
    if (!log) return c.json({ error: "cook log not found" }, 404);
    const before = log.cooklang_text || "";
    let next = before;
    if (action === "add-step") {
      const content = String(body?.content || "").trim();
      if (!content) return c.json({ error: "content required" }, 400);
      next = insertStepInSection(before, sectionIndex, content);
    } else if (action === "add-note") {
      const note = String(body?.note || "").trim();
      if (!note) return c.json({ error: "note required" }, 400);
      next = insertSectionNote(before, sectionIndex, note);
    } else if (action === "rename") {
      const name = String(body?.name || "").trim();
      if (!name) return c.json({ error: "name required" }, 400);
      next = renameSection(before, sectionIndex, name);
    } else {
      return c.json({ error: "unknown action" }, 400);
    }
    if (next === before) return c.json({ error: "section not found" }, 404);
    try {
      return c.json(await updateCookLog(recipe.slug, c.req.param("id"), { cooklang_text: next }, activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "section action failed" }, 400);
    }
  });

  api.post(`${prefix}/cook-logs/:id/recipe-action`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const action = String(body?.action || "");
    const log = await getCookLog(recipe.slug, c.req.param("id"), activeBranch(c));
    if (!log) return c.json({ error: "cook log not found" }, 404);
    const before = log.cooklang_text || "";
    let next = before;
    if (action === "add-note") {
      const note = String(body?.note || "").trim();
      if (!note) return c.json({ error: "note required" }, 400);
      next = insertRecipeNote(before, note);
    } else {
      return c.json({ error: "unknown action" }, 400);
    }
    try {
      return c.json(await updateCookLog(recipe.slug, c.req.param("id"), { cooklang_text: next }, activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "recipe action failed" }, 400);
    }
  });

  api.post(`${prefix}/cook-logs/:id/fork-to-draft`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(await forkCookLogToDraft(recipe.slug, c.req.param("id"), activeBranch(c), { testing: body?.testing }));
    } catch (error: any) {
      const message = error?.message || "fork to draft failed";
      return c.json({ error: message }, message === "cook log not found" ? 404 : 400);
    }
  });

  api.post(`${prefix}/cook-logs/:id/promote`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const versionString = String(body?.version_string || "").trim();
    if (!versionString) return c.json({ error: "version_string required" }, 400);
    try {
      return c.json(await promoteCookLog(recipe.slug, c.req.param("id"), {
        version_string: versionString, status: body?.status, changelog: body?.changelog || "",
      }, activeBranch(c)));
    } catch (error: any) {
      return releaseError(c, error, "promote failed");
    }
  });

  // Classified diff (cook log vs source) — drives the cherry-pick promote UI.
  api.get(`${prefix}/cook-logs/:id/classify`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const log = await getCookLog(recipe.slug, c.req.param("id"), activeBranch(c));
    if (!log) return c.json({ error: "cook log not found" }, 404);
    // Resolve deviation markers first so this matches synthesizePromotedRecipe,
    // which classifies the resolved log. Parsing the raw markered text here would
    // produce different step numbering, so the change IDs the client checks would
    // not match the ones synthesis applies — and every selection would be dropped.
    const logParsed = parseCooklang(resolveDeviationMarkers(log.cooklang_text || ""));
    const sourceParsed = parseCooklang(cookLogSourceAtLogScale(log));
    return c.json(classifyCookLogVsSource(logParsed, sourceParsed));
  });

  // Cherry-pick promote — synthesize source + selections into a new version.
  api.post(`${prefix}/cook-logs/:id/promote-cherry-pick`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const versionString = String(body?.version_string || "").trim();
    if (!versionString) return c.json({ error: "version_string required" }, 400);
    const selectionsArr = Array.isArray(body?.selections) ? body.selections.map(String) : [];
    const log = await getCookLog(recipe.slug, c.req.param("id"), activeBranch(c));
    if (!log) return c.json({ error: "cook log not found" }, 404);
    if (!log.source_cooklang_text?.trim()) {
      return c.json({ error: "cook log has no source snapshot to cherry-pick from" }, 400);
    }
    // Pick changes at the log's scale (as classify showed them), then bring
    // the result back to the recipe's 1×.
    const synthesized = cookLogTextAtRecipeScale(log, synthesizePromotedRecipe(
      cookLogSourceAtLogScale(log),
      log.cooklang_text || "",
      new Set<string>(selectionsArr),
    ));
    try {
      return c.json(await promoteCookLogWithText(recipe.slug, c.req.param("id"), synthesized, {
        version_string: versionString, status: body?.status, changelog: body?.changelog || "",
      }, activeBranch(c)));
    } catch (error: any) {
      return releaseError(c, error, "promote failed");
    }
  });

  api.delete(`${prefix}/cook-logs/:id`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    await deleteCookLog(recipe.slug, c.req.param("id"), activeBranch(c));
    return c.json({ ok: true });
  });

  api.get(`${prefix}/backlinks`, async (c) => {
    const recipe = await getRecipeBySlug(c.req.param("slug"), activeBranch(c));
    if (!recipe) return c.json({ error: "not found" }, 404);
    return c.json(await listBacklinks(recipe.slug));
  });

  api.post(`${prefix}/sync/preview`, async (c) => {
    try {
      return c.json(await previewBranchSync(c.req.param("slug"), activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "sync preview failed" }, 400);
    }
  });

  api.post(`${prefix}/sync/apply`, async (c) => {
    try {
      return c.json(await applyBranchSync(c.req.param("slug"), activeBranch(c)));
    } catch (error: any) {
      return c.json({ error: error?.message || "sync apply failed" }, 400);
    }
  });
}

installBranchRoutes("/recipes/:slug", true);
installBranchRoutes("/recipes/:slug/branches/:branch");

api.post("/recipes/:slug/thumbnail", async (c) => {
  const recipe = await getRecipeBySlug(c.req.param("slug"), MAIN_BRANCH);
  if (!recipe) return c.json({ error: "not found" }, 404);
  const upload = await readImageUpload(c);
  if ("error" in upload) return c.json({ error: upload.error }, 400);
  return c.json(await setRecipeThumbnail(recipe.slug, {
    filename: upload.file.name,
    mime_type: upload.file.type,
    data: upload.buffer,
  }), 201);
});

api.delete("/recipes/:slug/thumbnail", async (c) => {
  const recipe = await getRecipeBySlug(c.req.param("slug"), MAIN_BRANCH);
  if (!recipe) return c.json({ error: "not found" }, 404);
  return c.json(await setRecipeThumbnail(recipe.slug, null));
});

// ── Your bar: figures for cocktail ingredients ───────────────────────────────
// By ingredient name. A cocktail's numbers use them before the built-in table.
async function barAction(c: any, run: () => Promise<unknown>) {
  try {
    return c.json(await run());
  } catch (e) {
    if (e instanceof BarError) return c.json({ error: e.message }, e.status);
    throw e;
  }
}
api.get("/bar", async (c) => c.json(await listBar()));
api.put("/bar/:name", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return barAction(c, () => saveBarIngredient(c.req.param("name"), body));
});
api.delete("/bar/:name", async (c) => barAction(c, async () => {
  await deleteBarIngredient(c.req.param("name"));
  return { ok: true };
}));

// ── Folders ──────────────────────────────────────────────────────────────────
// Recipe-level, so not branch routes. A recipe's own folders and icon are set
// through PUT /recipes/:slug ({ folder_ids, icon }).
api.get("/folders", async (c) => c.json(await listFolders()));
api.post("/folders", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return folderAction(c, () => createFolder(body), 201);
});
api.put("/folders/:id", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return folderAction(c, () => updateFolder(c.req.param("id"), body));
});
api.delete("/folders/:id", async (c) => folderAction(c, async () => {
  await deleteFolder(c.req.param("id"));
  return { ok: true };
}));
api.put("/folders/:id/recipes", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return folderAction(c, () => setFolderRecipes(c.req.param("id"), body.slugs));
});

api.get("/images/:id", async (c) => {
  const image = await readRecipeImage(c.req.param("id"));
  if (!image) return c.json({ error: "not found" }, 404);
  return new Response(image.data, {
    headers: { "Content-Type": image.mime_type, "Cache-Control": "public, max-age=86400" },
  });
});

api.delete("/images/:id", async (c) => {
  await deleteRecipeImage(c.req.param("id"));
  return c.json({ ok: true });
});

// ── System: restore from a pg_dump backup ────────────────────────────────────
api.post("/system/restore", async (c) => {
  const formData = await c.req.formData();
  const file = formData.get("backup") as File | null;
  if (!file) return c.json({ error: "backup file required (field: backup)" }, 400);

  // Verify magic bytes: Postgres custom-format dumps start with "PGDMP"
  const header = await file.slice(0, 5).arrayBuffer();
  if (Buffer.from(header).toString() !== "PGDMP") {
    return c.json({ error: "file does not look like a pg_dump -Fc backup" }, 400);
  }

  const tmpPath = path.join(os.tmpdir(), `ajilab-restore-${Date.now()}.dump`);
  try {
    fs.writeFileSync(tmpPath, Buffer.from(await file.arrayBuffer()));

    const { applySchema } = await import("./db.ts");

    const DATABASE_URL = process.env.DATABASE_URL
      || "postgresql://ajilab:ajilab@ajilab-db:5432/ajilab";

    // --clean --if-exists: pg_restore drops each object before recreating it.
    // This avoids manually wiping the schema (which would invalidate the
    // connection pool's prepared statements).
    const stderr: string[] = [];
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn("pg_restore", [
        "--dbname", DATABASE_URL,
        "--clean", "--if-exists",
        "--no-owner", "--no-acl",
        tmpPath,
      ]);
      child.stderr.on("data", (d) => stderr.push(d.toString()));
      child.on("error", (err) => reject(new Error(`spawn failed: ${err.message} — is postgresql-client-18 installed?`)));
      child.on("exit", (code) => resolve(code ?? 1));
    });

    const stderrText = stderr.join("").trim();
    console.log(`[restore] pg_restore exit ${exitCode}${stderrText ? `\n${stderrText}` : ""}`);

    if (exitCode > 1) {
      throw new Error(`pg_restore failed (exit ${exitCode}): ${stderrText || "unknown error"}`);
    }

    // Ensure any schema additions since the backup are applied
    await applySchema();
    return c.json({ ok: true, warnings: stderrText || null });
  } catch (error: any) {
    return c.json({ error: error?.message || "restore failed" }, 500);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
});

export default api;
