import { h, dur, card, dataTable, stats, legend, columns, hbars, heatmap, hideTip, WEEK } from "./charts.js";

/* No aplicativo Android, a rede fica no Java: o token nunca chega ao JavaScript. */
const native = window.Android || null;
if (native) document.documentElement.classList.add("native");

/* ---------- estado (filtros ficam salvos no navegador) ---------- */
const DEFAULTS = {
  days: 7, from: null, to: null, app: null,
  hour: { scope: "all", value: "", from: "00:00", to: "24:00", wd: [0, 1, 2, 3, 4, 5, 6] },
  goal: { value: "redes sociais", from: "06:00", to: "12:00", minutes: 20 },
};
let saved = {};
try { saved = JSON.parse(localStorage.getItem("mobilestats") || "{}"); } catch { /* estado inválido: usa o padrão */ }
const S = { ...DEFAULTS, ...saved, hour: { ...DEFAULTS.hour, ...saved.hour }, goal: { ...DEFAULTS.goal, ...saved.goal } };
const save = () => localStorage.setItem("mobilestats", JSON.stringify(S));
let savedAt = 0; // > 0 quando a resposta veio da cópia local do aplicativo
const meta = { ready: false, device: null, apps: [], categories: [] };

/* A ordem abaixo é a ordem de empilhamento validada para daltonismo. */
const CAT = [["redes sociais", "social"], ["entretenimento", "entret"], ["mensagens", "mens"], ["jogos", "jogos"],
  ["estudos", "estudos"], ["produtividade", "prod"], ["outros", "outros"], ["não classificado", "nc"]]
  .map(([name, v]) => ({ name, color: `var(--c-${v})` }));
const catColor = (n) => (CAT.find((c) => c.name === n) || CAT[7]).color;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/* ---------- datas ---------- */
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const at = (s) => new Date(s + "T12:00:00");
const dm = (s) => s.slice(8, 10) + "/" + s.slice(5, 7);
const dayHead = (s) => `${WEEK[(at(s).getDay() + 6) % 7]}, ${dm(s)}`;
function range() {
  if (!S.days && S.from && S.to) return { date_from: S.from, date_to: S.to };
  const end = new Date(), start = new Date();
  start.setDate(end.getDate() - ((S.days || 7) - 1));
  return { date_from: iso(start), date_to: iso(end) };
}

