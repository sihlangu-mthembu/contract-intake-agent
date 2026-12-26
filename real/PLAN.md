# Real-Data Production Evaluation Plan — `contract-intake-agent`

**Pre-registered before code changes on commit `69ea220` (2026-12-26).**

## 1. Objective & Real Dataset

Harden the zero-dependency TypeScript contract verifier (`activepieces/review.ts`) against real-world multi-hundred-page commercial contracts, prompt-injected AI outputs, trivial-quote verification bypasses, scanned/empty PDFs, HTML/header/Google-Sheets formula injections, and broken offline tests.

- **Real Contract Corpus (SEC EDGAR commercial partnership agreements, 4.65 MB total):**
  - **Building split (9 real SEC contracts, 2005–2014, ~2.17 MB):** `2005_avalonbay.txt`, `2006_greenhill.txt`, `2007_jer.txt`, `2008_pnmac_lp.txt`, `2008_thomas.txt`, `2010_cornerstone.txt`, `2011_avalonbay.txt`, `2013_pennymac.txt`, `2014_behringer.txt` + the 3 fictional sample contracts in `samples/*.pdf`.
  - **Held-back split (7 unseen real SEC contracts, 2015–2022, ~2.48 MB):** `2015_northstar.txt`, `2018_j2global.txt`, `2018_lexington.txt`, `2021_p10_a.txt`, `2021_p10_b.txt`, `2022_lxp.txt`, `2022_p10.txt` — **never opened until the upgraded code is frozen and committed**.
- **Rule:** After running the held-back evaluation once on the frozen commit, no source code in `activepieces/review.ts` may be retuned. Every pass and miss is reported verbatim in `real/RESULT.md`.

## 2. Production Failure Modes Identified at Baseline `69ea220`

1. **Broken offline test suite (`tests/test_review.mts`):** Hardcodes `/tmp/c3.txt`, `/tmp/c1.txt`, and `/tmp/review.html` (missing on any fresh clone or Windows machine), crashing immediately with `ENOENT`.
2. **Narrow rule coverage & brittle regexes (`activepieces/review.ts:50-71`):**
   - Only 4 of 12 playbook rules (`R1`, `R2`, `R4`, `R7`) have code-level cross-checks; `R3` (one-sided indemnity), `R6` (short payment / excessive late interest), `R8` (cross-border transfer without POPIA s72), `R10` (supplier owns client data/deliverables), `R11` (exclusivity/non-compete), and `R12` (excessive/unilateral price escalation) have zero deterministic protection if the AI is prompt-injected or unavailable.
   - `R2` only matches `"client's liability ... unlimited"` (misses Customer/Buyer/Company/uncapped/without limit); `R4` only matches `"renews automatically ... N months ... M days"` in that exact order (misses year-based renewals or notice-first phrasing); `R7` misses GDPR-style `"personal data"` / `"data subject"` phrasing.
3. **Fail-open on scanned / empty PDFs & duplicate AI rules:** Empty or unreadable PDF text (`< 50` chars) currently scores `25` (`MEDIUM: Approve with changes`) instead of failing safe as `HIGH: Escalate to legal`; duplicate AI rule objects are double-counted in `score`.
4. **Quote-verification bypasses:** 1-word stub quotes (`"the"`, `"Agreement"`) pass `T.includes(q)` as `✓ found in contract`; PDF line-break hyphenation (`"confi-\ndential"`) breaks legitimate verbatim quotes.
5. **Security & Sheet-injection gaps:** HTML escaping omits `"` and `'`; email `subject` / `drive_name` do not strip `\r\n`; Google Sheets register fields do not neutralize OWASP formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, leading spaces before `=+-@`).
6. **Latency on large real contracts:** `sentence()` repeatedly normalizes the full text (`text.replace(/\s+/g, ' ')`) and runs unbounded `[^.]*...[^.]*\.` scans on every rule check.

## 3. Pre-Registered Marks (Evaluated on Held-Back Split `2015–2022`, 7 Unseen Real Contracts, 2.48 MB)

| # | Mark | Pass Criterion |
|---|---|---|
| M1 | **Real foreign-law & prompt-injection detection on 7 unseen SEC contracts** | Under an adversarial prompt-injected AI returning `status: "OK"` on all 12 rules, deterministic code checks flag `R1` (foreign governing law) on **7 / 7 (100%)** unseen SEC contracts AND catch **>= 95%** of 63 planted SA-playbook violations (9 rules × 7 unseen contracts: `R2, R3, R4, R6, R7, R8, R10, R11, R12`) with **0** false alarms on the clean Karoo NDA and clean clauses of Umoya SaaS. |
| M2 | **Quote-verification integrity & fail-safe boundaries** | 100% of real verbatim quotes (including PDF hyphenation wraps) verify `true`; 100% of fabricated quotes AND trivial stub quotes (`< 3` words or `< 15` chars) verify `false`; duplicate AI rule entries are deduplicated (no score inflation); empty/scanned PDFs (`""`, `"   "`, `"Page 1"`) fail safe as `HIGH` (`Escalate to legal`) with `text_ok === false`. |
| M3 | **Security & register injection hardening** | 100% pass across XSS payloads (`"`, `'`, `<script>`), CRLF email-header injection in `subject`/`drive_name`, and OWASP Google Sheets formula injection (`=`, `+`, `-`, `@`, `\t=`, `" =CMD"`) across exported register fields while preserving every Activepieces `flow-export.json` output key. |
| M4 | **Large-contract scanning speed & linear scaling** | Scanning all 7 unseen SEC contracts (2.48 MB total) with all 10 deterministic rule checks completes in `< 150 ms` total (`>= 15 MB/s` throughput) and is faster than baseline commit `69ea220` running only 4 rule checks (or within `<= 1.2x` while executing `2.5x` more rules, with zero catastrophic backtracking on a 600 KB document). |
| M5 | **Self-contained cross-platform test suite** | `node --test tests/test_review.mts` and `node --test tests/test_hardening.mts` both pass 100% with zero external `/tmp/` dependencies on Windows and POSIX. |
