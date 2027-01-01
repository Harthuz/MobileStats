// Componentes visuais. Textos vindos da API entram sempre por textContent.

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.style.cssText = v;
    else if (k === "value" || k === "selected") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}
function svg(tag, attrs, text) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  if (text != null) el.textContent = text;
  return el;
}

/** Minutos -> "2 h 15 min". */
export function dur(min) {
  if (min == null) return "—";
  if (min > 0 && min < 1) return "< 1 min";
  const m = Math.round(min), hh = Math.floor(m / 60), mm = m % 60;
  return hh ? `${hh} h${mm ? ` ${mm} min` : ""}` : `${mm} min`;
}

/* ---------- tooltip ---------- */
const tip = document.getElementById("tip");
function showTip(x, y, head, rows) {
  tip.replaceChildren(h("div", { class: "h" }, head), ...rows.map((r) =>
    h("div", { class: "row" }, r.color && h("i", { style: `background:${r.color}` }), h("b", {}, r.value), r.name && h("span", {}, r.name))));
  tip.hidden = false;
  const b = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(x + 14, innerWidth - b.width - 8)) + "px";
  tip.style.top = (y + b.height + 22 > innerHeight ? y - b.height - 12 : y + 14) + "px";
}
export const hideTip = () => { tip.hidden = true; };
addEventListener("scroll", hideTip, { passive: true });
addEventListener("pointerdown", hideTip, true);
function bindTip(el, head, rows) {
  const at = (e) => showTip(e.clientX, e.clientY, head, rows);
  el.addEventListener("pointermove", at);
  el.addEventListener("pointerdown", at);
  // No toque, a dica continua visível depois de levantar o dedo; some ao rolar ou tocar fora.
  el.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") hideTip(); });
  el.addEventListener("focus", () => { const b = el.getBoundingClientRect(); showTip(b.left + b.width / 2, b.top, head, rows); });
  el.addEventListener("blur", hideTip);
}

/* ---------- cartão com alternância gráfico/tabela ---------- */
export function card({ title, sub, span = "", body, table }) {
  const host = h("div", {}, body);
  let asTable = false;
  const btn = table && h("button", { class: "link", type: "button", onclick: () => {
    asTable = !asTable;
    btn.textContent = asTable ? "Ver gráfico" : "Ver tabela";
    host.replaceChildren(asTable ? dataTable(table.head, table.rows) : body);
  } }, "Ver tabela");
  return h("section", { class: `card ${span}` },
    h("div", { class: "head" }, h("div", {}, h("h2", {}, title), sub && h("p", { class: "sub" }, sub)), btn), host);
}
/** A primeira coluna é texto; as demais são números alinhados à direita. */
export function dataTable(head, rows) {
  if (!rows.length) return h("p", { class: "empty" }, "Sem dados no período.");
  const cls = (i) => (i ? "r" : null);
  return h("div", { class: "scroll" }, h("table", {},
    h("thead", {}, h("tr", {}, head.map((t, i) => h("th", { class: cls(i) }, t)))),
    h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c, i) => h("td", { class: cls(i) }, c ?? "—")))))));
}
export function stats(items) {
  return h("div", { class: "stats" }, items.map((s) => h("div", { class: "stat" },
    h("div", { class: "l" }, s.label), h("div", { class: "v" }, s.value), h("div", { class: `d ${s.tone || ""}` }, s.note || ""))));
}
export function legend(items) {
  return h("div", { class: "legend" }, items.map((i) => h("span", {},
    h("i", { class: i.line ? "ln" : null, style: `background:${i.color}` }), i.name)));
}

/* ---------- colunas (simples ou empilhadas), em minutos ---------- */
function ticks(max) {
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360].find((s) => max / s <= 4.5) || 480;
  const out = [];
  for (let v = 0; v < max + step; v += step) out.push(v);
  return out;
}
const tickLabel = (v, top) => (top >= 120 ? `${+(v / 60).toFixed(1)} h` : `${v} min`);

/**
 * labels: rótulo do eixo; heads: título do tooltip; series: [{name,color,values}] (null = sem cobertura)
 * faded: Set de índices parciais; ref: {value,name}; line: {name,color,values}; notes: textos extras
 */
