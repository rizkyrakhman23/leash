// Inline SVG daily chart: revenue bars plus an active-agents line.
// No external dependencies; works offline.

const SVG_NS = "http://www.w3.org/2000/svg";

function el(name, attrs, text) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs || {})) {
    node.setAttribute(key, String(value));
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

export function renderDailyChart(container, daily) {
  container.textContent = "";
  const width = 960;
  const height = 300;
  const margin = { top: 16, right: 48, bottom: 40, left: 56 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;

  const maxRevenue = Math.max(0.0001, ...daily.map((d) => d.revenueUsd));
  const maxAgents = Math.max(1, ...daily.map((d) => d.activeAgents));
  const slot = innerW / Math.max(1, daily.length);
  const barW = Math.min(40, slot * 0.6);

  const svg = el("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Bar chart of daily revenue with a line for active agents over 14 days",
  });

  // Axes and ticks.
  const axisY = margin.top + innerH;
  svg.appendChild(el("line", { x1: margin.left, y1: axisY, x2: margin.left + innerW, y2: axisY, class: "axis" }));
  svg.appendChild(el("line", { x1: margin.left, y1: margin.top, x2: margin.left, y2: axisY, class: "axis" }));
  svg.appendChild(el("line", { x1: margin.left + innerW, y1: margin.top, x2: margin.left + innerW, y2: axisY, class: "axis" }));

  for (let i = 0; i <= 4; i += 1) {
    const frac = i / 4;
    const y = axisY - frac * innerH;
    svg.appendChild(el("text", { x: margin.left - 8, y: y + 4, "text-anchor": "end" },
      `$${(maxRevenue * frac).toFixed(3)}`));
    svg.appendChild(el("text", { x: margin.left + innerW + 8, y: y + 4 },
      String(Math.round(maxAgents * frac))));
  }
  svg.appendChild(el("text", { x: margin.left - 8, y: margin.top - 4, "text-anchor": "end" }, "revenue"));
  svg.appendChild(el("text", { x: margin.left + innerW + 8, y: margin.top - 4 }, "agents"));

  const points = [];
  daily.forEach((day, index) => {
    const cx = margin.left + slot * index + slot / 2;
    const barH = (day.revenueUsd / maxRevenue) * innerH;
    const bar = el("rect", {
      x: cx - barW / 2,
      y: axisY - barH,
      width: barW,
      height: Math.max(barH, day.revenueUsd > 0 ? 2 : 0),
      class: "bar",
      tabindex: "0",
      "aria-label": `${day.day}: revenue $${day.revenueUsd.toFixed(4)}, ${day.payments} payments, ${day.activeAgents} active agents, ${day.newAgents} new agents`,
    });
    const title = el("title", {},
      `${day.day}\nRevenue $${day.revenueUsd.toFixed(4)}\nPayments ${day.payments}\nActive agents ${day.activeAgents}\nNew agents ${day.newAgents}`);
    bar.appendChild(title);
    svg.appendChild(bar);

    const lineY = axisY - (day.activeAgents / maxAgents) * innerH;
    points.push(`${cx},${lineY}`);

    if (index % 2 === 0 || daily.length <= 7) {
      svg.appendChild(el("text", {
        x: cx,
        y: axisY + 16,
        "text-anchor": "middle",
        transform: `rotate(-30 ${cx} ${axisY + 16})`,
      }, day.day.slice(5)));
    }
  });

  if (points.length > 1) {
    svg.appendChild(el("polyline", { points: points.join(" "), class: "line" }));
  }
  daily.forEach((day, index) => {
    const cx = margin.left + slot * index + slot / 2;
    const cy = axisY - (day.activeAgents / maxAgents) * innerH;
    const dot = el("circle", { cx, cy, r: 3.5, class: "dot" });
    dot.appendChild(el("title", {}, `${day.day}: ${day.activeAgents} active agents`));
    svg.appendChild(dot);
  });

  container.appendChild(svg);
}
