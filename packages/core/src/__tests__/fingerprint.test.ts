import { describe, expect, it } from "vitest";
import type { WindowElement } from "@trycua/cua-driver";
import { matchFingerprint, scoreCandidate } from "../cache/fingerprint.js";
import { pruneAxElements } from "../driver/ax-pruner.js";

function makeRawElement(
  overrides: Partial<WindowElement> & { elementIndex: bigint; role: string }
): WindowElement {
  return {
    depth: 1,
    ...overrides,
  };
}

describe("pruneAxElements", () => {
  it("prunes structural containers, assigns dense ax_index, and computes ancestor_roles & sibling_index", () => {
    const raw: WindowElement[] = [
      makeRawElement({ elementIndex: 0n, role: "AXApplication", depth: 0 }),
      makeRawElement({
        elementIndex: 1n,
        role: "AXWindow",
        depth: 1,
        parentIndex: 0n,
      }),
      makeRawElement({
        elementIndex: 2n,
        role: "AXWebArea",
        depth: 2,
        parentIndex: 1n,
      }),
      makeRawElement({
        elementIndex: 3n,
        role: "AXGroup",
        depth: 3,
        parentIndex: 2n,
      }),
      makeRawElement({
        elementIndex: 4n,
        role: "AXButton",
        depth: 4,
        parentIndex: 3n,
        elementToken: "s1:4",
        automationId: "primary-action-btn",
        label: "Submit Form",
        enabled: true,
        actions: ["AXPress"],
      }),
      makeRawElement({
        elementIndex: 5n,
        role: "AXTextArea",
        depth: 4,
        parentIndex: 3n,
        elementToken: "s1:5",
        label: "Main Editor",
        value: "Draft text",
        enabled: true,
      }),
    ];

    const snap = pruneAxElements(raw);
    expect(snap.elements).toHaveLength(2);
    expect(snap.elements[0]?.ax_index).toBe(0);
    expect(snap.elements[0]?.sibling_index).toBe(0);
    expect(snap.elements[0]?.ancestor_roles).toEqual([
      "AXApplication",
      "AXWindow",
      "AXWebArea",
      "AXGroup",
    ]);
    expect(snap.elements[1]?.ax_index).toBe(1);
    expect(snap.elements[1]?.sibling_index).toBe(1);
    expect(snap.ax_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(snap.tree_text).toContain('[0] AXButton "Submit Form" id=primary-action-btn');
    expect(snap.tree_text).toContain("in=AXWebArea>AXGroup");
  });

  it("excludes AXWindow/AXWebArea/containers with passive actions while preserving child ancestor_roles", () => {
    const raw: WindowElement[] = [
      makeRawElement({
        elementIndex: 0n,
        role: "AXWindow",
        depth: 0,
        elementToken: "s1:0",
        label: "Workspace App",
        actions: ["AXRaise"],
      }),
      makeRawElement({
        elementIndex: 1n,
        role: "AXWebArea",
        depth: 1,
        parentIndex: 0n,
        elementToken: "s1:1",
        label: "Workspace App",
        automationId: "root-web",
        actions: ["AXShowMenu", "AXScrollToVisible"],
      }),
      makeRawElement({
        elementIndex: 2n,
        role: "AXGroup",
        depth: 2,
        parentIndex: 1n,
        elementToken: "s1:2",
        automationId: "sidebar-container",
        actions: ["AXScrollToVisible"],
      }),
      makeRawElement({
        elementIndex: 3n,
        role: "AXButton",
        depth: 3,
        parentIndex: 1n,
        elementToken: "s1:3",
        automationId: "action-btn",
        label: "Save Changes",
        actions: ["AXPress"],
      }),
    ];

    const snap = pruneAxElements(raw);
    expect(snap.elements).toHaveLength(1);
    expect(snap.elements[0]?.role).toBe("AXButton");
    expect(snap.elements[0]?.ax_index).toBe(0);
    expect(snap.elements[0]?.ancestor_roles).toEqual(["AXWindow", "AXWebArea"]);
  });
});

describe("Fingerprint scoring & acceptance", () => {
  const pruned = pruneAxElements([
    makeRawElement({ elementIndex: 0n, role: "AXWindow", depth: 0 }),
    makeRawElement({
      elementIndex: 1n,
      role: "AXWebArea",
      depth: 1,
      parentIndex: 0n,
    }),
    makeRawElement({
      elementIndex: 2n,
      role: "AXGroup",
      depth: 2,
      parentIndex: 1n,
    }),
    makeRawElement({
      elementIndex: 3n,
      role: "AXButton",
      depth: 3,
      parentIndex: 2n,
      elementToken: "s1:3",
      automationId: "save-btn",
      label: "Save Draft",
    }),
    makeRawElement({
      elementIndex: 4n,
      role: "AXButton",
      depth: 3,
      parentIndex: 2n,
      elementToken: "s1:4",
      automationId: "publish-btn",
      label: "Publish Draft",
    }),
  ]).elements;

  it("awards +100 identifier, +80 exact role+title, +20 ancestor tail, +10 sibling", () => {
    const scored = scoreCandidate(
      {
        identifier: "save-btn",
        role: "AXButton",
        title: "Save Draft",
        ancestor_roles: ["AXWebArea", "AXGroup"],
        sibling_index_hint: 0,
      },
      pruned[0]!
    );
    expect(scored.breakdown).toEqual({
      identifier: 100,
      roleAndTitle: 80,
      ancestorTail: 20,
      siblingIndex: 10,
    });
    expect(scored.score).toBe(210);
  });

  it("awards +50 for case-insensitive/substring title match and partial ancestor tail", () => {
    const scored = scoreCandidate(
      {
        role: "AXButton",
        title: "publish",
        ancestor_roles: ["AXToolbar", "AXGroup"],
      },
      pruned[1]!
    );
    // Tail matches AXGroup (1 of 2 -> round(20 * 0.5) = 10)
    expect(scored.breakdown).toEqual({
      identifier: 0,
      roleAndTitle: 50,
      ancestorTail: 10,
      siblingIndex: 0,
    });
    expect(scored.score).toBe(60);
  });

  it("accepts top candidate when score >= 85 and margin >= 15", () => {
    const res = matchFingerprint(
      {
        identifier: "save-btn",
        role: "AXButton",
        title: "Save Draft",
        ancestor_roles: ["AXWebArea", "AXGroup"],
        sibling_index_hint: 0,
      },
      pruned
    );
    expect(res.matched).toBe(true);
    expect(res.reason).toBe("matched");
    expect(res.element?.automation_id).toBe("save-btn");
    expect(res.topScore).toBe(210);
    expect(res.margin).toBeGreaterThanOrEqual(15);
  });

  it("rejects candidates when topScore < 85", () => {
    const res = matchFingerprint(
      {
        role: "AXButton",
        title: "Draft",
        ancestor_roles: ["AXToolbar"],
      },
      pruned
    );
    expect(res.matched).toBe(false);
    expect(res.reason).toBe("below_threshold");
    expect(res.topScore).toBeLessThan(85);
  });

  it("rejects ambiguous candidates when margin < 15", () => {
    const ambiguous = pruneAxElements([
      makeRawElement({ elementIndex: 0n, role: "AXGroup", depth: 0 }),
      makeRawElement({
        elementIndex: 1n,
        role: "AXButton",
        depth: 1,
        parentIndex: 0n,
        elementToken: "s1:1",
        label: "Duplicate Action",
      }),
      makeRawElement({
        elementIndex: 2n,
        role: "AXButton",
        depth: 1,
        parentIndex: 0n,
        elementToken: "s1:2",
        label: "Duplicate Action",
      }),
    ]).elements;

    const res = matchFingerprint(
      {
        role: "AXButton",
        title: "Duplicate Action",
        ancestor_roles: ["AXGroup"],
        sibling_index_hint: 0,
      },
      ambiguous
    );
    // Top gets 80+20+10 = 110, second gets 80+20 = 100 -> margin = 10 < 15!
    expect(res.matched).toBe(false);
    expect(res.reason).toBe("ambiguous");
    expect(res.topScore).toBe(110);
    expect(res.secondScore).toBe(100);
    expect(res.margin).toBe(10);
  });

  it("returns no_candidates for empty elements list", () => {
    const res = matchFingerprint(
      {
        role: "AXButton",
        title: "Anything",
        ancestor_roles: [],
      },
      []
    );
    expect(res.matched).toBe(false);
    expect(res.reason).toBe("no_candidates");
  });
});
