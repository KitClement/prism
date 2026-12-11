import { useState, useRef, useEffect } from "react";
import { iSm, btnPlus, ctrlLbl, ctl, CTL_H } from "../lib/styles";

function Sel({ label, value, onChange, options, labels }) {
  return (
    <label style={ctrlLbl}>{label}:
      <select value={value} onChange={e => onChange(e.target.value)}
        style={{ ...iSm, marginLeft:3, cursor:"pointer" }}>
        {options.map((o, i) => <option key={o} value={o}>{labels ? labels[i] : o}</option>)}
      </select>
    </label>
  );
}

function InlineEdit({ value, onChange, style = {} }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(value);
  const ref = useRef();
  useEffect(() => setVal(value), [value]);
  useEffect(() => { if (editing) ref.current && ref.current.focus(); }, [editing]);
  if (editing) return (
    <input ref={ref} value={val}
      onChange={e => setVal(e.target.value)}
      onBlur={() => { setEditing(false); onChange(val); }}
      onKeyDown={e => { if (e.key === "Enter" || e.key === "Escape") { setEditing(false); onChange(val); } }}
      style={{ border:"1px solid #6366f1", borderRadius:3, padding:"1px 4px", fontSize:"inherit", width:"100%", background:"var(--surface)", color:"var(--text)", ...style }} />
  );
  return (
    <button type="button" onClick={() => setEditing(true)}
      aria-label={"Edit name" + (value ? ": " + value : "")}
      style={{ font:"inherit", color:"inherit", background:"none", border:"none",
        padding:0, textAlign:"left", cursor:"text",
        borderBottom:"1px dashed var(--border-2)", minWidth:20, display:"inline-block", ...style }}>
      {value || <span style={{ color:"var(--text-faint)" }}>…</span>}
    </button>
  );
}

// With/without replacement: a dropdown (styled like "Fill from data") that shows the current
// mode and offers both — a toggle button left it unclear whether its label was the current
// mode or the one a click would switch to. `fixed` (the spinner, which is always with
// replacement) shows the same control disabled.
function ReplacementToggle({ device, onChange, fixed }) {
  const withR = fixed || device.withReplacement !== false;
  return (
    <div style={{ display:"flex", marginTop:6 }}>
      <select value={withR ? "with" : "without"} disabled={fixed} aria-label="Replacement"
        onChange={fixed ? undefined : e => onChange({ ...device, withReplacement: e.target.value === "with" })}
        title={fixed ? "A spinner always samples with replacement"
          : withR ? "With replacement: each draw is put back before the next (closed top)"
          : "Without replacement: each draw is taken out before the next (open top)"}
        style={{ ...btnPlus, fontFamily:"inherit", cursor:"pointer",
          ...(fixed ? { color:"var(--text-faint)", background:"var(--surface-2)", borderColor:"var(--border)", cursor:"not-allowed" } : null) }}>
        <option value="with">↻ With replacement</option>
        {!fixed && <option value="without">→ Without replacement</option>}
      </select>
    </div>
  );
}

// Fill a device from an uploaded CSV column. Replaces the old free-text paste: a styled
// select listing the dataset's headers. Picking a column hands its raw values to `onFill`
// along with the column name + dataset name, so the device can stamp a `source` link the
// codegen reads (read.csv / pd.read_csv). Disabled with a hint when no dataset is loaded.
// `onSelectCases` (optional, mixer only) adds a "Select entire cases" choice that turns the
// device into a row-resampling sampler (one draw = one whole observation, all variables).
function FillFromData({ dataset, onFill, onSelectCases }) {
  const headers = (dataset && dataset.headers) || [];
  if (!headers.length) return (
    <button disabled title="Upload a CSV in Data & Exploratory Analysis first"
      style={{ ...btnPlus, color:"var(--text-faint)", borderColor:"var(--border)", background:"var(--surface-2)", cursor:"not-allowed" }}>
      Fill from data
    </button>
  );
  return (
    <select value="" title="Fill this device from a CSV column"
      onChange={e => {
        const h = e.target.value; if (!h) return;
        if (h === "__cases__") { onSelectCases && onSelectCases(); e.target.value = ""; return; }
        const vals = dataset.rows.map(r => r[h]).filter(v => v !== undefined && v !== "");
        onFill(vals, h, dataset.name);
        e.target.value = "";
      }}
      style={{ ...btnPlus, color:"var(--accent-ink)", borderColor:"#a5b4fc", background:"var(--xsel-cell)", cursor:"pointer" }}>
      <option value="">Fill from data…</option>
      {onSelectCases && <option value="__cases__">Select entire cases (all variables)</option>}
      {headers.map(h => <option key={h} value={h}>{h}</option>)}
    </select>
  );
}

