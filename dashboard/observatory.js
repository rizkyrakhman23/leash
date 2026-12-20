const $ = (id) => document.getElementById(id);
const out = $("out");

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") el.className = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const usd = (n) => "$" + (n >= 1 ? n.toFixed(2) : n.toFixed(4));
const short = (a) => (a ? a.slice(0, 6) + "..." + a.slice(-5) : "unknown");
const day = (ts) => new Date(ts).toISOString().slice(0, 10);

function viewCard(title, v, tone) {
  return h("div", { class: "card" },
    h("h3", {}, title),
    h("div", { class: "big " + tone }, v.repeatRatePct + "%"),
    h("p", {}, `${v.repeatEntities} of ${v.entities} came back on another day. Revenue ${usd(v.revenueUsd)}.`));
}

function render(r) {
  out.replaceChildren();
  out.append(h("div", { class: "verdict" }, r.verdict));
  if (!r.scan.x402Payments) {
    out.append(h("p", { class: "hint" }, `Scanned ${r.scan.operationsScanned} operations. ${r.scan.otherTransfers} other USDC transfers were ignored.`));
    return;
  }
  const net = r.network === "pubnet" ? "public" : "testnet";
  out.append(
    h("div", { class: "grid" },
      viewCard("Raw repeat rate", r.views.raw, "amber"),
      viewCard("Without high-risk payers", r.views.withoutHighRisk, "amber"),
      viewCard("Independent entities", r.views.independent, r.views.independent.repeatRatePct >= 30 ? "green" : "red"),
      h("div", { class: "card" }, h("h3", {}, "Scanned"), h("div", { class: "big" }, r.scan.x402Payments),
        h("p", {}, `x402-style payments, ${day(r.scan.firstTs)} to ${day(r.scan.lastTs)}. ${r.scan.otherTransfers} other transfers ignored.`))
    )
  );

  const daily = r.metrics.daily || [];
  if (daily.length) {
    const max = Math.max(...daily.map((d) => d.revenueUsd), 1e-9);
    out.append(h("h2", {}, "Revenue by day (UTC)"));
    out.append(h("div", { class: "bars", role: "img", "aria-label": "Daily revenue" },
      daily.map((d) => { const b = h("div", { title: `${d.day}: ${usd(d.revenueUsd)}, ${d.payments} payments` }); b.style.height = Math.max(2, (d.revenueUsd / max) * 100) + "%"; return b; })));
    out.append(h("div", { class: "axis" }, h("span", {}, daily[0].day), h("span", {}, daily[daily.length - 1].day)));
  }

  out.append(h("h2", {}, "Who is paying"));
  const rows = r.payers.map((p) => h("tr", {},
    h("td", { class: "mono" }, p.txExample ? h("a", { href: p.txExample, target: "_blank", rel: "noopener" }, short(p.payer)) : short(p.payer)),
    h("td", {}, p.payments), h("td", {}, usd(p.usd)), h("td", {}, p.activeDays),
    h("td", { class: "mono" }, short(p.funder)),
    h("td", {}, p.flags.length ? p.flags.map((f) => h("span", { class: "chip " + f.severity, title: f.detail }, f.code.replaceAll("_", " ").toLowerCase())) : h("span", { class: "green" }, "no signals"))));
  out.append(h("div", { class: "wrap" }, h("table", {},
    h("thead", {}, h("tr", {}, ["Payer", "Payments", "Paid", "Days", "First funded by", "Signals"].map((t) => h("th", {}, t)))),
    h("tbody", {}, rows))));
  if (r.clusters.length) {
    out.append(h("h2", {}, "Linked payers"));
    for (const c of r.clusters) {
      out.append(h("p", { class: "hint" }, `${c.payers.length} addresses linked through ${short(c.funder)}: ${c.payers.map(short).join(", ")}`));
    }
  }
  out.append(h("h2", {}, "How to read this"));
  out.append(h("ul", { class: "caveats" }, r.caveats.map((c) => h("li", {}, c))));
  out.append(h("p", { class: "hint" }, `Network: ${net}. Generated ${new Date(r.generatedAt).toISOString()}.`));
}

async function run(address, network) {
  out.replaceChildren(h("p", { class: "hint" }, "Reading the chain..."));
  history.replaceState(null, "", `?address=${encodeURIComponent(address)}&network=${network}`);
  try {
    const res = await fetch(`/observatory/api/report?address=${encodeURIComponent(address)}&network=${network}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Request failed");
    render(body);
  } catch (e) {
    out.replaceChildren(h("div", { class: "error" }, e.message));
  }
}

$("form").addEventListener("submit", (e) => { e.preventDefault(); const a = $("address").value.trim(); if (a) run(a, $("network").value); });
const params = new URLSearchParams(location.search);
fetch("/observatory/api/config").then((r) => r.json()).then((cfg) => {
  if (cfg.exampleAddress) {
    const btn = $("example"); btn.hidden = false;
    btn.addEventListener("click", () => { $("address").value = cfg.exampleAddress; $("network").value = cfg.exampleNetwork; run(cfg.exampleAddress, cfg.exampleNetwork); });
  }
  if (params.get("address")) { $("address").value = params.get("address"); $("network").value = params.get("network") === "pubnet" ? "pubnet" : "testnet"; run($("address").value, $("network").value); }
});
