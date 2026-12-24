interface FzfToken {
  term: string;
  negated: boolean;
  exact: boolean;
  prefix: boolean;
  suffix: boolean;
}

const DIGITS_ONLY = /^\d+$/;
const SHORTCODE_WITH_QTY = /^(\d+)\s*\*\s*([a-zA-Z0-9_-]+)$/;
const PLAIN_SHORTCODE = /^([a-zA-Z0-9_-]+)$/;

export function isNumericQuery(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.length > 0 && DIGITS_ONLY.test(trimmed);
}

/**
 * Parses fast counter entry syntax like "101" or "2*101".
 */
export function parseShortcodeEntry(query: string): {
  qty: number;
  code: string;
} | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const mulMatch = trimmed.match(SHORTCODE_WITH_QTY);
  if (mulMatch) {
    const qty = Math.max(1, Math.min(99, Number(mulMatch[1])));
    const code = mulMatch[2].toLowerCase();
    return { qty, code };
  }
  const plain = trimmed.match(PLAIN_SHORTCODE);
  if (plain) {
    return { qty: 1, code: plain[1].toLowerCase() };
  }
  return null;
}

function tokenize(query: string): FzfToken[] {
  const parts = query.trim().split(/\s+/);
  const tokens: FzfToken[] = [];
  for (const raw of parts) {
    if (!raw) continue;
    let s = raw;
    let negated = false;
    if (s.startsWith('!')) {
      negated = true;
      s = s.slice(1);
    }
    let exact = false;
    if (s.startsWith("'")) {
      exact = true;
      s = s.slice(1);
    }
    let prefix = false;
    if (!exact && s.startsWith('^')) {
      prefix = true;
      s = s.slice(1);
    }
    let suffix = false;
    if (!exact && s.endsWith('$') && s.length > 1) {
      suffix = true;
      s = s.slice(0, -1);
    }
    if (!s) continue;
    tokens.push({
      term: s.toLowerCase(),
      negated,
      exact,
      prefix,
      suffix,
    });
  }
  return tokens;
}

function osaDistance(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0)
  );
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
      ) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist && i < m - maxDist) {
      // Lower bound check not strict for deletions later, so let it finish on short words.
    }
  }
  return dp[m][n];
}

function matchesWordTypo(term: string, target: string): boolean {
  const len = term.length;
  if (len < 3) return false;
  const words = target.split(/[^a-z0-9]+/).filter(Boolean);
  const maxDist = len >= 7 ? 2 : 1;

  for (const w of words) {
    if (w.length < 3) continue;
    if (len === 3) {
      // Avoid noisy 1-letter substitutions on very short queries; allow adjacent swap on prefix.
      const prefix = w.slice(0, 3);
      if (
        prefix.length === 3 &&
        prefix.split('').sort().join('') === term.split('').sort().join('') &&
        osaDistance(term, prefix, 1) <= 1
      ) {
        return true;
      }
      continue;
    }

    if (osaDistance(term, w, maxDist) <= maxDist) {
      return true;
    }
    if (w.length > len) {
      if (osaDistance(term, w.slice(0, len), maxDist) <= maxDist) return true;
      if (
        w.length >= len + 1 &&
        osaDistance(term, w.slice(0, len + 1), maxDist) <= maxDist
      ) {
        return true;
      }
    }
  }
  return false;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack.charCodeAt(hi) === needle.charCodeAt(ni)) {
      ni++;
    }
  }
  return ni === needle.length;
}

function matchPositive(
  token: FzfToken,
  target: string,
  allowTypo = true
): number | null {
  const term = token.term;
  if (!term) return 4;
  if (token.prefix && token.suffix) {
    return target === term ? 4 : null;
  }
  if (token.prefix) {
    if (target === term) return 4;
    return target.startsWith(term) ? 3 : null;
  }
  if (token.suffix) {
    if (target === term) return 4;
    return target.endsWith(term) ? 2 : null;
  }
  if (token.exact) {
    if (target === term) return 4;
    if (target.startsWith(term)) return 3;
    return target.includes(term) ? 2 : null;
  }
  if (target === term) return 4;
  if (target.startsWith(term)) return 3;
  if (target.includes(term)) return 2;
  if (isSubsequence(term, target)) return 1;
  if (allowTypo && matchesWordTypo(term, target)) return 0.5;
  return null;
}

export function fzfMatchScore(query: string, target: string): number | null {
  const tokens = tokenize(query);
  if (tokens.length === 0) return 4;
  const lower = target.toLowerCase();
  let worstTier = 4;

  for (const token of tokens) {
    if (token.negated) {
      if (token.term && matchPositive(token, lower, false) !== null) return null;
    } else {
      const tier = matchPositive(token, lower, true);
      if (tier === null) return null;
      if (tier < worstTier) worstTier = tier;
    }
  }
  return worstTier;
}