export function columns({ labels, heads = labels, series, faded = new Set(), ref, line, notes = [], height = 220 }) {
  const box = h("div", { class: "plot" });
  const n = labels.length;
  const isGap = (i) => series.every((s) => s.values[i] == null);
  const total = (i) => series.reduce((t, s) => t + (s.values[i] || 0), 0);
  function draw() {
    const W = box.clientWidth;
    if (!W) return;
    const T = 20, B = 24, L = 46, H = height, base = T + H;
    const tk = ticks(Math.max(1, ref ? ref.value : 0, ...labels.map((_, i) => total(i)), ...(line ? line.values.map((v) => v || 0) : [])));
    const top = tk[tk.length - 1], y = (v) => base - (v / top) * H;
    const slot = (W - L) / n, bw = Math.max(2, Math.min(24, slot * 0.66)), cx = (i) => L + slot * (i + 0.5);
    const g = svg("svg", { viewBox: `0 0 ${W} ${base + B}`, height: base + B, role: "group" });
    for (const v of tk) {
      g.append(svg("line", { x1: L, x2: W, y1: y(v), y2: y(v), stroke: v ? "var(--grid)" : "var(--axis)" }),
        svg("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, tickLabel(v, top)));
    }
    const widest = Math.max(...labels.map((l) => l.length)) * 6.6 + 10;
    const every = Math.max(1, Math.ceil(widest / slot));
    labels.forEach((l, i) => {
      if (i % every === 0) g.append(svg("text", { x: cx(i), y: base + 17, "text-anchor": "middle" }, l));
      if (isGap(i)) { // lacuna: traço curto na base, nunca uma coluna de zero
        g.append(svg("line", { x1: cx(i) - bw / 2, x2: cx(i) + bw / 2, y1: base - 5, y2: base - 5, stroke: "var(--axis)", "stroke-width": 2 }));
        return;
      }
      const parts = series.filter((s) => s.values[i] > 0);
      let acc = 0;
      parts.forEach((s, k) => {
        const y0 = y(acc), y1 = y(acc += s.values[i]), last = k === parts.length - 1;
        const hgt = Math.max(0, y0 - y1 - (k ? 2 : 0));
        if (hgt < 0.4) return;
        const r = last ? Math.min(4, bw / 2, hgt) : 0, x = cx(i) - bw / 2, b = y1 + hgt;
        g.append(svg("path", { fill: s.color, opacity: faded.has(i) ? 0.45 : 1,
          d: `M${x},${b}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + bw - r}Q${x + bw},${y1} ${x + bw},${y1 + r}V${b}Z` }));
      });
    });
    if (ref) {
      g.append(svg("line", { x1: L, x2: W, y1: y(ref.value), y2: y(ref.value), stroke: "var(--ink2)", "stroke-width": 1.5, "stroke-dasharray": "6 4" }),
        svg("text", { x: W, y: y(ref.value) - 6, "text-anchor": "end", style: "paint-order:stroke;stroke:var(--surface);stroke-width:4px" }, `${ref.name} ${dur(ref.value)}`));
    }
    if (line) {
      let d = "", pen = false;
      line.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${cx(i)},${y(v)}`; pen = true; });
      g.append(svg("path", { d, fill: "none", stroke: line.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    }
    labels.forEach((_, i) => {
      const rows = isGap(i) ? [{ value: "Sem cobertura" }] : series.length === 1
        ? [{ value: dur(total(i)), name: series[0].name, color: series[0].color }]
        : [{ value: dur(total(i)), name: "total" }, ...series.filter((s) => s.values[i] > 0).map((s) => ({ value: dur(s.values[i]), name: s.name, color: s.color })).reverse()];
      if (line && line.values[i] != null) rows.push({ value: dur(line.values[i]), name: line.name, color: line.color });
      if (ref) rows.push({ value: dur(ref.value), name: ref.name.toLowerCase() });
      if (notes[i]) rows.push({ value: notes[i] });
      const hit = svg("rect", { class: "hit", x: L + slot * i, y: T, width: slot, height: H, tabindex: 0, role: "img",
        "aria-label": `${heads[i]}: ${rows.map((r) => `${r.value} ${r.name || ""}`).join(", ")}` });
      bindTip(hit, heads[i], rows);
      g.append(hit);
    });
    box.replaceChildren(g);
  }
  let last = 0;
  new ResizeObserver(() => { if (box.clientWidth !== last) { last = box.clientWidth; draw(); } }).observe(box);
  return box;
}

/* ---------- barras horizontais ---------- */
export function hbars(items) {
  if (!items.length) return h("p", { class: "empty" }, "Nenhum uso no período.");
  const max = Math.max(...items.map((i) => i.value));
  return h("div", { class: "bars" }, items.map((i) => {
    const el = h(i.onclick ? "button" : "div", { class: "bar", type: i.onclick ? "button" : null, onclick: i.onclick },
      h("span", { class: "n" }, i.name),
      h("span", { class: "t" }, h("i", { style: `width:calc((100% - 92px) * ${i.value / max});background:${i.color || "var(--accent)"}` }), h("span", {}, dur(i.value))));
    bindTip(el, i.name, [{ value: dur(i.value), name: i.unit }, ...(i.notes || []).map((t) => ({ value: t }))]);
    return el;
  }));
}

/* ---------- mapa de calor dia da semana × hora ---------- */
export const WEEK = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"];
export function heatmap(grid, onpick) {
  const max = Math.max(1, ...grid.flat().map((v) => v || 0));
  const step = (v) => (v <= 0 ? 0 : Math.min(6, Math.ceil((v / max) * 6)));
  const cells = [h("span")];
  for (let x = 0; x < 24; x++) cells.push(h("span", { class: "hh" }, x % 3 ? "" : String(x).padStart(2, "0")));
  grid.forEach((row, w) => {
    cells.push(h("span", {}, WEEK[w]));
    row.forEach((v, x) => {
      const head = `${WEEK[w]}, ${x}h às ${x + 1}h`, text = v == null ? "Sem cobertura" : dur(v);
      const c = h("button", { type: "button", "aria-label": `${head}: ${text}`, onclick: () => onpick(x),
        style: v == null ? "background:none;box-shadow:inset 0 0 0 1px var(--grid)" : `background:var(--h${step(v)})` });
      bindTip(c, head, [{ value: text, name: v == null ? "" : "em média" }]);
      cells.push(c);
    });
  });
  return h("div", {}, h("div", { class: "heatwrap" }, h("div", { class: "heat" }, cells)),
    h("div", { class: "scale" }, h("span", {}, "0"), [0, 1, 2, 3, 4, 5, 6].map((i) => h("i", { style: `background:var(--h${i})` })), h("span", {}, `${dur(max)} por hora`)));
}