/* ---------- API ---------- */
const waiting = new Map();
window.onApi = (id, code, body, at) => { waiting.get(id)?.({ code, body, at }); waiting.delete(id); };
let seq = 0;
async function call(method, path, body) {
  let code, text;
  if (native) {
    const res = await new Promise((done) => { const id = ++seq; waiting.set(id, done); native.request(id, method, path, body ? JSON.stringify(body) : ""); });
    code = res.code; text = res.body;
    if (res.at) savedAt = Math.max(savedAt, res.at);
    if (code < 0) throw new Error(text);
  } else {
    const r = await fetch("/api/v1/" + path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
    code = r.status; text = await r.text();
  }
  let j = {};
  try { j = JSON.parse(text); } catch { /* resposta sem JSON: o código HTTP basta */ }
  if (code === 401 || code === 403) throw new Error("O servidor recusou o token deste celular.");
  if (code < 200 || code > 299) throw new Error(typeof j.detail === "string" ? j.detail : `O servidor respondeu HTTP ${code}.`);
  return j;
}
function withDevice(path, params = {}) {
  const q = new URLSearchParams(params);
  if (meta.device) { q.set("device_id", meta.device.device_id); q.set("timezone", meta.device.timezone); }
  return `${path}?${q}`;
}
const api = (path, params) => call("GET", withDevice(path, params));

/* ---------- filtros ---------- */
const seg = (label, items, cls = "") => h("div", { class: `seg ${cls}`, role: "group", "aria-label": label }, items.map((i) =>
  h("button", { type: "button", "aria-pressed": String(!!i.on), onclick: i.pick }, i.name)));
const select = (label, options, value, pick) => h("label", {}, label, h("select", { onchange: (e) => pick(e.target.value) },
  options.map(([v, t]) => h("option", { value: v, selected: v === value }, t))));
const change = (fn) => { fn(); save(); render(); };

function periodFilter() {
  const r = range();
  const date = (k, label) => h("label", {}, label, h("input", { type: "date", value: r[k], max: iso(new Date()), onchange: (e) => {
    if (!e.target.value) return;
    const next = { ...r, [k]: e.target.value };
    if (next.date_from > next.date_to) next[k === "date_from" ? "date_to" : "date_from"] = e.target.value;
    change(() => { S.days = 0; S.from = next.date_from; S.to = next.date_to; });
  } }));
  return [seg("Período", [7, 14, 30, 90].map((n) => ({ name: `${n} dias`, on: S.days === n, pick: () => change(() => { S.days = n; }) }))),
    h("div", { class: "more" }, date("date_from", "De"), date("date_to", "até"))];
}
function hm(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m || +m[2] > 59 || +m[1] * 60 + +m[2] > 1440) return null;
  return m[1].padStart(2, "0") + ":" + m[2];
}
function timeFilter(t) {
  const inp = (k, label) => h("input", { class: "hm", value: t[k], "aria-label": label, title: "HH:MM, de 00:00 a 24:00", onchange: (e) => {
    const v = hm(e.target.value);
    e.target.setAttribute("aria-invalid", String(!v));
    if (v) change(() => { t[k] = v; });
  } });
  return h("label", { class: "more" }, "Das", inp("from", "Início da faixa"), "às", inp("to", "Fim da faixa"));
}
const PRESETS = [["Dia todo", "00:00", "24:00"], ["Madrugada", "00:00", "06:00"], ["Manhã", "06:00", "12:00"], ["Tarde", "12:00", "18:00"], ["Noite", "18:00", "24:00"]];
const presetFilter = (t) => seg("Faixa do dia", PRESETS.map(([name, a, b]) => ({ name, on: t.from === a && t.to === b, pick: () => change(() => { t.from = a; t.to = b; }) })));

/* ---------- visões: cada uma devolve { filters, load } ---------- */
const validNote = (d) => `${d.valid_days} de ${d.total_days} dias com cobertura`;
const dayCols = (days, key, scale = 1) => ({ labels: days.map((x) => dm(x.date)), heads: days.map((x) => dayHead(x.date)),
  values: days.map((x) => (x.valid && x[key] != null ? x[key] * scale : null)) });
const openApp = (pkg) => { S.app = pkg; save(); location.hash = "apps"; };

