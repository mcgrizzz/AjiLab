// Client-side Cooklang renderer
// Takes parsed recipe JSON from the server and renders HTML

const CL = {
  // Render the full ingredient list with scaling
  renderIngredients(ingredients, scale = 1, options = {}) {
    if (!ingredients || ingredients.length === 0) {
      return '<p class="text-muted">No ingredients listed.</p>';
    }
    const recipeScale = scale;
    const rows = ingredients.map(ing => {
      // `{=…}` amounts are fixed: they read the same at any scale.
      const scale = ing.fixed ? 1 : recipeScale;
      const rawQty = ing.quantity !== '' && ing.quantity !== null && ing.quantity !== undefined;
      const isFrac = rawQty && /[\/⅛¼⅓⅜½⅝⅔¾⅞]/.test(String(ing.quantity));
      const qty = rawQty ? scaleQty(ing.quantity, scale, isFrac) : '';
      const unit = ing.units || '';
      // options.units: reader's unit preferences (viewer/print only).
      const presented = rawQty ? presentAmount(ing.quantity, unit, scale, options.units, ing.name) : null;
      const qtyStr = presented ? presented.text : (qty ? `${qty}${unit ? ' ' + unit : ''}` : unit || '');
      // disableScale: cook log context — click-to-scale doesn't apply (cook log
      // is fixed at scale 1) and the input-box-never-closes UX is a known dead
      // end. Suppress the data-orig handler entirely.
      const canScale = rawQty && !isNaN(parseFloat(String(ing.quantity))) && !options.disableScale;
      const token = rawQty && options.resolveIngredientToken ? options.resolveIngredientToken(ing) : null;
      const isSelectable = !!token;
      const writtenHint = presented?.converted ? `${composeAmount(scaleQty(ing.quantity, scale, isFrac), unit)} as written. ` : '';
      const scaleHint = options.units
        ? 'Change units, or scale the recipe to this ingredient'
        : 'Click to scale recipe by this ingredient';
      const actionAttr = isSelectable
        ? ` data-draft-token-id="${escHtml(token.id)}" onclick="RecipeView.selectDraftQuantity('${escHtml(token.id)}', this)"`
        : (canScale
          ? ` data-orig="${escHtml(String(ing.quantity))}" data-unit="${escHtml(unit)}" data-shown-unit="${escHtml(presented ? presented.unit : unit)}" data-name="${escHtml(ing.name || '')}" onclick="RecipeView.editIngredientQty(this)" title="${escHtml(writtenHint + scaleHint)}"`
          : '');
      const nameHtml = renderIngredientName(ing);
      const noteHtml = ing.note ? ` <span class="ing-note">(${proseHtml(ing.note, options.temperatureUnit)})</span>` : '';
      const optionalHtml = ing.optional ? ' <span class="ing-optional">(optional)</span>' : '';
      const itemCls = ing.optional ? 'ingredient-item ingredient-item-optional' : 'ingredient-item';
      // Cook-log diff overlay: when the summary annotation attached source_*
      // fields, render `(was → now)` in place of the standalone qty.
      const wasLabel = hasSourceDiff(ing)
        ? composeAmount(ing.source_quantity, ing.source_units, ing.source_range)
        : '';
      const qtyHtml = wasLabel
        ? `<span class="ing-qty ing-qty-modified"><span class="s-amt-was">${escHtml(wasLabel)}</span> <span class="s-amt-arrow">→</span> <span class="s-amt-modified">${escHtml(qtyStr)}</span></span>`
        : (canScale && !isSelectable
          // A real button so the amount popover is reachable by keyboard.
          ? `<button type="button" class="ing-qty ing-qty-editable"${actionAttr}>${amountHtml(qtyStr)}</button>`
          : `<span class="ing-qty${isSelectable ? ' ing-qty-selectable' : ''}"${actionAttr}>${amountHtml(qtyStr)}</span>`);
      return { itemCls, qtyHtml, hasAmount: !!(qtyStr || wasLabel), rest: `${nameHtml}${noteHtml}${optionalHtml}` };
    });
    // With no amount anywhere in the list (salt, pepper, herbs: `@salt{}`),
    // an amount column would only push the names in, so there is none. With
    // some, it stays and keeps the names in a line.
    const measured = rows.some(row => row.hasAmount);
    const items = rows.map(row => `<li class="${row.itemCls}">
        ${measured ? row.qtyHtml : ''}
        ${row.rest}
      </li>`).join('');
    return `<ul class="ingredient-list${measured ? '' : ' ingredient-list-unmeasured'}">${items}</ul>`;
  },

  renderIngredientSummary(summary, scale = 1, options = {}) {
    const mode = options.mode === 'sectioned' ? 'sectioned' : 'flat';
    if (mode !== 'sectioned' || !summary?.has_multiple_sections) {
      return this.renderIngredients(summary?.flat || [], scale, options);
    }
    const sections = (summary.sections || [])
      .filter(section => Array.isArray(section.ingredients) && section.ingredients.length > 0);
    if (!sections.length) {
      return this.renderIngredients(summary?.flat || [], scale, options);
    }
    const hasNamedSections = sections.some(section => !!section.name);
    const rendered = sections.map(section => {
      const heading = ingredientSummaryLabel(section.name, hasNamedSections);
      return `<div class="ingredient-summary-section">
        ${heading ? `<div class="ingredient-summary-section-title">${escHtml(heading)}</div>` : ''}
        ${this.renderIngredients(section.ingredients || [], scale, options)}
      </div>`;
    }).join('');
    return `<div class="ingredient-summary ingredient-summary-sectioned">${rendered}</div>`;
  },

  // Render steps with highlighted inline tokens
  renderSteps(steps, scale = 1, metadata = {}, showAmounts = false, options = {}) {
    if (!steps || steps.length === 0) {
      return '<p class="text-muted">No steps listed.</p>';
    }
    const metaKeys = Object.keys(metadata || {}).map(k => k.toLowerCase());
    const knownMeta = ['title','source','author','servings','description','category','cuisine','yield','tags','prep time','cook time','total time','url','image'];
    const items = steps.map((step) => {
      if (step.length === 1 && step[0]?.type === 'comment') {
        return `<li class="step-comment">${renderTextWithBreaks(step[0].value || '', options.temperatureUnit)}</li>`;
      }
      const plainText = getPlainTextStepText(step);
      if (plainText !== null) {
        if (/^\s*=\s+/.test(plainText)) {
          const sectionId = step?.[0]?.section_id;
          const sectionAttr = sectionId ? ` data-section-id="${escHtml(sectionId)}"` : '';
          const sectionName = proseHtml(plainText.replace(/^\s*=\s+/, ''), options.temperatureUnit);
          return `<li class="step-section"${sectionAttr}><span class="step-section-name">${sectionName}</span></li>`;
        }
        if (/^\s*(>\s|--\s?)/.test(plainText)) {
          return `<li class="step-comment">${escHtml(plainText.replace(/^\s*(>\s+|--\s*)/, ''))}</li>`;
        }
        const mm = plainText.match(/^\s*([a-zA-Z][a-zA-Z0-9 _.-]*):\s/);
        if (mm) {
          const key = mm[1].trim().toLowerCase();
          // metric.* keys are stripped by the parser layer; this is a defensive
          // catch so a leftover `metric.foo: ...` line can never render as text.
          if (metaKeys.includes(key) || knownMeta.includes(key) || key.startsWith('metric.')) return '';
        }
      }
      const renderToken = (token) => {
        if (typeof token === 'string') return escHtml(token);
        switch (token.type) {
          case 'ingredient': {
            const prepRef = buildPrepReferenceAttrs(token);
            const amtHtml = ingredientAmountHtml(token, token.fixed ? 1 : scale, showAmounts, options.units);
            const noteHtml = componentNoteHtml(token, options.temperatureUnit);
            const optHtml = token.optional ? ' <span class="s-component-optional">(optional)</span>' : '';
            if (token.recipe_reference) {
              return renderRecipeReferenceChip(token) + amtHtml + noteHtml + optHtml;
            }
            if (prepRef) {
              return `<span class="s-ingredient s-ingredient-prep-ref${token.optional ? ' s-ingredient-optional' : ''}"${prepRef.attrs} title="${escHtml(prepRef.title)}"><span class="s-prep-arrow" aria-hidden="true">↩</span>${escHtml(token.name)}${amtHtml}</span>${noteHtml}${optHtml}`;
            }
            return `<span class="s-ingredient${token.optional ? ' s-ingredient-optional' : ''}">${escHtml(token.name)}${amtHtml}</span>${noteHtml}${optHtml}`;
          }
          case 'cookware': {
            const noteHtml = componentNoteHtml(token, options.temperatureUnit);
            return `<span class="s-cookware">${escHtml(token.name)}</span>${noteHtml}`;
          }
          case 'timer': {
            const matchedToken = token.quantity && options.resolveTimerToken ? options.resolveTimerToken(token) : null;
            const hasQty = token.quantity !== '' && token.quantity != null;
            const attr = matchedToken
              ? ` data-draft-token-id="${escHtml(matchedToken.id)}" onclick="RecipeView.selectDraftQuantity('${escHtml(matchedToken.id)}', this)"`
              : '';
            // options.timers (Overview): the chip is a button that starts a timer.
            if (options.timers && hasQty && !matchedToken) {
              const range = token.range || {};
              const data = ` data-qty="${escHtml(String(token.quantity))}" data-units="${escHtml(token.units || '')}" data-min="${escHtml(String(range.min ?? ''))}" data-max="${escHtml(String(range.max ?? ''))}" data-value="${escHtml(token.value)}"`;
              return `<button type="button" class="s-timer s-timer-start"${data} onclick="Timers.startFromChip(this)" title="Start a ${escHtml(token.value)} timer">⏱ ${escHtml(token.value)}</button>`;
            }
            const timerHtml = `<span class="s-timer${matchedToken ? ' draft-token-selectable' : ''}${hasSourceDiff(token) ? ' s-amt-modified' : ''}"${attr}>⏱ ${escHtml(token.value)}</span>`;
            return valueWithSource(token, timerHtml);
          }
          case 'inlineQuantity': {
            const isTemp = /^°?[FCfc]$|fahrenheit|celsius/i.test(token.units || '');
            const cls = isTemp ? 's-temp' : 's-quantity';
            const matchedToken = token.quantity && options.resolveInlineQuantityToken ? options.resolveInlineQuantityToken(token) : null;
            const value = isTemp
              ? formatInlineTemperatureToken(token, options.temperatureUnit)
              : escHtml(token.value);
            const modCls = hasSourceDiff(token) ? ' s-amt-modified' : '';
            const attr = matchedToken
              ? ` data-draft-token-id="${escHtml(matchedToken.id)}" onclick="RecipeView.selectDraftQuantity('${escHtml(matchedToken.id)}', this)"`
              : '';
            const inlineHtml = `<span class="${cls}${matchedToken ? ' draft-token-selectable' : ''}${modCls}"${attr}>${value}</span>`;
            return valueWithSource(token, inlineHtml, isTemp ? options.temperatureUnit : null);
          }
          case 'text':
          case 'comment':
            return renderTextWithBreaks(token.value, options.temperatureUnit);
          default:
            return escHtml(token.value || '');
        }
      };
      // Punctuation straight after a chip is drawn snug against it (the
      // chip's padding would read as a space: "bowl ."). Browsers don't
      // start a line with it, except after a button (the Overview's
      // timers): a timer and the punctuation after it wrap as one. Timers
      // are short; other chips may still break.
      const tokens = step.slice();
      const parts = [];
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const next = tokens[i + 1];
        const chip = token && typeof token === 'object' && token.type !== 'text' && token.type !== 'comment' && !token.note;
        const punct = chip && next?.type === 'text' ? /^[,.;:!?)\]…]+/.exec(next.value || '') : null;
        if (punct) {
          const mark = `<span class="s-punct">${escHtml(punct[0])}</span>`;
          parts.push(token.type === 'timer' ? `<span class="s-glue">${renderToken(token)}${mark}</span>` : renderToken(token) + mark);
          tokens[i + 1] = { ...next, value: next.value.slice(punct[0].length) };
        } else {
          parts.push(renderToken(token));
        }
      }
      const html = parts.join('');
      const stepId = getRenderedStepId(step);
      const deviation = getStepDeviation(step);
      const isModified = !deviation && stepHasModification(step);
      const deviationClass = deviation
        ? ` step-deviation step-deviation-${deviation}`
        : (isModified ? ' step-modified' : '');
      const badge = deviation
        ? `<span class="step-deviation-badge step-deviation-badge-${deviation}">${DEVIATION_LABELS[deviation]}</span>`
        : '';
      const bodyHtml = deviation ? `<span class="step-text-body">${html}</span>` : html;
      const dataAttrs = stepId ? ` data-step-id="${escHtml(stepId)}"` : '';
      return `<li class="step-item${deviationClass}"${dataAttrs}><span class="step-num"></span><span class="step-text">${badge}${bodyHtml}</span></li>`;
    }).filter(s => s !== '').join('');
    return `<ol class="step-list">${items}</ol>`;
  },

  renderMetrics(metrics) {
    if (!Array.isArray(metrics) || metrics.length === 0) return '';
    // Hidden metrics still parse and compute (so later metrics can reference
    // them) but stay out of the chip strip.
    const visible = metrics.filter((m) => !m.hidden);
    if (visible.length === 0) return '';
    const chips = visible.map((m) => {
      const safeName = escHtml(m.name);
      if (m.error) {
        const tip = escHtml(m.error);
        return `<span class="metric-chip metric-chip-error" title="${tip}"><span class="metric-name">${safeName}</span> <span class="metric-icon" aria-hidden="true">⚠</span></span>`;
      }
      const tip = m.formula ? escHtml(`${m.formula}${m.format_unit ? ' | ' + m.format_unit : ''}`) : '';
      const shown = typeof Drinks !== 'undefined' ? Drinks.metricDisplay(m) : m.display;
      return `<span class="metric-chip"${tip ? ` title="${tip}"` : ''}><span class="metric-name">${safeName}</span> <span class="metric-value">${escHtml(shown || '')}</span></span>`;
    }).join('');
    return `<div class="recipe-metrics">${chips}</div>`;
  },

  renderCookware(cookwares) {
    if (!cookwares || cookwares.length === 0) return '';
    const seen = new Set();
    const unique = [];
    for (const c of cookwares) {
      const key = String(c || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unique.push(c);
    }
    if (unique.length === 0) return '';
    const chips = unique.map(c => `<span class="cookware-chip">${escHtml(c)}</span>`).join('');
    return `<div class="cookware-list">${chips}</div>`;
  },
};

