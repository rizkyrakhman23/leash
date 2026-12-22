// Builds the static Observatory for GitHub Pages: docs/observatory/
// The same report engine (src/observatory/report.ts) is bundled for the browser and reads public Horizon directly.
// Run: npm run build:site
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "docs", "observatory");
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [join(root, "src", "observatory", "report.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  outfile: join(outDir, "report.bundle.js"),
  logLevel: "warning",
});

copyFileSync(join(root, "dashboard", "observatory.js"), join(outDir, "observatory.js"));

// Real x402 sellers read from the public Stellar ledger, chosen to show different shapes of traffic.
// Addresses come from the open feed of github.com/charles98-deg/stellar-x402-tracker (mainnet USDC sellers).
const examples = [
  { label: "Mainnet seller: 4 payers, 55 active days", address: "GBIX2M7HNL2G2VYU5KZ446OSN55ZWHS3WBEUP4JTLS6R34VXIGTDOAFI", network: "pubnet" },
  { label: "Mainnet seller: 63 payments, 3 payers", address: "GCH2J5UAY24YNKA65MPAATVKWRCZZRZNF3JZKYYS5MIBZPG6U7WJ6CDQ", network: "pubnet" },
  { label: "Mainnet seller: 13 payers, mostly one-time", address: "GCGUB2W3C53ACYA5GQD5JDLVGRUNYXHWXU3K4OCEWM6B6OGEDGFY5SAR", network: "pubnet" },
  { label: "Mainnet seller: 1,000+ payments from one payer", address: "GBRZLEGPRTI3UGG7TJLIUQ7QHGWULXGD7FN7CWYU4374WUQ5FWPG3RZ5", network: "pubnet" },
  { label: "Leash demo seller (testnet)", address: "GDP6PHYIQFIGG5NKIONS6CMAXGUHMPYFCQKEBS3YXGJM6ISGQAGN344O", network: "testnet" },
];

let html = readFileSync(join(root, "dashboard", "observatory.html"), "utf8");
html = html
  .replace(
    /<nav>.*?<\/nav>/s,
    '<nav><a href="https://github.com/rizkyrakhman23/leash">Source on GitHub</a><a href="https://github.com/rizkyrakhman23/leash#observatory">How it works</a><a href="https://github.com/rizkyrakhman23/leash/blob/main/docs/MAINNET_REPORT.md">Mainnet report</a></nav>',
  )
  .replace(
    "Reads the public Horizon API. Takes a few seconds.",
    "Runs entirely in your browser and reads the public Horizon API. No server, no keys. Takes a few seconds, up to 20 for a busy seller (it scans the latest 1,000 operations).",
  )
  .replace(
    '<script src="/observatory/static/observatory.js" type="module"></script>',
    `<script type="module">
import { buildReport } from "./report.bundle.js";
window.LEASH_STATIC = { buildReport, config: { examples: ${JSON.stringify(examples)} } };
await import("./observatory.js");
</script>`,
  );
writeFileSync(join(outDir, "index.html"), html);
console.log("built", outDir);
