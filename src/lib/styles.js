// Shared style constants. Exported from a module so import order can never
// reintroduce the "const is not hoisted" ordering bug.

// One control family: every button, pill, input and select is CTL_H tall with the same font,
// border and fill. Corners carry the meaning — a pill (999) is an on/off setting (ui.jsx Toggle),
// a soft rectangle (CTL_R) is an action or a field, a dashed border adds to a sampler device.
const CTL_H = 26, CTL_R = 6;
const ctl = { height:CTL_H, boxSizing:"border-box", fontFamily:"inherit", fontSize:12, lineHeight:"18px", verticalAlign:"middle" };
const iSm = { ...ctl, padding:"0 6px", borderWidth:1, borderStyle:"solid", borderColor:"var(--border-2)", borderRadius:CTL_R, background:"var(--surface)", color:"var(--text)" };
const btnX = { background:"none", border:"none", color:"var(--text-faint)", cursor:"pointer", fontSize:15, padding:"0 2px", lineHeight:1 };
const btnPlus = { ...ctl, padding:"0 10px", background:"var(--surface-3)", borderWidth:1, borderStyle:"dashed", borderColor:"var(--border-2)", borderRadius:CTL_R, cursor:"pointer", color:"var(--text-2)", fontWeight:500, whiteSpace:"nowrap" };
const btnArr = { background:"none", border:"1px solid var(--border)", borderRadius:4, fontSize:12, cursor:"pointer", color:"var(--text-3)", padding:"1px 4px" };
const btnNav = { ...ctl, padding:"0 10px", background:"var(--surface)", borderWidth:1, borderStyle:"solid", borderColor:"var(--border-2)", borderRadius:CTL_R, cursor:"pointer", color:"var(--text-2)", fontWeight:500, whiteSpace:"nowrap" };
const ctrlLbl = { fontSize:12, color:"var(--text-2)", display:"flex", alignItems:"center" };

// Code-panel sections (Task E). Four runnable sections + an integrated program, each
// color/symbol-coded to match the program's logo (four DISTINCT shapes so they stay
// distinguishable by shape alone). `cbColor` is the color-blind remap — only the two
// ambiguous hues change (red→black, green→gray); orange and blue are unchanged.
// `symbol` is an SVG path drawn centered in a 24×24 viewBox (used cut-out in the
// header gradient and in the integrated gutter). Read by every CodeBox + the gutter.
const CODE_SECTIONS = [
  { id:"sampler",   title:"Sampler",          symbol:"star",     color:"#ff2b2b", cbColor:"#000000" },
  { id:"single",    title:"Statistics",       symbol:"circle",   color:"#ffa92b", cbColor:"#ffa92b" },
  { id:"collect",   title:"For-loop",         symbol:"triangle", color:"#34ff2b", cbColor:"#9e9e9e" },
  { id:"inference", title:"Inference",        symbol:"square",   color:"#2b66ff", cbColor:"#2b66ff" },
];
// Resolve a section's effective color for the current color-blind mode. In dark mode the
// color-blind remap's dark hues (black sampler-star, gray for-loop) would vanish against the
// panel, so lift them to light equivalents that stay visible (the symbol shape still encodes
// the section, so the exact hue isn't load-bearing).
const sectionColor = (sec, cb, dark) => {
  const c = cb ? sec.cbColor : sec.color;
  if (dark) {
    if (c === "#000000") return "#e7e9ed"; // black → light
    if (c === "#9e9e9e") return "#c4c9d2"; // gray → lighter
  }
  return c;
};
// SVG path data (24×24 box, centered) for each section shape.
const SHAPE_PATH = {
  star:     "M12 2 L14.9 8.9 L22.4 9.5 L16.7 14.4 L18.5 21.7 L12 17.8 L5.5 21.7 L7.3 14.4 L1.6 9.5 L9.1 8.9 Z",
  circle:   "M12 3 A9 9 0 1 0 12 21 A9 9 0 1 0 12 3 Z",
  triangle: "M12 3 L21.5 20 L2.5 20 Z",
  square:   "M4 4 H20 V20 H4 Z",
};

export { CTL_H, CTL_R, ctl, iSm, btnX, btnPlus, btnArr, btnNav, ctrlLbl, CODE_SECTIONS, sectionColor, SHAPE_PATH };
