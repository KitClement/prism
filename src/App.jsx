import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { iSm, btnNav, ctrlLbl } from "./lib/styles";
import { uid, parseCSV, setColorBlindPalette } from "./lib/util";
import { computeStat, statLabel, statKey, NUMERIC_FNS } from "./lib/stats";
import { colLabel, exprLabel, computeStatRow, evalExpr } from "./lib/expr";
import { drawSample, stageVarKind, stageOutcomes, mkStage, migratePipeline, rekeyStats, rekeyStopRule, mkSpinner, mkStacks, mkMixer, runAnimatedSample, isRowSampleStage, pipelineColumns } from "./lib/sampling";
import { encodeConfig, decodeConfig, checkHiddenPassword, shareURL } from "./lib/share";
import { buildSaveFile, parseSaveFile, suggestFilename, downloadJSON } from "./lib/persist";
import { StageCard } from "./components/devices";
import { CodeControls, CodeBeside, CodeIntegrated } from "./components/code";
import { generateCode } from "./lib/codegen";
import { applyFormulas, withFormulas, renameInFormula, joinText, combineOps, refsOf } from "./lib/formula";
import { NumInput } from "./components/ui";
import { FormulaPanel } from "./components/formulas";
import { EDAPlot, SampleResults, DerivedBuilder, DistributionPlot, CollectTable, CopyImageButton } from "./components/plots";
import prismLogo from "./assets/prism-logo.svg";
import prismLogoCb from "./assets/prism-logo-cb.svg";

// Browser dialogs can be unavailable in sandboxed/embedded contexts (they throw, e.g.
// "prompt() is not supported"). Wrap them so a blocked dialog degrades gracefully —
// a thrown prompt inside a mount effect would otherwise unmount the whole app.
const safePrompt = (msg, def) => { try { return window.prompt(msg, def); } catch { return null; } };
const safeAlert = msg => { try { window.alert(msg); } catch { /* no-op */ } };
const safeConfirm = msg => { try { return window.confirm(msg); } catch { return true; } };

