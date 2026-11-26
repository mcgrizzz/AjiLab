// ── Drinks: a cocktail's sheet ──────────────────────────────────────────────
// The server works the numbers out (src/cocktail/drink.ts) and hands them over
// as `parsed.drink`, and as metrics marked `drink`. A cocktail's page is its
// spec, not a recipe with a spec added: how it's served in a sentence, the
// pour list as the thing you read, the garnish once, the method in a line or
// two, and beside it the finished drink's numbers. Print, the Editor's
// preview and the cook screen use the same pieces.
const Drinks = (() => {
  const mid = (pair) => (pair[0] + pair[1]) / 2;
  const cap = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
  const pct = (v, digits = 1) => `${Number(v.toFixed(digits))}%`;
  const lower = (text) => String(text || '').trim().toLowerCase();

  // Both ends of a low/high pair, or one when they read alike.
  function span(low, high, format) {
    const a = format(Math.min(low, high));
    const b = format(Math.max(low, high));
    return a === b ? a : `${a}–${b}`;
  }
  const estimate = (ml) => Units.drinkAmount(ml, undefined, 'estimate');

  // A metric as the reader sees it: a drink's volume in their oz or ml.
  function metricDisplay(m) {
    if (m?.drink !== 'volume' || m.error || !Number.isFinite(m.value)) return m?.display ?? null;
    return span(m.value, m.range ? m.range.max : m.value, estimate);
  }

  // Compare only has the text ("166 ml"): the same, read back.
  function displayText(text, drinkKind) {
    if (drinkKind !== 'volume' || !text) return text;
    const nums = String(text).match(/[\d.]+/g)?.map(Number);
    if (!nums?.length) return text;
    return span(nums[0], nums[nums.length - 1], estimate);
  }

  // ── How it's served, as a sentence ──
  // "Shaken and strained into a coupe, served up." Words AjiLab doesn't know
  // are used as written.
  const METHOD_WORD = { shaken: 'Shaken', stirred: 'Stirred', built: 'Built', blended: 'Blended', swizzled: 'Swizzled', thrown: 'Thrown' };
  const ICE_PHRASE = {
    none: 'served up', cubes: 'over ice', 'large-cube': 'over a large cube', 'collins-spear': 'over a spear of ice',
    crushed: 'over crushed ice', pebble: 'over pebble ice', cracked: 'over cracked ice',
  };
  function serviceSentence(drink) {
    if (!drink) return '';
    const method = drink.method_key ? METHOD_WORD[drink.method_key] : drink.method ? cap(drink.method) : '';
    const strained = drink.method_key === 'shaken' || drink.method_key === 'stirred';
    // A known glass by its name ("rocks" → "rocks glass"), else as written.
    const glassName = drink.glass_label || drink.glass;
    const glass = glassName ? `${strained ? 'strained into' : 'in'} ${/^[aeiou]/i.test(glassName) ? 'an' : 'a'} ${glassName}` : '';
    const ice = drink.ice_key ? ICE_PHRASE[drink.ice_key] : drink.ice ? `with ${drink.ice}` : '';
    let text = [method, glass].filter(Boolean).join(method && glass ? (strained ? ' and ' : ' ') : '');
    if (ice) text = text ? `${text}, ${ice}` : ice;
    return text ? `${cap(text)}.` : '';
  }

  // The garnish once: the garnish line, else the ingredients that are one.
  function garnishText(drink) {
    if (drink?.garnish) return drink.garnish;
    return (drink?.ingredients || []).filter((i) => i.garnish).map((i) => i.name).join(', ');
  }

  // ── The pour list ──
  // Ingredients in pour order with their amounts at this scale and in the
  // reader's unit; the garnish isn't one of them. An ingredient neither the
  // table nor you know is flagged, with a way to give its figures.
  function pourRows(parsed, scale, unitView) {
    const drink = parsed.drink;
    const byName = new Map((drink?.ingredients || []).map((i) => [lower(i.name), i]));
    return (parsed.ingredient_summary?.flat || [])
      .map((ing) => ({ ing, info: byName.get(lower(ing.name)) || null }))
      .filter(({ info }) => !info?.garnish)
      .map(({ ing, info }) => {
        const amount = typeof ingredientLogAmount === 'function' ? ingredientLogAmount(ing, scale, unitView) : `${ing.quantity ?? ''} ${ing.units ?? ''}`.trim();
        const parts = amount.match(/^([\d.,/⅛¼⅓⅜½⅝⅔¾⅞–-]+(?:\s+[\d/]+)?)\s*(.*)$/);
        return {
          name: ing.name,
          note: ing.note || '',
          optional: !!ing.optional,
          qty: parts ? parts[1] : amount,
          unit: parts ? parts[2] : '',
          unknown: !!(info && info.ml && info.ml[1] > 0 && !info.profile),
        };
      });
  }

  function pourListHtml(parsed, { scale = 1, unitView = null, editable = false } = {}) {
    const rows = pourRows(parsed, scale, unitView);
    if (!rows.length) return '';
    return `<ol class="pour-list">${rows.map((row) => `
      <li class="pour-row${row.unknown ? ' pour-row-unknown' : ''}">
        <span class="pour-qty">${escHtml(row.qty)}</span>
        <span class="pour-unit">${escHtml(row.unit)}</span>
        <span class="pour-name">${escHtml(row.name)}${row.optional ? ' <span class="pour-meta">(optional)</span>' : ''}${row.note ? ` <span class="pour-note">${escHtml(row.note)}</span>` : ''}${row.unknown ? (editable
          ? ` <button type="button" class="pour-unknown" onclick="Drinks.editFigures('${escJs(row.name)}')">Add its ABV and sugar</button>`
          : ' <span class="pour-unknown-text">not in the numbers</span>') : ''}</span>
      </li>`).join('')}
    </ol>`;
  }

  // ── The finished drink's numbers ──
  // ABV, volume, sugar, acid and dilution, after ice when there's an
  // estimate. "≈" and a line saying what's left out when an ingredient isn't
  // known.
  function numbersHtml(drink, { editable = false } = {}) {
    const { low, high } = drink || {};
    if (!low || !high) {
      return `<p class="drink-numbers-empty">Give the ingredients amounts in oz or ml and the numbers appear here.</p>`;
    }
    const partial = drink.unknown?.length ? '≈ ' : '';
    const diluted = low.dilution !== null;
    // [label, figure, its unit (smaller)].
    const volume = span(low.final_volume_ml, high.final_volume_ml, estimate).match(/^(.*?)\s*(oz|ml)$/) || [null, '', ''];
    const rows = [
      ['ABV', partial + span(low.final_abv, high.final_abv, (v) => String(Number(v.toFixed(1)))), '%'],
      ['Volume', volume[1], volume[2]],
      ['Sugar', partial + span(low.final_sugar, high.final_sugar, (v) => String(Number(v.toFixed(1)))), 'g/100 ml'],
      ['Acid', partial + span(low.final_acid, high.final_acid, (v) => String(Number(v.toFixed(2)))), '%'],
      diluted ? ['Dilution', span(low.dilution * 100, high.dilution * 100, (v) => String(Number(v.toFixed(0)))), '%'] : null,
      drink.ratio?.length ? ['Ratio', drink.ratio.map((r) => r.parts).join(' : '), ''] : null,
    ].filter(Boolean);
    const notes = [];
    if (drink.unknown?.length) {
      const names = drink.unknown.map((n) => (editable
        ? `<button type="button" class="link-btn" onclick="Drinks.editFigures('${escJs(n)}')">${escHtml(n)}</button>`
        : escHtml(n)));
      notes.push(`<p class="drink-partial">Counted as volume only: ${names.join(', ')}. ${editable ? 'Add ' + (names.length === 1 ? 'its' : 'their') + ' figures to complete these.' : ''}</p>`);
    }
    notes.push(`<p class="drink-before">${diluted
      ? `Before ice, ${escHtml(span(low.volume_ml, high.volume_ml, estimate))} at ${escHtml(span(low.abv, high.abv, (v) => pct(v)))}.`
      : drink.method_key
        ? `No dilution estimate for ${escHtml(drink.method_key)} drinks: these are before ice.`
        : 'Without a method AjiLab knows, these are before ice.'}</p>`);
    if (drink.glass_ml) {
      const glass = `${/^[aeiou]/i.test(drink.glass) ? 'an' : 'a'} ${escHtml(drink.glass)} (about ${escHtml(Units.drinkAmount(drink.glass_ml, undefined, 'glass'))})`;
      notes.push(drink.overfull
        ? `<p class="drink-warn">More than ${glass} comfortably holds.</p>`
        : `<p class="drink-fits">Fits ${glass}.</p>`);
    }
    const ratioTip = drink.ratio?.length ? drink.ratio.map((r) => `${r.parts} ${r.name}`).join(' : ') : '';
    return `
      <dl class="drink-numbers">${rows.map(([label, value, unit]) => `<div class="drink-number"${label === 'Ratio' ? ` title="${escHtml(ratioTip)}"` : ''}><dt>${label}</dt><dd>${escHtml(value)}${unit ? `<span class="drink-number-unit">${unit === '%' ? '%' : ` ${escHtml(unit)}`}</span>` : ''}</dd></div>`).join('')}</dl>
      ${notes.join('')}`;
  }

  // Where each number comes from: what each ingredient counted as.
  function sourcesHtml(drink, { editable = false } = {}) {
    const rows = (drink.ingredients || []).filter((i) => !i.garnish).map((ing) => {
      const amount = ing.ml ? span(ing.ml[0], ing.ml[1], (v) => Units.drinkAmount(v)) : '';
      let counted;
      if (ing.measure === 'top') counted = 'Topped up, so no amount to count.';
      else if (ing.measure === 'rinse') counted = 'A rinse, poured out.';
      else if (!ing.ml) counted = 'No amount AjiLab can measure.';
      else if (!ing.profile) counted = `${amount}, as volume only.`;
      else {
        const p = ing.profile;
        const bits = [`${p.abv}% ABV`, p.sugar ? `${p.sugar} g sugar` : null, p.acid ? `${p.acid} g acid` : null].filter(Boolean);
        counted = `${amount}, ${ing.source === 'yours' ? 'your figures' : `as ${ing.matched}`}: ${bits.join(', ')} per 100 ml.`;
      }
      const action = editable && ing.ml && ing.measure !== 'rinse'
        ? `<button type="button" class="link-btn" onclick="Drinks.editFigures('${escJs(ing.name)}')">${ing.source === 'yours' ? 'Edit' : ing.profile ? 'Use your own' : 'Add'}</button>` : '';
      return `<tr><th scope="row">${escHtml(ing.name)}</th><td>${escHtml(counted)}</td><td>${action}</td></tr>`;
    }).join('');
    return `<details class="drink-sources">
      <summary>Where the numbers come from</summary>
      <table class="drink-sources-table"><tbody>${rows}</tbody></table>
      <p class="drink-sources-note">Figures for a typical bottle of each kind, from <a href="https://www.cocktailchemistrylab.com/calculator-ingredients" target="_blank" rel="noopener">Cocktail Chemistry's ingredient table</a> (spirits at 80 proof unless the name says 100 proof or bonded), or your own where you've given them. Dilution follows Dave Arnold's fits for shaken and stirred drinks in <i>Liquid Intelligence</i>.</p>
    </details>`;
  }

  // ── The sheet ──
  // opts: scale, unitView, notesHtml (the page's own notes block), editable
  // (offer to add figures), steps (CL.renderSteps options), controls (the
  // drinks and oz/ml toolbar html).
  function sheetHtml(parsed, opts = {}) {
    const drink = parsed.drink;
    const garnish = garnishText(drink);
    const service = serviceSentence(drink);
    const steps = parsed.steps?.length
      ? `<div class="drink-method">${CL.renderSteps(parsed.steps, opts.scale || 1, parsed.metadata, false, opts.steps || {})}</div>` : '';
    const pour = pourListHtml(parsed, opts);
    return `<div class="drink-sheet-wrap"><article class="drink-sheet">
      <div class="drink-spec">
        ${opts.controls || ''}
        ${service ? `<p class="drink-service">${escHtml(service)}</p>` : `<p class="drink-service drink-service-empty">Say how it's served: a method, a glass and the ice, in the Editor.</p>`}
        ${pour || '<p class="text-muted">No ingredients yet.</p>'}
        ${garnish ? `<p class="drink-garnish"><span class="drink-garnish-label">Garnish</span> ${escHtml(garnish)}</p>` : ''}
        ${steps}
        ${opts.notesHtml || ''}
      </div>
      <aside class="drink-side" aria-label="The finished drink">
        <h2 class="drink-side-title">The finished drink</h2>
        ${numbersHtml(drink, opts)}
        <div id="drink-balance" class="drink-balance"></div>
        ${drink.ingredients.length ? sourcesHtml(drink, opts) : ''}
      </aside>
    </article></div>`;
  }

  // "16.7% ABV, 5½ oz finished; 5.9 g sugar and 0.56 g acid per 100 ml."
  // `scale`: how many drinks the volume is for.
  function numbersSentence(drink, scale = 1) {
    const { low, high } = drink || {};
    if (!low || !high) return '';
    const about = drink.unknown?.length ? 'About ' : '';
    return `${about}${span(low.final_abv, high.final_abv, (v) => pct(v))} ABV, ${span(low.final_volume_ml * scale, high.final_volume_ml * scale, estimate)} finished; ${span(low.final_sugar, high.final_sugar, (v) => String(Number(v.toFixed(1))))} g sugar and ${span(low.final_acid, high.final_acid, (v) => String(Number(v.toFixed(2))))} g acid per 100 ml.`;
  }

  // The index card: service, pour list, garnish, method, and the numbers
  // in one sentence. Print wraps it with the title, notes and stamp.
  function cardHtml(parsed, { scale = 1, unitView = null, temperatureUnit = 'F' } = {}) {
    const drink = parsed.drink;
    const service = serviceSentence(drink);
    const garnish = garnishText(drink);
    const numbers = numbersSentence(drink, scale);
    return `<div class="drink-card-print">
      ${service ? `<p class="drink-service">${escHtml(service)}</p>` : ''}
      ${pourListHtml(parsed, { scale, unitView })}
      ${garnish ? `<p class="drink-garnish"><span class="drink-garnish-label">Garnish</span> ${escHtml(garnish)}</p>` : ''}
      ${parsed.steps?.length ? `<div class="drink-method">${CL.renderSteps(parsed.steps, scale, parsed.metadata, false, { temperatureUnit, units: unitView })}</div>` : ''}
      ${numbers ? `<p class="drink-card-numbers">${escHtml(numbers)}</p>` : ''}
    </div>`;
  }

  // One line for the Editor's preview and anywhere space is short.
  function specLineHtml(drink) {
    const service = serviceSentence(drink);
    const garnish = garnishText(drink);
    if (!service && !garnish) return '';
    return `<p class="drink-spec-line">${escHtml(service)}${garnish ? ` Garnish: ${escHtml(garnish)}.` : ''}</p>`;
  }

  // ── Your figures for an ingredient ──
  // Saved by name (PUT /api/bar/:name) and used before the table in every
  // drink. The page that asked re-parses through `Drinks.onFiguresSaved`.
  let onFiguresSaved = null;
  function setOnFiguresSaved(fn) { onFiguresSaved = fn; }

  async function editFigures(name) {
    let mine = null;
    try { mine = (await API.get('/bar')).find((b) => lower(b.name) === lower(name)) || null; } catch {}
    const field = (id, label, value, hint, max) => `
      <label class="figure-field">
        <span class="field-label">${label}</span>
        <span class="figure-input"><input id="${id}" class="field-input" type="number" inputmode="decimal" min="0" max="${max}" step="any" value="${value ?? ''}" /><span class="figure-unit">${hint}</span></span>
      </label>`;
    showModal(`
      <div class="modal-title">Figures for ${escHtml(name)}</div>
      <p class="figure-intro">From the bottle or the maker's site. Spirits have no sugar or acid; leave those empty. Every drink with an ingredient called “${escHtml(name)}” uses these.</p>
      <div class="figure-fields">
        ${field('fig-abv', 'ABV', mine?.abv, '%', 100)}
        ${field('fig-sugar', 'Sugar', mine?.sugar || '', 'g per 100 ml', 100)}
        ${field('fig-acid', 'Acid', mine?.acid || '', 'g per 100 ml', 20)}
      </div>
      <p id="fig-error" class="figure-error" role="alert"></p>
      <div class="modal-actions">
        ${mine ? `<button class="btn btn-ghost" id="fig-clear">Use the table's</button>` : ''}
        <span class="modal-actions-spacer"></span>
        <button class="btn btn-ghost" onclick="closeModal()">Cancel</button>
        <button class="btn btn-primary" id="fig-save">Save figures</button>
      </div>`);
    const save = async () => {
      const read = (id) => document.getElementById(id)?.value ?? '';
      try {
        await API.put(`/bar/${encodeURIComponent(name)}`, { abv: read('fig-abv'), sugar: read('fig-sugar'), acid: read('fig-acid') });
        closeModal();
        showToast(`Saved figures for ${name}.`);
        await onFiguresSaved?.();
      } catch (e) {
        const box = document.getElementById('fig-error');
        if (box) box.textContent = e.message;
      }
    };
    document.getElementById('fig-save')?.addEventListener('click', save);
    document.querySelectorAll('.figure-fields input').forEach((input) => input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); }));
    document.getElementById('fig-clear')?.addEventListener('click', async () => {
      try {
        await API.delete(`/bar/${encodeURIComponent(name)}`);
        closeModal();
        showToast(`${name} uses the table's figures again.`);
        await onFiguresSaved?.();
      } catch (e) {
        const box = document.getElementById('fig-error');
        if (box) box.textContent = e.message;
      }
    });
    setTimeout(() => document.getElementById('fig-abv')?.focus(), 60);
  }

  // ── Balance ──
  // A sheet's finished sugar and acid (g per 100 ml), midway through any ranges.
  function balanceOf(drink) {
    if (!drink?.low || !drink?.high) return null;
    return { sugar: mid([drink.low.final_sugar, drink.high.final_sugar]), acid: mid([drink.low.final_acid, drink.high.final_acid]) };
  }

  // Sugar (x) against acid (y), one dot per sheet: { label, sugar, acid, current }.
  // The sheet on screen is the solid accent dot; the others hollow, each labelled.
  function balanceChartHtml(points) {
    const shown = points.filter((p) => p && Number.isFinite(p.sugar) && Number.isFinite(p.acid));
    if (!shown.length) return '';
    const W = 300, H = 190, L = 46, R = 10, T = 10, B = 32;
    const niceMax = (v, step) => Math.max(step, Math.ceil((v * 1.15) / step) * step);
    const xMax = niceMax(Math.max(10, ...shown.map((p) => p.sugar)), 2);
    const yMax = niceMax(Math.max(1, ...shown.map((p) => p.acid)), 0.25);
    const x = (v) => L + (v / xMax) * (W - L - R);
    const y = (v) => T + (1 - v / yMax) * (H - T - B);
    const xTicks = []; for (let v = 0; v <= xMax + 1e-9; v += xMax > 12 ? 4 : 2) xTicks.push(v);
    const yTicks = []; for (let v = 0; v <= yMax + 1e-9; v += yMax > 1.5 ? 0.5 : 0.25) yTicks.push(v);
    const grid = yTicks.map((v) => `<line class="drink-chart-grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="drink-chart-tick" x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${Number(v.toFixed(2))}</text>`).join('')
      + xTicks.map((v) => `<text class="drink-chart-tick" x="${x(v)}" y="${H - B + 14}" text-anchor="middle">${v}</text>`).join('');
    const ordered = [...shown].sort((a, b) => Number(!!a.current) - Number(!!b.current));
    const dots = ordered.map((p) => {
      const cx = x(p.sugar), cy = y(p.acid);
      const right = cx < W - R - 70;
      const tip = `${p.label}: ${Number(p.sugar.toFixed(1))} g sugar, ${Number(p.acid.toFixed(2))} g acid per 100 ml`;
      return `<g class="drink-dot${p.current ? ' drink-dot-current' : ''}">
        <title>${escHtml(tip)}</title>
        <circle class="drink-dot-hit" cx="${cx}" cy="${cy}" r="12"/>
        <circle class="drink-dot-mark" cx="${cx}" cy="${cy}" r="${p.current ? 6 : 4.5}"/>
        <text class="drink-dot-label" x="${right ? cx + 9 : cx - 9}" y="${cy - 7}" text-anchor="${right ? 'start' : 'end'}">${escHtml(p.label)}</text>
      </g>`;
    }).join('');
    return `<figure class="drink-chart">
      <figcaption class="drink-chart-title">Sugar against acid${shown.length > 1 ? ', this sheet and the others' : ''}</figcaption>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Sugar against acid for this recipe's sheets">
        ${grid}
        <line class="drink-chart-axis" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>
        <text class="drink-chart-axis-label" x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">Sugar, g per 100 ml</text>
        <text class="drink-chart-axis-label" transform="translate(9 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">Acid, g per 100 ml</text>
        ${dots}
      </svg>
    </figure>`;
  }

  // ── Editing a drink's text (the Editor's spec form) ──
  // The form edits the Cooklang in place, so the method's wording is kept:
  // each pour-list row is an ingredient's first @token in the body, a list
  // of them ("@a, @b and @c") is rebuilt when one is added, removed or
  // moved, and the glass, method, ice and garnish are frontmatter lines.
  const TOKEN = /@([?&-]?)([^@#~^{}\n]*?)\{([^}\n]*)\}(?:\(([^)\n]*)\))?/g;
  const TOKEN_SRC = String.raw`@[?&-]?[^@#~^{}
]*?\{[^}
]*\}(?:\([^)
]*\))?`;
  const RUN = new RegExp(`(?:${TOKEN_SRC})(?:(?:,\\s+(?:and\\s+)?|\\s+and\\s+)(?:${TOKEN_SRC}))*`, 'g');

  function bodyStart(text) {
    const m = String(text).match(/^\s*---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
    return m ? m[0].length : 0;
  }

  function isCocktailText(text) {
    return /^\s*(?:>>\s*)?type\s*:\s*["']?cocktail["']?\s*$/mi.test(String(text || ''));
  }

  function readBraces(inner) {
    const fixed = inner.startsWith('=');
    const raw = fixed ? inner.slice(1) : inner;
    const i = raw.indexOf('%');
    return { fixed, qty: (i === -1 ? raw : raw.slice(0, i)).trim(), unit: i === -1 ? '' : raw.slice(i + 1).trim() };
  }

  function tokensOf(text) {
    const start = bodyStart(text);
    const body = String(text).slice(start);
    const out = [];
    for (const m of body.matchAll(TOKEN)) {
      const { fixed, qty, unit } = readBraces(m[3]);
      out.push({ start: start + m.index, end: start + m.index + m[0].length, prefix: m[1], name: m[2].trim(), qty, unit, fixed, note: m[4] ?? null });
    }
    return out;
  }

  // The pour list: each name's first token (a repeat with @& isn't a row).
  function specRows(text) {
    const seen = new Set();
    return tokensOf(text).filter((t) => t.prefix !== '&' && !seen.has(lower(t.name)) && seen.add(lower(t.name)));
  }

  function tokenText({ prefix = '', name, qty = '', unit = '', fixed = false, note = null }) {
    const braces = unit === 'top' ? 'top' : `${fixed ? '=' : ''}${qty}${unit ? `%${unit}` : ''}`;
    return `@${prefix}${name}{${unit === 'top' ? braces : qty || unit ? braces : ''}}${note ? `(${note})` : ''}`;
  }

  function listText(items) {
    if (items.length <= 1) return items.join('');
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
  }

  // The list ("run") a token is in: [start, end, its tokens].
  function runOf(text, token) {
    const start = bodyStart(text);
    const body = String(text).slice(start);
    for (const m of body.matchAll(RUN)) {
      const from = start + m.index;
      const to = from + m[0].length;
      if (token.start >= from && token.end <= to) return { from, to, tokens: tokensOf(text).filter((t) => t.start >= from && t.end <= to) };
    }
    return { from: token.start, to: token.end, tokens: [token] };
  }

  function rebuildRun(text, run, tokens) {
    return String(text).slice(0, run.from) + listText(tokens.map(tokenText)) + String(text).slice(run.to);
  }

  const DRINK_VERB = { shaken: 'Shake', stirred: 'Stir', built: 'Build', blended: 'Blend', swizzled: 'Swizzle', thrown: 'Throw' };

  const edit = {
    // Change row i's amount, unit, name or note; a new name renames every use.
    set(text, i, change) {
      const row = specRows(text)[i];
      if (!row) return text;
      const next = { ...row, ...change };
      if (next.unit === 'top') next.qty = '';
      let out = String(text);
      const uses = change.name !== undefined && lower(change.name) !== lower(row.name)
        ? tokensOf(out).filter((t) => lower(t.name) === lower(row.name)) : [row];
      for (const t of uses.sort((a, b) => b.start - a.start)) {
        const replacement = t === row || (t.start === row.start) ? next : { ...t, name: next.name };
        out = out.slice(0, t.start) + tokenText(replacement) + out.slice(t.end);
      }
      return out;
    },
    remove(text, i) {
      const row = specRows(text)[i];
      if (!row) return text;
      const run = runOf(text, row);
      return rebuildRun(text, run, run.tokens.filter((t) => t.start !== row.start));
    },
    // Swap row i with the one before (-1) or after (+1), within its list.
    move(text, i, dir) {
      const rows = specRows(text);
      const row = rows[i];
      if (!row) return text;
      const run = runOf(text, row);
      const at = run.tokens.findIndex((t) => t.start === row.start);
      const to = at + dir;
      if (to < 0 || to >= run.tokens.length) return text;
      const tokens = [...run.tokens];
      [tokens[at], tokens[to]] = [tokens[to], tokens[at]];
      return rebuildRun(text, run, tokens);
    },
    canMove(text, i, dir) {
      const row = specRows(text)[i];
      if (!row) return false;
      const run = runOf(text, row);
      const at = run.tokens.findIndex((t) => t.start === row.start);
      return at + dir >= 0 && at + dir < run.tokens.length;
    },
    // Add to the end of the longest list; with none, a first step.
    add(text, ingredient, methodKey = null) {
      const token = { prefix: '', note: null, fixed: false, ...ingredient };
      const rows = specRows(text);
      if (rows.length) {
        const runs = rows.map((r) => runOf(text, r));
        const run = runs.reduce((best, r) => (r.tokens.length > best.tokens.length ? r : best), runs[0]);
        return rebuildRun(text, run, [...run.tokens, token]);
      }
      const verb = DRINK_VERB[methodKey] || 'Add';
      const source = String(text).replace(/\s*$/, '');
      return `${source}${source ? '\n\n' : ''}${verb} ${tokenText(token)}${methodKey === 'shaken' || methodKey === 'stirred' ? ' with ice' : ''}.\n`;
    },
  };

  return {
    rows: specRows, edit, isCocktailText, tokenText,
    metricDisplay, displayText, serviceSentence, garnishText, pourRows, pourListHtml, numbersHtml, sourcesHtml,
    sheetHtml, cardHtml, numbersSentence, specLineHtml, editFigures, setOnFiguresSaved, balanceOf, balanceChartHtml,
  };
})();

if (typeof globalThis !== 'undefined') globalThis.Drinks = Drinks;
