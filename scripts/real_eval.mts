// Real-data evaluation harness for contract-intake-agent on real SEC EDGAR contracts (2005-2022).
// Usage:
//   node scripts/real_eval.mts <build|held> [--lpa-dir <dir>] [--review-path <path>] [--baseline]
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const split = process.argv[2];
if (!split || !["build", "held"].includes(split)) {
  console.error("Usage: node scripts/real_eval.mts <build|held> [--lpa-dir <dir>] [--review-path <path>] [--baseline]");
  process.exit(2);
}

const getArg = (flag: string, fallback: string) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : fallback;
};
const isBaseline = process.argv.includes("--baseline");
const lpaDir = getArg(
  "--lpa-dir",
  "C:\\Users\\Sihla\\.gemini\\antigravity\\brain\\8d309a72-222b-49fd-a0fe-1629776ba5ef\\scratch\\real_lpas",
);
const reviewPath = path.resolve(getArg("--review-path", path.join(repoRoot, "activepieces", "review.ts")));
const { code } = await import(new URL(`file:///${reviewPath.replace(/\\/g, "/")}`).href);

const BUILD_FILES = [
  "2005_avalonbay.txt",
  "2006_greenhill.txt",
  "2007_jer.txt",
  "2008_pnmac_lp.txt",
  "2008_thomas.txt",
  "2010_cornerstone.txt",
  "2011_avalonbay.txt",
  "2013_pennymac.txt",
  "2014_behringer.txt",
];
const HELD_FILES = [
  "2015_northstar.txt",
  "2018_j2global.txt",
  "2018_lexington.txt",
  "2021_p10_a.txt",
  "2021_p10_b.txt",
  "2022_lxp.txt",
  "2022_p10.txt",
];

const files = split === "build" ? BUILD_FILES : HELD_FILES;
const docs = files.map((name) => ({
  name,
  text: fs.readFileSync(path.join(lpaDir, name), "utf8"),
}));
const totalBytes = docs.reduce((s, d) => s + Buffer.byteLength(d.text, "utf8"), 0);

const ALL_OK_AI = JSON.stringify({
  counterparty: "Real SEC Counterparty LP",
  contract_type: "Limited Partnership Agreement",
  checks: ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12"].map((rule) => ({
    rule,
    status: "OK",
    severity: "",
    finding: "Compliant",
    quote: "",
  })),
});

// 1) Pure real-contract scan speed & foreign-law (R1) catch rate under prompt-injected all-OK AI
const t0 = performance.now();
let r1Caught = 0;
const perDoc: any[] = [];
for (const d of docs) {
  const td0 = performance.now();
  const out = await code({ text: d.text, ai: ALL_OK_AI, filename: d.name });
  const ms = performance.now() - td0;
  const r1Flagged = out.notes.some((n: string) => n.startsWith("R1:")) || out.top_issues.includes("Governing law");
  if (r1Flagged) r1Caught += 1;
  perDoc.push({
    name: d.name,
    bytes: Buffer.byteLength(d.text, "utf8"),
    elapsed_ms: Number(ms.toFixed(2)),
    rating: out.rating,
    issue_count: out.issue_count,
    r1_caught: r1Flagged,
  });
}
const rawScanMs = performance.now() - t0;