const VIEWS = {
  geral: { title: "Visão geral", short: "Resumo", filters: () => [], async load() {
    const d = await api("analytics/overview", range());
    const c = dayCols(d.days, "screen_seconds", 1 / 60);
    const partial = new Set();
    d.days.forEach((x, i) => { if (x.partial_seconds != null && !x.valid) { c.values[i] = x.partial_seconds / 60; partial.add(i); } });
    const avg = d.avg_screen_seconds == null ? null : d.avg_screen_seconds / 60;
    const ch = d.change_pct;
    const used = CAT.filter((k) => d.categories.some((x) => x.name === k.name));
    const n = Math.max(1, d.valid_days);
    const perDay = (s) => s / 60 / n;
    const perDayStat = { label: "Tempo de tela por dia", value: dur(avg), note: validNote(d) };
    const todayStat = { label: "Hoje até agora", value: dur(d.today_seconds / 60), note: "até a última sincronização" };
    return [
      stats([
        ...(native ? [todayStat, perDayStat] : [perDayStat, todayStat]),
        { label: "Contra o período anterior", value: ch == null ? "—" : `${ch > 0 ? "−" : "+"}${Math.abs(ch).toLocaleString("pt-BR")}%`,
          note: ch == null ? "sem dados anteriores" : `${ch > 0 ? "▼ menos" : "▲ mais"} que ${dur(d.prev_avg_screen_seconds / 60)}`, tone: ch > 0 ? "good" : ch < 0 ? "bad" : "" },
        { label: "Trocas de app por dia", value: d.avg_opens == null ? "—" : d.avg_opens.toLocaleString("pt-BR"), note: "inclui a tela inicial" },
      ]),
      card({ title: "Tempo de tela por dia", span: "s7", sub: partial.size ? "A coluna clara é hoje, ainda incompleto" : null,
        body: columns({ labels: c.labels, heads: c.heads, series: [{ name: "de tela", color: "var(--accent)", values: c.values }], faded: partial,
          ref: avg == null ? null : { value: avg, name: "Média" }, notes: d.days.map((x, i) => (partial.has(i) ? "Dia incompleto" : x.first_open && `Primeiro uso às ${x.first_open}`)) }),
        table: { head: ["Dia", "Tempo de tela", "Trocas de app", "Primeiro uso"], rows: d.days.map((x, i) => [c.heads[i], c.values[i] == null ? "sem cobertura" : dur(c.values[i]), x.opens, x.first_open]) } }),
      card({ title: "Apps mais usados", span: "s5", sub: "Média por dia. Clique para ver os detalhes",
        body: hbars(d.apps.slice(0, 9).map((a) => ({ name: a.name, value: perDay(a.seconds), unit: "por dia", notes: [cap(a.category), `${a.opens} aberturas no período`], onclick: () => openApp(a.package) }))),
        table: { head: ["App", "Média por dia", "Total", "Aberturas"], rows: d.apps.map((a) => [a.name, dur(perDay(a.seconds)), dur(a.seconds / 60), a.opens]) } }),
      card({ title: "Uso diário por categoria", span: "s7",
        body: h("div", {}, legend(used), columns({ labels: c.labels, heads: c.heads, series: used.map((k) => ({ ...k, values: d.days.map((x) => (x.by_category ? (x.by_category[k.name] || 0) / 60 : null)) })) })),
        table: { head: ["Dia", ...used.map((k) => cap(k.name))], rows: d.days.map((x, i) => [c.heads[i], ...used.map((k) => (x.by_category ? dur((x.by_category[k.name] || 0) / 60) : "—"))]) } }),
      card({ title: "Categorias", span: "s5", sub: "Média por dia",
        body: hbars(d.categories.map((k) => ({ name: cap(k.name), value: perDay(k.seconds), unit: "por dia", color: catColor(k.name) }))),
        table: { head: ["Categoria", "Média por dia", "Total"], rows: d.categories.map((k) => [cap(k.name), dur(perDay(k.seconds)), dur(k.seconds / 60)]) } }),
      h("p", { class: "foot" }, "Dias com menos de 90% de cobertura aparecem como um traço e ficam fora das médias. O tempo de tela conta a tela ligada, inclusive bloqueada, por isso pode ser maior que a soma dos apps."),
    ];
  } },

  apps: { title: "Aplicativos", short: "Apps",
    filters: () => {
      const list = [...meta.apps].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
      return [select("App", list.map((a) => [a.package, a.name]), S.app, (v) => change(() => { S.app = v; }))];
    },
    async load() {
      if (!S.app) return [h("p", { class: "empty" }, "Nenhum aplicativo registrado ainda.")];
      const d = await api("analytics/app", { package: S.app, ...range() });
      const c = dayCols(d.daily, "seconds", 1 / 60), n = d.valid_days;
      const total = d.daily.reduce((t, x) => t + (x.seconds || 0), 0) / 60, usedDays = d.daily.filter((x) => x.seconds > 0).length;
      const avg = n ? total / n : null, hours = d.hourly_avg_minutes.map((_, i) => String(i).padStart(2, "0"));
      const heads = hours.map((x, i) => `${i}h às ${i + 1}h`);
      const stamp = (s) => `${dayHead(s.slice(0, 10))}, ${s.slice(11, 16)}`;
      return [
        stats([
          { label: `${d.name}, por dia`, value: dur(avg), note: `${cap(d.category)} · ${validNote(d)}` },
          { label: "Aberturas por dia", value: n ? Math.round(d.opens / n).toLocaleString("pt-BR") : "—", note: `${d.opens.toLocaleString("pt-BR")} no período` },
          { label: "Duração média da sessão", value: d.opens ? dur(total / d.opens) : "—" },
          { label: "Dias com uso", value: n ? `${usedDays} de ${n}` : "—" },
        ]),
        card({ title: "Uso por dia", span: "s6", body: columns({ labels: c.labels, heads: c.heads, series: [{ name: "de uso", color: "var(--accent)", values: c.values }], ref: avg ? { value: avg, name: "Média" } : null }),
          table: { head: ["Dia", "Uso"], rows: c.heads.map((x, i) => [x, c.values[i] == null ? "sem cobertura" : dur(c.values[i])]) } }),
        card({ title: "Em que horas do dia", span: "s6", body: columns({ labels: hours, heads, series: [{ name: "em média", color: "var(--accent)", values: d.hourly_avg_minutes }] }),
          table: { head: ["Hora", "Média por dia"], rows: heads.map((x, i) => [x, dur(d.hourly_avg_minutes[i])]) } }),
        card({ title: "Últimas sessões", sub: "Até 100 sessões, da mais recente para a mais antiga", body: dataTable(["Entrada", "Saída", "Duração"],
          d.sessions.slice(-100).reverse().map((s) => [stamp(s.start), s.end.slice(11, 16), s.seconds < 60 ? `${s.seconds} s` : dur(s.seconds / 60)])) }),
      ];
    } },

  horarios: { title: "Horários",
    filters: () => {
      const f = S.hour;
      const opts = [["all|", "Todos os apps"], ...meta.categories.map((c) => ["category|" + c, `Categoria: ${c}`]),
        ...[...meta.apps].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")).map((a) => ["package|" + a.package, a.name])];
      return [select("Mostrar", opts, `${f.scope}|${f.value}`, (v) => change(() => { const i = v.indexOf("|"); f.scope = v.slice(0, i); f.value = v.slice(i + 1); })),
        presetFilter(f), timeFilter(f),
        seg("Dias da semana", WEEK.map((name, i) => ({ name, on: f.wd.includes(i), pick: () => change(() => {
          const next = f.wd.includes(i) ? f.wd.filter((x) => x !== i) : [...f.wd, i].sort();
          if (next.length) f.wd = next;
        }) })), "more")];
    },
    async load() {
      const f = S.hour;
      const d = await api("analytics/hourly", { scope: f.scope, value: f.value, time_from: f.from, time_to: f.to, weekdays: f.wd.join(","), ...range() });
      const n = d.valid_days, hours = d.hours.map((x) => String(x.hour).padStart(2, "0")), heads = d.hours.map((x) => `${x.hour}h às ${x.hour + 1}h`);
      const used = CAT.filter((k) => d.by_category[k.name]);
      const series = used.length ? used.map((k) => ({ ...k, values: d.by_category[k.name] }))
        : [{ name: "em média", color: f.scope === "category" ? catColor(f.value) : "var(--accent)", values: d.hours.map((x) => x.avg_minutes) }];
      const peak = d.hours.reduce((a, b) => ((b.avg_minutes || 0) > (a.avg_minutes || 0) ? b : a));
      const days = d.daily.filter((x) => f.wd.includes((at(x.date).getDay() + 6) % 7)), c = dayCols(days, "minutes");
      const what = f.scope === "all" ? "Todos os apps" : f.scope === "category" ? cap(f.value) : (meta.apps.find((a) => a.package === f.value) || {}).name;
      return [
        stats([
          { label: `${what}, das ${f.from} às ${f.to}`, value: n ? dur(d.total_minutes / n) : "—", note: `por dia · ${n} dias com cobertura` },
          { label: "Dias com uso na faixa", value: d.frequency_pct == null ? "—" : `${d.frequency_pct.toLocaleString("pt-BR")}%` },
          { label: "Aberturas por dia", value: n ? Math.round(d.opens / n).toLocaleString("pt-BR") : "—" },
          { label: "Hora de maior uso", value: peak.avg_minutes ? `${peak.hour}h` : "—", note: peak.avg_minutes ? `${dur(peak.avg_minutes)} em média` : "" },
        ]),
        card({ title: "Média por hora do dia", span: "s7", body: h("div", {}, used.length > 1 && legend(used), columns({ labels: hours, heads, series })),
          table: { head: ["Hora", "Média por dia", "Total"], rows: d.hours.map((x, i) => [heads[i], dur(x.avg_minutes), dur(x.total_minutes)]) } }),
        card({ title: "Ranking na faixa", span: "s5", sub: "Todos os apps, média por dia",
          body: hbars(d.ranking.slice(0, 9).map((a) => ({ name: a.name, value: a.avg_minutes, unit: "por dia", notes: [`Usado em ${a.days_used} de ${n} dias`, `${a.opens} aberturas`], onclick: () => openApp(a.package) }))),
          table: { head: ["App", "Média por dia", "Dias com uso", "Aberturas"], rows: d.ranking.map((a) => [a.name, dur(a.avg_minutes), `${a.days_used} de ${n}`, a.opens]) } }),
        card({ title: "Semana por hora", sub: "Dia inteiro, todos os dias da semana. Clique em uma hora para filtrar por ela",
          body: heatmap(d.heatmap, (x) => change(() => { f.from = String(x).padStart(2, "0") + ":00"; f.to = String(x + 1).padStart(2, "0") + ":00"; })),
          table: { head: ["Hora", ...WEEK], rows: heads.map((x, i) => [x, ...d.heatmap.map((w) => dur(w[i]))]) } }),
        card({ title: "Uso na faixa, dia a dia", body: columns({ labels: c.labels, heads: c.heads, height: 170, series: [{ name: "na faixa", color: series.length === 1 ? series[0].color : "var(--accent)", values: c.values }] }),
          table: { head: ["Dia", "Uso na faixa"], rows: c.heads.map((x, i) => [x, c.values[i] == null ? "sem cobertura" : dur(c.values[i])]) } }),
      ];
    } },

  metas: { title: "Metas",
    filters: () => {
      const g = S.goal;
      return [select("Categoria", meta.categories.map((c) => [c, cap(c)]), g.value, (v) => change(() => { g.value = v; })), timeFilter(g),
        h("label", {}, "Limite", h("input", { class: "num", type: "number", min: 0, max: 1440, value: g.minutes, onchange: (e) => {
          const v = e.target.valueAsNumber;
          if (v >= 0) change(() => { g.minutes = v; });
        } }), "min por dia")];
    },
    async load() {
      const g = S.goal;
      const d = await api("analytics/progress", { scope: "category", value: g.value, time_from: g.from, time_to: g.to, goal_minutes: g.minutes, ...range() });
      const c = dayCols(d.daily, "minutes"), ok = d.daily.filter((x) => x.valid), met = ok.filter((x) => x.met).length;
      const avg = ok.length ? ok.reduce((t, x) => t + x.minutes, 0) / ok.length : null, over = avg == null ? null : avg - g.minutes;
      const last = ok[ok.length - 1], ma = { name: "média de 7 dias", color: "var(--line2)", values: d.daily.map((x) => x.moving_avg_7) }, color = "var(--c-social)";
      return [
        stats([
          { label: "Dias dentro do limite", value: ok.length ? `${met} de ${ok.length}` : "—", note: `${cap(g.value)}, das ${g.from} às ${g.to}` },
          { label: "Média por dia", value: dur(avg), note: over == null ? "" : over > 0 ? `▲ ${dur(over)} acima do limite` : "✓ dentro do limite", tone: over == null ? "" : over > 0 ? "bad" : "good" },
          { label: "Média dos últimos 7 dias", value: last ? dur(last.moving_avg_7) : "—" },
          { label: "Limite", value: dur(g.minutes), note: "só acompanha, não bloqueia" },
        ]),
        card({ title: "Uso na faixa contra o limite", body: h("div", {}, legend([{ name: "uso no dia", color }, { ...ma, line: true }]),
          columns({ labels: c.labels, heads: c.heads, height: 260, series: [{ name: "no dia", color, values: c.values }], line: ma, ref: { value: g.minutes, name: "Limite" },
            notes: d.daily.map((x) => x.valid && [x.met ? "✓ Dentro do limite" : "▲ Acima do limite", x.first_open && `primeiro uso às ${x.first_open}`].filter(Boolean).join(", ")) })),
          table: { head: ["Dia", "Uso", "Média de 7 dias", "Situação"], rows: d.daily.map((x, i) => [c.heads[i], x.valid ? dur(x.minutes) : "sem cobertura", dur(x.moving_avg_7), x.valid ? (x.met ? "dentro" : "acima") : "—"]) } }),
        card({ title: "Primeiro uso na faixa", span: "s6", sub: "Quanto mais tarde, melhor", body: dataTable(["Dia", "Horário"], ok.slice().reverse().map((x) => [dayHead(x.date), x.first_open || "não usou"])) }),
        card({ title: "Semanas completas", span: "s6", sub: "De segunda a domingo", body: d.weeks.length
          ? dataTable(["Semana de", "Dias com cobertura", "Média por dia"], d.weeks.slice().reverse().map((w) => [dm(w.week_start), `${w.valid_days} de 7`, dur(w.avg_minutes)]))
          : h("p", { class: "empty" }, "Nenhuma semana completa neste período. Escolha um período maior.") }),
      ];
    } },

  categorias: { title: "Categorias", noPeriod: true, hidden: !!native,
    filters: () => [
      h("input", { type: "search", placeholder: "Buscar app", "aria-label": "Buscar app", oninput: (e) => { catQuery = e.target.value.toLowerCase(); drawCats(); } }),
      select("Mostrar", [["", "Todas as categorias"], ...meta.categories.map((c) => [c, cap(c)])], catOnly, (v) => { catOnly = v; drawCats(); })],
    async load() {
      meta.apps = await api("apps");
      catBody = h("div");
      drawCats();
      return [card({ title: "Categoria de cada app", sub: "A mudança vale na hora para todo o histórico", body: catBody })];
    } },
};

let catQuery = "", catOnly = "", catBody = null;
function drawCats() {
  if (!catBody) return;
  const list = meta.apps.filter((a) => (!catOnly || a.category === catOnly) && (a.name + a.package).toLowerCase().includes(catQuery))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  if (!list.length) { catBody.replaceChildren(h("p", { class: "empty" }, "Nenhum app encontrado.")); return; }
  catBody.replaceChildren(h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "App"), h("th", {}, "Categoria"), h("th"))), h("tbody", {}, list.map((a) => {
    const state = h("span", { class: "pk", role: "status" });
    return h("tr", {}, h("td", {}, a.name, h("div", { class: "pk" }, a.package)),
      h("td", {}, h("select", { "aria-label": `Categoria de ${a.name}`, onchange: async (e) => {
        const category = e.target.value;
        state.className = "pk"; state.textContent = "Salvando…";
        try {
          await call("PATCH", withDevice(`apps/${encodeURIComponent(a.package)}/category`), { category });
          a.category = category; state.textContent = "Salvo";
        } catch { e.target.value = a.category; state.className = "pk error"; state.textContent = "Não foi possível salvar. Tente de novo."; }
      } }, meta.categories.map((c) => h("option", { value: c, selected: c === a.category }, cap(c))))), h("td", {}, state));
  }))));
}