function RangeInput({ onApply, onClose }) {
  const [val, setVal] = useState("");
  const apply = () => {
    const t = val.trim();
    const m = t.match(/^(.+?)\s+to\s+(.+)$/i);
    let items = [];
    if (m) {
      const a = m[1].trim(), b = m[2].trim();
      const an = parseFloat(a), bn = parseFloat(b);
      if (!isNaN(an) && !isNaN(bn)) {
        const step = an <= bn ? 1 : -1;
        for (let v = an; step > 0 ? v <= bn : v >= bn; v += step)
          items.push(String(Math.round(v * 1e6) / 1e6));
      } else if (a.length === 1 && b.length === 1) {
        const ac = a.charCodeAt(0), bc = b.charCodeAt(0), step = ac <= bc ? 1 : -1;
        for (let c = ac; step > 0 ? c <= bc : c >= bc; c += step)
          items.push(String.fromCharCode(c));
      }
    } else {
      items = t.split(/[\n,\t]+/).map(s => s.trim()).filter(Boolean);
    }
    onApply(items);
  };
  return (
    <div style={{ marginTop:6, padding:8, background:"var(--purple-soft)", borderRadius:8, border:"1px solid var(--purple-soft-bd)" }}>
      <div style={{ fontSize:12, color:"var(--purple-ink)", marginBottom:4 }}>
        <code>a to f</code> or <code>1 to 10</code> or comma-separated
      </div>
      <input value={val} onChange={e => setVal(e.target.value)} placeholder="e.g. 1 to 6"
        style={{ ...iSm, width:"100%", marginBottom:5 }}
        onKeyDown={e => e.key === "Enter" && apply()} autoFocus />
      <div style={{ display:"flex", gap:5 }}>
        <button onClick={apply} style={{ ...btnPlus, background:"#7c3aed", color:"#fff", borderColor:"#7c3aed" }}>Add</button>
        <button onClick={onClose} style={btnPlus}>Cancel</button>
      </div>
    </div>
  );
}

// A number input that keeps a local text buffer while focused, so the last digit CAN be
// deleted (the box goes empty) without snapping back. An empty/invalid box is remembered —
// `onChange` only fires for a parseable number — and on blur the box reverts to the live
// `value`. External changes (e.g. a drag moving a divider cut) sync in only when not editing.
// `round` (digits) controls display rounding; min/max/step/style pass straight through.
function NumInput({ value, onChange, round, style, ...rest }) {
  const fmt = v => (v == null || v === "" || isNaN(v) ? "" : String(round != null ? parseFloat(Number(v).toFixed(round)) : v));
  const [text, setText] = useState(() => fmt(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setText(fmt(value)); }, [value, editing]);
  const handle = e => {
    const t = e.target.value;
    setText(t);                       // allow empty / a partial number while typing
    if (t.trim() === "") return;      // remember the prior value — don't propagate the blank
    const n = parseFloat(t);
    if (!isNaN(n)) onChange(n);
  };
  return (
    <input type="number" value={text} onChange={handle} style={style}
      onFocus={() => setEditing(true)}
      onBlur={() => { setEditing(false); setText(fmt(value)); }} {...rest} />
  );
}