const StepHoverCtrl = {
  activeTarget: null,

  enter(el) {
    this.clear();
    const target = resolvePrepRefTarget(el);
    if (!target) return;
    target.classList.add('step-item-ref-highlight');
    el.classList.add('s-ingredient-ref-active');
    this.activeTarget = { target, el };
  },

  leave() {
    this.clear();
  },

  clear() {
    if (!this.activeTarget) return;
    this.activeTarget.target?.classList.remove('step-item-ref-highlight');
    this.activeTarget.el?.classList.remove('s-ingredient-ref-active');
    this.activeTarget = null;
  },

  jump(el) {
    const target = resolvePrepRefTarget(el);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('step-item-ref-flash');
    setTimeout(() => target.classList.remove('step-item-ref-flash'), 1200);
  },
};

function resolvePrepRefTarget(el) {
  const stepId = el?.dataset?.refStepId;
  const sectionId = el?.dataset?.refSectionId;
  if (!stepId && !sectionId) return null;
  const list = el.closest('.step-list');
  if (!list) return null;
  return stepId
    ? list.querySelector(`.step-item[data-step-id="${cssEscape(stepId)}"]`)
    : list.querySelector(`.step-section[data-section-id="${cssEscape(sectionId)}"]`);
}

function buildPrepReferenceAttrs(token) {
  if (token.reference_target === 'step' && token.reference_step_id) {
    const stepNum = token.reference_step_number;
    const label = stepNum ? `step ${stepNum}` : 'an earlier step';
    return {
      label,
      title: `From ${label}`,
      attrs: ` data-ref-step-id="${escHtml(token.reference_step_id)}"`
        + ` onmouseenter="StepHoverCtrl.enter(this)"`
        + ` onmouseleave="StepHoverCtrl.leave(this)"`
        + ` onclick="StepHoverCtrl.jump(this)"`,
    };
  }
  if (token.reference_target === 'section' && token.reference_section_id) {
    const name = token.reference_section_name;
    const label = name ? name : 'an earlier section';
    return {
      label,
      title: `From ${label}`,
      attrs: ` data-ref-section-id="${escHtml(token.reference_section_id)}"`
        + ` onmouseenter="StepHoverCtrl.enter(this)"`
        + ` onmouseleave="StepHoverCtrl.leave(this)"`
        + ` onclick="StepHoverCtrl.jump(this)"`,
    };
  }
  return null;
}