/* ---------- ajustes (só no aplicativo) ---------- */
const status = () => JSON.parse(native.getStatus());
const when = (ms) => (ms ? new Date(ms).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "nunca");
if (native) VIEWS.ajustes = { title: "Ajustes", noPeriod: true, offline: true, filters: () => [], async load() {
  const facts = h("dl", { class: "facts" }), msg = h("p", { class: "sub", role: "status" }), s = status();
  const fill = () => {
    const x = status();
    const row = (k, v, bad) => [h("dt", {}, k), h("dd", { class: bad ? "error" : null }, v)];
    facts.replaceChildren(...[row("Acesso aos dados de uso", x.permission ? "Concedido" : "Não concedido", !x.permission), row("Última coleta", when(x.lastCollectAt)),
      x.lastCollectError && row("Problema na coleta", x.lastCollectError, true), row("Última sincronização", when(x.lastSyncAt)),
      x.lastSyncError && row("Problema na sincronização", x.lastSyncError, true), row("Eventos a enviar", x.pendingEvents.toLocaleString("pt-BR")),
      x.rejectedEvents > 0 && row("Eventos recusados", x.rejectedEvents.toLocaleString("pt-BR"), true), row("Versão", x.version)].filter(Boolean).flat());
  };
  fill();
  refreshStatus = fill;
  const field = (label, props) => { const i = h("input", { autocomplete: "off", autocapitalize: "off", spellcheck: "false", ...props }); return [h("label", {}, label, i), i]; };
  const [l1, url] = field("Endereço do servidor", { type: "url", value: s.endpoint, placeholder: "https://computador.rede.ts.net:8765" });
  const [l2, dev] = field("ID do celular", { value: s.deviceId });
  const [l3, tok] = field("Token", { type: "password", placeholder: s.tokenConfigured ? "Salvo. Preencha só para trocar" : "Cole o token gerado no computador" });
  return [
    !s.permission && h("section", { class: "card" }, h("h2", {}, "Falta liberar o acesso"), h("p", { class: "sub" }, "Sem isso o app não consegue medir o uso. Na tela que abrir, ative o MobileStats."),
      h("button", { class: "btn", type: "button", onclick: () => native.openUsageAccess() }, "Abrir permissões")),
    h("section", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Coleta e envio")), facts,
      h("button", { class: "btn", type: "button", onclick: (e) => { native.syncNow(); e.target.textContent = "Sincronizando…"; setTimeout(() => { e.target.textContent = "Sincronizar agora"; fill(); }, 4000); } }, "Sincronizar agora")),
    h("section", { class: "card" }, h("h2", {}, "Servidor"), h("form", { class: "form", onsubmit: (e) => {
      e.preventDefault();
      const err = native.saveConfig(url.value, dev.value, tok.value);
      msg.className = err ? "sub error" : "sub good"; msg.textContent = err || "Configuração salva.";
      if (!err) { tok.value = ""; meta.ready = false; native.syncNow(); }
    } }, l1, l2, l3, h("button", { class: "btn", type: "submit" }, "Salvar configuração"), msg)),
    h("a", { class: "card go", href: "#categorias" }, h("h2", {}, "Categorias dos apps"), h("p", { class: "sub" }, "Escolha o que conta como rede social, estudo, produtividade…")),
  ];
} };
let refreshStatus = null;