export function fzfFilterAndRank<T>(
  query: string,
  items: T[],
  labelOf: (item: T) => string,
  frequencyOf?: (item: T) => number,
  shortcodeOf?: (item: T) => string | null,
  extraTextOf?: (item: T) => string | null
): T[] {
  const trimmed = query.trim();
  if (!trimmed) return [...items];

  const sc = parseShortcodeEntry(trimmed);
  const scored: Array<{
    item: T;
    tier: number;
    freq: number;
    label: string;
  }> = [];

  for (const item of items) {
    const label = labelOf(item);
    const code = shortcodeOf ? shortcodeOf(item)?.toLowerCase() ?? null : null;
    let tier: number | null = null;
    if (sc && code) {
      if (code === sc.code) tier = 100;
      else if (code.startsWith(sc.code)) tier = 90;
    }
    const labelTier = fzfMatchScore(trimmed, label);
    if (labelTier !== null) {
      const weighted = 20 + labelTier;
      if (tier === null || weighted > tier) tier = weighted;
    }
    const extra = extraTextOf ? extraTextOf(item)?.trim() ?? '' : '';
    if (extra) {
      const extraTier = fzfMatchScore(trimmed, extra);
      if (extraTier !== null) {
        const weighted = 10 + extraTier;
        if (tier === null || weighted > tier) tier = weighted;
      }
      const combinedTier = fzfMatchScore(trimmed, `${extra} ${label}`);
      if (combinedTier !== null && (tier === null || combinedTier > tier)) {
        tier = combinedTier;
      }
    }
    if (tier === null) continue;
    scored.push({
      item,
      tier,
      freq: frequencyOf ? frequencyOf(item) : 0,
      label: label.toLowerCase(),
    });
  }

  scored.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    if (b.freq !== a.freq) return b.freq - a.freq;
    return a.label.localeCompare(b.label);
  });

  return scored.map((s) => s.item);
}

export function scoreHomeOrder(args: {
  query: string;
  orderNumber: string;
  slipCode?: string | null;
  tableNumber: string | null;
  itemNames: string[];
  notes: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  channel?: string | null;
}): number | null {
  const trimmed = args.query.trim();
  if (!trimmed) return 100;
  const tokens = tokenize(trimmed);
  if (tokens.length === 0) return 100;

  const numeric = isNumericQuery(trimmed);
  const allFields = [
    args.orderNumber,
    ...(args.slipCode ? [args.slipCode] : []),
    ...(args.tableNumber ? [args.tableNumber] : []),
    ...(args.customerName ? [args.customerName] : []),
    ...(args.customerPhone ? [args.customerPhone] : []),
    ...(args.channel ? [args.channel] : []),
    ...(args.notes ? [args.notes] : []),
    ...args.itemNames,
  ];

  for (const token of tokens) {
    if (!token.negated || !token.term) continue;
    for (const f of allFields) {
      if (matchPositive(token, f.toLowerCase(), false) !== null) return null;
    }
  }

  const positive = tokens.filter((t) => !t.negated && t.term.length > 0);
  if (positive.length === 0) return 100;

  let minTier = 4;
  let bestWeight = 0;

  for (const token of positive) {
    let bestTokenTier: number | null = null;
    let bestTokenWeight = 0;

    const consider = (text: string | null | undefined, weight: number) => {
      if (!text) return;
      const tier = matchPositive(token, text.toLowerCase());
      if (tier === null) return;
      if (
        bestTokenTier === null ||
        weight > bestTokenWeight ||
        (weight === bestTokenWeight && tier > bestTokenTier)
      ) {
        bestTokenTier = tier;
        bestTokenWeight = weight;
      }
    };

    if (numeric) {
      consider(args.tableNumber, 400);
      consider(args.slipCode, 350);
      consider(args.orderNumber, 300);
      consider(args.customerPhone, 220);
      consider(args.notes, 100);
      for (const name of args.itemNames) consider(name, 50);
    } else {
      consider(args.orderNumber, 300);
      consider(args.slipCode, 280);
      consider(args.tableNumber, 250);
      consider(args.customerName, 230);
      consider(args.channel, 210);
      for (const name of args.itemNames) consider(name, 200);
      consider(args.notes, 150);
    }

    if (bestTokenTier === null) return null;
    if (bestTokenTier < minTier) minTier = bestTokenTier;
    if (bestTokenWeight > bestWeight) bestWeight = bestTokenWeight;
  }

  return bestWeight + minTier;
}