// ── Utilities ──────────────────────────────────────────────────────────────────
// Escape an amount for HTML and wrap vulgar fractions (⅛, ⅜, ⅔…) so CSS can
// draw them larger — at mono/small sizes they're hard to tell apart.
// "4¼ cups" → the number, then the unit in its own span (drawn lighter).
function amountHtml(text) {
  const frac = (s) => escHtml(s).replace(/[⅛¼⅓⅜½⅝⅔¾⅞]/g, (glyph) => `<span class="qty-frac">${glyph}</span>`);
  const m = /^([\d.,/⅛¼⅓⅜½⅝⅔¾⅞–\s-]*?[\d⅛¼⅓⅜½⅝⅔¾⅞])\s*([^\d\s.,/⅛¼⅓⅜½⅝⅔¾⅞–-].*)$/.exec(String(text ?? ''));
  return m ? `${frac(m[1])} <span class="qty-unit">${frac(m[2])}</span>` : frac(text);
}

function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function scaleQty(qty, factor, useFractions = false) {
  if (factor === 1) return String(qty);
  const str = String(qty);
  // Ranges like "1-2" or "200-300": scale both endpoints independently so
  // "200-300 g" at 2× becomes "400-600 g" instead of "400 g".
  const rangeMatch = str.match(/^\s*(\d+(?:\.\d+)?)\s*([-–])\s*(\d+(?:\.\d+)?)\s*$/);
  if (rangeMatch) {
    const a = scaleSingleNumber(rangeMatch[1], factor, useFractions);
    const b = scaleSingleNumber(rangeMatch[3], factor, useFractions);
    return `${a}${rangeMatch[2]}${b}`;
  }
  return scaleSingleNumber(str, factor, useFractions);
}

