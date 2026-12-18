# PRISM — Project Guide for Claude Code

A browser-based probability **sampler & simulation** tool for undergraduate statistics
education, modeled on TinkerPlots. Single-page React app.

## Stack & commands
- **Vite + React 18** (no TypeScript, no Tailwind build step).
- `npm run dev` — start the dev server (hot reload).
- `npm run build` — production build to `dist/`.
- `npm run preview` — serve the production build locally.

The code was split out of the original monolithic `App.jsx` into `src/lib/` (pure helpers)
and `src/components/` (React components) during the Phase 0 module split. `App.jsx` (~580
lines) is now just the top-level `App` component: state, the sampler pipeline, the two
accumulation paths, and the layout that mounts the components below. It stays intentionally
dependency-light and self-contained (no chart lib, no state lib).

### Module map
- **`src/lib/`** (pure, no React)
  - `util.js` — `parseCSV`, `colKind` (num/cat/time detection), `toNum`,
    `parseTimeToMinutes`, `collapseCats`, `COLORS`, `uid`, …
  - `stats.js` — `quantile` (interpolating), `numericSummary`, `lsFit`, `ladFit` (exact LAD line), `computeStat`,
    `statLabel`, `FN_OPTS`, `NUMERIC_FNS`.
  - `sampling.js` — the **stage** model (`mkStage`/`toStages`/`migratePipeline`+`rekeyStats`/
    `rekeyStopRule`, `selectBranch`, `stageVarKind`/`stageOutcomes`), the shared draw helpers
    `makeDrawState` / `drawStacks` / `drawMixer` / `sampleSpinner` / `drawStageValue`, the
    run-until predicate `stopReached`, the non-animated `drawSample(pipeline, n, opts)` (batch
    path), the animated `runAnimatedSample` (per-run path), device factories
    `mkStacks`/`mkMixer`/`mkSpinner`, and `deviceVarKind` (classify a sampler var from its
    **declared outcomes**).
  - `share.js` — URL sharing (Task C/D): `encodeConfig`/`decodeConfig`/`checkHiddenPassword`/
    `shareURL`, lz-string compression, and the XOR password-veil helpers (not crypto-grade).
    **Size is the design constraint** — see "URL sharing" below for the compact v2 format.
  - `codegen.js` — parallel R/Python code generation (Task E): `generateCode(config, lang)`
    returns `{sampler, single, collect, inference, integrated}`, each an array of
    `{text, section}` lines. Reads the **same** specs the UI uses (stage outcomes, the
    `computeStat` fn semantics, `stopReached`) so code and tool never diverge. Emits one of
    **two shapes** (`isSimple`): the **compact** form (no fork, fixed n, every enabled stat
    single-column) draws each device as ONE vector — `sample(c(...),n)` / `pop.sample(n)`,
    multiple devices ⇒ multiple vectors — and inlines each statistic, no helper functions;
    the **split** form (forks, run-until, or multi-column stats like slope/group means) keeps
    the per-row `draw_one`/`draw_sample` decomposition those genuinely need (per-row drawing
    keeps columns row-aligned), then — like the compact path — computes each statistic inline
    (one line per stat over the drawn `df`, no `compute_stats` wrapper) and collects with a
    plain `for`-loop (not `lapply` / a list comprehension). The **single** + **collect** sections mirror the
    *tracked-stat table*: one entry per enabled stat (nothing until one is enabled), and the
    collect loop's `N` is `collectedCount` (samples collected so far, default 1000 before any).
    R is base R; Python is **pandas/numpy** (and **statsmodels** for regression). Python never
    emits `.values`: a group stat reads `sample.loc[sample["g"] == val, "v"]` (both paths), and
    when the compact path needs the per-sample `sample` frame (a group or regression stat) each
    device draw chains `.reset_index(drop=True)` so the separately drawn Series align row-for-row.
    Stat result names (`statId`) are `<fn>_<variable>[_<target>][_<group>]` (`mean_Die`,
    `prop_Die_6`, `mean_Score_A`). Target/group are **suffixes**, so they don't get `safeName`'s
    leading-digit `v` (only stand-alone names like stage vars need it), and App's `""` defaults
    for absent `target`/`condVar` add no suffix — both once produced a stray `_v` (`mean_Die_v`).
  - `scale.js` — `makeScale` (axis scale builder) + `stackDots` (tallest-column dot
    stacking). Shared by every plot.
  - `expr.js` — derived-statistic engine: `lexExpr`/`evalExpr`/`validateExpr`,
    `computeStatRow` (two-pass: plain stats then derived), `colLabel`/`exprLabel`,
    `aliasFor`.
  - `measure.js` — measurement-tool math: `clampVal`, `snapValue`/`snapMeasure` (snap a
    handle to dots/visible measures), `regions` (divider proportions), `makeBins` (numeric
    binning into nice equal-width intervals).
  - `styles.js` — shared style consts (`iSm`, `btnX`, `Sel`, …) plus the code-panel palette
    `CODE_SECTIONS` / `sectionColor` / `SHAPE_PATH` (Task E); `hooks.js` — `useContainerWidth`.