// The one on/off control for plot options. A pill: off = plain surface, on = indigo tint +
// indigo border + bold ink. (Pill = a state you toggle; the rectangular btnNav = an action.)
// `small` is the compact size used for the per-variable chips beside the X/Y selectors.
const toggleStyle = (on, small) => ({
  ...ctl, padding: small ? "0 8px" : "0 10px", borderRadius: 999, cursor: "pointer", whiteSpace: "nowrap",
  fontWeight: on ? 700 : 500,
  border: "1px solid " + (on ? "#6366f1" : "var(--border-2)"),
  background: on ? "var(--accent-soft)" : "var(--surface)",
  color: on ? "var(--accent-ink)" : "var(--text-2)",
});
// `color` (a tool toggle): while on, a dot in the tool's colour leads the label — the same
// colour as the tool's drawing on the plot and its ToolPanel's edge, tying the three together.
function Toggle({ on, onChange, label, title, small, style, color }) {
  return (
    <button type="button" className="prism-toggle" aria-pressed={!!on} title={title}
      onClick={() => onChange(!on)} style={{ ...toggleStyle(on, small), ...style }}>
      {color && on && <span aria-hidden="true" style={{ display:"inline-block", width:8, height:8, borderRadius:999,
        background:color, marginRight:6, verticalAlign:"middle", position:"relative", top:-1 }} />}
      {label}
    </button>
  );
}

// The options row a tool opens under the toggles (Divider, Ruler, Ref line, …). Tinted and
// edged in the tool's own colour, led by its name, with a × that turns the tool off — so a new
// row reads as "this belongs to that toggle", not as more general plot controls.
function ToolPanel({ name, color, onClose, children }) {
  return (
    <div role="group" aria-label={`${name} options`}
      style={{ display:"flex", gap:"8px 12px", marginBottom:8, flexWrap:"wrap", alignItems:"center", fontSize:12,
        padding:"6px 8px 6px 10px", borderRadius:8,
        background:`color-mix(in srgb, ${color} 7%, var(--surface))`,
        borderWidth:"1px 1px 1px 4px", borderStyle:"solid",
        borderColor:`color-mix(in srgb, ${color} 28%, var(--border))`, borderLeftColor:color }}>
      <span style={{ fontSize:11, fontWeight:800, color, textTransform:"uppercase", letterSpacing:".04em", whiteSpace:"nowrap" }}>{name}</span>
      {children}
      {onClose && (
        <button type="button" onClick={onClose} aria-label={`Close ${name}`} title={`Turn off ${name}`}
          style={{ marginLeft:"auto", width:22, height:22, padding:0, border:"none", borderRadius:999, background:"transparent",
            color:"var(--text-3)", fontSize:15, lineHeight:"22px", cursor:"pointer" }}>×</button>
      )}
    </div>
  );
}

// Pick one of several: joined pills sharing Toggle's on/off look. options: [[value, label], …].
function Segmented({ value, onChange, options, label }) {
  return (
    // Each segment carries its own border (neighbours overlap by 1px), and the two ends take the
    // pill's rounded outer corners — so the selected segment's indigo border follows the curve
    // exactly like a Toggle's, instead of an inset square inside a rounded frame.
    <div role="group" aria-label={label} className="prism-seg"
      style={{ display:"inline-flex", height:CTL_H, verticalAlign:"middle" }}>
      {options.map(([val, lab], i) => {
        const on = value === val, first = i === 0, last = i === options.length - 1;
        return (
          <button key={val} type="button" aria-pressed={on} onClick={() => onChange(val)}
            style={{ ...ctl, padding:"0 10px", marginLeft: first ? 0 : -1, position:"relative", zIndex: on ? 1 : 0,
              border:"1px solid " + (on ? "#6366f1" : "var(--border-2)"),
              borderRadius: `${first ? 999 : 0}px ${last ? 999 : 0}px ${last ? 999 : 0}px ${first ? 999 : 0}px`,
              background: on ? "var(--accent-soft)" : "var(--surface)", color: on ? "var(--accent-ink)" : "var(--text-2)",
              fontWeight: on ? 700 : 500, cursor:"pointer", whiteSpace:"nowrap" }}>{lab}</button>
        );
      })}
    </div>
  );
}

// A labelled cluster of toggles ("Show", "Tools"), so a long row reads as groups.
function ToggleGroup({ label, children }) {
  return (
    <div role="group" aria-label={label} style={{ display:"inline-flex", gap:5, alignItems:"center", flexWrap:"wrap" }}>
      <span style={{ fontSize:11, fontWeight:700, color:"var(--text-3)", textTransform:"uppercase", letterSpacing:".04em", marginRight:2 }}>{label}</span>
      {children}
    </div>
  );
}

export { Sel, InlineEdit, ReplacementToggle, FillFromData, RangeInput, NumInput, Toggle, Segmented, ToggleGroup, ToolPanel, toggleStyle };