function scaleSingleNumber(qty, factor, useFractions) {
  const n = parseFloat(qty);
  if (isNaN(n)) return String(qty);
  const scaled = n * factor;
  if (scaled === Math.floor(scaled)) return String(scaled);
  if (useFractions) {
    const frac = scaled % 1;
    const fracs = [[1/8,'⅛'],[1/4,'¼'],[1/3,'⅓'],[3/8,'⅜'],[1/2,'½'],[5/8,'⅝'],[2/3,'⅔'],[3/4,'¾'],[7/8,'⅞']];
    for (const [v, s] of fracs) {
      if (Math.abs(frac - v) < 0.03) {
        return scaled < 1 ? s : `${Math.floor(scaled)}${s}`;
      }
    }
  }
  return scaled.toFixed(2).replace(/\.?0+$/, '');
}

function renderTextWithBreaks(text, preferredUnit) {
  // Cooklang explicit line break: backslash at EOL — the parser strips the
  // backslash but preserves the newline. Implicit line breaks inside a step
  // are folded to spaces by the parser, so any \n that reaches us is a
  // forced break.
  return String(text || '')
    .split(/\r?\n/)
    .map(part => highlightTemps(part, preferredUnit))
    .join('<br>');
}

// Words with a temperature in them (a note, a section name): shown in the
// reader's unit when we know it, as written when we don't.
function proseHtml(text, preferredUnit) {
  return preferredUnit ? highlightTemps(text, preferredUnit) : escHtml(text);
}