- **`src/components/`**
  - `plots.jsx` — `Plot` (the unified controls+body primitive), `EDAPlot`,
    `SampleResults`, `DistributionPlot`, `DataTable`/`CollectTable`, `CatCatGrid`,
    `SplitDotPlots`, `UniCatPlot`, the measurement overlays `DividerLines` / `RulerOverlay`
    / `ScatterRuler` / `RefLineOverlay` / `MeasureConnector`, plus the derived-statistic builder
    `DerivedBuilder`.
  - `devices.jsx` — `StageCard` (wraps a stage; renders forked branch sub-cards +
    `BranchConditionEditor`), `SpinnerDevice`, `StacksDevice`, `MixerDevice`, `DeviceCard`.
  - `code.jsx` — Task E UI: `CodeControls` (page-header off/R/Python + color-blind toggle),
    `CodeBox` (a panel with a white→section-color gradient header carrying the section symbol
    as a white watermark), `CodeBeside` (lays a tool's content next to its code box, stacking
    on narrow widths), and `CodeIntegrated` (the whole program as one script with the section
    symbol in a color-coded gutter where line numbers would go — see codegen's `genIntegrated`).
  - `ui.jsx` — small shared widgets (`Sel`, `InlineEdit`, `ReplacementToggle`, `ChkLabel`,
    `NumInput` — a number field whose last digit can be cleared without snapping back, …).

## Architecture (current)
The app has three workflow stages, top to bottom:
1. **Data & Exploratory Analysis (EDA)** — upload a CSV, auto-detect numeric vs.
   categorical columns, plot with toggleable stat overlays (boxplot, mean triangle,
   ±1 SD, LS line; cat×cat grid; cat×numeric split dot plots). Copy a column to paste
   into a sampler device.
2. **Sampler Pipeline** — a linear list of **stages**, each owning one output column and
   producing one variable per draw. A stage can be **forked** (conditional/branched on an
   upstream draw — see the stage model below). Animated sampling; "Repeat n" or "Run until"
   a stopping rule (variable n). A **Share** button encodes the whole sampler into a URL
   (optionally password-veiled), and a **Code** panel mirrors the simulation in R/Python.
3. **Sample Results** (raw draws) → **Collect Statistics** (sampling distribution over
   many repetitions). Sample Results mirrors the EDA layout (data table left, `Plot`
   right). Collect Statistics is **click-to-track**: any statistic whose number is
   *visible* on the Sample Results plot can be clicked to promote it into a tracked
   **column**; every draw appends a row. See "Sample Results & Collect Statistics" below.

### The stage model (forked / conditional sampler)
`pipeline` is a `Stage[]`. Each **stage** `{ id, type:"stage", varName, branches }` owns one
output column (the **stage id** is the column identity that rows, `varKinds`, tracked-stat
specs, and plots key on). A stage holds 1+ **branches** `{ id, condVar, condVal, device }`:
- `condVar===null` is the **default** branch (exactly one). It fires when no conditional
  branch matches, so an unconditional stage always runs (**convergence**).
- A conditional branch's `condVar` references an **upstream** stage id and `condVal` an
  outcome label; it may key off an already-forked stage (**nesting**). The upstream-only
  invariant is enforced in `movStage`/`remStage`/the branch editor.
- The inner `device` keeps the existing spinner/stacks/mixer shape verbatim — `mkSpinner`/
  `mkStacks`/`mkMixer` are reused, and each **branch device** keeps its own id (the
  without-replacement draw-state key, so per-branch pools never bleed — constraint #2).

Both draw paths resolve a stage through the **shared** `selectBranch(stage, row)` →
`drawStageValue` (first matching `(condVar,condVal)`, else default), building `row`
incrementally so a downstream branch sees upstream values in one pass (constraint #1 holds —
no third loop). `runAnimatedSample` animates only the selected branch and dims the others via
an `inactive` flag. `stageVarKind`/`stageOutcomes` classify a fork by the **union** of its
branch devices' declared outcomes.

### Run-until, sharing, hidden, and code (the latest wave)
- **Run until a condition** (`runMode` `"fixed"|"until"`, `stopRule {kind,stageId,value,n}`):
  only the **outer** per-sample loop changes — `until` keeps drawing rows until `stopReached`
  holds, with `sampleSize` reused as the mandatory safety cap (max draws). Switching mode or
  editing the rule clears `collectRows` (an until distribution must not mix with a fixed-n one).
- **URL sharing** (`lib/share.js`, the one new dependency **lz-string**): `encodeConfig`
  serializes the minimal config (`pipeline`, `sampleSize`, `runMode`/`stopRule`, `codeLang`)
  → a `?s=` blob; a one-time mount `useEffect` in `App.jsx` imports it, runs `migratePipeline`
  + `rekeyStats`/`rekeyStopRule`, then cleans the URL. `trackedStats` are deliberately **not**
  serialized (they're regenerated by re-running the sampler) — which is also what lets the
  encoder drop ids, since nothing outside the pipeline references them.
- **The compact blob (format v2)** — the payload is minified **hard** before compressing,
  because the compressor can only mask verbosity, not remove it. This is what keeps a typical
  link ~110 chars instead of ~530, and a hidden one ~110 instead of ~2200. The first char is a
  marker we author (`P` plain / `H` hidden), so the format is never guessed at:
  - **Tuple form, no ids, no defaults.** A stage's identity in the blob is its **position**, so
    a branch condition and `stopRule.stageId` store the upstream stage's **index**; decode mints
    fresh uids and rewires them (so `migratePipeline`/`rekey*` are identity no-ops on a shared
    link). Colors store a `COLORS` index (literal hex only when off-palette), spinner `pct`
    rounds to 4dp (`sampleSpinner` normalizes by the total, so the residual divides out), and
    mixer **balls run-length group** by `(label,color)` — a ball order that isn't already
    contiguous is kept exactly via a base36 order string, so ball count is nearly free while
    a CSV-pasted (interleaved) mixer still reopens ball-for-ball identical.
  - **v2 is a clean break**: v1 blobs are *detected* (`{stale:true}`) and reported, not decoded
    — a stale link says so instead of silently opening a blank sampler.
  - Everything in the URL must live in lz-string's URI-safe alphabet. Two traps, both fixed and
    regression-worthy: the password verifier is folded through `toAlpha` (raw `deriveKey` output
    spans ASCII 33-126 — a `#` would truncate the whole link), and decode restores `+` from the
    space a query-string parse turns it into.
- **Hidden samplers** (Task D): a hidden link **opens and runs for anyone — no password
  needed**; the password gates only *revealing* the device internals. The config is XOR-
  obfuscated with a code-known `PEPPER` (so a casual URL decompress shows garbage, but the app
  always decodes it to run concealed); the blob also carries a salted password *verifier*
  (`checkHiddenPassword`, a truncated prefix — the compare is length-adaptive), never the
  plaintext. **Not** crypto-grade. **Compress first, veil second** (`xorAlpha` shifts within the
  URI-safe alphabet): v1 XOR'd *before* compressing, handing the compressor pseudo-random bytes
  it couldn't pack and then paying base64 +33% plus 6 bytes per JSON-escaped control char — which
  is why v1 hidden links ran ~20× longer than needed. A hidden sampler renders opaque
  placeholders + a "Reveal" button until the password is entered. Browser dialogs are
  wrapped in module-level `safePrompt`/`safeAlert`/`safeConfirm` (they throw in embedded/
  headless contexts).
- **Code panels** (`components/code.jsx`, `lib/codegen.js`): off by default. The page-header
  `CodeControls` toggle (off/R/Python + color-blind) drives them; each section's `CodeBox` is
  then placed **beside the tool it mirrors** via `CodeBeside` (Sampler ★ → Sampler Pipeline,
  Single sample ● → Sample Results, For-loop ▲ → Collect table, Inference ■ → Collect plot),
  wrapping to stacked (code below) on narrow widths. The `CodeBox` header is a white→section-
  color gradient with the section symbol as a large white watermark. See "Hard-won
  constraints" #7. After the Collect section, `CodeIntegrated` renders `generateCode`'s
  `integrated` array — the whole simulation as one script with each line's section symbol in
  a color-coded gutter (the compact loop shows ★ red draw + ● orange stat lines nested inside
  the ▲ green for-loop). `genIntegrated` builds that interleaving directly (reusing the same
  `drawVec`/`vStat`/`compactInfLines` helpers, so it can't drift from the panels).

### The unified `Plot` primitive
`Plot` (in `plots.jsx`) is the single plotting component behind EDA, Sample Results, and
the Collect Statistics distribution plot. It owns the X/Y selectors (controlled by the
host so a sibling table can highlight columns), dot-size + overlay toggles (mean/median/
SD/box/LS/values), and the four plot modes (univariate numeric, univariate categorical,
cat×cat grid, num×cat split, num×num scatter). It builds scales/stacking from
`lib/scale.js`. EDA passes no `varKinds` and renders identically; sampler-fed hosts pass
`varKinds` (from `deviceVarKind`) so a var's num/cat kind comes from the device's declared
outcomes, not re-inferred per sample.

**Numeric-as-categories override.** Next to the X/Y selectors, a numeric-detected (non-time)
variable shows a `123`/`Aa` chip that flips it to plot as categories (0/1 codes, a few years),
so it can form side-by-side dot plots or a two-way table. It is **view-only** (`asCat`, a
per-header array in Plot's view state, saved with `.prism` views): `Plot` keeps the `detected`
kind and layers the override into `colInfo`, the single place every plot mode branches on.
App's device-derived kinds (and so tracked-stat invalidation) are untouched; click-tracked
`proportion`/group specs still match because `computeStat` compares as strings and codegen's
`lit()` prints numeric labels as bare numbers. Category axes order via `util.js` `sortCats`
(numeric when every label is a number — 1, 2, …, 10 — else lexical); the divider's num×cat
domain and `SplitDotPlots` must keep using the same ordering.

**Bins (numeric as interval categories).** Beside the chip, **Bins** groups a numeric variable
into equal-width intervals (`bins`, `{[h]: {n}|{w}}` in Plot's view state, saved with views;
mutually exclusive with `asCat`). A linked bin-count / bin-width pair of boxes drives
`measure.js` `makeBins`: `{n}` rounds range/n up to a nice width (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 ×
10^k, whole for integer data), starts at a multiple of it, and yields **exactly n** bins (the last
holds its upper edge if the max lands there); `{w}` keeps every bin that wide (a max on an edge
opens one more bin; capped at 30 bins). Bins are left-closed / right-open; integer data with whole
edges labels `0–29`, else `1.5 to <3`. `Plot` maps the binned header's values to labels in a
derived `rows` (the prop is `rowsIn`; `_id`s kept so selection links), marks it categorical in
`colInfo`, and passes `levels` (`binLevels`) to `UniCatPlot` / `CatCatGrid` / `SplitDotPlots` and the
num×cat divider, whose shared `levelsOf` keeps interval order, **draws empty bins**, and skips the
top-10 "Other" collapse. View-only: while a binned variable is on an axis, click-to-track is off
(`binnedInView`), since App can't recompute a binned spec per sample; no generated code.

**Y-only plot (X = none).** X's selector has a `— none —` option. With X none, `Plot` maps the props
(`xVar: xVarIn, yVar: yVarIn`) to an **effective** univariate case on the Y variable (`yOnly`;
effective `xVar` = Y, `yVar` = "none") above every hook, so stat toggles, click-to-track specs
(plain `{fn, variable}`) and overlays are the ordinary univariate ones. Only the drawing differs: a
numeric Y renders `SplitDotPlots` `orientation="v"` with `catVar={null}` (one group, no category
labels, dots stacking sideways off a numeric y axis); a categorical Y uses `UniCatPlot`. The divider
and ruler are off in Y-only. Y never pairs with X none as "none": picking X = none with no Y moves
the old X onto Y (`pickX`), and Y's selector drops its none option meanwhile.

**Join + combined categories.** A sampler with 2+ normal stages shows a **Join** pill beside the Sample
Results **Draws** label (`SampleResults` `joinToggle`; hidden with < 2 stages). It is **off by default**: on
adds a **locked, hidden** formula (`auto:"join"`, `join(A, B, …)` via `formula.js` `joinText`, named "Join"
or Join2… if taken) that App's sync effect keeps in step with the stage names (and drops below 2 stages);
off removes it through `changeSampleFormulas` (confirm + drop stats that read it). Its presence in
`sampleFormulas` *is* the on/off state (saved like any formula — no separate flag; an old file's `joinOff`
is ignored). The Formulas panel never lists it (App passes the other formulas and re-attaches it on
change) but offers it as a column chip via `FormulaPanel` `extraNames`. Codegen shows every formula,
Join included. **Combine** (a chip beside a categorical, non-binned X/Y, when the host passes
`combine`) opens a row of category chips + a label box: it writes an ordinary formula
`if(S = "a" or S = "b", "a or b", …, S)` (`combineText`; numeric categories as bare literals) as a new
"<S> combined" column and switches the axis to it, so it's trackable, collectable and in the code like any
formula. `combineInfo(ast)` reads that shape back (no metadata — a hand edit that breaks it is just a
formula); combining on a combined column edits it in place (picked group labels merge their categories),
and **Separate** removes a group (the last one deletes the column, back to the source). `combineOps`
holds the logic for both hosts (Sample Results keys `"ƒ:"+id`, EDA keys names); the Collect plot has none.

**Overall mean (num×cat).** An **Overall mean** toggle (beside △ Mean, num×cat only — not the Y-only
plot) draws one dashed line through every group at the pooled mean of the numeric variable, labelled
`overall mean = …` (above the bands in the horizontal layout, so `PT` grows; at the line's right end in
the vertical one). The label is click-to-track as the plain spec `{fn:"mean", variable}`, and the line
is a ruler snap target. `showOverall` persists with the view. Deliberately **no** built-in
"spread of group means" statistic: students build it from tracked group means + formulas themselves.

**Second linked EDA plot.** `EDAPlot`'s **＋ Add plot** mounts a second `Plot` (its own X/Y/toggles,
state `second = {xVar, yVar, plot}`, saved in the EDA view blob, null when removed) sharing the same
`selectedIds`/`toggleId`, so a click in either plot or a table row highlights the case everywhere.
Column/formula renames follow it like the first plot's X/Y. The table highlights only plot 1's X/Y.

### Sample Results & Collect Statistics (the overhaul)
- **Click-to-track.** Only a statistic whose number is currently on the plot is
  collectable (gated on the `onTrackStat` prop, so EDA shows no track UI). Clicking a value
  toggles a tracked-stat column. The plot's variable selection scopes the stat: univariate
  numeric → mean/median/SD; cat×cat cell → conditional `proportion`/`countVal`; num×cat
  group → a group stat (`condVar`/`condVal`); num×num line → slope/intercept.
- **Two accumulation paths, both through the shared draw helpers** (see constraint #1):
  *per-run* (`doSample`→`runAnimatedSample`, appends one row on every draw) and *batch*
  (`doCollectTracked`→`drawSample`, "Collect N", default 500). Both compute every tracked
  column via `computeStatRow`.
- **Derived columns.** `DerivedBuilder` (the "Formulas" area under the Collect table: like the
  EDA/Sample Results panels, every derived column stays listed as an editable `name = formula`
  row (`DerivedRow`), and **＋ formula** adds a draft row whose pre-assigned id becomes the
  column's id on its first valid commit, so the row keeps focus/caret. A row commits on Enter /
  blur / menu insert (`updateDerivedStat` refills every collected row; an invalid edit keeps the
  last valid formula); the text re-renders from tokens with the current letters (`tokensToText`).
  It shares `FormulaMenu` with `DERIVED_FN_GROUPS`. A derived formula runs **per collected row**,
  so it is always a column (the row shows "→ new column", never a single-sample value) and is
  **strictly numeric**: `abs sqrt round(x[, places]) log exp` + arithmetic, no summaries
  (`mean`/`sd`/… — a column summary belongs on the Collect plot) and no `if`/`join`/text, which
  get a specific error. `round`/`log`/`exp` mirror `lib/formula.js` exactly; codegen emits the
  same R names / `np.*`.) lets students assemble a new
  column from collected ones (e.g. `(A − B)` difference of means) via `lib/expr.js`; it
  backfills existing rows.
- **No manual stat form.** The old `StatDefiner` ("Define a statistic manually") was removed:
  a tracked **summary formula** in Sample Results (`q1(x)`, `sum(x = "H") / count(x)`, …)
  covers everything it offered except LS slope/intercept, which are click-trackable on the
  scatter's LS line.
- **Two-column summaries.** The EDA / Sample Results formula editor (not the Collect-table
  `DERIVED_FN_GROUPS`) has `cor(x, y)` (Pearson r) and `rsq(x, y)` (r²) — `formula.js` `PAIR_FNS`,
  aggregates with exactly two args (`isAggCall`), so they classify as summaries and are trackable.
  They use only cases where both values are numbers (R's `use = "complete.obs"`) and are blank with
  < 2 pairs or a constant column. Aliases `corr`/`correlation`, `r2`/`rsquared`. Codegen: R
  `cor(x, y)` / `cor(x, y)^2`, Python `x.corr(y)` / `x.corr(y) ** 2` (`FPAIR`).
- **Invalidation guards.** Sample-size change clears the accumulated rows but keeps the
  columns; a distribution-structure device change clears rows and drops columns whose vars
  vanished; pure relabels propagate seamlessly (`propagateRenames`). See Resolved
  decision #2 in `.claude/plans/plan.md`.

### Movable reference line (num × num scatter)
A **Ref line** toggle (next to LS Line, scatter only) places a student-controlled line
`ŷ = m·x + b` (`RefLineOverlay` in `plots.jsx`). It **pivots at the plot's horizontal centre**
(`xc` = midpoint of the x-domain): the centre handle — or grabbing the line anywhere — drags
it up/down (its height `yc` at the pivot); either end handle rotates it about the pivot (slope
= pointer relative to the pivot, so any slope is reachable). View state `refLine {x, y, yc, m}`
is keyed to the variables it was placed for (a variable switch falls back to the default: flat
at the mean of y); `refOn`/`refLine` persist via `onViewChange`. The row above the plot has typed
slope/intercept inputs and **Match LS** / **Match LAD** / **Reset** (`measure.js` `clipLine` clips the
drawn segment). `stats.js` `ladFit` is exact: it walks two-point lines (the best line through a point is
the weighted median of slopes to it, weights |Δx|) like R's Barrodale–Roberts simplex, until no rotation
lowers Σ|r|. **Ties** (LAD is non-unique) resolve to the **average of every optimal two-point line**,
which is optimal too (the optimal set is convex) and doesn't depend on row order. R's `rq`/`lad` instead
return whichever corner their pivoting reaches, so a tied case may differ from R (same Σ|r|). The fit is
cached at module level (`ladCache`, keyed on `rows` + the variables), because it sits below Plot's
early returns. The line itself shows no residual sums — those are the student's to measure with the
scatter ruler (below). View-only — not trackable, no generated code. `lsFit` now
also returns correlation `r` (shown beside R² on the LS label; not yet in `FN_OPTS`).

**Moving mean** (num×num, `MovingMeanOverlay` in `plots.jsx`, TinkerPlots' color meter). A **Moving
mean** toggle (beside Ref line) draws a translucent orange vertical window `[c − w/2, c + w/2]`
(closed — a point on an edge counts): rings mark the points inside, a bar sits at their **mean y**,
and a label reads `mean y = … (n = k)` (or "no points in the window"). Drag the top tab or the mean bar
to slide it, either edge to resize it symmetrically; the controls row has typed centre/width, a
**Trace** checkbox and Reset (centred, 1/5 of the x range). Trace leaves a **trail as you drag**: the
moving mean (dashed, at the current width, broken where a window is empty) is drawn only over the range
of centres the window has been dragged across (`mmSwept {x, y, lo, hi}`, Plot-local, not saved — typing
a centre doesn't extend it, and slides with Trace off aren't recorded); any **width change** (edge drag
or typed), Reset, or re-ticking Trace clears it, so a trail is always at one width. Math is `measure.js` `movingMean(pts)` (sorted x +
prefix sums → `windowStats(lo, hi)` / `trace(w, xlo, xhi)`). View state `mmOn`, `mmWin {x, y, c, w}`
(keyed to the variables, like `refLine`), `mmTrace` persists via `onViewChange`. The band body passes
clicks through to the dots; it renders below the ruler and ref line. View-only — not trackable, no code.

**Scatter ruler + Measure All** (TinkerPlots-style residual exploration, `ScatterRuler` in
`plots.jsx`). On num×num the Ruler is the numeric A/B ruler turned upright: it appears by default
as two full-width **dotted guides** A and B (at 2/3 and 1/3 of the y range) joined by a vertical bar
near the right edge, reading **`A − B`**. Drag either guide (anywhere along it, or its handle on the
bar); while dragging, an end snaps to a **data point** within 10px (2-D), else to the **residual foot**
on the active line under/over the other end's dot (12px — it beats a plain line snap so the residual
is exact), else to the **active line** at the pointer's x within 8px (the ref line when shown, else
the LS line when shown), else stays free; a ring marks a snapped anchor and each handle labels its
value (`y =`, `ŷ =`, or free). State `sRuler {xv, yv, bx, ends:[{pt, line, x, y}×2]}` is Plot-local,
not persisted, and keyed to the variables (a switch, or **Reset ruler**, restores the default). Ends
resolve live (`resolveRuler`): a point end follows its point, a line end follows the line, so moving
the line updates the reading; the bar sits at a point end's x, else a line end's, else `bx`. A line end
whose partner is on a point always resolves to the **foot at that point's x**, wherever along the line
it was snapped (with dense points, snap to the line somewhere clear). So one end on a point + the
other on the line = **residual mode** (label `residual = y − ŷ`). **Measure All** is enabled only
in residual mode: it draws every point's residual one at a time (`sweepSt {start, count, dt}`, a
`setTimeout` effect above the early returns; **time-based**: `dur = min(2500, 60·n)` ms, and each
`dt = clamp(dur/n, 25, 60)` ms tick draws every residual due by the elapsed time — at least one — so a
big dataset finishes in ~2.5 s however slow a re-render is; one-per-tick hung at n ≈ 1800) in x order starting
at the ruler's point and **wrapping** past the right edge. Once all are drawn, an on-plot value shows
**Sum / Mean / Median** of the **raw / absolute / squared** residuals (two `Sel`s; `measFn`/`measOf`
persist), with squares drawn when Squared is chosen. For sum/mean of **squared** or **absolute**
residuals a **Show optimal** checkbox (`measOpt`, persisted, off by default; hidden for raw and
median, which have no optimal line) adds a red comparison: the **LS** line's value for squared, the
**LAD** line's for absolute, labelled "smallest possible". It works for either measured line and
doesn't depend on the LS Line toggle (the LAD line is never drawn). Any ruler edit, a new sample
(`rows`), or turning the Ruler off ends the sweep; moving the line keeps it and updates live. The
guides' grab strips + measured residuals render **below** the ref line, the bar/handles **above** it.

### Plot measurement tools (divider + ruler)
Two opt-in tools share one measurement-overlay foundation on `Plot` (`lib/measure.js`).
Both are off by default and gated to plots where they make sense.
- **Divider** — draggable vertical line(s) on a continuous numeric **X** axis. Single mode
  shows P(<v)/P(≥v); range mode adds a second handle for P(<lo)/P(lo–hi)/P(>hi). num×cat
  shows one shared cut with per-group read-outs. On-plot count/proportion labels (toggled
  by the Count / Proportion checkboxes; proportions render to 3 decimals, e.g. `0.500`)
  are **click-to-track** in Sample Results (`countBetween`/`propBetween`).
  Gated to univariate numeric and num×cat-with-numeric-X; hidden on cat×cat, uni-cat, and
  num×num scatter.
  - **Inference framing** (`divDir`/`divBy`/`divPct`): a single divider can pick a one-sided
    **tail** (`◂ Left | Both | Right ▸`) — an arrow highlights the focused tail and only its
    proportion shows. The value box and a linked **tail/middle proportion** box (0–1, matching
    the tool's proportion convention) are two ends of one relationship (`divBy`): editing the
    value (drag/type) reads a probability; editing the proportion snaps the cut(s) to a target.
    A **range** carries a `Middle | Tails` framing (`divBand`, analogous to the single-line
    direction): **middle** highlights the central band (a CI), **tails** highlights the two
    outer regions (a two-sided p-value) and its proportion box shows/drives the **combined tail
    mass** — each tail **inclusive** of its cut (`x ≤ lo`, `x ≥ hi`, like the one-sided tails; the
    on-plot labels show just those two tails, not the middle) — complementary to the middle (a 0.05 tails box ⇒ a 0.95 central band). A range (either
    framing) uses `measure.js` `conservativeBand` for the central band: the **first
    equal-tails band that covers ≥ the target** — so a 0.95 middle (or 0.05 tails) yields an interval
    covering *at least* 0.95 (conservative; discrete data rarely lands exactly on the nominal
    level). It walks the nested central family (start at the median value, each step extends
    whichever side has the larger excluded tail, ties → upper) and stops at the first band
    reaching the target. It balances tail counts rather than centring on the mean or searching
    all bands, so a band closer to the target (or narrower) can exist with less even tails —
    intended. A single **tail** snaps to a standard interpolating percentile
    (`stats.js` `quantile`): the `1-m` percentile for a right tail, the `m` percentile for a left
    tail (the critical value). Both are O(N + k log k) — no per-value rescans. Toggling Range,
    direction, or the Middle/Tails framing resets `divBy` to `"value"`. `divPct` is stored as a
    fraction; generated-code comments keep conventional `%`.
    On the Collect plot this drives the generated **inference**: tail+value → p-value, tail+prop
    → critical value, range/middle+value → band proportion, range/middle+prop → CI,
    range/tails+value → combined two-sided tail proportion, range/tails+prop → two-sided critical
    values (see codegen note below).
  - **Multi mode** (`divMode` `"single"|"range"|"multi"`, a segmented control; replaces the old
    `divRange` boolean — a saved view with only `divRange:true` still opens as Range): 2–9
    (`MAX_CUTS`) free cuts split the axis into k+1 bins, each **left-closed / right-open**
    (`c_j ≤ x < c_j+1`, R's `cut(right = FALSE)`) via `measure.js` `binRegions`, which carries
    explicit `loOpen`/`hiOpen` so a tracked bin's `countBetween`/`propBetween` spec reproduces it.
    `＋ cut` splits the widest gap; `×` stops at 2; **Equal width** / **Equal count** respace all
    cuts (`evenCuts`, count uses the interpolating `quantile`). Exploratory only — no tail/middle/%
    framing (`focusRegion` is null); alternate bins get a faint tint and crowded cut labels fan
    sideways. On the Collect plot codegen emits a **frequency table** (`table(cut(vec, c(-Inf, …,
    Inf), right = FALSE)) / length(vec)` / `pd.cut(...).value_counts(normalize=True, sort=False)`)
    with each cut as a `cutLit(…, "lower")` literal, **deduped** (both `cut`s reject repeated breaks).
- **Ruler** — three mechanics, each gated to its plot type: *axis distance* (two snappable
  endpoints on a numeric axis; difference-in-group-means is the num×cat headline),
  *vertical Δy / residual* (num×num scatter, `y − ŷ` to the ref or LS line — see Scatter ruler above), and *difference of two measures*
  (cat×cat proportions via `MeasureConnector`). A "＋ track" affordance authors a Phase-5
  derived column (`A − B`) that backfills and plots. Endpoints anchored to a measure
  recompute live from the current data.

## Hard-won constraints — DO NOT REGRESS THESE
These were the source of real bugs during development. Preserve them.

1. **Sampling logic is shared.** `makeDrawState`, `drawStacks`, and `drawMixer`
   (`lib/sampling.js`) are the single source of truth for "draw one value." The animation
   loop (`runAnimatedSample`, per-run path) shares `makeDrawState` and mirrors the counting
   inline; the batch loop (`drawSample`, called by `doCollectTracked`) calls the helpers
   directly. Never reimplement the draw loop a third time, or behavior will silently
   diverge (this caused a without-replacement counting bug).
   - Stacks without-replacement: track remaining **counts per item** (decrement on draw).
     Do NOT track "drawn item indices" — all units of one category share an index, so a
     Set of indices removes the whole category at once.
   - Mixer: each ball is an individual item; track drawn **ball indices** in a Set.
2. **No `import React` default import.** Use named hooks only
   (`import { useState, ... } from "react"`). In the original artifact sandbox a default
   React import collided with the bundler's auto-injected one. (Under Vite this is less
   fragile, but keep it consistent unless you deliberately migrate.)
3. **No `<foreignObject>` / `xmlns=` inside SVG** — it broke the JSX transform. Use plain
   SVG `<text>` for spinner labels, etc.
4. **Shared style constants and helper components must be defined before use** — `const`
   is not hoisted. Keep `iSm`, `btnX`, `btnPlus`, `btnArr`, `btnNav`, `ctrlLbl`, and `Sel`
   near the top of the file.
5. **Quantiles** use the interpolating `quantile()` everywhere (median, Q1, Q3) — both in
   `computeStat` and `numericSummary`. Keep them consistent.
6. **Plots must fit vertically.** Dot-stacking computes the tallest column first, then
   `dotSpacing = min(normalSpacing, availableHeight / tallest)` so stacks never overflow.
7. **Generated code reads the live specs, never a parallel copy.** `lib/codegen.js` mirrors
   the *same* sources the UI computes from (stage outcomes, the `computeStat` fn semantics,
   `stopReached`) so the R/Python can't drift from the tool. Scope: **with replacement**
   (a without-replacement device is flagged in a comment, not reproduced); sample SD;
   type-7 quantiles (R `type=7`; pandas `.quantile()`/`np.quantile` are type-7 by default) to
   match `quantile()`; one column per **enabled** tracked stat — nothing until one is enabled,
   and inference targets the first enabled stat. **Derived columns** are emitted too: after the
   plain stats build the sampling-distribution frame, each emittable derived column (all operands
   already emitted — plain or an earlier derived, in dependency order) is added as a column of that
   frame in the collect section (Python `samp_dist["d"] = …`, R split `dist$d`, R compact bare `d`),
   so inference reads it like any plain column; an un-emittable derived (a deleted operand) is
   skipped and falls back to the inference placeholder. See `derivedCols`/`derivedCollectLines`. The **compact**
   path draws the whole sample at once (`sample(...,n)` / `pop.sample(n)`); the **split** path
   draws row-by-row (needed for forks/until/multi-column). `codegen.js` has **no imports**
   (it's self-contained), so a bare-Node ESM round-trip of `generateCode` plus an actual
   `python` run (pandas/numpy/statsmodels installed) are the cheap check (R isn't installed here). Keep the four section colors/symbols in `styles.js`'
   `CODE_SECTIONS` as the single palette source; color-blind mode remaps **only** red→black
   and green→gray.

## Device behavior reference
- **Spinner**: always with replacement (toggle is disabled). Arrow lands at a random
  position within the winning slice; always spins ≥1.5 rotations so consecutive same-slice
  picks still visibly move. Result badge only appears after the spin finishes
  (`onSpinReady`).
- **Stacks**: with/without replacement. Animation merges the per-category bars into one
  shuffled deck (cards fly together), highlights the top card, then draws it. Uses
  individual cards when ≤80 total units, proportional interleaved stripes above that.
- **Mixer**: with/without replacement. All balls visible up to the render cap (radius
  shrinks to fit); picked ball rises to a notch at top-center while others settle.
- **Animation render cap (LOD).** `ANIM_RENDER_CAP` (=400, `devices.jsx`) bounds the number
  of on-screen objects the animation draws. Above it the mixer renders a shuffled
  proportional **subset** of balls (`representativeSlots`, radius via `fitRadius`) and the
  stacks merge downsamples the deck (`downsampleDeck`) to ≤cap stripes. `fitRadius` searches
  in **0.1 steps** (not integers) so the cap-many balls fit *tightly* and **fill the bowl to
  the top** — a coarse search jumped from "fits 390 at r=3" to "fits 777 at r=2", leaving the
  bowl half-empty. This is **view-only**: the draw uses the full device (`pickStacksIdx` / the
  mixer `avail` filter), so probabilities are unchanged — every ball/card stays equally
  selectable. Captions show only the **true total** (no "showing N" — a filled-looking bowl
  shouldn't imply some balls can't be picked). In capped mode the surfaced ball is matched by
  **label** (not index) and without-replacement removal is reflected proportionally per label;
  under the cap it's exact per-ball (constraint #1 draw logic untouched).
- **Mixer bounce motion.** The bounce phase (`runAnimatedSample`, `bouncing:true`/no surface)
  is a gravity-free random churn: the start-of-bounce effect kicks every ball with a random
  ±10 velocity (clamped to the ±5 cap) so a packed, filled bowl **bursts** into motion instead
  of easing out of rest, and per-frame turbulence (±2.6) keeps it churning off the walls. No
  gravity during bounce — it would drain the packed bowl to the floor before a ball surfaces.
  **Home-relative transform model.** Every ball's rendered `left/top` is **always** its static
  grid home (`homePositions`); the entire animation is one CSS `transform` **offset** from home,
  so no phase switch ever jumps the base position. During **bounce** the offset is the JS churn
  (`positions[i] - home`, a short `0.06s linear` transition so rAF frames aren't lagged). During
  the **surfacing** phase the rAF loop **pauses** (`tick` returns early, stops re-rendering all
  400 divs so the main thread is free) and two compositor transitions play (~500ms slow / 150ms
  fast): the picked ball `translate()`s to the notch (ease-out overshoot); every other ball
  falls from its **current churn spot** with a **subtle lean** in its last direction of travel
  (`drift = clamp(p.vx*2.5, ±8)`, then clamped to the walls) while `translateY`ing ~90% of the
  way to the floor (ease-in, gravity-like) — so it doesn't stop dead and drop straight down, but
  the fall stays predominantly vertical. (A bigger sideways carry flung all 400 balls to the
  walls at once, a din that swamped the pick's rise so the selection read as an instant jump.)
  The fall is **staggered**: each ball waits a small per-ball delay (`hash(i)*surfMs*0.35`) and
  falls over a slightly varied duration (`surfMs*(0.8..1.2)`), so the collapse ripples in as a
  tumbling cascade rather than one flat wall dropping at once. The bowl visibly **separates** —
  the pick alone at top, the rest sunk to the bottom, a lottery-mixer look. (`positions[i]` is
  frozen at the instant surfacing began, so `vx` is the real churn velocity at freeze.)
  **Known ceiling (accepted):** at large n the bowl is packed *and* 400 DOM nodes re-render per
  rAF frame, so there's little visible churn *before* the fall — the DOM-per-ball approach can't
  animate that many nodes smoothly, and a full bowl has no room to move. The staggered cascade
  softens the onset but can't manufacture the missing pre-fall motion; the real fix (deferred by
  choice) is a single-`<canvas>` mixer. When
  the draw ends the offset returns to 0 with a gentle `0.35s` ease — a **smooth return home**,
  not a snap. The old model rendered `left/top` from the live bounce positions and reset them to
  the grid with a plain `setPositions` at the end, which snapped the base coordinate (a jarring
  "fall then snap back home"); it also kept the 400-div rAF loop re-rendering *through* the
  surface phase, starving the sink transition at large n. Both are fixed by the home-relative
  offsets + the surface-phase pause. Phase split is 0.5 bounce / 0.35 surface / 0.15 settle so
  the pick lands and visibly rests at the notch before the result badge shows.
- **Replacement cue** (TinkerPlots-style): Stacks and Mixer contents sit in a `DeviceFrame`
  (`devices.jsx`) whose top shows the setting — **closed top = with replacement**, **open
  top with outward rims = without**. Only the top border's colour changes, so the box geometry (and
  the mixer's ball physics) is the same in both modes. The setting itself is a dropdown
  (`ReplacementToggle` in `ui.jsx`, a `<select>`; disabled for the spinner).
- Devices are locked (non-editable, transparent overlay) during sampling.

## Animation speed
Slider: 0 = Slow (default, left), 1 = Fast, 2 = Instant (right).

## Suggested next steps
Planning docs live in **`.claude/plans/`** (`plan.md`, `QOL.md`, `WCAG.md`, `file-structure.md`).

Both roadmaps are complete: the Phase 0–7 plan (`.claude/plans/plan.md` — module split, shared
`Plot`, the Sample Results / Collect Statistics overhaul, divider + ruler) and the next feature
wave Tasks A–F (forked/conditional stages, run-until, URL sharing, hidden samplers, R/Python
code panels, serialization polish) all shipped. So has the **Stat 200 activity gap list**
(TinkerPlots parity for the course's 12 activities + pre-work): formula columns & summary values,
the movable reference line + residuals + LAD, Bins, the Y-only plot + second linked EDA plot, the
moving mean, Join + combined categories, and the overall-mean line. Its Tier 3 polish (a counter/ID
device, a one-click column shuffle, the row-resample mixer beside other stages) was reviewed and
**declined as unnecessary** — the activities run without them. A built-in "spread of group means"
statistic was also declined on purpose (students build it from tracked group means + formulas).
Possible follow-ons:
- **Save / open a session to a `.prism` file** — ✅ **shipped** (all 7 phases in
  `.claude/plans/file-structure.md`). `⬇ Save` / `📂 Open` in the page header persist what Share
  deliberately omits — the dataset, drawn samples, tracked stats, collected rows, and per-plot view
  state — as plain, inspectable JSON (`src/lib/persist.js`; own `PRISM_FILE_VERSION`, independent of
  share.js). A hidden sampler stays veiled (reuses its stored salt/verifier). A `beforeunload` guard
  warns on unsaved edits; a migration runner is wired (empty at v1). See the plan for the envelope
  schema and correctness traps (id preservation through `migratePipeline`, `Set` serialization).
- **Without-replacement fidelity in generated code** (currently flagged-but-with-replacement).
- **Multi-condition stop rules** (run-until is single-condition v1; no AND/OR yet).
- Trackability for the ruler's **residual** case; the divider on num×num scatter (both
  deferred earlier). More device types or pipeline composition, if the curriculum needs them.

The Collect-plot **divider is wired into the inference code**: `Plot` reports its active cut +
framing (`{ variable, cuts, range, dir, by, pct, band }`) via an `onDivider` callback,
`DistributionPlot` maps the X header back to its tracked-stat id, and `App` lifts it into
`dividerState` (a deduped setter prevents a re-render loop) → the `generateCode` cfg.
`codegen.js`'s `dividerInfo`/`dividerExprs` then emit, over the matched statistic's result
vector, one of: **p-value** `mean(vec >= v)` (right) / `mean(vec <= v)` (left — the focused
tail is always inclusive of the cut) (tail + value), **critical value** (tail + %) as the
percentile `quantile(vec, 1-m)` (right) / `quantile(vec, m)` (left), and — in **range** mode,
split by `band` — for **middle**: a **CI** (+ %) as the plain percentile interval
`quantile(vec, c((1-m)/2, 1-(1-m)/2))` for the set % (deliberately **not** the tool's
`conservativeBand` — the student-facing code stays a simple one-liner that won't match the drawn
band exactly on discrete data, which is acceptable) or a **band proportion**
`mean(vec >= lo & vec <= hi)` (+ value); for **tails**: a **two-sided p-value**
`mean(vec <= lo | vec >= hi)` (+ value, inclusive of both cuts — a p-value counts the observed
statistic; the cut literals round toward the tails, the opposite side from the middle band) or
**two-sided critical values** `quantile(vec, c(m/2, 1-m/2))` (+ %, m = combined tail mass).
The two-sided single divider shows both `>= v` / `< v` proportions (disjoint); the on-plot
left-tail read-out is built inclusively to match. **Cut literals** are not a plain 4-dp rounding —
a cut snapped onto a dot (e.g. p̂ = 79/163 = 0.484663) would print as 0.4847 and drop p̂ from
`>=`. `Plot` reports each cut's neighbouring collected values (`bounds`) with `onDivider`, and
codegen's `cutLit` emits the shortest decimal (nearest at 4–6 dp, else rounded toward the inclusive
side) that classifies every collected value exactly like the unrounded cut. So the literal can
differ by direction (`>= 0.48466` vs `<= 0.4847`) and from the 4-dp value box — intended. An emittable derived column is now a real frame
column, so the divider reads it directly; it falls back to the placeholder only when the divider is
off or on an **un-emittable** derived column (a deleted operand).

## Conventions
- Keep the app dependency-light. Don't add a UI framework or state library without reason.
- Validate any change by running `npm run dev` and exercising the affected device/plot.