export default function App() {
  // CSV / EDA dataset
  const [dataset, setDataset] = useState(null); // { headers, rows, name, formulas? }
  // Dataset formulas (lib/formula.js): column formulas extend the rows; summaries are single
  // values. The sampler's Fill-from-data / case mixer see the data + column formulas.
  const edaApplied = useMemo(() => dataset && applyFormulas(dataset.rows, dataset.headers.map(h => ({ key: h, name: h })), dataset.formulas || []), [dataset]);
  const edaDataset = useMemo(() => {
    if (!dataset || !edaApplied) return dataset;
    const fc = edaApplied.results.filter(r => r.kind === "column");
    return fc.length ? { ...dataset, headers: [...dataset.headers, ...fc.map(r => r.key)], rows: edaApplied.rows } : dataset;
  }, [dataset, edaApplied]);
  const csvInputRef = useRef(null);              // keyboard-reachable Upload CSV trigger (a11y)
  const prismInputRef = useRef(null);            // keyboard-reachable Open .prism trigger (a11y)
  const samplerRef = useRef(null);               // capture region for the sampler "Copy image" button
  const [liveMsg, setLiveMsg] = useState("");    // polite screen-reader announcements (a11y)

  const [pipeline, setPipeline] = useState(() => [mkStage(mkStacks(1))]);
  const [sampleSize, setSampleSize] = useState(10);
  // Run mode: "fixed" draws exactly `sampleSize` rows; "until" keeps drawing until
  // `stopRule` holds (variable n), with `sampleSize` as the safety cap (max draws).
  const [runMode, setRunMode] = useState("fixed");
  const [stopRule, setStopRule] = useState(null); // { kind, stageId, value, n }
  const [animSpeed, setAnimSpeed] = useState(0); // default: slow
  // Parallel R/Python code panels (Task E): "off" | "r" | "python". Serialized in
  // shared links so a chosen language travels with the sampler.
  const [codeLang, setCodeLang] = useState("off");
  // Color-blind palette for the code-section symbols (Task E): red→black, green→gray.
  const [cbMode, setCbMode] = useState(false);
  // Drive the module-level plot category palette (lib/util) from cbMode. Set during render so
  // the plots below — which read it via colorAt(i) — pick up the change in the same pass.
  setColorBlindPalette(cbMode);
  // Dark mode. Initialized from the attribute main.jsx set (pre-paint, from localStorage);
  // toggling repaints via CSS variables and persists the choice.
  const [dark, setDark] = useState(() => { try { return document.documentElement.dataset.theme === "dark"; } catch { return false; } });
  useEffect(() => {
    try { document.documentElement.dataset.theme = dark ? "dark" : "light"; localStorage.setItem("prism-theme", dark ? "dark" : "light"); } catch {}
  }, [dark]);
  // Hidden (password-veiled) sampler state (Task D). `hidden` marks a veiled sampler;
  // `revealed` is an in-session unlock; `hiddenData` keeps the {salt, pw-verifier} so a
  // Reveal can re-check the password without ever storing the plaintext. The config itself
  // loads and runs without the password — only revealing the internals is gated.
  const [hidden, setHidden] = useState(false);
  const [revealed, setRevealed] = useState(true);
  const [hiddenData, setHiddenData] = useState(null);
  // Brief "Copied!" confirmation after a Share click.
  const [shareMsg, setShareMsg] = useState("");
  // shareMsg doubles as the stale-link warning, which is a failure and must not read as the
  // green "copied" confirmation — nor vanish on the copy timeout before it's been read.
  const [shareErr, setShareErr] = useState(false);
  // Brief "Saved / Opened <name>" confirmation in the page-header cluster (Phase 7), reusing the
  // shareMsg toast idiom but kept separate so a file action and a Share action don't overwrite
  // each other's message.
  const [fileMsg, setFileMsg] = useState("");
  const fileMsgTimer = useRef(null);
  const flashFileMsg = msg => { setFileMsg(msg); clearTimeout(fileMsgTimer.current); fileMsgTimer.current = setTimeout(() => setFileMsg(""), 2600); };
  // Unsaved-changes tracking for the beforeunload guard (Phase 7). dirtyRef flips true on any
  // edit to persistable state and back to false on Save/Open — a ref (not state) so the
  // beforeunload handler reads the live value without re-subscribing. suppressDirtyRef swallows
  // the state changes that an Open (or a shared-link import) itself triggers. dirtyDeps snapshots
  // the tracked references so the effect marks dirty only on a REAL change — value comparison,
  // not a run counter, so StrictMode's double-invoked mount effect (identical refs) stays clean.
  const dirtyRef = useRef(false);
  const suppressDirtyRef = useRef(false);
  const dirtyDeps = useRef(null);
  const [sampleData, setSampleData] = useState([]);
  const [sampling, setSampling] = useState(false);
  const [animStates, setAnimStates] = useState({});
  const cancelRef = useRef(false);
  // Mirror animSpeed into a ref so an in-progress run reads the live value and a
  // mid-run slider change takes effect on the next draw (B2). A concealed (hidden +
  // not revealed) sampler shows no device animation, so force Instant (2) until the
  // password unlocks it — otherwise a hidden run just sits at the chosen Slow pace.
  const speedRef = useRef(animSpeed);
  useEffect(() => { speedRef.current = (hidden && !revealed) ? 2 : animSpeed; }, [animSpeed, hidden, revealed]);

  // Seed all authoring state from a decoded shared config (Task C). `migratePipeline`
  // returns the old-id → stage-id map; for a normal (already-staged) config it is identity,
  // so the tracked-stat / stop-rule rekey is a no-op, while a legacy flat pipeline gets its
  // device-id references rewritten to the wrapping stage ids in one place (Task F).
  const applyConfig = useCallback(config => {
    const { stages, idMap } = migratePipeline(config.pipeline || []);
    setPipeline(stages);
    if (typeof config.sampleSize === "number") setSampleSize(config.sampleSize);
    setRunMode(config.runMode === "until" ? "until" : "fixed");
    setStopRule(rekeyStopRule(config.stopRule || null, idMap));
    setTrackedStats(rekeyStats(Array.isArray(config.trackedStats) ? config.trackedStats : [], idMap));
    if (config.codeLang) setCodeLang(config.codeLang);
    // Return the migrated stages + id map so Open (applySession) can detect a legacy flat
    // pipeline (non-identity idMap → orphaned result keys) and derive live column ids. The
    // URL importer at mount ignores the return value, so this stays backward compatible.
    return { idMap, stages };
  }, []);

  // One-time URL import (Task C/D). Read ?s=<blob> on mount and load the config. A hidden
  // blob (Task D) loads and RUNS the same way — no password needed to open it — but starts
  // veiled (`revealed:false`); the stored salt+verifier gate a later Reveal. Garbled blobs
  // fall back to today's defaults. A link in the pre-compact v1 format is recognized and
  // reported rather than opened, so a stale link in a syllabus says so instead of quietly
  // presenting a blank sampler. The URL is then cleaned so editing and reloading don't keep
  // re-importing the original config.
  useEffect(() => {
    const blob = new URLSearchParams(window.location.search).get("s");
    if (!blob) return;
    const decoded = decodeConfig(blob);
    const cleanURL = () => window.history.replaceState(null, "", window.location.pathname);
    if (!decoded) { cleanURL(); return; }
    if (decoded.stale) {
      setShareErr(true);
      setShareMsg("⚠ This link was made by an older version of PRISM and can't be opened — ask for a new one.");
      cleanURL();
      return;
    }
    // A shared-link import is a load, not a user edit — don't let it arm the unsaved-changes
    // guard (Phase 7). Mirrors applySession's suppression.
    suppressDirtyRef.current = true;
    applyConfig(decoded.config);
    if (decoded.hidden) {
      setHidden(true); setRevealed(false); setHiddenData({ salt: decoded.salt, pw: decoded.pw });
    }
    cleanURL();
  }, [applyConfig]);

  // Tracked-statistic data model (Phase 2): columns authored by selecting overlays
  // in Sample Results; `collectRows` is the accumulator (one row per collected
  // sample, keyed by stat id) that later phases will fill.
  const [trackedStats, setTrackedStats] = useState([]);
  const [collectRows, setCollectRows] = useState([]);
  // Linked highlighting for Collect Statistics: a set of collected-row `_id`s shared
  // by the CollectTable (rows) and the DistributionPlot (dots), toggled from either.
  const [collectSelectedIds, setCollectSelectedIds] = useState(() => new Set());
  const [collectScroll, setCollectScroll] = useState(null); // { id } — reveal a just-selected row
  // The divider cut on the Collect (sampling-distribution) plot, lifted up so the generated
  // inference code mirrors the actual cutoff. `{ statId, cuts, range, dir, by, pct, band, bounds }` | null. The setter
  // dedupes (the plot re-reports each render) so an unchanged cut doesn't loop re-renders.
  const [dividerState, setDividerState] = useState(null);
  // `bounds` (each cut's neighbouring collected values, for codegen's cut literal) change when a
  // new batch lands, so they join the compare. Infinity-safe (JSON would turn it into null).
  const boundsKey = b => (b ? b.map(x => [x.maxBelow, x.minAtOrAbove, x.maxAtOrBelow, x.minAbove].join(",")).join(";") : "");
  const onCollectDivider = useCallback(d => {
    setDividerState(prev => {
      const same = prev === d || (prev && d && prev.statId === d.statId && prev.mode === d.mode && prev.range === d.range &&
        prev.dir === d.dir && prev.by === d.by && prev.pct === d.pct && prev.band === d.band &&
        prev.cuts.length === d.cuts.length && prev.cuts.every((v, i) => v === d.cuts[i]) &&
        boundsKey(prev.bounds) === boundsKey(d.bounds));
      return same ? prev : d;
    });
  }, []);
  // The active summary overlays (boxplot / mean / SD) on the Collect plot, lifted up so the
  // generated inference code computes those statistics over the sampling distribution. Deduped
  // like the divider so an unchanged report doesn't loop re-renders. `{ statId, mean, sd, box }` | null.
  const [overlayState, setOverlayState] = useState(null);
  const onCollectOverlays = useCallback(o => {
    setOverlayState(prev => {
      const same = prev === o || (prev && o && prev.statId === o.statId &&
        prev.mean === o.mean && prev.sd === o.sd && prev.box === o.box);
      return same ? prev : o;
    });
  }, []);
  // Plot view state for Save/Open (Phase 4). Each slot ("eda"/"sample"/"collect") holds its
  // host's { xVar, yVar, selectedIds, plot } blob as a JSON STRING, so dedup is a stringify
  // compare (scales to ~20 plot fields, unlike the hand-written compare above) and buildSaveFile
  // just JSON.parses it. Reported UNCONDITIONALLY — not gated on codeLang, since that gate is
  // exactly why dividerState/overlayState go stale with the code panel off.
  const [viewState, setViewState] = useState({});
  const setSlotView = useCallback((slot, v) => {
    setViewState(prev => {
      const s = JSON.stringify(v);
      return prev[slot] === s ? prev : { ...prev, [slot]: s };
    });
  }, []);
  const onEdaView = useCallback(v => setSlotView("eda", v), [setSlotView]);
  const onSampleView = useCallback(v => setSlotView("sample", v), [setSlotView]);
  const onCollectView = useCallback(v => setSlotView("collect", v), [setSlotView]);
  // Bumped on Open (Phase 5) to remount the plots so their lazy useState re-seeds from
  // initialView. `initialViews` is memoized on sessionKey ONLY (viewState deliberately omitted):
  // it captures the view at remount time and does NOT re-seed as the plots report changes back
  // during a normal session — the seed is a one-shot at mount, so feedback can't loop.
  const [sessionKey, setSessionKey] = useState(0);
  const initialViews = useMemo(() => ({
    eda:     viewState.eda     ? JSON.parse(viewState.eda)     : undefined,
    sample:  viewState.sample  ? JSON.parse(viewState.sample)  : undefined,
    collect: viewState.collect ? JSON.parse(viewState.collect) : undefined,
  }), [sessionKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleCollectId = id => {
    const adding = !collectSelectedIds.has(id);
    setCollectSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
    if (adding) setCollectScroll({ id });
  };
  // The most recently finished manual draw: { id, rows }. Tracking a stat seeds its
  // value for this sample immediately (its number is on the plot right now), and the
  // per-run accumulator tags that sample's row with this id so a later track fills the
  // same row instead of starting a new one.
  const [currentSample, setCurrentSample] = useState(null);
  // Formulas over the sampler's columns (Sample Results). Column formulas are recomputed on
  // every drawn sample before any statistic, so they're tracked/collected like a device
  // variable; summary formulas are a single trackable value per sample. `statRows` (defined
  // with `columns` below) is the ONE place sample rows gain those values — every stat call
  // goes through it, on both accumulation paths.
  const [sampleFormulas, setSampleFormulas] = useState([]);
  // A sampler with 2+ stages can turn on a Join column (the Draws table's Join checkbox): a
  // hidden, locked formula (`auto: "join"`, `join(A, B, …)`) that follows the stages. Its
  // presence in sampleFormulas IS the on/off state (saved with Save like any formula).
  // Bumped to force a re-render after a guard is declined, so controlled inputs
  // (sample-size box, device fields) snap back to their unchanged state instead of
  // showing the rejected edit.
  const [, setGuardTick] = useState(0);
  const rejectEdit = () => setGuardTick(t => t + 1);

  // Toggle tracking of a stat (clicking its number on the plot adds it, or removes
  // it if that exact statistic — same statLabel — is already tracked). Adding seeds
  // the current sample's value into the table at once (its number is visible now).
  // Add a stat spec as a tracked column (no toggle) and seed the current sample's
  // value for it immediately (its number is on the plot now). Dedupes by statLabel.
  // Shared by click-to-track and tracked summary formulas.
  const addTrackedStat = spec => {
    if (trackedStats.some(s => statKey(s) === statKey(spec))) return;
    const newStat = { id:uid(), target:"", condVar:"", condVal:"", variable2:"", ...spec };
    setTrackedStats(ts => [...ts, newStat]);
    if (!currentSample) return;
    setCollectRows(rows => {
      const idx = rows.findIndex(r => r._id === currentSample.id);
      if (idx >= 0) {
        const copy = rows.slice();
        copy[idx] = { ...copy[idx], [newStat.id]: computeStat(newStat, statRows(currentSample.rows)) };
        return copy;
      }
      // No row for this sample yet (nothing was tracked when it was drawn) — create it
      // now with every tracked stat (including the new one) computed on that sample.
      const row = { _id: currentSample.id, ...computeStatRow([...trackedStats, newStat], statRows(currentSample.rows), computeStat) };
      return [...rows, row];
    });
  };
  // Click-to-track: clicking a number on the plot adds it, or removes it if that exact
  // statistic (same statLabel) is already tracked.
  const trackStat = spec => {
    const key = statKey(spec);
    if (trackedStats.some(s => statKey(s) === key)) untrackStatByKey(key);
    else addTrackedStat(spec);
  };
  const untrackStatByKey = key => setTrackedStats(ts => dropDependents(ts, ts.filter(s => statKey(s) === key).map(s => s.id)));
  // Remove a column (by id) and cascade to any derived column that references it —
  // a derived statistic is meaningless once one of its operands is gone (Phase 5).
  const untrackStat = id => setTrackedStats(ts => dropDependents(ts, [id]));
  // Rename a tracked column (any kind). An empty name clears the custom label, reverting to
  // the formula / auto label. `colLabel` honors `.name` on every column kind (see expr.js).
  const renameStat = (id, name) => setTrackedStats(ts => ts.map(s => s.id === id ? { ...s, name: name || undefined } : s));

  // Add a derived column { kind:"derived", tokens, inputs } and backfill its value
  // into every already-collected row at once (operands are existing columns, so no
  // re-sampling is needed). Both accumulation paths compute it for new rows too.
  // `id` is optional: the Formulas area pre-assigns one so its draft row keeps its identity
  // (and the caret) when the draft becomes a real column.
  const addDerivedStat = (tokens, inputs, name, id) => {
    const newStat = { id:id || uid(), kind:"derived", tokens, inputs };
    if (name) newStat.name = name;
    setTrackedStats(ts => [...ts, newStat]);
    setCollectRows(rows => rows.map(r => ({ ...r, [newStat.id]: evalExpr(tokens, sid => r[sid]) })));
  };
  // Edit a derived column's formula in place and refill it for every collected row (its
  // operands are already in each row, so no re-sampling).
  const updateDerivedStat = (id, tokens, inputs) => {
    setTrackedStats(ts => ts.map(s => s.id === id ? { ...s, tokens, inputs } : s));
    setCollectRows(rows => rows.map(r => ({ ...r, [id]: evalExpr(tokens, sid => r[sid]) })));
  };

  // Track the ruler's A − B as a derived column (Phase 6c). Each operand is either a
  // measure (a stat spec) or a plain constant ({ value }); at least one is a measure.
  // Ensures both measure operands exist as tracked columns (deduped by statLabel, seeding
  // the current sample like addTrackedStat), then adds a derived `A − B` column that
  // backfills every collected row from the stored operand values (like addDerivedStat).
  const trackDifference = (opA, opB) => {
    const stats = trackedStats.slice();
    const newPlain = []; // operand columns created by this call
    const tokenFor = op => {
      if (!op.spec) return { k:"num", v: parseFloat(Number(op.value).toFixed(4)) };
      const key = statKey(op.spec);
      let col = stats.find(s => s.kind !== "derived" && statKey(s) === key);
      if (!col) {
        col = { id:uid(), target:"", condVar:"", condVal:"", variable2:"", ...op.spec };
        stats.push(col); newPlain.push(col);
      }
      return { k:"col", id: col.id };
    };
    const tokens = [tokenFor(opA), { k:"op", v:"-" }, tokenFor(opB)];
    // Skip if an identical difference is already a column.
    const sig = JSON.stringify(tokens);
    if (stats.some(s => s.kind === "derived" && JSON.stringify(s.tokens) === sig)) return;
    const inputs = [...new Set(tokens.filter(t => t.k === "col").map(t => t.id))];
    // Auto-name the common case: a difference of two measures of the SAME statistic reads
    // as diff_mean1 / diff_median1 / diff_prop1 (etc.), numbered so repeats stay distinct.
    // Mixed-fn or constant-operand differences keep the formula label (no name).
    let name;
    if (opA.spec && opB.spec && opA.spec.fn && opA.spec.fn === opB.spec.fn) {
      const tok = opA.spec.fn === "proportion" ? "prop" : opA.spec.fn;
      const prefix = "diff_" + tok;
      const re = new RegExp("^" + prefix + "(\\d+)$");
      const next = stats.reduce((m, s) => {
        const mt = s.kind === "derived" && s.name && re.exec(s.name.trim());
        return mt ? Math.max(m, +mt[1]) : m;
      }, 0) + 1;
      name = prefix + next;
    }
    const derived = { id:uid(), kind:"derived", tokens, inputs, ...(name ? { name } : {}) };
    const nextStats = [...stats, derived];
    setTrackedStats(nextStats);
    setCollectRows(rows => {
      let out = rows.slice();
      if (currentSample && newPlain.length) {
        const idx = out.findIndex(r => r._id === currentSample.id);
        if (idx >= 0) {
          const patch = {};
          const sr = statRows(currentSample.rows);
          newPlain.forEach(s => { patch[s.id] = computeStat(s, sr); });
          out[idx] = { ...out[idx], ...patch };
        } else {
          out = [...out, { _id: currentSample.id, ...computeStatRow(nextStats.filter(s => s.kind !== "derived"), statRows(currentSample.rows), computeStat) }];
        }
      }
      return out.map(r => ({ ...r, [derived.id]: evalExpr(tokens, sid => r[sid]) }));
    });
  };

  // Batch accumulation ("Collect N") for the tracked-stat table
  const [batchSize, setBatchSize] = useState(999);
  const [batchCollecting, setBatchCollecting] = useState(false);
  const [batchProgress, setBatchProgress] = useState(0);
  const batchCancelRef = useRef(false);

  // ── Invalidation helpers ──────────────────────────────────────────────────
  // Which pipeline stage a tracked stat references — by stable stage id. A spec's
  // variable/variable2/condVar hold a COLUMN id, which for a row-sample stage is
  // `${stage.id}::${headerIndex}`, so a match is the stage id itself OR a column it owns.
  const refMatchesStage = (ref, stageId) => ref === stageId || (typeof ref === "string" && ref.startsWith(stageId + "::"));
  // A stat over a formula (key "ƒ:…") may read any stage, so it counts as dependent on each.
  const isFormulaRef = ref => typeof ref === "string" && ref.startsWith("ƒ:");
  const statDependsOn = (s, stageId) =>
    [s.variable, s.variable2, s.condVar].some(r => refMatchesStage(r, stageId) || isFormulaRef(r));
  // A tracked stat stays valid only if every device it references still exists.
  // `ids` is the set of live device ids. Derived columns reference statistic columns
  // (not pipeline devices) so they are governed by `dropDependents`/`dropInvalid`.
  const statVarsValid = (s, ids) =>
    s.kind === "derived" ||
    ((!s.variable || ids.includes(s.variable)) &&
     (!s.variable2 || ids.includes(s.variable2)) &&
     (!s.condVar || ids.includes(s.condVar)));
  // A numeric-only stat (mean/SD/…) is invalidated when a device it averages over is
  // no longer numeric — e.g. relabeling or adding an outcome turns the device's variable
  // categorical. `kinds` is deviceId → {numeric,time} for the post-edit pipeline. Derived
  // columns and value-tallying stats (count/countVal/proportion) are kind-agnostic.
  const statKindInvalid = (s, kinds) => {
    if (s.kind === "derived" || !NUMERIC_FNS.has(s.fn)) return false;
    return [s.variable, s.variable2].some(v => v && kinds[v] && !kinds[v].numeric);
  };
  // Remove the given stat ids and cascade to any derived column whose operands
  // (`inputs`) reference a removed id — settling chains of derived-on-derived.
  const dropDependents = (stats, removeIds) => {
    const gone = new Set(removeIds);
    let changed = true;
    while (changed) {
      changed = false;
      stats.forEach(s => {
        if (s.kind === "derived" && !gone.has(s.id) && s.inputs.some(i => gone.has(i))) { gone.add(s.id); changed = true; }
      });
    }
    return stats.filter(s => !gone.has(s.id));
  };
  // Drop stat columns whose pipeline devices vanished, then cascade-drop any derived
  // column orphaned by that removal (Phase 5 analog of the variable-dependency guard).
  const dropInvalid = (stats, ids) => {
    const invalid = stats.filter(s => !statVarsValid(s, ids)).map(s => s.id);
    return dropDependents(stats, invalid);
  };
  // Distribution fingerprint of a single device, keyed by stable outcome ids so it
  // ignores pure relabelings and cosmetic color edits. Only a real change to what gets
  // drawn — counts, probabilities, with/without replacement, adding/removing outcomes.
  const deviceShape = d => {
    const base = { type:d.type, withReplacement:d.withReplacement };
    if (d.type === "stacks") base.items = d.items.map(it => ({ id:it.id, count:it.count }));
    if (d.type === "mixer") base.balls = d.balls.map(b => b.id);
    if (d.type === "spinner") base.slices = d.slices.map(s => ({ id:s.id, pct:s.pct }));
    return base;
  };
  // A stage's fingerprint covers the union of its branches (each branch's condition and
  // its device shape), so adding/removing/re-conditioning a branch is structural and
  // warns-and-clears, while a pure relabel inside a branch device is still ignored.
  const samplingShape = stage => JSON.stringify(stage.branches.map(b => ({ condVar:b.condVar, condVal:b.condVal, dev: deviceShape(b.device) })));
  // Combined outcome-relabel map across a stage's branch devices (matched by branch id,
  // then outcome id). Drives both tracked-spec rewriting and downstream branch-condition
  // rewriting (a fork keyed on this stage must follow a renamed outcome).
  const stageLabelMap = (oldStage, newStage) => {
    const map = {};
    const oldB = Object.fromEntries(oldStage.branches.map(b => [b.id, b]));
    newStage.branches.forEach(nb => {
      const ob = oldB[nb.id];
      if (!ob || ob.device.type !== nb.device.type) return;
      const coll = { stacks:"items", mixer:"balls", spinner:"slices" }[ob.device.type];
      if (!coll) return;
      const oldById = {};
      (ob.device[coll] || []).forEach(it => { oldById[it.id] = it.label; });
      (nb.device[coll] || []).forEach(it => {
        if (oldById[it.id] !== undefined && oldById[it.id] !== it.label) map[oldById[it.id]] = it.label;
      });
    });
    return map;
  };
  // Seamless OUTCOME-relabel propagation: when an edit renames one of a stage's outcome
  // labels, rewrite any tracked spec whose target/condVal stored that label so its column
  // and future draws follow the new label — no warning, results kept. A stage (column)
  // rename needs NO handling: specs reference the stage's stable id, which never changes.
  const propagateRenames = (stats, oldStage, newStage) => {
    const labelMap = stageLabelMap(oldStage, newStage);
    if (Object.keys(labelMap).length === 0) return stats; // no outcome relabeled
    const sid = oldStage.id; // === newStage.id (an edit never changes the id)
    return stats.map(s => {
      const ns = { ...s };
      if (ns.variable === sid && ns.target && labelMap[ns.target] !== undefined) ns.target = labelMap[ns.target];
      if (ns.condVar === sid && ns.condVal && labelMap[ns.condVal] !== undefined) ns.condVal = labelMap[ns.condVal];
      return ns;
    });
  };
  const clearCollected = () => { setCollectRows([]); setBatchProgress(0); setCurrentSample(null); setCollectSelectedIds(new Set()); };
  // Edit the Sample Results formulas. A pure rename (the panel rewrites other formulas' text to
  // follow it) changes no value, so results are kept. Any other change to an existing formula
  // that a tracked stat reads would mix old and new values in one distribution, so it clears
  // the collected rows (after a confirm); deleting a formula drops the stats over it.
  // A combine/separate edit passes `combined = { key, touched }` (the formula column it rewrites
  // and the category values it relabels): it clears only if a tracked stat can actually change —
  // one reading a touched category, a non-count stat over the column, or (conservatively) any
  // formula-reading stat when another formula builds on the combined column.
  const combineAffects = ({ key, touched }, next) => {
    const f = sampleFormulas.find(o => "ƒ:" + o.id === key);
    const readsAny = trackedStats.some(s => [s.variable, s.variable2, s.condVar].some(isFormulaRef));
    if (!f) return readsAny;
    if (sampleApplied.results.some(r => r.id !== f.id && r.ast && refsOf(r.ast).has(f.name))) return readsAny;
    if (!next.some(x => x.id === f.id)) return false;   // deleted: the stats over it are dropped
    const T = new Set(touched.map(String));
    return trackedStats.some(s => {
      if (s.variable2 === key) return true;
      if (s.condVar === key && s.condVal !== "" && T.has(String(s.condVal))) return true;
      if (s.variable !== key) return false;
      if (s.fn === "count") return false;
      return !((s.fn === "countVal" || s.fn === "proportion") && !T.has(String(s.target)));
    });
  };
  const changeSampleFormulas = (next, combined) => {
    const prev = sampleFormulas;
    const renameAll = t => prev.reduce((acc, o) => {
      const n = next.find(x => x.id === o.id);
      return n && n.name !== o.name && o.name && n.name ? renameInFormula(acc, o.name, n.name) : acc;
    }, t);
    const changed = prev.some(o => { const n = next.find(x => x.id === o.id); return !n || renameAll(o.text) !== n.text; });
    const removedKeys = new Set(prev.filter(o => !next.some(x => x.id === o.id)).map(o => "ƒ:" + o.id));
    const readsFormula = s => [s.variable, s.variable2, s.condVar].some(isFormulaRef);
    if (changed && collectRows.length && (combined ? combineAffects(combined, next) : trackedStats.some(readsFormula))) {
      if (!safeConfirm("Changing a formula that a tracked statistic uses clears the statistics already collected in the table. Continue?")) { rejectEdit(); return false; }
      clearCollected();
    }
    if (removedKeys.size) setTrackedStats(ts => dropDependents(ts, ts.filter(s => [s.variable, s.variable2, s.condVar].some(r => removedKeys.has(r))).map(s => s.id)));
    setSampleFormulas(next);
    return true;
  };
  // Track a summary formula's value (one number per sample), like clicking a plot statistic.
  const trackFormulaSummary = r => trackStat({ fn: "formula", variable: r.key });

  // Manual statistic builder (advanced, hidden by default): authors one stat spec
  // and adds it as a column to the same tracked-stat table — not a separate workflow.

  // Output COLUMNS of the pipeline — one per normal stage, MANY for a row-sample stage (one
  // per CSV variable). This is the single source of truth for the plot/table "headers". A normal
  // column's id is its stage id; a row-sample column's id is `${stage.id}::${headerIndex}`.
  const columns = useMemo(() => pipelineColumns(pipeline), [pipeline]);
  // `varIds` are the plot/table headers; `nameOf(id)` resolves the current display name
  // (a stage's varName, or a row-sample column's CSV header), falling back to the id itself.
  // Sample formulas reference sampler columns by display name; applied rows gain each column
  // formula under FORMULA_KEY (and each summary's value — see withFormulas).
  const formulaCols = useMemo(() => columns.map(c => ({ key: c.id, name: c.name })), [columns]);
  // Keep the Join (when on) in step with the stages (one name per normal stage; a row-sample
  // stage's CSV columns aren't separate draws); it's removed when fewer than 2 stages remain.
  const joinWant = (() => {
    const names = columns.filter(c => !String(c.id).includes("::")).map(c => c.name);
    return names.length >= 2 ? joinText(names) : null;
  })();
  useEffect(() => {
    setSampleFormulas(fs => {
      const auto = fs.find(f => f.auto === "join");
      if (auto) {
        if (!joinWant) return fs.filter(f => f !== auto);
        return auto.text === joinWant ? fs : fs.map(f => f === auto ? { ...f, text: joinWant } : f);
      }
      return fs;
    });
  }, [joinWant]);
  const joinFormula = sampleFormulas.find(f => f.auto === "join") || null;
  // Join checkbox: on adds the hidden formula first in the list ("Join", or Join2… if taken);
  // off removes it through changeSampleFormulas (confirm + drop the stats that read it).
  const toggleJoin = on => {
    if (!on) return changeSampleFormulas(sampleFormulas.filter(f => f.auto !== "join"));
    if (joinFormula || !joinWant) return;
    const taken = new Set([...columns.map(c => c.name), ...sampleFormulas.map(f => (f.name || "").trim())]);
    let name = "Join", i = 1;
    while (taken.has(name)) name = "Join" + (++i);
    changeSampleFormulas([{ id: uid(), name, text: joinWant, auto: "join" }, ...sampleFormulas]);
  };
  // The Formulas panel lists only the student's own formulas; the Join stays attached (first).
  const visibleSampleFormulas = sampleFormulas.filter(f => f.auto !== "join");
  const changeVisibleSampleFormulas = (next, combined) =>
    changeSampleFormulas(joinFormula ? [joinFormula, ...next] : next, combined);
  const statRows = useCallback(rows => withFormulas(rows, formulaCols, sampleFormulas).rows, [formulaCols, sampleFormulas]);
  const sampleApplied = useMemo(() => withFormulas(sampleData, formulaCols, sampleFormulas), [sampleData, formulaCols, sampleFormulas]);
  const currentSampleStatRows = useMemo(() => currentSample ? statRows(currentSample.rows) : null, [currentSample, statRows]);
  const sampleFormulaCols = sampleApplied.results.filter(r => r.kind === "column");
  // Every formula's key (column or summary) — a tracked stat over one stays valid while it exists.
  const formulaKeys = sampleApplied.results.filter(r => r.kind !== "error").map(r => r.key);
  const varIds = [...columns.map(c => c.id), ...sampleFormulaCols.map(r => r.key)];
  const nameMap = useMemo(() => Object.fromEntries([
    ...columns.map(c => [c.id, c.name]),
    ...sampleApplied.results.map(r => [r.key, r.name || "formula"]),
  ]), [columns, sampleApplied]);
  const nameOf = useCallback(id => (id in nameMap ? nameMap[id] : id), [nameMap]);
  // Combine / separate categories on a Sample Results plot axis — writes a formula column.
  const sampleCombine = combineOps({
    formulas: sampleFormulas, results: sampleApplied.results, colNames: columns.map(c => c.name),
    keyOf: f => "ƒ:" + f.id, nameOf, newId: uid, onChange: changeSampleFormulas,
    headerOf: name => { const c = columns.find(x => x.name === name); if (c) return c.id; const r = sampleApplied.results.find(x => x.name === name); return r ? r.key : null; },
  });
  // Authoritative num/cat kind for each sampler column, keyed by column id. A normal column's
  // kind comes from the device's DECLARED outcomes (so a plot's type can't flip when a rare
  // non-numeric outcome first appears); a row-sample column uses colKind over its snapshot.
  const varKinds = useMemo(
    () => Object.fromEntries([
      ...columns.map(c => [c.id, c.kind]),
      // A formula column has no declared outcomes; its kind comes from its computed values.
      ...sampleApplied.results.filter(r => r.kind === "column").map(r => [r.key, { numeric: r.numeric, time: false }]),
    ]),
    [columns, sampleApplied]
  );
  // Whether the pipeline is a row-resampling (case) sampler. Gates add-device, run-until, and
  // sharing (the embedded snapshot would bloat/break share links).
  const hasRowSample = useMemo(() => pipeline.some(isRowSampleStage), [pipeline]);
  // A2 guard: a device name is invalid if it is blank/whitespace-only or exactly matches
  // another device's name. Invalid names flag red and block "Draw Sample". (Id-keying
  // already keeps same-named columns distinct; this is the user-facing warning so a
  // malformed, ambiguous sample isn't drawn in the first place.)
  const invalidNameIds = useMemo(() => {
    // Row-sample stages name their columns from CSV headers (not the editable varName), so they
    // are exempt from the unique/non-blank device-name rule.
    const trimmed = pipeline.map(d => isRowSampleStage(d) ? null : (d.varName || "").trim());
    const counts = {};
    trimmed.forEach(n => { if (n) counts[n] = (counts[n] || 0) + 1; });
    return new Set(pipeline.filter((d, i) => trimmed[i] !== null && (trimmed[i] === "" || counts[trimmed[i]] > 1)).map(d => d.id));
  }, [pipeline]);
  const hasNameError = invalidNameIds.size > 0;
  // Label any tracked column (plain stat → statLabel; derived → its expression
  // rendered with operands resolved). Built fresh each render so renames flow through.
  const statsById = Object.fromEntries(trackedStats.map(s => [s.id, s]));
  const labelFor = s => colLabel(s, statsById, nameOf);
  // The underlying formula, used as the header tooltip so a custom name never hides
  // what the column actually computes.
  const exprFor = s => exprLabel(s, statsById, nameOf);
  // Plain-stat columns available as operands in the Collect Statistics formulas.
  const operandCols = trackedStats
    .filter(s => s.kind !== "derived")
    .map(s => ({ id:s.id, label:statLabel(s, nameOf) }));
  // The stop rule's target stage + its outcomes (for the "run until" value dropdown).
  const stopStage = stopRule ? pipeline.find(s => s.id === stopRule.stageId) : null;
  const stopStageOutcomes = stopStage ? stageOutcomes(stopStage) : [];

  const addStage = type => {
    const m = { spinner:mkSpinner, stacks:mkStacks, mixer:mkMixer };
    const prefix = { spinner:"spin", stacks:"stk", mixer:"mix" }[type];
    setPipeline(p => {
      // Derive the next number by scanning the current pipeline for this type's
      // prefix and taking max+1. Robust to the seed stage and to remove/re-add.
      const re = new RegExp(`^${prefix}(\\d+)$`);
      const max = p.reduce((mx, s) => {
        const mt = re.exec(s.varName);
        return mt ? Math.max(mx, +mt[1]) : mx;
      }, 0);
      return [...p, mkStage(m[type](max + 1))];
    });
  };

  const handleCSVFile = file => {
    const reader = new FileReader();
    reader.onload = e => {
      const parsed = parseCSV(String(e.target.result));
      if (parsed.headers.length) setDataset({ ...parsed, name: file.name });
    };
    reader.readAsText(file);
  };

  // Seed an empty editable dataset for manual entry (shares the single `dataset`
  // slot with uploads). Two starter columns, three blank rows; the EDA table is
  // editable so the student fills it in. `_id` keys each row for stable edits.
  const startManualData = () => {
    const headers = ["x", "y"];
    const rows = Array.from({ length: 3 }, () => ({ _id: uid(), x: "", y: "" }));
    setDataset({ headers, rows, name: "Manual data" });
  };

  const updStage = (i, st) => {
    const old = pipeline[i];
    if (!isRowSampleStage(old) && !isRowSampleStage(st) && old.varName !== st.varName && old.varName && st.varName)
      setSampleFormulas(fs => fs.map(f => ({ ...f, text: renameInFormula(f.text, old.varName, st.varName) })));
    const structural = samplingShape(old) !== samplingShape(st);
    const dependent = trackedStats.some(s => statDependsOn(s, old.id));
    // Post-edit pipeline + its live COLUMN ids (a row-sample stage owns many columns; an edit
    // can also change which columns exist — e.g. reverting to a normal mixer).
    const postPipeline = pipeline.map((s, j) => j === i ? st : s);
    const liveIds = [...pipelineColumns(postPipeline).map(c => c.id), ...formulaKeys];
    // Outcome edits can flip a variable's kind (numeric ↔ categorical) — even a pure
    // relabel ("5" → "x") that samplingShape ignores. Apply outcome-relabel propagation
    // first, then find numeric-only stats (mean/SD/…) orphaned because their variable is
    // no longer numeric, so they're dropped rather than silently computing over text.
    const renamed = propagateRenames(trackedStats, old, st);
    const newKinds = Object.fromEntries(pipelineColumns(postPipeline).map(c => [c.id, c.kind]));
    const orphanIds = renamed.filter(s => statKindInvalid(s, newKinds)).map(s => s.id);
    // Distribution-structure guard: only a change to *what gets drawn* (counts,
    // probabilities, with/without replacement, branches, adding/removing outcomes) clears
    // collected results. A kind flip additionally removes the now-meaningless numeric col.
    const clearsCollected = structural && dependent && collectRows.length > 0;
    const dropsColumns = orphanIds.length > 0;
    if (clearsCollected || dropsColumns) {
      const n = orphanIds.length;
      const msg = dropsColumns
        ? "This edit makes the variable categorical, so " + n + " tracked statistic column" +
          (n > 1 ? "s that need" : " that needs") + " a numeric variable (e.g. mean/SD) will be removed" +
          (clearsCollected ? ", and the statistics already collected will be cleared." : ".") + " Continue?"
        : "Editing this sampler deletes the statistics already collected in the table. (The tracked columns are kept.) Continue?";
      if (!window.confirm(msg)) { rejectEdit(); return; }
      let next = dropInvalid(renamed, liveIds);
      if (dropsColumns) next = dropDependents(next, orphanIds);
      setTrackedStats(next);
      if (clearsCollected) clearCollected();
    } else {
      // Seamless: propagate any outcome relabels into tracked specs, keep results.
      setTrackedStats(renamed);
    }
    // Commit the edited stage, and follow any outcome relabel into DOWNSTREAM branches
    // keyed on this stage (condVar === old.id), so a fork doesn't silently stop matching.
    const labelMap = stageLabelMap(old, st);
    setPipeline(p => {
      const a = [...p]; a[i] = st;
      if (Object.keys(labelMap).length) {
        for (let j = 0; j < a.length; j++) {
          if (j === i) continue;
          a[j] = { ...a[j], branches: a[j].branches.map(b =>
            (b.condVar === old.id && b.condVal != null && labelMap[b.condVal] !== undefined)
              ? { ...b, condVal: labelMap[b.condVal] } : b) };
        }
      }
      return a;
    });
  };
  const remStage = i => {
    const removed = pipeline[i];
    const dependent = trackedStats.some(s => statDependsOn(s, removed.id));
    // Downstream branches that condition on the removed stage will be dropped too.
    const refsRemoved = pipeline.some((s, j) => j !== i && s.branches.some(b => b.condVar === removed.id));
    if (collectRows.length && (dependent || refsRemoved)) {
      if (!window.confirm("Removing this column deletes the statistics already collected in the table, and any tracked column or branch that depends on it. Continue?")) { rejectEdit(); return; }
      clearCollected();
    }
    const liveIds = [...pipelineColumns(pipeline.filter((_, j) => j !== i)).map(c => c.id), ...formulaKeys];
    setTrackedStats(ts => dropInvalid(ts, liveIds));
    setPipeline(p => p.filter((_, j) => j !== i).map(s => {
      // Drop any branch that conditioned on the removed stage; the default branch
      // (condVar === null) is always kept, so the stage collapses to unconditional.
      if (!s.branches.some(b => b.condVar === removed.id)) return s;
      return { ...s, branches: s.branches.filter(b => b.condVar !== removed.id) };
    }));
  };
  // A branch condition may only reference an UPSTREAM stage, so a move is rejected if it
  // would put a stage above one of its conditions' targets.
  const orderValid = stages => {
    const idx = {}; stages.forEach((s, k) => { idx[s.id] = k; });
    return stages.every((s, k) => s.branches.every(b => b.condVar === null || (idx[b.condVar] !== undefined && idx[b.condVar] < k)));
  };
  const movStage = (i, dir) => setPipeline(p => {
    const a = [...p], j = i + dir;
    if (j < 0 || j >= a.length) return a;
    [a[i], a[j]] = [a[j], a[i]];
    return orderValid(a) ? a : p;
  });

  // Sample-size guard: a distribution at n=10 must not be mixed with one at n=20,
  // so changing n clears the collected results (but keeps the tracked columns).
  const changeSampleSize = v => {
    const n = Math.max(1, parseInt(v) || 1);
    if (n === sampleSize) return;
    if (collectRows.length) {
      if (!window.confirm("Changing the sample size clears the statistics already collected in the table. (The tracked columns are kept.) Continue?")) { rejectEdit(); return; }
      clearCollected();
    }
    setSampleSize(n);
  };
  // A distribution drawn at fixed n must not mix with one drawn under a stop rule (n
  // varies), so switching run mode — or editing the stop rule — clears collected results.
  const guardCollectedChange = apply => {
    if (collectRows.length) {
      if (!window.confirm("Changing how samples are drawn clears the statistics already collected in the table. (The tracked columns are kept.) Continue?")) { rejectEdit(); return; }
      clearCollected();
    }
    apply();
  };
  const changeRunMode = mode => {
    if (mode === runMode) return;
    guardCollectedChange(() => {
      setRunMode(mode);
      // Seed a sensible default rule the first time "until" is chosen.
      if (mode === "until" && !stopRule && pipeline.length) {
        const st = pipeline[0];
        setStopRule({ kind:"outcome", stageId: st.id, value: (stageOutcomes(st)[0] || ""), n: 1 });
      }
    });
  };
  const changeStopRule = patch => guardCollectedChange(() => setStopRule(r => ({ ...(r || {}), ...patch })));

  const doSample = useCallback(async () => {
    if (sampling) { cancelRef.current = true; return; }
    if (hasNameError) return; // duplicate/blank device names — refuse to draw an ambiguous sample
    cancelRef.current = false;
    setSampling(true);
    setSampleData([]);
    setCurrentSample(null);
    const rows = [];
    await runAnimatedSample({
      pipeline, sampleSize, runMode, stopRule, speedRef,
      setAnimStates,
      onRow: row => { rows.push(row); setSampleData([...rows]); },
      onDone: () => {
        setSampling(false);
        if (cancelRef.current) return; // cancelled run is partial — don't record it
        // Mark this finished sample as current so tracking a stat later seeds its row.
        const sample = { id: uid(), rows };
        setCurrentSample(sample);
        // Per-run accumulation (always on): append one row of every tracked stat
        // computed on the finished sample, tagged with this sample's id.
        if (trackedStats.length) {
          const statRow = { _id: sample.id, ...computeStatRow(trackedStats, statRows(rows), computeStat) };
          setCollectRows(cr => [...cr, statRow]);
        }
      },
      cancelRef,
    });
  }, [pipeline, sampleSize, runMode, stopRule, sampling, trackedStats, hasNameError, statRows]);

  // Batch accumulation for the tracked-stat table: draw `batchSize` samples and
  // append one row per sample (each tracked stat computed on that sample). Same
  // shared draw path as doSample, so counting can't diverge.
  const doCollectTracked = () => {
    if (batchCollecting) { batchCancelRef.current = true; return; }
    if (!trackedStats.length) return;
    batchCancelRef.current = false;
    setBatchCollecting(true); setBatchProgress(0);
    const specs = trackedStats;
    const newRows = [];
    let lastRows = null;
    let rep = 0;
    // Time-sliced collect: draw for a short budget, then YIELD to the event loop, so a
    // large collect (e.g. 999 samples × a big n = millions of draws — resampling a full
    // dataset) never blocks the main thread long enough for the browser to kill the tab.
    // Scheduling goes through a MessageChannel — a non-throttled "yield to the browser":
    // unlike requestAnimationFrame it does NOT pause when the tab is hidden, and unlike
    // setTimeout it isn't clamped to ~1s in a background tab, so a collect started and then
    // backgrounded still finishes promptly. Always draws at least one sample per slice, so
    // it makes progress even when a single sample is slower than the budget.
    const SLICE_MS = 20;    // draw budget per event-loop turn before yielding
    const PAINT_MS = 200;   // min wall-clock between progress re-renders
    let lastPaint = 0;
    const chan = new MessageChannel();
    const scheduleNext = () => chan.port2.postMessage(0);
    const finish = () => {
      chan.port1.onmessage = null;
      setCollectRows(cr => [...cr, ...newRows]);
      // Show the most recent sample generated by the batch in Sample Results, so the
      // window stays current regardless of which path drew the last sample. Also point
      // currentSample at it so click-to-track seeds from the displayed sample.
      if (lastRows) {
        setSampleData(lastRows);
        setCurrentSample({ id: uid(), rows: lastRows });
      }
      setBatchProgress(100);
      setBatchCollecting(false);
    };
    chan.port1.onmessage = () => {
      const t0 = performance.now();
      do {
        const rows = drawSample(pipeline, sampleSize, { runMode, stopRule });
        lastRows = rows;
        newRows.push({ _id: uid(), ...computeStatRow(specs, statRows(rows), computeStat) });
        rep++;
      } while (rep < batchSize && !batchCancelRef.current && performance.now() - t0 < SLICE_MS);
      const done = rep >= batchSize || batchCancelRef.current;
      // Throttle the progress re-render: a full app re-render (with the sample/collect
      // plots) is far heavier than a slice of drawing, so painting every slice would
      // dominate the run. Paint at most every PAINT_MS; the final state is set in finish().
      if (!done && performance.now() - lastPaint >= PAINT_MS) {
        lastPaint = performance.now();
        setBatchProgress(Math.round(rep / batchSize * 100));
      }
      if (done) finish(); else scheduleNext();
    };
    scheduleNext();
  };

  // Build a shareable URL for the current sampler config and copy it (Task C). With a
  // password, the link is hidden (Task D): contents are veiled but it still runs.
  const doShare = password => {
    const blob = encodeConfig({ pipeline, sampleSize, runMode, stopRule, codeLang }, password ? { password } : undefined);
    const url = shareURL(blob);
    const announce = () => { setShareErr(false); setShareMsg((password ? "🔒 " : "") + "Share link copied to clipboard"); setTimeout(() => setShareMsg(""), 2200); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(announce).catch(() => safePrompt("Copy this link:", url));
    } else {
      safePrompt("Copy this link:", url);
    }
  };
  // A hidden sampler is concealed until revealed in this session (Task D). While
  // concealed the device internals are never rendered (so they can't be peeked at in
  // devtools), but the sampler still draws/collects from the in-memory pipeline.
  const concealed = hidden && !revealed;
  // Re-prompt for the password to unlock editing/inspection this session. Validates against
  // the stored verifier, so the plaintext password is never kept around.
  const revealSampler = () => {
    if (!hiddenData) { setRevealed(true); return; }
    const pw = safePrompt("Enter the password to reveal this sampler:");
    if (pw == null) return;
    if (!checkHiddenPassword(hiddenData.salt, hiddenData.pw, pw)) { safeAlert("Incorrect password."); return; }
    setRevealed(true);
  };

  // Locked share: prompt once for a password, then produce a hidden link (the plain Share
  // button copies directly with no dialog). Empty/cancelled prompt → no link.
  const shareLocked = () => {
    const pw = safePrompt("Set a password to hide the sampler (sharers will need it to view the contents):");
    if (pw == null || pw === "") return;
    doShare(pw);
  };

  const exportCSV = (data, name) => {
    const cols = Object.keys(data[0] || {});
    const csv = [cols.join(","), ...data.map(r => cols.map(c => r[c]).join(","))].join("\n");
    // Blob, not a data: URI — a data: href silently no-ops past Chrome's ~2 MB ceiling,
    // which a 999-row collect export can exceed (matches persist.js's downloadJSON).
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  };

  // Save the whole session to a `.prism` file (lib/persist.js). Unlike Share (which drops the
  // dataset and results to fit a URL), this persists everything a student produced — dataset,
  // drawn samples, tracked stats, collected rows, and plot view — as plain, inspectable JSON.
  // Not gated on hasRowSample: the dataset travels with the file, so a case-resampling sampler
  // saves fine. A hidden sampler stays veiled (buildSaveFile reuses its stored salt/verifier).
  const saveSession = () => {
    const state = {
      hidden, hiddenData, pipeline, sampleSize, runMode, stopRule,
      dataset, sampleData, currentSample, sampleFormulas,
      trackedStats, collectRows, collectSelectedIds, batchSize,
      codeLang, cbMode, animSpeed, dark,
      // Each slot's blob is a JSON string; parse back to an object for the plain-JSON file.
      view: Object.fromEntries(Object.entries(viewState).map(([k, v]) => [k, JSON.parse(v)])),
    };
    const filename = suggestFilename(state);
    downloadJSON(buildSaveFile(state), filename);
    dirtyRef.current = false; // Save clears unsaved-changes; touches no dirty-tracked dep itself.
    flashFileMsg("⬇ Saved " + filename);
    setLiveMsg("Session saved to " + filename + ".");
  };

  // Restore a whole session from a parsed `.prism` file (lib/persist.js). This is the ONE real
  // refactor in the Save/Open roadmap: unlike the mount-time URL importer, Open runs mid-session,
  // so it must NOT reuse applyConfig alone — that only writes the authoring slots and would weld
  // the new sampler onto the old results. applySession writes EVERY remaining slot exhaustively
  // (including ones whose saved value is empty), in one pass, so there is no half-open state.
  const applySession = session => {
    // The batched state writes below are an Open, not user edits — swallow the one dirty-effect
    // run they trigger so a freshly opened session starts clean (Phase 7).
    suppressDirtyRef.current = true;
    // applyConfig migrates + rekeys authoring; its idMap is identity for any well-formed file
    // (Finding 3). A NON-identity map means a legacy flat pipeline got fresh ids, orphaning every
    // sampleData/currentSample/collectRows key — restore authoring but DROP results (Trap B):
    // silently-wrong results are worse than none.
    const { idMap, stages } = applyConfig(session);
    const identity = Object.keys(idMap).every(k => idMap[k] === k);
    // Self-heal a hand-edited file that references a deleted stage, reusing the app's own
    // invalidation (dropInvalid) rather than a parallel validator (Trap E). applyConfig already
    // set the rekeyed stats; refine that same list against the restored pipeline's live columns.
    const rekeyed = rekeyStats(Array.isArray(session.trackedStats) ? session.trackedStats : [], idMap);
    // Live columns = the restored stages PLUS the restored formula columns ("ƒ:"+id), exactly as the
    // edit paths build `liveIds`. Omitting the formulas dropped every stat that reads one (e.g. a
    // count conditioned on the auto Join), so a reopened file showed an empty Collect section even
    // though its collected rows were restored.
    const restoredFormulaKeys = identity ? (session.sampleFormulas || []).map(f => "ƒ:" + f.id) : [];
    setTrackedStats(dropInvalid(rekeyed, [...pipelineColumns(stages).map(c => c.id), ...restoredFormulaKeys]));

    setDataset(session.dataset || null);
    setSampleData(identity ? session.sampleData : []);
    setCurrentSample(identity ? session.currentSample : null);
    setSampleFormulas(identity ? (session.sampleFormulas || []) : []);
    setCollectRows(identity ? session.collectRows : []);
    setCollectSelectedIds(new Set(identity ? session.collectSelectedIds : []));
    setCollectScroll(null);
    setBatchSize(session.batchSize);
    setBatchProgress(0);
    // dividerState/overlayState are derived — the ~onCollectDivider/onCollectOverlays effects
    // re-report them from the restored view. Clearing avoids a stale value flashing.
    setDividerState(null);
    setOverlayState(null);
    setCbMode(session.cbMode);
    setAnimSpeed(session.animSpeed);
    // Restoring the saved theme also persists it to localStorage (via the dark effect at ~48-50).
    // Intentional (Phase 7): opening a session adopts its theme as the app theme, the same way the
    // Dark toggle does — a low-stakes, easily reversed preference, not silent data loss.
    setDark(session.dark);
    // Hidden veil inherits the share link's threat model: opens + runs for anyone, password gates
    // Reveal. A veiled file always opens concealed regardless of how it was saved.
    setHidden(session.hidden);
    setRevealed(!session.hidden);
    setHiddenData(session.hiddenData);
    // viewState stores JSON STRINGS; session.view is a plain object of plain plot blobs.
    setViewState(Object.fromEntries(Object.entries(session.view || {}).map(([k, v]) => [k, JSON.stringify(v)])));
    setSessionKey(k => k + 1); // LAST — remounts the plots so their lazy useState re-seeds from initialView
    if (!identity) safeAlert("This file was saved in an older format, so the sampler was restored but its drawn samples and collected results could not be.");
  };

  // Open a `.prism` file: parse (never throws → {ok,error}), confirm before discarding meaningful
  // in-session work (safeConfirm — the mount-adjacent action the safe wrappers exist for), apply.
  const handleOpenFile = file => {
    const reader = new FileReader();
    reader.onload = e => {
      const res = parseSaveFile(String(e.target.result));
      if (!res.ok) { safeAlert(res.error); return; }
      if ((collectRows.length || dataset || sampleData.length) &&
          !safeConfirm("Open this session? Your current dataset, drawn samples, and collected results will be replaced.")) return;
      applySession(res.session);
      const label = res.session.dataset ? res.session.dataset.name : (res.session.hidden ? "hidden sampler" : "session");
      flashFileMsg("📂 Opened " + label);
      setLiveMsg("Session opened" + (res.session.dataset ? " — " + res.session.dataset.name : "") + ".");
    };
    reader.readAsText(file);
  };

  // Polite screen-reader announcements (4.1.3): when a draw or a batch collection
  // finishes, mirror the visual result into the aria-live region near the page top.
  const prevSampling = useRef(false), prevCollecting = useRef(false);
  useEffect(() => {
    if (prevSampling.current && !sampling && sampleData.length) setLiveMsg("Sample complete — " + sampleData.length + " draws.");
    prevSampling.current = sampling;
  }, [sampling, sampleData.length]);
  useEffect(() => {
    if (prevCollecting.current && !batchCollecting) setLiveMsg("Collection complete — " + collectRows.length + " rows collected.");
    prevCollecting.current = batchCollecting;
  }, [batchCollecting, collectRows.length]);

  // Mark the session dirty on any edit to persistable state (Phase 7). Marks dirty only when a
  // tracked reference actually changed since the last observation — the first observation (and
  // StrictMode's identical-ref re-run of it) just seeds the snapshot, so a fresh app is never
  // "dirty". Save/Open drive dirty back to false: Open changes several deps in one batched
  // render, so suppressDirtyRef lets that single run clear the flag instead of re-setting it;
  // Save touches none of them and clears dirtyRef directly.
  useEffect(() => {
    const snap = [pipeline, dataset, sampleData, currentSample, collectRows, trackedStats, sampleSize, runMode, stopRule, sampleFormulas];
    const prev = dirtyDeps.current;
    dirtyDeps.current = snap;
    if (prev === null) return;                                  // first observation — seed only
    if (!snap.some((v, i) => v !== prev[i])) return;            // no real change (StrictMode re-run)
    if (suppressDirtyRef.current) { suppressDirtyRef.current = false; dirtyRef.current = false; return; }
    dirtyRef.current = true;
  }, [pipeline, dataset, sampleData, currentSample, collectRows, trackedStats, sampleSize, runMode, stopRule, sampleFormulas]);

  // Warn before leaving with unsaved work (Phase 7). dirtyRef is only ever true after a genuine
  // edit (the mount fire is skipped, Save/Open reset it), so a fresh or just-saved session never
  // prompts. Registered once — the handler reads the live ref, so no dep churn.
  useEffect(() => {
    const handler = e => {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = ""; // required for Chrome to show the native prompt
      return "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  // Generated R/Python code (Task E), recomputed from the live config. `null` when the code
  // toggle is off so each `CodeBeside` falls back to a no-layout-cost full-width tool. Each
  // section is placed next to the tool it mirrors (sampler / sample-results / collect-table /
  // collect-plot); the generators read the same specs the UI uses (see lib/codegen.js).
  // A codegen bug must never take the app down: this runs during render with no error boundary,
  // so a throw would unmount everything (a blank page). On failure, log it and show no code.
  const code = useMemo(
    () => {
      if (codeLang === "off") return null;
      try {
        return generateCode({ pipeline, sampleSize, runMode, stopRule, trackedStats, collectedCount: collectRows.length, divider: dividerState, overlays: overlayState, hidden: concealed, formulas: sampleApplied.results }, codeLang);
      } catch (err) {
        console.error("Code generation failed", err);
        return null;
      }
    },
    [codeLang, pipeline, sampleSize, runMode, stopRule, trackedStats, collectRows.length, dividerState, overlayState, concealed, sampleApplied.results]
  );

  return (
    <div style={{ fontFamily:"'IBM Plex Sans',system-ui,sans-serif", background:"var(--bg)", minHeight:"100vh", padding:14, boxSizing:"border-box" }}>
     {/* Keyboard skip link (2.4.1) — first focusable element; visually hidden until focused. */}
     <a href="#main-content" className="skip-link sr-only">Skip to main content</a>
     {/* Polite live region (4.1.3) — announces draw/collection completion to screen readers. */}
     <div aria-live="polite" className="sr-only">{liveMsg}</div>
     {/* Content is capped and centered so the app doesn't sprawl on very wide monitors;
         the gray background still fills the viewport. */}
     <main id="main-content" style={{ maxWidth:1600, margin:"0 auto" }}>
      {/* Header */}
      <div style={{ display:"flex", alignItems:"center", gap:12, marginBottom:14, flexWrap:"wrap" }}>
        <div style={{ display:"inline-flex", flexDirection:"column", gap:2, width:"fit-content" }}>
          {/* PRISM logo (the color-blind variant swaps in with the code-panel cbMode). The
              tagline's nowrap width sizes the column; the logo fills that width via the
              width:0 / min-width:100% trick (so its large intrinsic size doesn't inflate the
              column) with height:auto keeping the aspect ratio — image matches the text below. */}
          <h1 style={{ margin:0, padding:0, lineHeight:0 }}>
            <img src={cbMode ? prismLogoCb : prismLogo} alt="PRISM"
              style={{ width:0, minWidth:"100%", height:"auto", display:"block" }} />
          </h1>
          <p style={{ margin:0, fontSize:12, color:"var(--text-3)", whiteSpace:"nowrap" }}>Python &amp; R Integrated Simulation Machine</p>
        </div>
        {/* Code-panel controls live at the top-right of the whole page; each section's code
            box then sits beside the tool it mirrors. */}
        <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:14 }}>
          <button onClick={() => setDark(d => !d)} title={dark ? "Switch to light mode" : "Switch to dark mode"}
            style={{ display:"inline-flex", alignItems:"center", gap:6, padding:"4px 10px", fontSize:12, fontWeight:600,
              background:"var(--surface)", color:"var(--text-2)", border:"1px solid var(--border-2)", borderRadius:7, cursor:"pointer" }}>
            {dark ? "Light" : "Dark"}
          </button>
          {/* Save the whole session to a .prism file (dataset + samples + tracked stats +
              collected rows + view). Header idiom, matching the Dark button — not btnNav. */}
          <button onClick={saveSession}
            title={(hidden ? "Save this session to a .prism file — the sampler stays concealed (password still required to reveal)"
                           : "Save this session to a .prism file") + (dataset ? " (includes the " + dataset.name + " dataset)" : "")}
            style={{ display:"inline-flex", alignItems:"center", gap:6, padding:"4px 10px", fontSize:12, fontWeight:600,
              background:"var(--surface)", color:"var(--text-2)", border:"1px solid var(--border-2)", borderRadius:7, cursor:"pointer" }}>
            ⬇ Save
          </button>
          {/* Open a .prism file — a real <button> drives a hidden file input via ref so the picker
              is keyboard-reachable (a11y idiom from Upload CSV). The value reset lets the same file
              be re-picked after an edit. */}
          <input ref={prismInputRef} type="file" accept=".prism,application/json" className="sr-only" tabIndex={-1}
            onChange={e => { const f = e.target.files && e.target.files[0]; if (f) handleOpenFile(f); e.target.value = ""; }} />
          <button onClick={() => prismInputRef.current && prismInputRef.current.click()}
            title="Open a saved .prism session (replaces the current one)"
            style={{ display:"inline-flex", alignItems:"center", gap:6, padding:"4px 10px", fontSize:12, fontWeight:600,
              background:"var(--surface)", color:"var(--text-2)", border:"1px solid var(--border-2)", borderRadius:7, cursor:"pointer" }}>
            📂 Open
          </button>
          {/* Saved / Opened confirmation toast (Phase 7) — green like the Share "copied" toast. */}
          {fileMsg && <span data-no-capture="1" style={{ fontSize:12, color:"var(--green-ink)", fontWeight:700 }}>{fileMsg}</span>}
          <CodeControls codeLang={codeLang} cbMode={cbMode}
            onSetLang={setCodeLang} onToggleCb={() => setCbMode(c => !c)} />
        </div>
      </div>

      {/* ── CSV / EDA STAGE ── */}
      <div style={{ background:"var(--surface)", borderRadius:14, padding:14, marginBottom:14, boxShadow:"0 1px 6px var(--shadow-sm)", border:"1px solid var(--border)" }}>
        <div style={{ display:"flex", gap:10, alignItems:"center", flexWrap:"wrap", marginBottom:12 }}>
          <h2 style={{ margin:0, fontSize:18, fontWeight:700, color:"var(--text)" }}>Data &amp; Exploratory Analysis</h2>
          {dataset && <span style={{ fontSize:12, color:"var(--text-3)" }}>{dataset.name} · {dataset.rows.length} rows · {dataset.headers.length} cols</span>}
          {/* Upload CSV — a real <button> drives a hidden file input via ref so the picker is
              keyboard-reachable (a bare <label> wrapping display:none is not focusable). */}
          <input ref={csvInputRef} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1}
            onChange={e => { const f = e.target.files && e.target.files[0]; if (f) handleCSVFile(f); e.target.value = ""; }} />
          <button onClick={() => csvInputRef.current && csvInputRef.current.click()}
            style={{ marginLeft:"auto", ...btnNav, fontSize:12 }}>Upload CSV</button>
          <button onClick={startManualData} style={{ ...btnNav, fontSize:12 }}>Enter data manually</button>
          {dataset && <button onClick={() => setDataset(null)} style={{ ...btnNav, fontSize:12 }}>✕ Clear</button>}
        </div>

        {dataset ? (
          <div>
            <EDAPlot key={sessionKey} rows={dataset.rows} headers={dataset.headers}
              onChange={(headers, rows) => setDataset(d => ({ ...d, headers, rows }))}
              formulas={dataset.formulas || []} formulaResult={edaApplied}
              onFormulasChange={formulas => setDataset(d => ({ ...d, formulas }))}
              initialView={initialViews.eda} onViewChange={onEdaView} />
            <div style={{ fontSize:12, color:"var(--text-faint)", marginTop:8 }}>
              Build a Stacks or Mixer in the sampler below, then use its <strong>Fill from data</strong> control to load a column from this dataset.
            </div>
          </div>
        ) : (
          <div style={{ color:"var(--text-faint)", textAlign:"center", padding:24, fontSize:13 }}>
            Upload a CSV to explore your data, compute statistics, and feed columns into the sampler.
          </div>
        )}
      </div>

      {/* Pipeline */}
      <div style={{ background:"var(--surface)", borderRadius:14, padding:14, marginBottom:14, boxShadow:"0 1px 6px var(--shadow-sm)", border:"1px solid var(--border)" }}>
       <CodeBeside sectionId="sampler" lines={concealed ? null : (code && code.sampler)} cbMode={cbMode}>
        <div ref={samplerRef}>
        <div style={{ display:"flex", gap:8, marginBottom:10, alignItems:"center", flexWrap:"wrap" }}>
          <h2 style={{ margin:0, fontSize:18, fontWeight:700, color:"var(--text)" }}>Sampler</h2>
          {concealed ? (
            <>
              <span style={{ fontSize:12, color:"var(--purple-ink)", fontWeight:700, display:"inline-flex", alignItems:"center", gap:5 }}>🔒 Hidden sampler — contents concealed</span>
              <button data-no-capture="1" onClick={revealSampler}
                style={{ padding:"4px 10px", background:"var(--purple-soft)", border:"1.5px solid var(--purple-soft-bd)", borderRadius:7, fontSize:12, cursor:"pointer", color:"var(--purple-ink)", fontWeight:600 }}>Reveal</button>
            </>
          ) : (
            <>
              {[["stacks", "Stacks"], ["mixer", "Mixer"], ["spinner", "Spinner"]].map(([t, l]) => {
                const dis = sampling || hasRowSample;
                return (
                <button data-no-capture="1" key={t} onClick={() => addStage(t)} disabled={dis}
                  title={hasRowSample ? "A row-resampling sampler stands alone — revert it to a normal mixer to add devices" : undefined}
                  style={{ padding:"4px 10px", background:"var(--surface-3)", border:"1.5px dashed var(--border-2)", borderRadius:7, fontSize:13, cursor:dis?"not-allowed":"pointer", color:dis?"var(--text-faint)":"var(--text-2)", opacity:dis?0.5:1 }}>+ {l}</button>
                );
              })}
              <button data-no-capture="1" onClick={() => doShare()} disabled={sampling || hasRowSample}
                title={hasRowSample ? "Row-resampling samplers embed your dataset and can't be shared" : "Copy a link that regenerates this sampler"}
                style={{ padding:"4px 10px", background:"var(--accent-soft)", border:"1.5px solid var(--accent-soft-bd)", borderRadius:7, fontSize:12, cursor:(sampling||hasRowSample)?"not-allowed":"pointer", color:(sampling||hasRowSample)?"var(--text-faint)":"var(--accent-ink)", fontWeight:600, opacity:(sampling||hasRowSample)?0.5:1 }}>🔗 Share</button>
              <button data-no-capture="1" onClick={shareLocked} disabled={sampling || hasRowSample}
                title={hasRowSample ? "Row-resampling samplers embed your dataset and can't be shared" : "Copy a password-protected link (contents concealed until the password is entered)"}
                style={{ padding:"4px 10px", background:"var(--purple-soft)", border:"1.5px solid var(--purple-soft-bd)", borderRadius:7, fontSize:12, cursor:(sampling||hasRowSample)?"not-allowed":"pointer", color:(sampling||hasRowSample)?"var(--text-faint)":"var(--purple-ink)", fontWeight:600, opacity:(sampling||hasRowSample)?0.5:1 }}>🔒 Share Locked</button>
              <CopyImageButton targetRef={samplerRef} style={{ marginLeft:0 }} label="⧉ Copy image"
                title="Copy an image of the sampler (devices + run settings) to the clipboard" />
            </>
          )}
          {shareMsg && <span data-no-capture="1" style={{ fontSize:12, color:shareErr ? "var(--red-ink)" : "var(--green-ink)", fontWeight:700 }}>{shareMsg}</span>}
          {sampling && <span data-no-capture="1" style={{ fontSize:12, color:"var(--accent-ink)", fontWeight:600 }}>drawing {sampleData.length}{runMode === "until" ? "…" : "/" + sampleSize + "…"}</span>}
          {/* Sampler run controls — these drive the pipeline below, so they live in
              its header rather than the app-level top bar (B3). */}
          <div data-capture-left style={{ marginLeft:"auto", display:"flex", gap:8, alignItems:"center", flexWrap:"wrap" }}>
            <div data-no-capture="1" style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:1 }}>
              <input type="range" min={0} max={2} step={1} value={concealed ? 2 : animSpeed} disabled={concealed}
                aria-label="Animation speed" aria-valuetext={["Slow", "Fast", "Instant"][concealed ? 2 : animSpeed]}
                title={concealed ? "Hidden samplers run instantly until revealed" : undefined}
                onChange={e => setAnimSpeed(+e.target.value)} style={{ width:96, accentColor:"#6366f1", opacity:concealed?0.5:1, cursor:concealed?"not-allowed":"pointer" }} />
              <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, color:"var(--text-faint)", width:96 }}>
                <span>slow</span><span>fast</span><span>instant</span>
              </div>
            </div>
            <select value={hasRowSample ? "fixed" : runMode} onChange={e => changeRunMode(e.target.value)} disabled={sampling || hasRowSample} style={iSm} aria-label="Run mode"
              title={hasRowSample ? "Run-until isn't available for a row-resampling sampler" : undefined}>
              <option value="fixed">Repeat n</option>
              <option value="until" disabled={hasRowSample}>Run until…</option>
            </select>
            {(runMode === "fixed" || hasRowSample) ? (
              <label style={ctrlLbl}>n =
                <NumInput value={sampleSize} min={1} max={10000} round={0}
                  onChange={v => changeSampleSize(v)}
                  style={{ ...iSm, width:60, marginLeft:4 }} />
              </label>
            ) : (
              <>
                <select value={stopRule ? stopRule.stageId : ""} disabled={sampling} aria-label="Stop when this variable"
                  onChange={e => changeStopRule({ stageId: e.target.value })} style={iSm}>
                  {pipeline.map(s => <option key={s.id} value={s.id}>{nameOf(s.id)}</option>)}
                </select>
                <select value={stopRule ? stopRule.kind : "outcome"} disabled={sampling} aria-label="Stop condition"
                  onChange={e => changeStopRule({ kind: e.target.value })} style={iSm}>
                  <option value="outcome">reaches</option>
                  <option value="count">reaches N times</option>
                  <option value="distinct">has N distinct</option>
                </select>
                {stopRule && stopRule.kind !== "distinct" && (
                  <select value={stopRule.value != null ? stopRule.value : ""} disabled={sampling} aria-label="Stop value"
                    onChange={e => changeStopRule({ value: e.target.value })} style={iSm}>
                    {stopStageOutcomes.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                )}
                {stopRule && (stopRule.kind === "count" || stopRule.kind === "distinct") && (
                  <label style={ctrlLbl}>N =
                    <NumInput min={1} value={stopRule.n || 1} disabled={sampling} round={0}
                      onChange={v => changeStopRule({ n: Math.max(1, Math.round(v) || 1) })}
                      style={{ ...iSm, width:48, marginLeft:4 }} />
                  </label>
                )}
                <label style={ctrlLbl} title="safety cap: stop after at most this many draws">max
                  <NumInput value={sampleSize} min={1} max={100000} round={0}
                    onChange={v => changeSampleSize(v)}
                    style={{ ...iSm, width:60, marginLeft:4 }} />
                </label>
              </>
            )}
            <button data-no-capture="1" onClick={doSample} disabled={hasNameError && !sampling}
              title={hasNameError && !sampling ? "Rename — device names must be unique and non-blank" : undefined}
              style={{ padding:"8px 18px", background:sampling ? "#ef4444" : (hasNameError ? "#c7c9d1" : "#6366f1"), color:"#fff", border:"none", borderRadius:8, fontWeight:700, fontSize:13, cursor:(hasNameError && !sampling) ? "not-allowed" : "pointer", minWidth:120 }}>
              {sampling ? "⏹ Stop" : "▶ Draw Sample"}
            </button>
            {hasNameError && !sampling && (
              <span data-no-capture="1" style={{ fontSize:12, color:"var(--red-ink)", fontWeight:600, maxWidth:160, lineHeight:1.2 }}>
                Rename — device names must be unique and non-blank
              </span>
            )}
            {sampleData.length > 0 && !sampling && (
              <button data-no-capture="1" onClick={() => {
                // Draw rows are keyed by device id; resolve each to its display name so the
                // exported CSV header stays human-readable.
                const rows = sampleData.map(r => { const o = { _sample: r._sample }; varIds.forEach(id => { o[nameOf(id)] = r[id]; }); return o; });
                exportCSV(rows, "sample.csv");
              }} style={{ ...btnNav, fontSize:12 }}>⬇ CSV</button>
            )}
          </div>
        </div>
        <div style={{ display:"flex", gap:8, flexWrap:"wrap", alignItems:"flex-start" }}>
          {pipeline.map((stage, i) => (
            <div key={stage.id} style={{ display:"contents" }}>
              {concealed ? (
                // Opaque placeholder: the column name stays visible (it labels the
                // results), but the device mechanism is withheld until revealed.
                <div style={{ width:150, minHeight:150, borderRadius:12, border:"1.5px solid #e3d0ff",
                  background:"repeating-linear-gradient(45deg,#faf5ff,#faf5ff 10px,#f3e8ff 10px,#f3e8ff 20px)",
                  display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:8, flexShrink:0 }}>
                  <div style={{ fontSize:34 }}>🔒</div>
                  <div style={{ fontSize:13, fontWeight:700, color:"var(--purple-ink)" }}>{nameOf(stage.id)}</div>
                  <div style={{ fontSize:12, color:"var(--text-faint)" }}>hidden device</div>
                </div>
              ) : (
                <StageCard stage={stage} index={i} total={pipeline.length} upstreamStages={pipeline.slice(0, i)}
                  nameOf={nameOf} onChange={st => updStage(i, st)} onRemove={() => remStage(i)} onMove={movStage}
                  animStates={animStates} locked={sampling} nameError={invalidNameIds.has(stage.id)} dataset={edaDataset}
                  casesEligible={pipeline.length === 1 && !!dataset} />
              )}
              {i < pipeline.length - 1 && <div style={{ alignSelf:"center", color:"#ccc", fontSize:20, flexShrink:0 }}>→</div>}
            </div>
          ))}
        </div>
        </div>
       </CodeBeside>
      </div>

      {/* Sample Results */}
      <div style={{ background:"var(--surface)", borderRadius:14, padding:14, marginBottom:14, boxShadow:"0 1px 6px var(--shadow-sm)", border:"1px solid var(--border)", opacity:sampleData.length ? 1 : 0.4, transition:"opacity 0.3s" }}>
       <CodeBeside sectionId="single" lines={code && code.single} cbMode={cbMode}>
        <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:12, flexWrap:"wrap" }}>
          <h2 style={{ margin:0, fontSize:18, fontWeight:700, color:"var(--text)" }}>Sample Results</h2>
          {sampleData.length > 0 && <span style={{ fontSize:12, color:"var(--text-3)" }}>n = {sampleData.length}</span>}
        </div>
        <SampleResults key={sessionKey} sampleData={sampleApplied.rows} computedCols={sampleFormulaCols} varNames={varIds} varKinds={varKinds} nameOf={nameOf} onTrackStat={trackStat} onTrackDiff={trackDifference} trackedStats={trackedStats}
          combine={sampleCombine} initialView={initialViews.sample} onViewChange={onSampleView}
          joinToggle={joinWant ? { on: !!joinFormula, text: joinWant, onChange: toggleJoin } : null} />
        {pipeline.length > 0 && (
          <FormulaPanel formulas={visibleSampleFormulas} results={sampleApplied.results}
            colNames={columns.map(c => c.name)} extraNames={joinFormula ? [joinFormula.name] : []}
            onChange={changeVisibleSampleFormulas}
            onTrack={sampleData.length ? trackFormulaSummary : null}
            isTracked={r => trackedStats.some(s => s.fn === "formula" && s.variable === r.key)} />
        )}
       </CodeBeside>
      </div>

      {/* Collect Statistics */}
      <div style={{ background:"var(--surface)", borderRadius:14, padding:14, boxShadow:"0 1px 6px var(--shadow-sm)", border:"1px solid var(--border)", opacity:sampleData.length ? 1 : 0.35, pointerEvents:sampleData.length ? "auto" : "none", transition:"opacity 0.3s" }}>
        <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:12, flexWrap:"wrap" }}>
          <h2 style={{ margin:0, fontSize:18, fontWeight:700, color:"var(--text)" }}>Collect Statistics</h2>
          <div style={{ marginLeft:"auto", display:"flex", gap:8, alignItems:"center", flexWrap:"wrap" }}>
            <label style={ctrlLbl}>Collect
              <NumInput value={batchSize} min={1} max={100000} round={0}
                onChange={v => setBatchSize(Math.max(1, Math.round(v) || 1))}
                style={{ ...iSm, width:70, marginLeft:4 }} />
              samples
            </label>
            <button onClick={doCollectTracked} disabled={!trackedStats.length}
              style={{ padding:"7px 16px", background:batchCollecting ? "#ef4444" : "#10b981", color:"#fff", border:"none", borderRadius:8, fontWeight:700, fontSize:13, cursor:trackedStats.length ? "pointer" : "not-allowed", opacity:trackedStats.length ? 1 : 0.5, minWidth:120 }}>
              {batchCollecting ? "⏹ " + batchProgress + "%" : "▶ Collect " + batchSize}
            </button>
            {collectRows.length > 0 && !batchCollecting && (
              <>
                <button onClick={() => { if (window.confirm("Clear all " + collectRows.length + " collected rows? (Tracked columns are kept.)")) clearCollected(); }} style={{ ...btnNav, fontSize:12 }}>✕ Clear</button>
                <button onClick={() => {
                  const rows = collectRows.map((r, i) => { const o = { _rep:i + 1 }; trackedStats.forEach(s => { o[labelFor(s)] = r[s.id] !== undefined ? r[s.id] : ""; }); return o; });
                  exportCSV(rows, "collected-statistics.csv");
                }} style={{ ...btnNav, fontSize:12 }}>Export CSV</button>
              </>
            )}
          </div>
        </div>
        {/* Stacked top-to-bottom: the tracked-statistic table, then the derived-statistic
            builder, then the sampling-distribution plot. */}
        <div style={{ marginBottom:14 }}>
          <CodeBeside sectionId="collect" lines={code && code.collect} cbMode={cbMode}>
            <CollectTable trackedStats={trackedStats} collectRows={collectRows} onRemove={untrackStat} onRename={renameStat} labelFor={labelFor} titleFor={exprFor}
              selectedIds={collectSelectedIds} onToggleSelect={toggleCollectId} scrollTarget={collectScroll} />
          </CodeBeside>
        </div>

        {/* Derived-statistic calculator — combine collected columns into a new column
            (e.g. a difference of two means, or an ANOVA-style total variation). */}
        <div style={{ borderTop:"1px solid var(--border)", paddingTop:10, marginBottom:14 }}>
          <DerivedBuilder columns={operandCols} derived={trackedStats.filter(s => s.kind === "derived")}
            onAdd={addDerivedStat} onUpdate={updateDerivedStat} onRename={renameStat} onRemove={untrackStat} />
        </div>

        {/* Sampling-distribution plot for a chosen tracked column. */}
        {trackedStats.length > 0 && collectRows.length > 0 && (
          <div style={{ borderTop:"1px solid var(--border)", paddingTop:12 }}>
            <CodeBeside sectionId="inference" lines={code && code.inference} cbMode={cbMode}>
              <DistributionPlot key={sessionKey} columns={trackedStats.map(s => ({ id: s.id, label: labelFor(s), values: collectRows.map(r => r[s.id]) }))}
                rowIds={collectRows.map(r => r._id)} selectedIds={collectSelectedIds} onToggleSelect={toggleCollectId}
                initialView={initialViews.collect} onViewChange={onCollectView}
                onDivider={codeLang === "off" ? undefined : onCollectDivider}
                onOverlays={codeLang === "off" ? undefined : onCollectOverlays} />
            </CodeBeside>
          </div>
        )}

        {/* Integrated program (Task E) — the whole simulation as one script, with the section
            symbol in the gutter (★ sampler / ● statistic / ▲ loop / ■ inference). */}
        {code && (
          <div style={{ borderTop:"1px solid var(--border)", paddingTop:12, marginTop:4 }}>
            <CodeIntegrated lines={code.integrated} cbMode={cbMode} dark={dark} />
          </div>
        )}
      </div>
     </main>
    </div>
  );
}
