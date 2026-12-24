/**
 * Matches a line of customer text against the product catalogue.
 *
 * Deliberately deterministic: no model is involved. A wrong product match
 * becomes a wrong price on a quotation, so this has to be explainable and
 * repeatable. The model's job upstream was only to find the line of text;
 * deciding which product it is happens here, in code you can test.
 */

export interface CatalogueProduct {
  _id?: any;
  productId?: string;
  Itemcode?: string;
  Model?: string;
  Brand?: string;
  Category?: string;
  UOM?: string;
  HSNCode?: string;
  price?: number;
  Inward?: number;
  Outward?: number;
  Current?: number | string;
}

export type MatchKind = 'itemcode' | 'model' | 'contains' | 'tokens' | 'none';

export interface MatchResult {
  product: CatalogueProduct | null;
  kind: MatchKind;
  confidence: number;
  /** Other plausible products, so a reviewer can correct a near miss. */
  alternatives: Array<{ product: CatalogueProduct; confidence: number }>;
}

/** Collapse to comparable form: case, spaces and punctuation all ignored. */
const squash = (s: unknown): string =>
  String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Words that carry no identifying power in this catalogue. */
const STOPWORDS = new Set([
  'NOS', 'NO', 'PCS', 'PC', 'QTY', 'SET', 'UNIT', 'UNITS', 'EACH', 'PIECE', 'PIECES',
  'THE', 'AND', 'FOR', 'WITH', 'OF', 'IN', 'ON', 'TO', 'A', 'AN', 'PLEASE', 'KINDLY',
  'REQUIRE', 'REQUIRED', 'REQUIREMENT', 'NEED', 'NEEDED', 'WANT', 'SEND', 'QUOTE',
  'QUOTATION', 'PRICE', 'RATE', 'SUPPLY', 'ITEM', 'ITEMS', 'MAKE', 'TYPE', 'NEW',
]);

/** Significant tokens: words of 2+ chars that are not stopwords or bare counts. */
export function tokenise(s: unknown): string[] {
  return String(s ?? '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t) && !/^\d{1,2}$/.test(t));
}

/** A token that looks like a part number carries far more weight than a word. */
const looksLikePartNumber = (t: string): boolean =>
  t.length >= 4 && /\d/.test(t) && /[A-Z]/.test(t);

function tokenScore(queryTokens: string[], productTokens: string[]): number {
  if (!queryTokens.length || !productTokens.length) return 0;
  const set = new Set(queryTokens);
  let hit = 0;
  let weight = 0;
  for (const t of productTokens) {
    const w = looksLikePartNumber(t) ? 3 : 1;
    weight += w;
    if (set.has(t)) hit += w;
  }
  return weight === 0 ? 0 : hit / weight;
}

/**
 * Find the catalogue product a line of enquiry text refers to.
 * Returns `kind: 'none'` rather than a weak guess when nothing is convincing.
 */
export function matchProduct(text: string, catalogue: CatalogueProduct[]): MatchResult {
  const query = String(text || '').trim();
  const none: MatchResult = { product: null, kind: 'none', confidence: 0, alternatives: [] };
  if (!query || !catalogue.length) return none;

  const qSquash = squash(query);
  const qTokens = tokenise(query);

  const scored: Array<{ product: CatalogueProduct; kind: MatchKind; confidence: number }> = [];
  const near: Array<{ product: CatalogueProduct; confidence: number }> = [];

  for (const p of catalogue) {
    const code = squash(p.Itemcode);
    const model = squash(p.Model);

    // 1. The whole line is the item code, or the code is quoted verbatim in it.
    if (code && qSquash === code) {
      scored.push({ product: p, kind: 'itemcode', confidence: 1 });
      continue;
    }
    if (model && qSquash === model) {
      scored.push({ product: p, kind: 'model', confidence: 0.98 });
      continue;
    }
    // A code of 4+ chars appearing inside the sentence is a strong signal.
    if (code.length >= 4 && qSquash.includes(code)) {
      scored.push({ product: p, kind: 'contains', confidence: 0.92 });
      continue;
    }
    if (model.length >= 5 && qSquash.includes(model)) {
      scored.push({ product: p, kind: 'contains', confidence: 0.88 });
      continue;
    }

    // 2. Otherwise score on shared significant words.
    const pTokens = [...new Set([...tokenise(p.Itemcode), ...tokenise(p.Model), ...tokenise(p.Brand)])];
    const score = tokenScore(qTokens, pTokens);
    if (score >= 0.4) {
      scored.push({ product: p, kind: 'tokens', confidence: Math.min(0.85, 0.4 + score * 0.5) });
    } else if (score >= 0.2) {
      // Too weak to claim as a match, but worth showing a reviewer as a
      // candidate. Suggesting is safe; deciding at this confidence is not.
      near.push({ product: p, confidence: Math.round(score * 100) / 100 });
    }
  }

  if (!scored.length) {
    near.sort((a, b) => b.confidence - a.confidence);
    return { ...none, alternatives: near.slice(0, 3) };
  }
  scored.sort((a, b) => b.confidence - a.confidence);

  const best = scored[0];
  const alternatives = scored.slice(1, 4).map((s) => ({ product: s.product, confidence: s.confidence }));

  // Two products equally plausible is not a match - it is a question for a human.
  if (scored.length > 1 && scored[1].confidence >= best.confidence - 0.02 && best.kind === 'tokens') {
    return { product: null, kind: 'none', confidence: 0, alternatives };
  }

  return { product: best.product, kind: best.kind, confidence: best.confidence, alternatives };
}

/** Stock on hand. Inward minus Outward is how this system has always counted. */
export function availableQty(p: CatalogueProduct): number {
  const inward = Number(p?.Inward);
  const outward = Number(p?.Outward);
  if (Number.isFinite(inward) && Number.isFinite(outward)) {
    return Math.max(0, Math.floor(inward - outward));
  }
  const current = Number(p?.Current);
  return Number.isFinite(current) ? Math.max(0, Math.floor(current)) : 0;
}
