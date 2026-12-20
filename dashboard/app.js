import { renderDailyChart } from "./charts.js";

const state = {
  includeSimulated: false,
  config: { network: "stellar:testnet", explorerTxBase: "https://stellar.expert/explorer/testnet/tx/" },
  timer: null,
};

const $ = (id) => document.getElementById(id);

function text(tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value;
  return node;
}

function usd(n) {
  return `$${Number(n || 0).toFixed(4)}`;
}

function shorten(agentId) {
  if (agentId.length > 14) {
    return `${agentId.slice(0, 4)}...${agentId.slice(-4)}`;
  }
  return agentId;
}

function setToggle() {
  $("toggle-live").setAttribute("aria-pressed", String(!state.includeSimulated));
  $("toggle-simulated").setAttribute("aria-pressed", String(state.includeSimulated));
  $("simulated-banner").hidden = !state.includeSimulated;
}

async function fetchJson(path) {
  const res = await fetch(path);
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body.error) message = body.error;
    } catch {
      // Keep the status message.
    }
    throw new Error(message);
  }
  return res.json();
}

function showState(name) {
  $("state-loading").hidden = name !== "loading";
  $("state-error").hidden = name !== "error";
  $("state-empty").hidden = name !== "empty";
  $("content").hidden = name !== "content";
}

function renderKpis(metrics) {
  $("kpi-repeat-rate").textContent = `${metrics.repeat.repeatRatePct.toFixed(1)}%`;
  $("kpi-repeat-definition").textContent = metrics.repeat.definition;
  $("kpi-agents").textContent = String(metrics.totals.uniqueAgents);
  $("kpi-repeat-agents").textContent =
    `${metrics.repeat.repeatAgents} repeat agents` +
    (metrics.repeat.returningNextDayPct === null
      ? ""
      : `, ${metrics.repeat.returningNextDayPct.toFixed(1)}% return next day or later`);
  $("kpi-revenue").textContent = usd(metrics.totals.revenueUsd);
  $("kpi-payments").textContent = String(metrics.totals.payments);
  $("kpi-median").textContent =
    `Median ${metrics.repeat.medianPaymentsPerAgent} payments per agent`;
  $("kpi-blocked").textContent = usd(metrics.governance.blockedUsd);
  $("kpi-denied-count").textContent =
    `${metrics.governance.denied} denied payments kept from leaving`;
}

function renderDailyTable(daily) {
  const tbody = $("daily-table").querySelector("tbody");
  tbody.textContent = "";
  for (const day of daily) {
    const row = document.createElement("tr");
    row.append(
      text("td", day.day),
      text("td", usd(day.revenueUsd)),
      text("td", String(day.payments)),
      text("td", String(day.activeAgents)),
      text("td", String(day.newAgents)),
    );
    tbody.appendChild(row);
  }
}

function renderCohorts(cohorts) {
  const tbody = $("cohort-table").querySelector("tbody");
  tbody.textContent = "";
  if (cohorts.length === 0) {
    const row = document.createElement("tr");
    const cell = text("td", "No cohorts yet.");
    cell.colSpan = 5;
    row.appendChild(cell);
    tbody.appendChild(row);
    return;
  }
  for (const cohort of cohorts) {
    const row = document.createElement("tr");
    row.append(text("td", cohort.cohortDay), text("td", String(cohort.size)));
    for (const value of [cohort.retained.d1, cohort.retained.d3, cohort.retained.d7]) {
      const cell = text(
        "td",
        value === null ? "n/a" : `${value.toFixed(1)}%`,
        "cohort-cell",
      );
      if (value !== null) {
        const alpha = 0.08 + (value / 100) * 0.55;
        cell.style.backgroundColor = `rgba(63, 185, 80, ${alpha.toFixed(2)})`;
      }
      row.appendChild(cell);
    }
    tbody.appendChild(row);
  }
}

function renderRoutes(routes) {
  const tbody = $("routes-table").querySelector("tbody");
  tbody.textContent = "";
  for (const route of routes) {
    const row = document.createElement("tr");
    row.append(
      text("td", route.route),
      text("td", String(route.payments)),
      text("td", usd(route.revenueUsd)),
      text("td", String(route.uniqueAgents)),
      text("td", String(route.repeatAgents)),
    );
    tbody.appendChild(row);
  }
}

function renderAgents(agents) {
  const tbody = $("agents-table").querySelector("tbody");
  tbody.textContent = "";
  for (const agent of agents) {
    const row = document.createElement("tr");
    const idCell = text("td", shorten(agent.agentId));
    idCell.title = agent.agentId;
    row.append(
      idCell,
      text("td", String(agent.payments)),
      text("td", usd(agent.spendUsd)),
      text("td", String(agent.activeDays)),
    );
    tbody.appendChild(row);
  }
}