function highlightTemps(text, preferredUnit = 'F') {
  const pattern = /(\d+(?:\.\d+)?)(?:\s*([-–])\s*(\d+(?:\.\d+)?))?\s*(°\s*)?(degrees?\s+)?([FCfc]|fahrenheit|celsius)\b/gi;
  let html = '';
  let lastIndex = 0;
  let match = pattern.exec(text);
  while (match) {
    html += escHtml(text.slice(lastIndex, match.index));
    html += `<span class="s-temp">${formatMatchedTemperature(match, preferredUnit)}</span>`;
    lastIndex = match.index + match[0].length;
    match = pattern.exec(text);
  }
  html += escHtml(text.slice(lastIndex));
  return html;
}

function formatInlineTemperatureToken(token, preferredUnit = 'F') {
  const canonical = canonicalTemperatureUnit(token.units);
  if (!canonical || preferredUnit === canonical) {
    return escHtml(token.value);
  }
  // Range temps (`^{23-25%C}`): convert both endpoints. parseFloat on the
  // conversion path below would otherwise read only the first number ("23")
  // and drop the rest of the range.
  const range = token.range;
  if (range && Number.isFinite(range.min) && Number.isFinite(range.max)) {
    const min = formatTemperatureNumber(convertTemperatureValue(range.min, canonical, preferredUnit), preferredUnit);
    const max = formatTemperatureNumber(convertTemperatureValue(range.max, canonical, preferredUnit), preferredUnit);
    return escHtml(`${min}-${max}°${preferredUnit}`);
  }
  const numeric = parseFloat(token.quantity);
  if (!Number.isFinite(numeric)) return escHtml(token.value);
  return escHtml(formatTemperatureValue(convertTemperatureValue(numeric, canonical, preferredUnit), preferredUnit));
}

