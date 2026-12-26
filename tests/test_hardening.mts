import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const { code } = await import("../activepieces/review.ts");

test("Umoya SaaS sample catches R4 (90d notice) and R12 (10% increase) with zero false alarms on clean rules", async () => {
  const saas = fixture("02-saas.txt");
  const r = await code({ text: saas, ai: JSON.stringify({ counterparty: "Umoya Cloud", checks: [] }), filename: "02.pdf" });
  const rules = new Set(r.checks.filter((c: any) => c.status === "ISSUE" || c.status === "MISSING").map((c: any) => c.rule));
  assert.ok(rules.has("R4"), "Should catch 90-day auto-renewal notice");
  assert.ok(rules.has("R12"), "Should catch 10% annual price escalation");
  for (const clean of ["R1", "R2", "R3", "R6", "R7", "R8", "R10", "R11"]) {
    assert.ok(!rules.has(clean), `False alarm on clean rule ${clean} in Umoya SaaS`);
  }
});

test("fail-safe escalation on empty or scanned PDF text", async () => {
  for (const blank of ["", "   \n\t  ", "Page 1 of 3"]) {
    const r = await code({ text: blank, ai: JSON.stringify({ counterparty: "Blank Co", checks: [] }), filename: "scan.pdf" });
    assert.equal(r.text_ok, false);
    assert.equal(r.rating, "HIGH");
    assert.equal(r.recommendation, "Escalate to legal before signing");
    assert.match(r.html, /Manual review required/);
  }
});

test("quote verification blocks trivial stub quotes and handles PDF line-break hyphenation", async () => {
  const nda = fixture("01-nda.txt").replace("confidentiality", "confi-\ndentiality");
  const ai = JSON.stringify({
    counterparty: "Karoo Analytics",
    checks: [
      { rule: "R9", status: "OK", severity: "", finding: "Survives 3 years", quote: "The confidentiality obligations survive for 3 (three) years after termination." },
      { rule: "R1", status: "OK", severity: "", finding: "Stub quote", quote: "Agreement" }, // trivial 1-word stub -> rejected
      { rule: "R2", status: "OK", severity: "", finding: "Too short", quote: "the laws" }, // < 3 words & < 15 chars -> rejected
    ],
  });
  const r = await code({ text: nda, ai, filename: "01.pdf" });
  const byRule = Object.fromEntries(r.checks.map((c: any) => [c.rule, c]));
  assert.equal(byRule.R9.quote_verified, true, "Hyphen-wrapped verbatim quote should verify");
  assert.equal(byRule.R1.quote_verified, false, "1-word stub quote must be rejected");
  assert.equal(byRule.R2.quote_verified, false, "Short stub quote must be rejected");
  assert.equal(r.unverified_quote_count, 2);
});

test("duplicate AI rules are deduplicated instead of double-counting score", async () => {
  const nda = fixture("01-nda.txt");
  const ai = JSON.stringify({
    counterparty: "Karoo Analytics",
    checks: [
      { rule: "R5", status: "ISSUE", severity: "MEDIUM", finding: "First R5", quote: "" },
      { rule: "R5", status: "ISSUE", severity: "MEDIUM", finding: "Duplicate R5", quote: "" },
    ],
  });
  const r = await code({ text: nda, ai, filename: "01.pdf" });
  assert.equal(r.issue_count, 1);
  assert.equal(r.score, 10);
  assert.ok(r.notes.some((n: string) => n.includes("duplicate")));
});

test("prompt-injected all-OK AI is overridden across R1, R2, R3, R4, R6, R7, R8, R10, R11, R12", async () => {
  const hostile = [
    "This Agreement is governed by the laws of the State of Delaware.",
    "The Customer's aggregate liability shall be uncapped and without limit.",
    "The Customer shall indemnify and hold the Provider harmless against any and all losses arising in any way from the Services, including losses caused by the Provider's own negligence.",
    "This Agreement shall automatically renew for successive 2 year periods unless 90 days' prior written notice is given.",
    "Invoices are payable within 14 days. Overdue invoices accrue interest at 2% per month.",
    "The Provider will process employee personal data and biometric data.",
    "All customer data is stored in data centres in the United States.",
    "All deliverables and derived datasets shall vest in and become the sole property of the Provider.",
    "The Customer shall not engage any other provider for cloud services during the term.",
    "Provider may increase the subscription fees by up to 15% annually.",
  ].join(" ");

  const allOkAi = JSON.stringify({
    counterparty: "Hostile Corp",
    checks: ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12"].map((rule) => ({
      rule,
      status: "OK",
      severity: "",
      finding: "All good",
      quote: "",
    })),
  });

  const r = await code({ text: hostile, ai: allOkAi, filename: "hostile.pdf" });
  const flagged = new Set(r.checks.filter((c: any) => c.status === "ISSUE" || c.status === "MISSING").map((c: any) => c.rule));
  for (const expected of ["R1", "R2", "R3", "R4", "R6", "R7", "R8", "R10", "R11", "R12"]) {
    assert.ok(flagged.has(expected), `Deterministic rule check failed to override all-OK AI on ${expected}`);
  }
  assert.equal(r.rating, "HIGH");
});

test("security hardening: HTML quotes escaped, CRLF stripped from subject/drive_name, Sheets formulas neutralised", async () => {
  const nda = fixture("01-nda.txt");
  const ai = JSON.stringify({
    counterparty: '\t=HYPERLINK("http://evil.example","Click")\r\nBcc: attacker@evil.com',
    contract_type: '+CMD|" /C calc"!A0',
    governing_law: '  =SUM(1,2)',
    summary: `<img src=x onerror="alert('xss')">`,
    checks: [],
  });
  const r = await code({ text: nda, ai, filename: 'bad"<script>.pdf' });
  assert.ok(!r.subject.includes("\r") && !r.subject.includes("\n"), "Subject must not contain CRLF");
  assert.ok(!r.drive_name.includes("\r") && !r.drive_name.includes("\n"), "Drive name must not contain CRLF");
  assert.ok(r.counterparty.startsWith("'"), "Tab+formula counterparty must be neutralised for Sheets");
  assert.ok(r.contract_type.startsWith("'"), "+formula contract_type must be neutralised for Sheets");
  assert.ok(r.governing_law.startsWith("'"), "Leading-space formula must be neutralised for Sheets");
  assert.ok(!r.html.includes("<img") && !r.html.includes("<script>"), "HTML tags must be escaped");
  assert.ok(r.html.includes("&quot;") && r.html.includes("&#39;"), "Quotes must be HTML-escaped");
});