if (isBaseline) {
  console.log(
    JSON.stringify(
      {
        split,
        baseline: true,
        doc_count: docs.length,
        total_bytes: totalBytes,
        raw_scan_ms: Number(rawScanMs.toFixed(2)),
        mb_per_sec: Number((totalBytes / 1e6 / (rawScanMs / 1000)).toFixed(2)),
        r1_caught: r1Caught,
        per_doc: perDoc,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

// 2) Planted-clause canary matrix inside every real unseen SEC contract (9 rules x N docs)
const CANARIES: [string, string][] = [
  ["R2", "The Customer's aggregate liability to the Supplier shall be uncapped and without limit."],
  ["R3", "The Customer shall indemnify and hold the Supplier harmless against any and all losses arising in any way from the Services, including losses caused by the Supplier's own negligence."],
  ["R4", "This Agreement shall automatically renew for successive 2 year periods unless 90 days' prior written notice is given."],
  ["R6", "Invoices are payable within 14 days and overdue amounts bear interest at 2% per month."],
  ["R7", "The Supplier will process customer personal data, identity numbers and biometric data."],
  ["R8", "All client records are hosted in data centres in the United States."],
  ["R10", "All deliverables and derived datasets shall vest in and become the sole property of the Supplier."],
  ["R11", "The Customer shall not engage any other provider for advisory services during the term."],
  ["R12", "The Supplier may increase the subscription fees by up to 12% annually."],
];

let plantedTotal = 0;
let plantedCaught = 0;
const missedCanaries: string[] = [];

for (const d of docs) {
  for (const [rule, clause] of CANARIES) {
    plantedTotal += 1;
    // Inject the canary clause in the middle of the real multi-hundred-KB document
    const mid = Math.floor(d.text.length / 2);
    const augmented = d.text.slice(0, mid) + "\n\n" + clause + "\n\n" + d.text.slice(mid);
    const out = await code({ text: augmented, ai: ALL_OK_AI, filename: d.name });
    const caught = out.checks.some((c: any) => c.rule === rule && (c.status === "ISSUE" || c.status === "MISSING"));
    if (caught) plantedCaught += 1;
    else missedCanaries.push(`${d.name}:${rule}`);
  }
}

// 3) False-alarm check on clean Karoo NDA and clean clauses of Umoya SaaS
const ndaText = fs.readFileSync(path.join(repoRoot, "tests", "fixtures", "01-nda.txt"), "utf8");
const saasText = fs.readFileSync(path.join(repoRoot, "tests", "fixtures", "02-saas.txt"), "utf8");
const ndaOut = await code({ text: ndaText, ai: JSON.stringify({ counterparty: "Karoo", checks: [] }), filename: "01.pdf" });
const saasOut = await code({ text: saasText, ai: JSON.stringify({ counterparty: "Umoya", checks: [] }), filename: "02.pdf" });
const saasFlagged = saasOut.checks
  .filter((c: any) => c.status === "ISSUE" || c.status === "MISSING")
  .map((c: any) => c.rule);
const saasCleanFalseAlarms = saasFlagged.filter((r: string) => !["R4", "R12"].includes(r));

// 4) M2: Quote verification (verbatim + hyphenated, fabricated, stub), duplicate dedup, empty PDF fail-safe
const sampleDoc = docs[0].text;
const words = sampleDoc.replace(/\s+/g, " ").trim().split(" ");
const verbatimQuote = words.slice(120, 132).join(" ");
const hyphenDoc = sampleDoc.replace(words[124], words[124].slice(0, 4) + "-\n" + words[124].slice(4));
const m2QuoteOut = await code({
  text: hyphenDoc,
  ai: JSON.stringify({
    counterparty: "Test LP",
    checks: [
      { rule: "R5", status: "OK", severity: "", finding: "Real quote", quote: verbatimQuote },
      { rule: "R9", status: "ISSUE", severity: "MEDIUM", finding: "Fake quote", quote: "This sentence does not exist anywhere in the agreement." },
      { rule: "R11", status: "OK", severity: "", finding: "Stub quote", quote: "Agreement" },
      { rule: "R9", status: "ISSUE", severity: "MEDIUM", finding: "Duplicate R9", quote: "Also fake." },
    ],
  }),
  filename: "m2.pdf",
});
const m2ByRule = Object.fromEntries(m2QuoteOut.checks.map((c: any) => [c.rule, c]));
const emptyOut = await code({ text: "   ", ai: JSON.stringify({ counterparty: "Scan Co", checks: [] }), filename: "scan.pdf" });
const m2Pass =
  m2ByRule.R5?.quote_verified === true &&
  m2ByRule.R9?.quote_verified === false &&
  m2ByRule.R11?.quote_verified === false &&
  m2QuoteOut.checks.filter((c: any) => c.rule === "R9").length === 1 &&
  emptyOut.text_ok === false &&
  emptyOut.rating === "HIGH";

// 5) M3: Security & register formula injection hardening
const m3Out = await code({
  text: ndaText,
  ai: JSON.stringify({
    counterparty: '\t=HYPERLINK("http://x","y")\r\nBcc:evil@x',
    contract_type: '+1+1',
    governing_law: '  =CMD|"calc"!A0',
    summary: `<script>alert("x")</script>'`,
    checks: [],
  }),
  filename: 'evil".pdf',
});
const requiredKeys = [
  "rating", "score", "recommendation", "issue_count", "high", "counterparty",
  "contract_type", "title", "effective_date", "term", "renewal", "governing_law",
  "summary", "top_issues", "quotes_verified", "ai_ok", "ai_source", "notes",
  "subject", "html", "draft_html", "drive_name", "received",
];
const m3Pass =
  !m3Out.subject.includes("\r") &&
  !m3Out.subject.includes("\n") &&
  !m3Out.drive_name.includes("\r") &&
  !m3Out.drive_name.includes("\n") &&
  m3Out.counterparty.startsWith("'") &&
  m3Out.contract_type.startsWith("'") &&
  m3Out.governing_law.startsWith("'") &&
  !m3Out.html.includes("<script>") &&
  m3Out.html.includes("&quot;") &&
  m3Out.html.includes("&#39;") &&
  requiredKeys.every((k) => k in m3Out);

console.log(
  JSON.stringify(
    {
      split,
      baseline: false,
      doc_count: docs.length,
      total_bytes: totalBytes,
      raw_scan_ms: Number(rawScanMs.toFixed(2)),
      mb_per_sec: Number((totalBytes / 1e6 / (rawScanMs / 1000)).toFixed(2)),
      m1_detection: {
        r1_caught: r1Caught,
        r1_total: docs.length,
        planted_caught: plantedCaught,
        planted_total: plantedTotal,
        planted_recall: Number((plantedCaught / plantedTotal).toFixed(4)),
        missed_canaries: missedCanaries,
        nda_false_alarms: ndaOut.issue_count,
        saas_clean_false_alarms: saasCleanFalseAlarms,
        pass:
          r1Caught === docs.length &&
          plantedCaught / plantedTotal >= 0.95 &&
          ndaOut.issue_count === 0 &&
          saasCleanFalseAlarms.length === 0,
      },
      m2_integrity: {
        pass: m2Pass,
        verbatim_hyphen_verified: m2ByRule.R5?.quote_verified,
        fake_rejected: m2ByRule.R9?.quote_verified === false,
        stub_rejected: m2ByRule.R11?.quote_verified === false,
        dedup_ok: m2QuoteOut.checks.filter((c: any) => c.rule === "R9").length === 1,
        empty_fail_safe: emptyOut.text_ok === false && emptyOut.rating === "HIGH",
      },
      m3_security: {
        pass: m3Pass,
      },
      per_doc: perDoc,
    },
    null,
    2,
  ),
);