function formatMatchedTemperature(match, preferredUnit = 'F') {
  const startValue = parseFloat(match[1]);
  const endValue = match[3] ? parseFloat(match[3]) : null;
  const separator = match[2] || '-';
  const sourceUnit = canonicalTemperatureUnit(match[6]);
  if (!sourceUnit || !Number.isFinite(startValue)) return escHtml(match[0]);
  const targetUnit = preferredUnit === 'C' ? 'C' : 'F';
  // Rounded only when converted: "233°C" written stays 233.
  const into = sourceUnit === targetUnit ? null : targetUnit;
  const first = formatTemperatureNumber(convertTemperatureValue(startValue, sourceUnit, targetUnit), into);
  if (endValue === null || !Number.isFinite(endValue)) {
    return escHtml(`${first}°${targetUnit}`);
  }
  const second = formatTemperatureNumber(convertTemperatureValue(endValue, sourceUnit, targetUnit), into);
  return escHtml(`${first}${separator}${second}°${targetUnit}`);
}

function canonicalTemperatureUnit(unit) {
  const raw = String(unit || '').trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'c' || raw === '°c' || raw === 'celsius') return 'C';
  if (raw === 'f' || raw === '°f' || raw === 'fahrenheit') return 'F';
  return null;
}

function convertTemperatureValue(value, fromUnit, toUnit) {
  if (fromUnit === toUnit) return value;
  if (fromUnit === 'C' && toUnit === 'F') return (value * 9 / 5) + 32;
  if (fromUnit === 'F' && toUnit === 'C') return (value - 32) * 5 / 9;
  return value;
}

// unit: the value was converted into it, so it's rounded the reader's way.
function formatTemperatureNumber(value, unit = null) {
  if (unit) return Units.roundTemperature(value, unit);
  const rounded = Math.abs(value - Math.round(value)) < 0.05
    ? Math.round(value)
    : Number(value.toFixed(1));
  return String(rounded).replace(/\.0$/, '');
}

function formatTemperatureValue(value, unit) {
  return `${formatTemperatureNumber(value, unit)}°${unit}`;
}

