const SVGNS = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (k === "class") el.className = v; else el.setAttribute(k, v); }
  for (const kid of kids.flat()) { if (kid === null || kid === undefined) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
  return el;
}
function s(tag, attrs, text) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}
const usd = (n) => (n === null || n === undefined ? "n/a" : "$" + (Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(4)));
const short = (a) => (a ? a.slice(0, 5) + "..." + a.slice(-4) : "");
const time = (ts) => new Date(ts).toISOString().slice(5, 16).replace("T", " ");

function card(title, value, note, tone) {
  return h("div", { class: "card" }, h("h3", {}, title), h("div", { class: "big " + (tone || "") }, value), note ? h("p", {}, note) : null);
}

function drawGraph(p) {
  const name = (a) => p.names[a] || short(a);
  const inc = p.edges.filter((e) => e.to === p.analyst);
  const out = p.edges.filter((e) => e.from === p.analyst);
  const left = [...new Set(inc.map((e) => e.from))];
  const right = [...new Set(out.map((e) => e.to))];
  const rows = Math.max(left.length, right.length, 1);
  const H = Math.max(200, rows * 74 + 40), W = 900;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Payment flows between customers, the analyst and its suppliers" });
  const maxUsd = Math.max(...p.edges.map((e) => e.usd), 1e-9);
  const yFor = (i, n) => (H / (n + 1)) * (i + 1);
  const X = { l: 120, c: 450, r: 780 };
  const pos = new Map();
  left.forEach((a, i) => pos.set("L" + a, [X.l, yFor(i, left.length)]));
  right.forEach((a, i) => pos.set("R" + a, [X.r, yFor(i, right.length)]));
  const center = [X.c, H / 2];
  const line = (x1, y1, x2, y2, e, cls) => {
    const w = 1.5 + 9 * (e.usd / maxUsd);
    svg.append(s("line", { x1, y1, x2, y2, stroke: cls === "in" ? "#3fb950" : "#d29922", "stroke-width": w, "stroke-opacity": 0.7 }));
    svg.append(s("text", { x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 8, "text-anchor": "middle", class: "muted" }, `${usd(e.usd)} · ${e.count} tx`));
  };
  inc.forEach((e) => { const [x, y] = pos.get("L" + e.from); line(x + 62, y, center[0] - 70, center[1], e, "in"); });
  out.forEach((e) => { const [x, y] = pos.get("R" + e.to); line(center[0] + 70, center[1], x - 70, y, e, "out"); });
  const node = (x, y, label, sub, fill) => {
    svg.append(s("rect", { x: x - (fill ? 70 : 62), y: y - 22, width: fill ? 140 : 124, height: 44, rx: 8, fill: fill || "#0d1117", stroke: "#30363d" }));
    svg.append(s("text", { x, y: y - 2, "text-anchor": "middle" }, label));
    svg.append(s("text", { x, y: y + 13, "text-anchor": "middle", class: "muted" }, sub));
  };
  left.forEach((a) => { const [x, y] = pos.get("L" + a); node(x, y, name(a), "customer"); });
  right.forEach((a) => { const [x, y] = pos.get("R" + a); node(x, y, name(a), "supplier"); });
  node(center[0], center[1], name(p.analyst), `profit ${usd(p.profitUsd)}`, "#10243d");
  const box = $("graph"); box.replaceChildren(svg);
  if (!p.edges.length) box.replaceChildren(h("p", { class: "hint" }, "No payments yet. Run the customers script to start the flow."));
}

function render(p) {
  const tone = p.profitUsd >= 0 ? "green" : "red";
  $("cards").replaceChildren(
    card("Revenue", usd(p.revenueUsd), `${p.reportsSold} reports sold at ${usd(p.avgPriceUsd)}`),
    card("Cost of inputs", usd(p.costUsd), `${usd(p.avgCostPerReportUsd)} per report`),
    card("Profit", usd(p.profitUsd), p.marginPct === null ? "no sales yet" : `${p.marginPct}% margin`, tone),
    card("Repeat customers", p.repeatRatePct + "%", `${p.repeatCustomers} of ${p.customers} paid on 2+ days`),
    card("Wallet balance", p.balanceUsd === null || p.balanceUsd === undefined ? "n/a" : usd(p.balanceUsd), "USDC held on-chain right now"),
    card("Blocked purchases", String(p.denied.count), Object.entries(p.denied.byCode).map(([k, v]) => `${k} ${v}`).join(", ") || "none")
  );
  if (p.solvency) {
    const sv = p.solvency, used = sv.capUsd > 0 ? Math.min(1, sv.spentUsd / sv.capUsd) : 1;
    const g = $("gauge"); g.className = "gauge" + (used > 0.95 ? " out" : used > 0.75 ? " low" : "");
    g.firstElementChild.style.width = Math.round(used * 100) + "%";
    $("gaugeText").textContent = `Spent ${usd(sv.spentUsd)} of a ${usd(sv.capUsd)} spending cap (float ${usd(sv.floatUsd)} + ${Math.round(sv.ratio * 100)}% of revenue). Headroom ${usd(sv.headroomUsd)}.`;
  }
  drawGraph(p);
  const max = Math.max(...p.hourly.map((x) => Math.max(x.revenueUsd, x.costUsd)), 1e-9);
  $("hours").replaceChildren(...p.hourly.map((x) => {
    const col = h("div", { class: "col", title: `${x.hour}h: revenue ${usd(x.revenueUsd)}, cost ${usd(x.costUsd)}` });
    const r = h("i"); r.style.height = (x.revenueUsd / max) * 100 + "%";
    const c = h("b"); c.style.height = (x.costUsd / max) * 100 + "%";
    col.append(r, c); return col;
  }));
  $("rows").replaceChildren(...p.recent.map((r) => h("tr", {},
    h("td", {}, time(r.ts)), h("td", { class: r.direction }, r.direction === "in" ? "revenue" : "cost"),
    h("td", {}, p.names[r.from] || short(r.from)), h("td", {}, p.names[r.to] || short(r.to)),
    h("td", {}, usd(r.usd)),
    h("td", { class: "mono" }, h("a", { href: `${p.explorerBase}/tx/${r.txHash}`, target: "_blank", rel: "noopener" }, r.txHash.slice(0, 10) + "...")))));
  $("foot").textContent = `Network ${p.network}. Updated ${new Date(p.generatedAt).toISOString().slice(11, 19)} UTC. Numbers come from the agent's own ledgers; each row links to its transaction.`;
}

async function tick() {
  try { const r = await fetch("/orbit/api/pnl"); if (r.ok) render(await r.json()); } catch { /* keep the last view */ }
}
tick(); setInterval(tick, 5000);