/* ---------- navegação ---------- */
const ICON = {
  geral: "M4 20V10M10 20V4M16 20v-7M21 20H3", apps: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  horarios: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2", metas: "M5 21V4h12l-2 4 2 4H5",
  categorias: "M4 6h16M4 12h16M4 18h10", ajustes: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4",
};
function icon(k) {
  const el = h("span", { class: "ic", "aria-hidden": "true" });
  el.innerHTML = `<svg viewBox="0 0 24 24"><path d="${ICON[k]}"/></svg>`; // só constantes deste arquivo
  return el;
}
const nav = document.getElementById("nav"), view = document.getElementById("view"), filters = document.getElementById("filters"), sync = document.getElementById("sync");
let turn = 0, shown = null;

async function loadMeta() {
  if (native) { const s = status(); meta.device = { device_id: s.deviceId, timezone: s.timezone }; }
  const [devices, apps, categories] = await Promise.all([api("devices"), api("apps"), api("categories")]);
  if (!devices.length) throw new Error("Nenhum celular cadastrado. Veja no README como gerar o token.");
  Object.assign(meta, { ready: true, device: native ? meta.device : devices[0], apps, categories });
  if (!apps.some((a) => a.package === S.app)) {
    const top = await api("analytics/overview", range()); // começa pelo app mais usado
    S.app = (top.apps[0] || apps[0] || {}).package || null;
  }
  const t = devices[0].last_sync_at;
  sync.textContent = t ? `Sincronizado em ${when(Date.parse(t))}` : "Ainda sem sincronização";
}
async function render() {
  const key = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : "geral", v = VIEWS[key], mine = ++turn;
  hideTip();
  refreshStatus = null;
  savedAt = 0;
  if (key !== shown) { catQuery = catOnly = ""; catBody = null; }
  const on = v.hidden ? "ajustes" : key;
  nav.replaceChildren(...Object.entries(VIEWS).filter(([, x]) => !x.hidden).map(([k, x]) => h("a", { href: "#" + k, "aria-current": k === on ? "page" : null },
    icon(k), h("span", { class: "long" }, x.title), h("span", { class: "short" }, x.short || x.title))));
  view.classList.add("loading"); // mantém o conteúdo anterior enquanto carrega
  let out;
  try {
    if (!v.offline && !meta.ready) await loadMeta();
    if (mine !== turn) return;
    const items = [...(v.noPeriod ? [] : periodFilter()), ...v.filters()];
    const more = items.some((i) => i.classList.contains("more")) && h("button", { class: "btn2", type: "button", "aria-expanded": String(filters.classList.contains("open")),
      onclick: (e) => e.currentTarget.setAttribute("aria-expanded", String(filters.classList.toggle("open"))) }, "Filtros");
    filters.replaceChildren(...items.slice(0, 1), ...(more ? [more] : []), ...items.slice(1));
    out = h("div", { class: "grid" }, await v.load());
    if (savedAt) out.prepend(h("p", { class: "foot" }, `Sem conexão com o servidor. Mostrando os dados salvos em ${when(savedAt)}.`));
  } catch (e) {
    if (!meta.ready) filters.replaceChildren();
    out = h("div", { class: "card" }, h("h2", {}, "Não foi possível carregar os dados"), h("p", { class: "sub" }, e.message),
      h("button", { class: "btn", type: "button", onclick: render }, "Tentar de novo"));
  }
  if (mine !== turn) return; // outra seleção já está carregando
  view.replaceChildren(out);
  view.classList.remove("loading");
  if (key !== shown) scrollTo(0, 0);
  shown = key;
}
addEventListener("hashchange", render);
if (native) {
  const s = status();
  if (!s.permission || !s.tokenConfigured || !s.endpoint) location.replace("#ajustes");
  let seen = s.lastSyncAt;
  setInterval(() => { // só atualiza a tela; coleta e envio rodam no Java
    if (document.hidden) return;
    const t = status().lastSyncAt;
    if (refreshStatus) refreshStatus();
    else if (t !== seen && shown !== "categorias") { meta.ready = false; render(); }
    seen = t;
  }, 5000);
}
render();