function ingredientSummaryLabel(name, hasNamedSections) {
  if (name) return name;
  return hasNamedSections ? 'General' : '';
}

function getRenderedStepId(step) {
  for (const token of step || []) {
    if (typeof token === 'string') continue;
    if (token?.step_id) return token.step_id;
  }
  return null;
}

const DEVIATION_LABELS = {
  added: '+ Added',
  skipped: '– Skipped',
};

// Cook log diff overlay: when annotateCookLogDiff has attached source_*
// fields to a token (because the cook log value differs from the paired
// source recipe value), the renderer shows an inline `(from → to)` display
// where the standalone value would otherwise be.
function hasSourceDiff(token) {
  return token
    && (token.source_quantity !== undefined
        || token.source_units !== undefined
        || token.source_value !== undefined
        || token.source_range !== undefined);
}

// Compose `qty units` from raw quantity + units, handling ranges and empties.
function composeAmount(quantity, units, range) {
  if (range && Number.isFinite(range.min) && Number.isFinite(range.max)) {
    const q = range.min === range.max ? String(range.min) : `${range.min}-${range.max}`;
    return `${q}${units ? ' ' + units : ''}`.trim();
  }
  const q = quantity != null && quantity !== '' ? String(quantity) : '';
  const u = units || '';
  if (!q && !u) return '';
  return `${q}${u ? ' ' + u : ''}`.trim();
}

function ingredientSourceAmount(token) {
  return composeAmount(token.source_quantity, token.source_units, token.source_range);
}

// Unit-preference-aware amount (see units.js), or null to render as written.
function presentAmount(quantity, units, scale, unitView, name) {
  if (!unitView || typeof Units === 'undefined') return null;
  return Units.present(quantity, units, scale, unitView, name);
}

function ingredientLogAmount(token, scale, unitView = null) {
  if (token.quantity === undefined || token.quantity === null || token.quantity === '') return '';
  const presented = presentAmount(token.quantity, token.units, scale, unitView, token.name);
  if (presented) return presented.text;
  const isFrac = /[\/⅛¼⅓⅜½⅝⅔¾⅞]/.test(String(token.quantity));
  const q = scaleQty(token.quantity, scale, isFrac);
  return `${q}${token.units ? ' ' + token.units : ''}`;
}

// Render a `(from → to)` inline arrow when the token has a diff, otherwise
// just `(now)`. Returns '' when neither side has anything to show.
function ingredientAmountHtml(token, scale, showAmounts, unitView = null) {
  if (!showAmounts) return '';
  // Cook-log diffs compare raw recipe amounts; don't convert those.
  const now = ingredientLogAmount(token, scale, hasSourceDiff(token) ? null : unitView);
  if (!hasSourceDiff(token)) {
    return now ? ` <span class="s-ing-amt"> (${amountHtml(now)})</span>` : '';
  }
  const was = ingredientSourceAmount(token);
  if (!was && !now) return '';
  if (!was) return ` <span class="s-ing-amt s-amt-modified"> (${escHtml(now)})</span>`;
  if (!now) return ` <span class="s-ing-amt s-amt-modified"> (${escHtml(was)} → —)</span>`;
  return ` <span class="s-ing-amt s-amt-modified"> (${escHtml(was)} → ${escHtml(now)})</span>`;
}

// Suffix arrow for tokens whose own .value is the formatted display string
// (timer, inline quantity). Returns ` → was-value` HTML or ''.
function valueArrowSuffix(token) {
  if (!hasSourceDiff(token)) return '';
  const was = token.source_value != null && token.source_value !== ''
    ? String(token.source_value)
    : composeAmount(token.source_quantity, token.source_units, token.source_range);
  if (!was) return '';
  return ` <span class="s-amt-arrow">→</span> <span class="s-amt-was">${escHtml(was)}</span>`;
}

