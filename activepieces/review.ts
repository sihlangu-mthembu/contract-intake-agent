// Activepieces Code step: "Verify and score".
// Inputs: text = extracted contract text, ai = AI review (JSON string or object),
//         ai_retry = fallback tier AI review, subject/from/filename = email metadata.
// Zero-dependency single-file TypeScript so it pastes directly into Activepieces.
//
// Guardrails enforced in code:
// - Fail-safe on empty/scanned PDFs (< 50 chars): escalates as HIGH instead of failing open.
// - Quote verification rejects fabricated quotes AND trivial stub quotes (< 3 words or < 15 chars),
//   while tolerating PDF line-break hyphenation and curly quotes.
// - Duplicate AI rule entries are merged (never double-counted in score).
// - 10 independent deterministic rule cross-checks (R1, R2, R3, R4, R6, R7, R8, R10, R11, R12)
//   override prompt-injected or missing AI findings.
// - Full HTML escaping (& < > " '), CRLF-stripped email subjects/Drive names, and OWASP formula
//   neutralisation on Google Sheets register fields.

const NAMES: Record<string, string> = {
  R1: 'Governing law',
  R2: 'Limitation of liability',
  R3: 'Indemnities',
  R4: 'Auto-renewal',
  R5: 'Termination for convenience',
  R6: 'Payment terms',
  R7: 'Data protection (POPIA)',
  R8: 'Cross-border transfer',
  R9: 'Confidentiality',
  R10: 'IP and our data',
  R11: 'Exclusivity',
  R12: 'Price escalation',
};
const W: Record<string, number> = { HIGH: 25, MEDIUM: 10, LOW: 3 };
const ORDER: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
const RULES_CHECKED_BY_CODE = 10; // R1, R2, R3, R4, R6, R7, R8, R10, R11, R12
const CHAR_MAP: Record<string, string> = { '‘': "'", '’': "'", '`': "'", '“': '"', '”': '"', '–': '-', '—': '-' };
const SPECIAL_PUNCT_RE = /[‘’`“”–—]/;
const SPECIAL_PUNCT_GLOBAL_RE = /[‘’`“”–—]/g;
const DEHYPHEN_RE = /([A-Za-z])-\s*\r?\n\s*([A-Za-z])/g;

const FOREIGN_GOV_RE =
  /\bgoverned by (?:and (?:construed|interpreted) (?:in accordance with|under) )?the (?:internal |substantive )?laws? of (?:the )?(?:state of |commonwealth of )?(england(?: and wales)?|wales|delaware|new york|california|maryland|texas|massachusetts|illinois|nevada|virginia|ohio|singapore|ireland|united kingdom|united states|ontario|hong kong|cayman islands|luxembourg|netherlands|switzerland|germany|france)\b/;
const SA_GOV_RE =
  /\blaws? of the republic of south africa\b|\bsouth african law\b|\brepublic of south africa\b[^.]{0,100}\b(?:govern|jurisdiction|afsa|high court)\b/;
const GENERIC_GOV_RE = /\bgoverned by (?:and construed (?:in accordance with|under) )?the laws?\b/;
const UNCAPPED_RE =
  /\b(?:the )?(?:client|customer|buyer|subscriber|licensee|purchaser)(?:'s)? (?:total |aggregate )?liability\b[^.]{0,65}\b(?:unlimited|uncapped|without limit|shall not be limited|no cap)\b|\bliability of (?:the )?(?:client|customer|buyer|subscriber|licensee)\b[^.]{0,65}\b(?:unlimited|uncapped|without limit)\b|\bno cap on (?:the )?(?:client|customer|buyer|subscriber)(?:'s)? liability\b/;