function renderGovernance(governance) {
  $("governance-counts").textContent =
    `Allowed ${governance.allowed} - Denied ${governance.denied} - Failed ${governance.failed} - Blocked ${usd(governance.blockedUsd)}`;

  const bars = $("deny-bars");
  bars.textContent = "";
  const maxCount = Math.max(1, ...governance.byDenyCode.map((r) => r.count));
  for (const row of governance.byDenyCode) {
    const wrap = document.createElement("div");
    wrap.className = "deny-row";
    const track = document.createElement("div");
    track.className = "deny-bar-track";
    const bar = document.createElement("div");
    bar.className = "deny-bar";
    bar.style.width = `${(row.count / maxCount) * 100}%`;
    track.appendChild(bar);
    wrap.append(
      text("span", row.code),
      track,
      text("span", `${row.count} - ${usd(row.usd)} blocked`),
    );
    bars.appendChild(wrap);
  }
  if (governance.byDenyCode.length === 0) {
    bars.appendChild(text("p", "No denials yet.", "muted"));
  }

  const agents = $("governance-agents");
  agents.textContent = "";
  for (const agent of governance.byAgent) {
    agents.appendChild(
      text(
        "p",
        `${agent.agentId}: allowed ${agent.allowed}, denied ${agent.denied}, spent ${usd(agent.spentUsd)}`,
        "agent-line",
      ),
    );
  }
}

function renderFeed(events) {
  const tbody = $("feed-body");
  tbody.textContent = "";
  for (const event of events) {
    const row = document.createElement("tr");
    const time = new Date(event.ts).toLocaleString();
    const badge = text("span", event.type, `type-badge type-${event.type}`);
    const typeCell = document.createElement("td");
    typeCell.appendChild(badge);
    if (event.denyCode) {
      typeCell.appendChild(text("span", ` ${event.denyCode}`));
    }
    const agentCell = text("td", shorten(event.agentId));
    agentCell.title = event.agentId;

    const proofCell = document.createElement("td");
    if (event.txHash) {
      const link = document.createElement("a");
      link.href = state.config.explorerTxBase + event.txHash;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "tx";
      link.title = event.txHash;
      proofCell.appendChild(link);
    } else if (event.source === "simulated") {
      proofCell.appendChild(text("span", "simulated", "simulated-label"));
    } else {
      proofCell.appendChild(text("span", "-", "muted"));
    }

    row.append(
      text("td", time),
      text("td", event.role),
      typeCell,
      agentCell,
      text("td", event.route || event.url),
      text("td", usd(event.amountUsd)),
      proofCell,
    );
    tbody.appendChild(row);
  }
}

function render(metrics) {
  $("network-badge").textContent = state.config.network;
  const isEmpty =
    metrics.totals.payments === 0 &&
    metrics.governance.allowed === 0 &&
    metrics.governance.denied === 0 &&
    metrics.recent.length === 0;
  if (isEmpty) {
    showState("empty");
    return;
  }
  showState("content");
  renderKpis(metrics);
  renderDailyChart($("daily-chart"), metrics.daily);
  renderDailyTable(metrics.daily);
  renderCohorts(metrics.cohorts);
  renderRoutes(metrics.routes);
  renderAgents(metrics.agents);
  renderGovernance(metrics.governance);
  renderFeed(metrics.recent);
}

async function load(first) {
  if (first) {
    showState("loading");
  }
  try {
    const simulated = state.includeSimulated ? "1" : "0";
    const [config, metrics] = await Promise.all([
      fetchJson("/leash/api/config"),
      fetchJson(`/leash/api/metrics?simulated=${simulated}`),
    ]);
    state.config = config;
    render(metrics);
  } catch (error) {
    $("error-message").textContent =
      `Could not load metrics: ${error instanceof Error ? error.message : String(error)}`;
    showState("error");
  }
}

function startTimer() {
  stopTimer();
  state.timer = setInterval(() => {
    if (!document.hidden) {
      load(false);
    }
  }, 4000);
}

function stopTimer() {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

$("toggle-live").addEventListener("click", () => {
  state.includeSimulated = false;
  setToggle();
  load(true);
});
$("toggle-simulated").addEventListener("click", () => {
  state.includeSimulated = true;
  setToggle();
  load(true);
});
$("retry").addEventListener("click", () => load(true));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopTimer();
  } else {
    load(false);
    startTimer();
  }
});

setToggle();
load(true);
startTimer();