// Inverse: from→to display where from = source, to = current value. Used by
// timer / inline so the reading order matches the ingredient amount style.
// An ingredient's or cookware's note, " (at 90-95°F)": a value written in
// it with ^{…} / %{…} (note_values) is drawn like one in the step, in the
// reader's temperature unit, with "was → now" on a cook that changed it.
function componentNoteHtml(token, preferredUnit) {
  if (!token?.note) return '';
  const inner = Array.isArray(token.note_parts)
    ? token.note_parts.map((part) => {
      if (typeof part !== 'number') return proseHtml(part, preferredUnit);
      const value = token.note_values?.[part];
      if (!value) return '';
      const isTemp = canonicalTemperatureUnit(value.units);
      const html = isTemp
        ? `<span class="s-temp">${formatInlineTemperatureToken(value, preferredUnit)}</span>`
        : `<span class="s-quantity">${escHtml(value.value)}</span>`;
      return valueWithSource(value, html, isTemp ? preferredUnit : null);
    }).join('')
    : proseHtml(token.note, preferredUnit);
  // Snug against a value that ends the note: "(at 90°F)", not "(at 90°F )".
  const endsWithValue = Array.isArray(token.note_parts) && typeof token.note_parts.at(-1) === 'number';
  return ` <span class="s-component-note">(${inner}${endsWithValue ? '<span class="s-punct">)</span>' : ')'}</span>`;
}

// tempUnit: a temperature's "was" is shown in the reader's unit, as its
// value is.
function valueWithSource(token, currentHtml, tempUnit = null) {
  if (!hasSourceDiff(token)) return currentHtml;
  const was = token.source_value != null && token.source_value !== ''
    ? String(token.source_value)
    : composeAmount(token.source_quantity, token.source_units, token.source_range);
  if (!was) return currentHtml;
  const wasHtml = tempUnit && token.source_quantity != null
    ? formatInlineTemperatureToken({ value: was, quantity: token.source_quantity, units: token.source_units ?? token.units, range: token.source_range }, tempUnit)
    : escHtml(was);
  return `<span class="s-amt-was">${wasHtml}</span> <span class="s-amt-arrow">→</span> ${currentHtml}`;
}

function stepHasModification(step) {
  for (const tok of step || []) {
    if (tok && typeof tok === 'object' && hasSourceDiff(tok)) return true;
  }
  return false;
}

function getStepDeviation(step) {
  for (const token of step || []) {
    if (typeof token === 'string') continue;
    if (token?.deviation) return token.deviation;
  }
  return null;
}

function getPlainTextStepText(step) {
  if (!Array.isArray(step) || step.length === 0) return null;
  let text = '';
  for (const token of step) {
    if (typeof token === 'string') {
      text += token;
      continue;
    }
    if (token?.type !== 'text') {
      return null;
    }
    text += token.value || '';
  }
  return text;
}

function cssEscape(value) {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(String(value));
  return String(value).replace(/["\\]/g, '\\$&');
}

function renderRecipeReferenceChip(refLike) {
  const res = refLike?.recipe_reference_resolution;
  const displayName = refLike?.name || '';
  const canonicalPath = refLike?.reference_path || '';
  const aliasProvided = displayName && canonicalPath && displayName !== canonicalPath;
  const aliasLabel = aliasProvided ? displayName : '';
  if (res && res.found && res.url) {
    const escUrl = escHtml(res.url);
    const jsUrl = String(res.url).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const pinSuffix = res.pinned && res.version_string
      ? ` <span class="ref-pin">@${escHtml(res.version_string)}</span>`
      : '';
    const label = aliasLabel || res.title || displayName || canonicalPath;
    return `<a class="ingredient-reference" href="${escUrl}" onclick="event.preventDefault(); Router.go('${jsUrl}')">${escHtml(label)}${pinSuffix}</a>`;
  }
  const brokenLabel = aliasLabel || displayName || canonicalPath || (res?.raw_path || '');
  return `<span class="ingredient-reference broken" title="Recipe not found">${escHtml(brokenLabel)}</span>`;
}

function renderIngredientName(ing) {
  if (ing?.recipe_reference) {
    return renderRecipeReferenceChip(ing);
  }
  return `<span class="ing-name">${escHtml(ing.name)}</span>`;
}
