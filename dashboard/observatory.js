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

// Static mode (GitHub Pages): the report engine is bundled and runs in the browser, reading public Horizon.
// Server mode (default): the same engine runs behind /observatory/api/report.
const STATIC = window.LEASH_STATIC;
const ADDRESS = /^G[A-Z2-7]{55}$/;

async function getReport(address, network) {
  if (STATIC) {
    if (!ADDRESS.test(address)) throw new Error("Enter a Stellar public address that starts with G and is 56 characters long.");
    return STATIC.buildReport(address, network);
  }
  const res = await fetch(`/observatory/api/report?address=${encodeURIComponent(address)}&network=${network}`);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "Request failed");
  return body;
}

async function run(address, network) {
  out.replaceChildren(h("p", { class: "hint" }, "Reading the chain... a busy seller can take up to 20 seconds."));
  history.replaceState(null, "", `?address=${encodeURIComponent(address)}&network=${network}`);
  try {
    render(await getReport(address, network));
  } catch (e) {
    out.replaceChildren(h("div", { class: "error" }, e.message));
  }
}

$("form").addEventListener("submit", (e) => { e.preventDefault(); const a = $("address").value.trim(); if (a) run(a, $("network").value); });
const params = new URLSearchParams(location.search);
const configPromise = STATIC ? Promise.resolve(STATIC.config) : fetch("/observatory/api/config").then((r) => r.json());
configPromise.then((cfg) => {
  const examples = cfg.examples || (cfg.exampleAddress ? [{ label: "Try the demo seller", address: cfg.exampleAddress, network: cfg.exampleNetwork }] : []);
  const box = $("examples");
  for (const ex of examples) {
    const btn = h("button", { type: "button", class: "ghost" }, ex.label);
    btn.addEventListener("click", () => { $("address").value = ex.address; $("network").value = ex.network; run(ex.address, ex.network); });
    box.append(btn);
  }
  if (params.get("address")) { $("address").value = params.get("address"); $("network").value = params.get("network") === "pubnet" ? "pubnet" : "testnet"; run($("address").value, $("network").value); }
});
