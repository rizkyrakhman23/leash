// A README badge for an x402 seller: how many independent buyers came back on another day.
// Same shape as shields.io badges, generated offline so it can be served from static hosting.

const LABEL = "x402 repeat buyers";

function textWidth(s: string): number {
  // Close enough for 11px Verdana: narrow digits and spaces, wider letters.
  let w = 0;
  for (const ch of s) {
    w += /[0-9]/.test(ch) ? 7 : ch === " " ? 3.6 : /[a-z]/.test(ch) ? 6.6 : 7.6;
  }
  return Math.ceil(w);
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function badgeValue(repeatEntities: number, entities: number): { text: string; color: string } {
  if (entities === 0) {
    return { text: "no independent buyers", color: "#9f9f9f" };
  }
  const text = `${repeatEntities} of ${entities} independent`;
  if (entities === 1) {
    return { text, color: "#dfb317" };
  }
  return { text, color: repeatEntities > 0 ? "#4c1" : "#fe7d37" };
}

export function badgeSvg(repeatEntities: number, entities: number): string {
  const { text, color } = badgeValue(repeatEntities, entities);
  const lw = textWidth(LABEL) + 12;
  const vw = textWidth(text) + 12;
  const w = lw + vw;
  const title = escapeXml(`${LABEL}: ${text}. Leash Observatory, from Stellar mainnet facilitator data.`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${title}"><title>${title}</title><linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient><clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${vw}" height="20" fill="${color}"/><rect width="${w}" height="20" fill="url(#s)"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="14">${escapeXml(LABEL)}</text><text x="${lw + vw / 2}" y="14">${escapeXml(text)}</text></g></svg>\n`;
}
