import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name), "utf8");

const { code } = await import("../activepieces/review.ts");

test("review.ts catches planted AI errors, fabricated quotes, rules-only fallback, clean NDA, and retry path", async () => {
  const text = fixture("03-logistics.txt");
  const ai = JSON.stringify({
    contract_type: "Master Services Agreement",
    counterparty: "Blue Crane Logistics Ltd",
    title: "MASTER SERVICES AGREEMENT",
    governing_law: "England and Wales",
    personal_information_processed: true,
    summary: "Courier and storage MSA heavily weighted to the supplier.",
    checks: [
      { rule: "R1", status: "OK", severity: "", finding: "Fine", quote: "" }, // wrong: should be ISSUE
      { rule: "R2", status: "ISSUE", severity: "HIGH", finding: "Client liability unlimited", quote: "The Client's liability to the Supplier is unlimited." },
      { rule: "R10", status: "ISSUE", severity: "HIGH", finding: "Supplier owns scans", quote: "shall vest in and become the property of the Supplier" },
      { rule: "R6", status: "ISSUE", severity: "MEDIUM", finding: "15 days, 2% a month", quote: "Invoices are payable within 7 days." }, // made-up quote
    ],
  });

  const r = await code({ text: { output: text }, ai: { output: ai }, filename: "03.pdf" });
  assert.equal(r.rating, "HIGH");
  assert.ok(r.notes.some((n: string) => n.startsWith("R1:")), "R1 disagreement noted");
  assert.ok(r.top_issues.includes("HIGH"));
  assert.match(r.html, /not found in contract/); // fabricated quote caught
  assert.match(r.html, /Caught by the rule check/); // POPIA/R1 caught by rules
  assert.match(r.html, /Data protection \(POPIA\)/);
  assert.match(r.html, /Auto-renewal/); // 36 months / 180 days rule
  assert.equal(r.quotes_verified.split("/")[0] !== r.quotes_verified.split("/")[1], true);

  // garbage AI output still produces a rule-based review
  const g = await code({ text, ai: "sorry I can't", filename: "x.pdf" });
  assert.equal(g.ai_ok, false);
  assert.ok(g.issue_count >= 8, `Expected >= 8 deterministic issues on Blue Crane MSA, got ${g.issue_count}`);

  // clean NDA via rules only should not raise false alarms
  const nda = fixture("01-nda.txt");
  const n = await code({ text: nda, ai: JSON.stringify({ counterparty: "Karoo Analytics", checks: [] }), filename: "01.pdf" });
  assert.equal(n.issue_count, 0);
  assert.equal(n.rating, "LOW");

  // AI failed first time, retry succeeded
  const rr = await code({ text, ai: null, ai_retry: { output: JSON.parse(ai) }, filename: "03.pdf" });
  assert.equal(rr.ai_ok, true);
  assert.equal(rr.ai_source, "AI (retried on Heavy tier)");
});
