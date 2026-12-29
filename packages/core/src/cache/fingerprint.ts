import type { Fingerprint } from "../schema/cache.js";
import type { PrunedAxElement } from "../driver/ax-pruner.js";

export interface ScoredCandidate {
  element: PrunedAxElement;
  score: number;
  breakdown: {
    identifier: number;
    roleAndTitle: number;
    ancestorTail: number;
    siblingIndex: number;
  };
}

export type FingerprintMatchReason =
  | "matched"
  | "no_candidates"
  | "below_threshold"
  | "ambiguous";

export interface FingerprintMatchResult {
  matched: boolean;
  element: PrunedAxElement | null;
  topScore: number;
  secondScore: number;
  margin: number;
  reason: FingerprintMatchReason;
  candidates: ScoredCandidate[];
}

export const FINGERPRINT_MIN_SCORE = 85;
export const FINGERPRINT_MIN_MARGIN = 15;

function countMatchedTail(elAncestors: string[], fpAncestors: string[]): number {
  let matched = 0;
  let i = elAncestors.length - 1;
  let j = fpAncestors.length - 1;
  while (i >= 0 && j >= 0) {
    if (elAncestors[i] !== fpAncestors[j]) {
      break;
    }
    matched += 1;
    i -= 1;
    j -= 1;
  }
  return matched;
}

export function scoreCandidate(
  fp: Fingerprint,
  el: PrunedAxElement
): ScoredCandidate {
  let identifier = 0;
  if (fp.identifier && el.automation_id && el.automation_id === fp.identifier) {
    identifier = 100;
  }

  let roleAndTitle = 0;
  if (el.role === fp.role && fp.title && fp.title.length > 0 && el.label) {
    if (el.label === fp.title) {
      roleAndTitle = 80;
    } else {
      const elLower = el.label.toLowerCase();
      const fpLower = fp.title.toLowerCase();
      if (elLower.includes(fpLower) || fpLower.includes(elLower)) {
        roleAndTitle = 50;
      }
    }
  }

  let ancestorTail = 0;
  if (fp.ancestor_roles.length > 0) {
    const matchedTail = countMatchedTail(el.ancestor_roles, fp.ancestor_roles);
    ancestorTail = Math.round(
      20 * (matchedTail / Math.max(1, fp.ancestor_roles.length))
    );
  }

  let siblingIndex = 0;
  if (
    fp.sibling_index_hint !== undefined &&
    el.sibling_index === fp.sibling_index_hint
  ) {
    siblingIndex = 10;
  }

  const score = identifier + roleAndTitle + ancestorTail + siblingIndex;
  return {
    element: el,
    score,
    breakdown: {
      identifier,
      roleAndTitle,
      ancestorTail,
      siblingIndex,
    },
  };
}

export function matchFingerprint(
  fp: Fingerprint,
  elements: PrunedAxElement[]
): FingerprintMatchResult {
  if (elements.length === 0) {
    return {
      matched: false,
      element: null,
      topScore: 0,
      secondScore: 0,
      margin: 0,
      reason: "no_candidates",
      candidates: [],
    };
  }

  const candidates = elements
    .map((el) => scoreCandidate(fp, el))
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.element.ax_index - b.element.ax_index;
    });

  const top = candidates[0]!;
  const secondScore = candidates.length >= 2 ? candidates[1]!.score : 0;
  const margin = top.score - secondScore;

  if (top.score < FINGERPRINT_MIN_SCORE) {
    return {
      matched: false,
      element: null,
      topScore: top.score,
      secondScore,
      margin,
      reason: "below_threshold",
      candidates,
    };
  }

  if (margin < FINGERPRINT_MIN_MARGIN) {
    return {
      matched: false,
      element: null,
      topScore: top.score,
      secondScore,
      margin,
      reason: "ambiguous",
      candidates,
    };
  }

  return {
    matched: true,
    element: top.element,
    topScore: top.score,
    secondScore,
    margin,
    reason: "matched",
    candidates,
  };
}
