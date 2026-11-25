// ── Drinks: a cocktail's spec card, numbers and balance chart ───────────────
// The server works the numbers out (src/cocktail/drink.ts) and hands them over
// as `parsed.drink`, and as metrics marked `drink`. This shows them: the spec
// (method, glass, ice, garnish, ratio), the volume in the reader's oz or ml,
// where each number comes from, and a chart of sugar against acid for this
// recipe's sheets.
const Drinks = (() => {
  const mid = (pair) => (pair[0] + pair[1]) / 2;
  const cap = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
  const pct = (v, digits = 1) => `${Number(v.toFixed(digits))}%`;

  // Both ends of a low/high pair, or one when they read alike.
  function span(low, high, format) {
    const a = format(Math.min(low, high));
    const b = format(Math.max(low, high));
    return a === b ? a : `${a}–${b}`;
  }

  // A metric as the reader sees it: a drink's volume in their oz or ml.
  function metricDisplay(m) {
    if (m?.drink !== 'volume' || m.error || !Number.isFinite(m.value)) return m?.display ?? null;
    const hi = m.range ? m.range.max : m.value;
    return span(m.value, hi, (v) => Units.drinkAmount(v, undefined, 'estimate'));
  }

  // Compare only has the text ("166 mL"): the same, read back.
  function displayText(text, drinkKind) {
    if (drinkKind !== 'volume' || !text) return text;
    const nums = String(text).match(/[\d.]+/g)?.map(Number);
    if (!nums?.length) return text;
    return span(nums[0], nums[nums.length - 1], (v) => Units.drinkAmount(v, undefined, 'estimate'));
  }

  function specFacts(drink) {
    const facts = [];
    if (drink.method) facts.push(['Method', cap(drink.method), drink.method_key ? null : 'Not a method AjiLab knows, so there is no dilution estimate.']);
    if (drink.glass) facts.push(['Glass', cap(drink.glass) + (drink.glass_ml ? ` (about ${Units.drinkAmount(drink.glass_ml, undefined, 'glass')})` : ''), null]);
    if (drink.ice) facts.push(['Ice', cap(drink.ice), null]);
    if (drink.garnish) facts.push(['Garnish', cap(drink.garnish), null]);
    return facts;
  }

  // "Shaken · Coupe · No ice · Lemon twist" (print).
  function specLineHtml(drink) {
    if (!drink) return '';
    const parts = specFacts(drink).map(([label, value]) => `<span><span class="drink-fact-label">${escHtml(label)}</span> ${escHtml(value)}</span>`);
    return parts.length ? `<div class="drink-spec-line">${parts.join('<span aria-hidden="true">·</span>')}</div>` : '';
  }

  function ratioHtml(drink) {
    if (!drink.ratio?.length) return '';
    return `<div class="drink-ratio" aria-label="Ratio">
      ${drink.ratio.map((r, i) => `${i ? '<span class="drink-ratio-colon" aria-hidden="true">:</span>' : ''}<span class="drink-ratio-part"><span class="drink-ratio-n">${escHtml(String(r.parts))}</span><span class="drink-ratio-name">${escHtml(r.name)}</span></span>`).join('')}
    </div>`;
  }

  // The finished drink against its glass, and the drink before ice.
  function volumeHtml(drink) {
    const { low, high } = drink;
    if (!low || !high) return '';
    const finished = span(low.final_volume_ml, high.final_volume_ml, (v) => Units.drinkAmount(v, undefined, 'estimate'));
    const before = span(low.volume_ml, high.volume_ml, (v) => Units.drinkAmount(v));
    const lines = [];
    if (low.dilution !== null) {
      lines.push(`${escHtml(before)} at ${escHtml(span(low.abv, high.abv, (v) => pct(v)))} ABV before ice. ${cap(drink.method_key)}, it takes on about ${escHtml(span(low.dilution * 100, high.dilution * 100, (v) => pct(v, 0)))} water: ${escHtml(finished)} finished.`);
    } else {
      lines.push(`${escHtml(before)}${drink.method_key ? `. There's no dilution estimate for ${escHtml(drink.method_key)} drinks, so the numbers are before ice.` : '. Without a method AjiLab knows, the numbers are before ice.'}`);
    }
    if (drink.glass_ml) {
      const glass = escHtml(drink.glass);
      lines.push(drink.overfull
        ? `<span class="drink-warn">More than a typical ${glass} comfortably holds (about ${escHtml(Units.drinkAmount(drink.glass_ml, undefined, 'glass'))}).</span>`
        : `Fits a typical ${glass} (about ${escHtml(Units.drinkAmount(drink.glass_ml, undefined, 'glass'))}).`);
    }
    return `<p class="drink-volume">${lines.join(' ')}</p>`;
  }

  // Where each number comes from: the typical values used, and what wasn't counted.
  function sourcesHtml(drink) {
    const rows = drink.ingredients.map((ing) => {
      const amount = ing.ml ? span(ing.ml[0], ing.ml[1], (v) => Units.drinkAmount(v)) : '';
      let counted;
      if (ing.measure === 'top') counted = 'Topped up: no amount, so not counted.';
      else if (ing.measure === 'rinse') counted = 'A rinse: poured out, not counted.';
      else if (!ing.ml) counted = 'No amount AjiLab can measure: not counted.';
      else if (!ing.profile) counted = `${amount}, counted as volume only: not in the table.`;
      else {
        const p = ing.profile;
        const bits = [p.abv ? `${p.abv}% ABV` : null, p.sugar ? `${p.sugar} g sugar` : null, p.acid ? `${p.acid} g acid` : null].filter(Boolean);
        counted = `${amount}, as ${ing.matched}${bits.length ? `: ${bits.join(', ')} per 100 ml` : ''}.`;
      }
      return `<tr><th scope="row">${escHtml(ing.name)}</th><td>${escHtml(counted)}</td></tr>`;
    }).join('');
    return `<details class="drink-sources">
      <summary>Where the numbers come from</summary>
      <table class="drink-sources-table"><tbody>${rows}</tbody></table>
      <p class="drink-sources-note">Published figures for a typical bottle of each kind (<a href="https://www.cocktailchemistrylab.com/calculator-ingredients" target="_blank" rel="noopener">Cocktail Chemistry's ingredient table</a>; spirits at 80 proof unless the name says 100 proof or bonded), not your bottles. Dilution follows Dave Arnold's fits for shaken and stirred drinks (<i>Liquid Intelligence</i>), from the ABV before ice.</p>
    </details>`;
  }

  function specCardHtml(drink) {
    if (!drink) return '';
    const facts = specFacts(drink);
    return `<section class="drink-card" aria-label="Spec">
      <div class="drink-card-main">
      <div class="section-head">Spec</div>
      ${facts.length ? `<dl class="drink-facts">${facts.map(([label, value, hint]) => `
        <div class="drink-fact"><dt>${escHtml(label)}</dt><dd${hint ? ` title="${escHtml(hint)}"` : ''}>${escHtml(value)}${hint ? ' <span class="drink-fact-hint" aria-hidden="true">?</span>' : ''}</dd></div>`).join('')}
      </dl>` : `<p class="text-muted drink-empty">Add <code>method:</code>, <code>glass:</code>, <code>ice:</code> and <code>garnish:</code> in the Editor.</p>`}
      ${ratioHtml(drink)}
      ${volumeHtml(drink)}
      ${drink.ingredients.length ? sourcesHtml(drink) : ''}
      </div>
      <div id="drink-balance" class="drink-balance"></div>
    </section>`;
  }

  // A sheet's finished sugar and acid (g per 100 ml), midway through any ranges.
  function balanceOf(drink) {
    if (!drink?.low || !drink?.high) return null;
    return { sugar: mid([drink.low.final_sugar, drink.high.final_sugar]), acid: mid([drink.low.final_acid, drink.high.final_acid]) };
  }

  // Sugar (x) against acid (y), one dot per sheet: { label, sugar, acid, current }.
  // The sheet on screen is the accent dot; the others are grey, each labelled.
  function balanceChartHtml(points) {
    const shown = points.filter((p) => p && Number.isFinite(p.sugar) && Number.isFinite(p.acid));
    if (!shown.length) return '';
    const W = 320, H = 200, L = 40, R = 12, T = 12, B = 34;
    const niceMax = (v, step) => Math.max(step, Math.ceil((v * 1.15) / step) * step);
    const xMax = niceMax(Math.max(10, ...shown.map((p) => p.sugar)), 2);
    const yMax = niceMax(Math.max(1, ...shown.map((p) => p.acid)), 0.25);
    const x = (v) => L + (v / xMax) * (W - L - R);
    const y = (v) => T + (1 - v / yMax) * (H - T - B);
    const xTicks = []; for (let v = 0; v <= xMax + 1e-9; v += xMax > 12 ? 4 : 2) xTicks.push(v);
    const yTicks = []; for (let v = 0; v <= yMax + 1e-9; v += yMax > 1.5 ? 0.5 : 0.25) yTicks.push(v);
    const grid = yTicks.map((v) => `<line class="drink-chart-grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="drink-chart-tick" x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${Number(v.toFixed(2))}</text>`).join('')
      + xTicks.map((v) => `<text class="drink-chart-tick" x="${x(v)}" y="${H - B + 14}" text-anchor="middle">${v}</text>`).join('');
    // Others first, so the current sheet draws on top.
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
      <figcaption class="drink-chart-title">Balance, finished drink</figcaption>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Sugar against acid for this recipe's sheets">
        ${grid}
        <line class="drink-chart-axis" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>
        <text class="drink-chart-axis-label" x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">Sugar, g per 100 ml</text>
        <text class="drink-chart-axis-label" transform="translate(11 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">Acid, g per 100 ml</text>
        ${dots}
      </svg>
      ${shown.length > 1 ? '' : '<p class="drink-chart-note">Other versions and open tests show here too, to compare.</p>'}
    </figure>`;
  }

  return { metricDisplay, displayText, specLineHtml, specCardHtml, balanceOf, balanceChartHtml };
})();

if (typeof globalThis !== 'undefined') globalThis.Drinks = Drinks;