const INDEMNITY_RE =
  /\b(?:the )?(?:client|customer|buyer|subscriber) shall indemnify\b[^.]{0,160}\b(?:any and all losses[^.]{0,100}(?:negligence|arising in any way)|(?:supplier|provider|vendor)(?:'s)? (?:own )?negligence)\b/;
const RENEW_TRIGGER_RE =
  /\b(?:renews?|renew|extends?|extend) automatically\b|\bautomatically (?:renews?|renew|extends?|extend)\b|\bauto-?renew(?:al|s)?\b/;
const PAY_DAYS_RE =
  /\b(?:invoices? (?:are|shall be) payable|payment (?:is |shall be )?due) within (\d+) (?:calendar )?days?\b/;
const LATE_MONTHLY_RE =
  /\b(?:overdue|late) (?:amounts?|payments?|invoices?) (?:shall )?(?:bear|accrue) interest at (\d+(?:\.\d+)?)% (?:per month|a month|monthly)\b/;
const PERSONAL_RE =
  /\b(?:personal information|personal data|identity numbers?|id numbers?|data subjects?|contact details|names?, identity|biometric data)\b/;
const XBORDER_RE =
  /\b(?:hosted|stored|processed|transferred|transmitted) (?:in|to|outside) (?:data centres? in |servers? in )?(?:the )?(?:united states|usa|european union|ireland|united kingdom|singapore|outside (?:the republic of )?south africa)\b|\bcross-?border (?:data )?transfer\b/;
const S72_RE = /\b(?:section|s\.?) 72\b|\bs72\b/;
const IP_GRAB_RE =
  /\b(?:all )?(?:data|records|scans|deliverables|work product|derived datasets)[^.]{0,120}\bshall vest in and become the (?:sole |exclusive )?property of (?:the )?(?:supplier|provider|vendor)\b|\b(?:supplier|provider|vendor) shall (?:solely )?own all (?:client|customer) (?:data|deliverables)\b/;
const EXCL_RE =
  /\b(?:the )?(?:client|customer|buyer) shall not (?:engage|appoint|use|contract with) any other (?:provider|supplier|vendor|third party)\b|\bexclusive (?:provider|supplier) (?:for|to) (?:the )?(?:client|customer)\b/;
const ESC_PCT_RE =
  /\b(?:increase|escalate|raise) (?:the )?(?:subscription )?(?:fees?|prices?|charges?)[^.]{0,90}\b(?:by )?(?:up to |not exceeding )?(\d+(?:\.\d+)?)%/;
const UNILATERAL_PRICE_RE =
  /\b(?:supplier|provider|vendor) may (?:change|amend|increase) its (?:rate card|fees?|prices?) at any time\b/;

export const code = async (inputs: any) => {
  const unwrap = (v: any): any => {
    if (typeof v === 'string') {
      try {
        v = JSON.parse(v);
      } catch {
        return v;
      }
    }
    if (v && typeof v === 'object' && 'output' in v && Object.keys(v).length <= 3) {
      return unwrap(v.output);
    }
    return v;
  };

  let text: string = unwrap(inputs.text);
  if (typeof text !== 'string') text = text == null ? '' : JSON.stringify(text);

  const parseAi = (v: any): any => {
    const r = unwrap(v);
    if (r && typeof r === 'object') return Array.isArray(r.checks) ? r : null;
    if (typeof r !== 'string' || !r) return null;
    const m = r.match(/\{[\s\S]*\}/);
    try {
      const o = JSON.parse(m ? m[0] : r);
      return o && typeof o === 'object' && Array.isArray(o.checks) ? o : null;
    } catch {
      return null;
    }
  };

  // Primary AI (Expert tier); if it failed, the flow retried on a stronger tier.
  let ai: any = parseAi(inputs.ai);
  let aiSource = 'AI (Expert tier)';
  if (!ai) {
    ai = parseAi(inputs.ai_retry);
    aiSource = 'AI (retried on Heavy tier)';
  }
  const aiOk = !!ai;
  if (!aiOk) {
    ai = {
      checks: [],
      summary: 'The AI review was unavailable, so only the rule checks below were applied.',
    };
    aiSource = 'Rule checks only (AI unavailable)';
  }

  const dehyphen = (s: string) => (s.includes('-\n') || s.includes('-\r') ? s.replace(DEHYPHEN_RE, '$1$2') : s);
  const collapseWs = (s: string): string => {
    const n = s.length;
    const isWs = (c: number) => c === 32 || c === 10 || c === 13 || c === 9 || c === 160 || c === 11 || c === 12;
    let i = 0;
    while (i < n && isWs(s.charCodeAt(i))) i++;
    let start = i;
    const parts: string[] = [];
    let prevSpace = false;
    for (; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c === 32) {
        if (prevSpace) {
          if (i - 1 > start) parts.push(s.slice(start, i - 1));
          while (i < n && isWs(s.charCodeAt(i))) i++;
          if (i < n) parts.push(' ');
          start = i;
          prevSpace = false;
          i--;
        } else {
          prevSpace = true;
        }
      } else if (c === 10 || c === 13 || c === 9 || c === 160 || c === 11 || c === 12) {
        const cutEnd = prevSpace ? i - 1 : i;
        if (cutEnd > start) parts.push(s.slice(start, cutEnd));
        while (i < n && isWs(s.charCodeAt(i))) i++;
        if (i < n) parts.push(' ');
        start = i;
        prevSpace = false;
        i--;
      } else {
        prevSpace = false;
      }
    }
    let end = n;
    while (end > start && isWs(s.charCodeAt(end - 1))) end--;
    if (end > start) parts.push(s.slice(start, end));
    return parts.join('');
  };
  const collapsed = collapseWs(dehyphen(text));
  const normClean = (s: string) => {
    const low = s.toLowerCase();
    return SPECIAL_PUNCT_RE.test(low) ? low.replace(SPECIAL_PUNCT_GLOBAL_RE, (c) => CHAR_MAP[c]) : low;
  };
  const norm = (s: string) => normClean(collapseWs(dehyphen(s || '')));
  const T = normClean(collapsed);

  const isWordChar = (ch: string) => /[a-z0-9]/.test(ch);
  const verifyQuote = (rawQuote: string): boolean => {
    const q = norm(rawQuote).replace(/^["']+|["']+$/g, '').trim();
    if (!q) return true; // empty quote is not counted as a quoted claim
    const words = q.split(/\s+/).filter(Boolean);
    if (q.length < 15 || words.length < 3) return false; // reject trivial stub quotes
    let pos = T.indexOf(q);
    while (pos !== -1) {
      const before = pos > 0 ? T[pos - 1] : '';
      const after = pos + q.length < T.length ? T[pos + q.length] : '';
      const leftOk = !before || !isWordChar(before) || !isWordChar(q[0]);
      const rightOk = !after || !isWordChar(after) || !isWordChar(q[q.length - 1]);
      if (leftOk && rightOk) return true;
      pos = T.indexOf(q, pos + 1);
    }
    return false;
  };

  // Bounded O(1) clause snippet extraction around a regex match on T (no catastrophic backtracking).
  const extractClause = (re: RegExp, idxOverride?: number): string => {
    let idx = idxOverride;
    if (idx === undefined) {
      const m = re.exec(T);
      if (!m) return '';
      idx = m.index;
    }
    const src = collapsed.length === T.length ? collapsed : T;
    const winStart = Math.max(0, idx - 220);
    const winEnd = Math.min(src.length, idx + 280);
    const leftSlice = src.slice(winStart, idx);
    const lastPeriod = leftSlice.lastIndexOf('. ');
    const start = lastPeriod !== -1 ? winStart + lastPeriod + 2 : winStart;
    const rightSlice = src.slice(idx, winEnd);
    const nextPeriod = rightSlice.indexOf('.');
    const end = nextPeriod !== -1 ? idx + nextPeriod + 1 : winEnd;
    return src
      .slice(start, end)
      .trim()
      .replace(/^\d+(\.\d+)*\s+/, '')
      .slice(0, 300);
  };

  const notes: string[] = [];

  // 1) Quote verification & duplicate rule deduplication
  const byRule: Record<string, any> = {};
  const checks: any[] = [];
  const statusRank = (s: string) => (s === 'ISSUE' || s === 'MISSING' ? 2 : s === 'OK' ? 1 : 0);

  for (const raw of ai.checks || []) {
    if (!raw || !NAMES[raw.rule]) continue;
    const status = String(raw.status || '').toUpperCase();
    const severity = String(raw.severity || '').toUpperCase();
    const quoteStr = typeof raw.quote === 'string' ? raw.quote : '';
    const entry = {
      ...raw,
      status,
      severity,
      quote: quoteStr,
      quote_verified: verifyQuote(quoteStr),
      source: 'AI',
    };
    const prev = byRule[entry.rule];
    if (prev) {
      notes.push(`${entry.rule}: duplicate AI entries were merged.`);
      const prevScore = statusRank(prev.status) * 100 + (W[prev.severity] || 0);
      const newScore = statusRank(entry.status) * 100 + (W[entry.severity] || 0);
      if (newScore > prevScore) Object.assign(prev, entry);
    } else {
      checks.push(entry);
      byRule[entry.rule] = entry;
    }
  }

  // Fail-safe check on empty / unreadable / scanned PDFs
  const textOk = T.length >= 50;
  const flag = (rule: string, severity: string, finding: string, ask: string, quote = '') => {
    const c = byRule[rule];
    if (c && (c.status === 'ISSUE' || c.status === 'MISSING')) return; // AI already caught it
    if (c) notes.push(`${rule}: the AI marked this ${c.status || 'unclear'}, but the rule check found a problem.`);
    const fresh = {
      rule,
      status: quote ? 'ISSUE' : 'MISSING',
      severity,
      finding,
      quote,
      ask,
      quote_verified: true,
      source: 'Rule check',
    };
    if (c) Object.assign(c, fresh);
    else {
      checks.push(fresh);
      byRule[rule] = fresh;
    }
  };

  if (!textOk) {
    notes.push('No readable contract text was extracted (possible scanned image PDF); escalating to legal.');
  } else {
    // 2) Independent deterministic rule cross-checks on pre-normalised lowercase text T
    // Hoisted case-sensitive regexes + exact rare-keyword pre-checks give fast linear-time scanning.

    // R1: Governing law — explicit foreign jurisdiction OR no South African governing law
    const foreignGov = T.includes('governed by') ? FOREIGN_GOV_RE.exec(T) : null;
    const hasSaGov = T.includes('south africa') && SA_GOV_RE.test(T);
    if (foreignGov || !hasSaGov) {
      const q = foreignGov
        ? extractClause(FOREIGN_GOV_RE, foreignGov.index)
        : T.includes('governed by')
          ? extractClause(GENERIC_GOV_RE)
          : '';
      const finding = foreignGov
        ? `Governed by foreign law (${foreignGov[1]}), not South African law.`
        : 'Not governed by South African law.';
      flag(
        'R1',
        'HIGH',
        finding,
        'Please amend the governing law to the laws of the Republic of South Africa, with disputes referred to AFSA arbitration or the South African courts.',
        q,
      );
    }

    // R2: Uncapped / unlimited client liability
    const maybeUncapped =
      T.includes('unlimited') ||
      T.includes('uncapped') ||
      T.includes('without limit') ||
      T.includes('not be limited') ||
      T.includes('no cap');
    const uncapped = maybeUncapped && T.includes('liability') ? UNCAPPED_RE.exec(T) : null;
    if (uncapped) {
      flag(
        'R2',
        'HIGH',
        "Our liability is unlimited/uncapped while the supplier's is capped.",
        'Please make the limitation of liability mutual, capped at the fees paid in the preceding 12 months.',
        extractClause(UNCAPPED_RE, uncapped.index),
      );
    }

    // R3: One-sided indemnity against the client (including supplier's own negligence)
    const indMatch = T.includes('shall indemnify') ? INDEMNITY_RE.exec(T) : null;
    if (indMatch) {
      flag(
        'R3',
        'HIGH',
        'Broad one-sided indemnity requiring the client to cover supplier losses/negligence.',
        'Please make indemnities mutual and limit them to third-party IP infringement or wilful misconduct, excluding losses caused by the supplier.',
        extractClause(INDEMNITY_RE, indMatch.index),
      );
    }

    // R4: Auto-renewal (> 12 months or > 60 days notice, supports months/years and either order)
    const maybeRenew = T.includes('automatically') || T.includes('auto-renew') || T.includes('autorenew');
    const renewHit = maybeRenew ? RENEW_TRIGGER_RE.exec(T) : null;
    if (renewHit) {
      const clause = extractClause(RENEW_TRIGGER_RE, renewHit.index);
      const clauseNorm = norm(clause);
      const mMonths = /(\d+) months?\b/.exec(clauseNorm);
      const mYears = /(\d+) years?\b/.exec(clauseNorm);
      const mDays =
        /(\d+) days?(?:'| )?(?:prior |written )?(?:notice|before)\b|(?:at least|not less than|minimum of) (\d+) days?\b/.exec(
          clauseNorm,
        );
      const months = mMonths ? Number(mMonths[1]) : mYears ? Number(mYears[1]) * 12 : 0;
      const days = mDays ? Number(mDays[1] || mDays[2]) : 0;
      const badTerm = months > 12 ? 1 : 0;
      const badNotice = days > 60 ? 1 : 0;
      const bad = badTerm + badNotice;
      if (bad > 0) {
        const desc = [months ? `${months}-month renewal` : '', days ? `${days} days' notice` : '']
          .filter(Boolean)
          .join(' with ');
        flag(
          'R4',
          bad === 2 ? 'HIGH' : 'MEDIUM',
          `Auto-renewal breaches playbook thresholds (${desc}).`,
          'Please limit renewals to 12-month periods with a 60-day notice window, and send a reminder 30 days before the notice deadline.',
          clause,
        );
      }
    }

    // R6: Payment terms (< 30 days) or excessive monthly late interest (>= 1.5% / month)
    const payHit = T.includes('payable within') || T.includes('due within') ? PAY_DAYS_RE.exec(T) : null;
    const lateHit = T.includes('interest at ') ? LATE_MONTHLY_RE.exec(T) : null;
    const payDays = payHit ? Number(payHit[1]) : null;
    const lateRate = lateHit ? Number(lateHit[1]) : null;
    if ((payDays !== null && payDays > 0 && payDays < 30) || (lateRate !== null && lateRate >= 1.5)) {
      const parts = [];
      if (payDays !== null && payDays < 30) parts.push(`payable within ${payDays} days (< 30 days)`);
      if (lateRate !== null && lateRate >= 1.5) parts.push(`late interest of ${lateRate}% per month`);
      const q = payHit && payDays !== null && payDays < 30
        ? extractClause(PAY_DAYS_RE, payHit.index)
        : extractClause(LATE_MONTHLY_RE, lateHit!.index);
      flag(
        'R6',
        'MEDIUM',
        `Payment terms breach playbook: ${parts.join(' and ')}.`,
        'Please set payment terms to 30 days from invoice and cap late interest at the South African prime lending rate plus 2% per year.',
        q,
      );
    }

    // R7: Data protection (POPIA) — personal information/data processed without POPIA terms
    const maybePersonal =
      T.includes('personal ') ||
      T.includes('identity ') ||
      T.includes('id number') ||
      T.includes('data subject') ||
      T.includes('contact details') ||
      T.includes('biometric');
    if (
      maybePersonal &&
      PERSONAL_RE.test(T) &&
      !T.includes('popia') &&
      !T.includes('protection of personal information')
    ) {
      flag(
        'R7',
        'HIGH',
        'Personal information/data is processed but there is no POPIA clause.',
        'Please add an operator clause under POPIA (sections 19-22): processing only on our instructions, security safeguards and breach notification within 72 hours.',
      );
    }

    // R8: Cross-border transfer outside South Africa without POPIA s72 safeguards
    const maybeXborder =
      T.includes('hosted ') ||
      T.includes('stored ') ||
      T.includes('processed ') ||
      T.includes('transferred ') ||
      T.includes('transmitted ') ||
      T.includes('cross-border') ||
      T.includes('crossborder');
    const xborderHit = maybeXborder ? XBORDER_RE.exec(T) : null;
    if (xborderHit && !S72_RE.test(T)) {
      flag(
        'R8',
        'MEDIUM',
        'Cross-border data hosting/transfer without POPIA section 72 safeguards.',
        'Please confirm that any transfer or hosting of personal information outside South Africa complies with section 72 of POPIA.',
        extractClause(XBORDER_RE, xborderHit.index),
      );
    }

    // R10: IP & Client data ownership transferred to supplier
    const ipHit = T.includes('vest in') || T.includes('own all') ? IP_GRAB_RE.exec(T) : null;
    if (ipHit) {
      flag(
        'R10',
        'HIGH',
        'Supplier takes ownership of client data or paid-for deliverables.',
        'Please confirm that the Client retains sole ownership of all Client Data and paid-for deliverables, with only a limited licence to deliver the Services.',
        extractClause(IP_GRAB_RE, ipHit.index),
      );
    }

    // R11: Exclusivity / non-compete restricting client
    const maybeExcl =
      T.includes('not engage') ||
      T.includes('not appoint') ||
      T.includes('not use') ||
      T.includes('not contract') ||
      T.includes('exclusive provider') ||
      T.includes('exclusive supplier');
    const exclHit = maybeExcl ? EXCL_RE.exec(T) : null;
    if (exclHit) {
      flag(
        'R11',
        'MEDIUM',
        'Exclusivity clause restricts the client from engaging competing providers.',
        'Please remove the exclusivity / non-compete restriction so the engagement is non-exclusive.',
        extractClause(EXCL_RE, exclHit.index),
      );
    }

    // R12: Price escalation > 8% p.a. or unilateral rate-card changes
    const escHit = T.includes('%') ? ESC_PCT_RE.exec(T) : null;
    const uniHit = T.includes('at any time') ? UNILATERAL_PRICE_RE.exec(T) : null;
    const escPct = escHit ? Number(escHit[1]) : null;
    if ((escPct !== null && escPct > 8) || uniHit) {
      const finding =
        escPct !== null && escPct > 8
          ? `Annual fee escalation of up to ${escPct}% exceeds the 8% / CPI cap.`
          : 'Supplier may change its rate card or fees unilaterally at any time.';
      const q = escHit && escPct !== null && escPct > 8
        ? extractClause(ESC_PCT_RE, escHit.index)
        : extractClause(UNILATERAL_PRICE_RE, uniHit!.index);
      flag(
        'R12',
        'MEDIUM',
        finding,
        'Please cap annual price increases at South African CPI or 8% (whichever is lower) with at least 60 days written notice.',
        q,
      );
    }
  }

  // 3) Score & fail-safe escalation
  const issues = checks.filter((c: any) => c.status === 'ISSUE' || c.status === 'MISSING');
  for (const c of issues) if (!W[c.severity]) c.severity = 'MEDIUM';
  const unverified = checks.filter((c: any) => c.quote && !c.quote_verified);
  let score = issues.reduce((s: number, c: any) => s + W[c.severity], 0);
  if (!textOk) score = Math.max(score, 50);
  const rating = !textOk || score >= 40 ? 'HIGH' : score >= 15 ? 'MEDIUM' : 'LOW';
  const recommendation =
    rating === 'HIGH'
      ? 'Escalate to legal before signing'
      : rating === 'MEDIUM'
        ? 'Approve with changes'
        : 'Approve';
  issues.sort((a: any, b: any) => ORDER[a.severity] - ORDER[b.severity]);

  // 4) Email HTML (full entity escaping including quotes)
  const e = (s: any) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const col: Record<string, string> = { HIGH: '#b91c1c', MEDIUM: '#b45309', LOW: '#15803d' };
  const bg: Record<string, string> = { HIGH: '#fee2e2', MEDIUM: '#fef3c7', LOW: '#dcfce7' };
  const badge = (s: string) =>
    `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:700;color:${col[s]};background:${bg[s]}">${s}</span>`;
  const kv = [
    ['Counterparty', ai.counterparty],
    ['Type', ai.contract_type],
    ['Effective date', ai.effective_date],
    ['Term', ai.term],
    ['Renewal', ai.renewal],
    ['Termination', ai.termination],
    ['Fees / value', ai.fees_or_value],
    ['Payment', ai.payment_terms],
    ['Governing law', ai.governing_law],
    [
      'Personal information',
      ai.personal_information_processed === true
        ? 'Yes'
        : ai.personal_information_processed === false
          ? 'No'
          : '',
    ],
  ]
    .filter(([, v]) => v)
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 10px 4px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:4px 0">${e(v)}</td></tr>`,
    )
    .join('');
  const rows = issues
    .map(
      (c: any) => `<tr style="border-top:1px solid #e5e7eb">
    <td style="padding:8px 8px 8px 0;vertical-align:top">${badge(c.severity)}</td>
    <td style="padding:8px;vertical-align:top"><b>${c.rule} ${NAMES[c.rule]}</b><br>${e(c.finding)}
      ${c.quote ? `<div style="margin-top:4px;padding:4px 8px;border-left:3px solid #d1d5db;color:#4b5563;font-style:italic">&quot;${e(c.quote)}&quot; ${c.quote_verified ? '<span style="color:#15803d;font-style:normal">✓ found in contract</span>' : '<span style="color:#b91c1c;font-style:normal">⚠ not found in contract</span>'}</div>` : ''}
      ${c.ask ? `<div style="margin-top:4px"><b>Ask:</b> ${e(c.ask)}</div>` : ''}
      ${c.source === 'Rule check' ? '<div style="font-size:11px;color:#6b7280">Caught by the rule check</div>' : ''}</td></tr>`,
    )
    .join('');
  const okList = checks
    .filter((c: any) => c.status === 'OK')
    .map((c: any) => `${c.rule} ${NAMES[c.rule]}`)
    .join(' · ');
  const quotedTotal = checks.filter((c: any) => c.quote).length;
  const quotedOk = checks.filter((c: any) => c.quote && c.quote_verified).length;
  const quotesVerifiedStr = `${quotedOk}/${quotedTotal}`;

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:720px;color:#111827;font-size:14px;line-height:1.45">
  <div style="font-size:12px;color:#6b7280">Contract Intake Agent · ${e(inputs.filename || '')}</div>
  <h2 style="margin:6px 0 4px">${e(ai.title || ai.contract_type || 'Contract')} · ${e(ai.counterparty || '')}</h2>
  <div style="margin:6px 0 12px">Risk ${badge(rating)} <b style="margin-left:6px">${score}</b> points · <b>${recommendation}</b> · ${issues.length} issue(s)</div>
  ${!textOk ? '<p style="padding:8px 10px;background:#fee2e2;color:#b91c1c;border-radius:6px"><b>Manual review required:</b> No readable contract text was extracted from this PDF (it may be a scanned image).</p>' : ''}
  <p style="margin:0 0 12px">${e(ai.summary || '')}</p>
  <table style="border-collapse:collapse;font-size:13px;margin-bottom:14px">${kv}</table>
  ${issues.length ? `<h3 style="margin:14px 0 4px;font-size:15px">Issues against the playbook</h3><table style="border-collapse:collapse;width:100%;font-size:13px">${rows}</table>` : textOk ? '<p><b>No issues found against the playbook.</b></p>' : ''}
  ${okList ? `<p style="font-size:12px;color:#6b7280;margin-top:12px">Meets the playbook: ${okList}</p>` : ''}
  ${notes.length || unverified.length || !aiOk ? `<p style="font-size:12px;color:#b91c1c">Checks: ${[!aiOk ? 'AI review unreadable' : '', ...notes, unverified.length ? `${unverified.length} AI quote(s) could not be found in the contract, so treat those findings with care` : ''].filter(Boolean).map(e).join(' ')}</p>` : '<p style="font-size:12px;color:#15803d">All AI quotes were verified against the contract text.</p>'}
  <p style="margin-top:16px"><b>Approve</b> files the contract in Google Drive and logs it in the register. <b>Disapprove</b> logs it and drafts a reply to the sender with the requested changes, for you to review before sending.</p>
  <p style="font-size:11px;color:#9ca3af">Reviewed by: ${e(aiSource)} + ${RULES_CHECKED_BY_CODE}-rule code verification (${quotesVerifiedStr} quotes verified). Automated first-pass review against a demonstration playbook. Not legal advice.</p></div>`;

  // 5) Draft reply to the counterparty (only used if disapproved)
  const clip = (q: string, n: number) =>
    q.length <= n ? q : q.slice(0, n).replace(/\s+\S*$/, '') + '…';
  const asks = issues
    .filter((c: any) => c.ask)
    .map(
      (c: any) =>
        `<li><b>${NAMES[c.rule]}</b> (clause: &quot;${e(clip(c.quote || 'missing', 140))}&quot;): ${e(c.ask)}</li>`,
    )
    .join('');
  const draft = `<p>Hi,</p><p>Thank you for sending through the ${e(ai.contract_type || 'agreement')}. We have reviewed it and would like to propose the following changes before signing:</p><ol>${asks}</ol><p>Happy to discuss on a call if helpful.</p><p>Kind regards,<br>Mthembu Advisory</p>`;

  const today = new Date().toISOString().slice(0, 10);
  const safe = (s: any) =>
    String(s || 'Unknown')
      .replace(/[\r\n\t\x00-\x1f]/g, ' ')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'Unknown';

  // OWASP Google Sheets / CSV formula-injection neutralisation on register string fields.
  const safeSheet = (s: any): string => {
    const val = String(s ?? '').replace(/[\r\n\x00]/g, ' ');
    if (!val) return '';
    const trimmed = val.replace(/^[ \t]+/, '');
    if (/^[\t]/.test(val) || /^[=+\-@]/.test(trimmed)) {
      return "'" + val;
    }
    return val;
  };

  const counterpartyClean = safeSheet(ai.counterparty || 'Unknown');
  const topIssuesRaw = issues
    .slice(0, 3)
    .map((c: any) => `${c.severity}: ${NAMES[c.rule]}`)
    .join('; ');

  return {
    rating,
    score,
    recommendation,
    issue_count: issues.length,
    high: issues.filter((c: any) => c.severity === 'HIGH').length,
    counterparty: counterpartyClean,
    contract_type: safeSheet(ai.contract_type || ''),
    title: safeSheet(ai.title || ''),
    effective_date: safeSheet(ai.effective_date || ''),
    term: safeSheet(ai.term || ''),
    renewal: safeSheet(ai.renewal || ''),
    governing_law: safeSheet(ai.governing_law || ''),
    summary: safeSheet(ai.summary || ''),
    top_issues: safeSheet(topIssuesRaw),
    quotes_verified: quotesVerifiedStr,
    unverified_quote_count: unverified.length,
    ai_ok: aiOk,
    ai_source: aiSource,
    text_ok: textOk,
    rules_checked_by_code: RULES_CHECKED_BY_CODE,
    notes,
    checks,
    subject: `[Contract review] ${safe(ai.counterparty)}: ${rating} risk, ${recommendation}`,
    html,
    draft_html: draft,
    drive_name: `${today} ${safe(ai.counterparty)} - ${safe(ai.contract_type)}.pdf`,
    received: today,
  };
};
