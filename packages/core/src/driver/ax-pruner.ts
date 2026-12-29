import crypto from "node:crypto";
import type { ElementFrame, WindowElement } from "@trycua/cua-driver";

export interface PrunedAxElement {
  ax_index: number;
  element_index: number;
  element_token: string | null;
  role: string;
  label: string | null;
  value: string | null;
  automation_id: string | null;
  enabled: boolean | null;
  selected: boolean | null;
  in_web_content: boolean | null;
  actions: string[];
  ancestor_roles: string[];
  sibling_index: number;
  frame: ElementFrame | null;
}

export interface PrunedAxSnapshot {
  elements: PrunedAxElement[];
  ax_hash: string;
  tree_text: string;
}

const INTERACTIVE_ROLES = new Set([
  "AXButton",
  "AXTextField",
  "AXTextArea",
  "AXCheckBox",
  "AXRadioButton",
  "AXPopUpButton",
  "AXComboBox",
  "AXSlider",
  "AXMenuItem",
  "AXMenuButton",
  "AXLink",
  "AXTab",
  "AXTabGroup",
  "AXSwitch",
  "AXIncrementor",
  "AXList",
  "AXRow",
  "AXCell",
  "AXOutline",
  "AXDisclosureTriangle",
]);

const NEVER_PRUNED_ROOT_ROLES = new Set([
  "AXApplication",
  "AXWindow",
  "AXWebArea",
  "AXRootWebArea",
]);

const STRUCTURAL_CONTAINER_ROLES = new Set([
  "AXApplication",
  "AXWindow",
  "AXWebArea",
  "AXRootWebArea",
  "AXScrollArea",
  "AXGroup",
  "AXGenericContainer",
  "AXSplitGroup",
  "AXSplitter",
  "AXLayoutArea",
  "AXLayoutItem",
]);

const PASSIVE_ACTIONS = new Set([
  "AXRaise",
  "AXShowMenu",
  "AXScrollToVisible",
  "AXCancel",
]);

function isMeaningfulElement(el: WindowElement): boolean {
  if (NEVER_PRUNED_ROOT_ROLES.has(el.role)) {
    return false;
  }
  if (INTERACTIVE_ROLES.has(el.role)) {
    return true;
  }

  const activeActions = (el.actions ?? []).filter(
    (action) => !PASSIVE_ACTIONS.has(action)
  );
  const hasLabel = Boolean(el.label && el.label.trim().length > 0);
  const hasValue = Boolean(el.value && el.value.trim().length > 0);
  const hasId = Boolean(el.automationId && el.automationId.trim().length > 0);

  if (STRUCTURAL_CONTAINER_ROLES.has(el.role)) {
    return activeActions.length > 0 || (hasLabel && hasId);
  }

  return activeActions.length > 0 || hasId || hasLabel || hasValue;
}

function computeAncestorRoles(
  el: WindowElement,
  byIndex: Map<string, WindowElement>
): string[] {
  const roles: string[] = [];
  const visited = new Set<string>([el.elementIndex.toString()]);
  let currentParent = el.parentIndex;

  while (currentParent !== undefined && currentParent !== null) {
    const key = currentParent.toString();
    if (visited.has(key)) {
      break;
    }
    visited.add(key);
    const parent = byIndex.get(key);
    if (!parent) {
      break;
    }
    roles.push(parent.role);
    currentParent = parent.parentIndex;
  }

  // Top-down order: [root, ..., immediateParent] so tail matches nearest ancestors
  roles.reverse();
  return roles;
}

export function formatPrunedAxTree(elements: PrunedAxElement[]): string {
  return elements
    .map((el) => {
      const parts: string[] = [`[${el.ax_index}]`, el.role];
      if (el.label !== null && el.label.length > 0) {
        parts.push(JSON.stringify(el.label));
      }
      if (el.automation_id !== null && el.automation_id.length > 0) {
        parts.push(`id=${el.automation_id}`);
      }
      if (el.value !== null && el.value.length > 0) {
        parts.push(`val=${JSON.stringify(el.value)}`);
      }
      if (el.enabled === false) {
        parts.push("disabled");
      }
      if (el.ancestor_roles.length > 0) {
        parts.push(`in=${el.ancestor_roles.slice(-2).join(">")}`);
      }
      if (el.frame) {
        parts.push(
          `frame=(${Math.round(el.frame.x)},${Math.round(el.frame.y)},${Math.round(el.frame.w)},${Math.round(el.frame.h)})`
        );
      }
      return parts.join(" ");
    })
    .join("\n");
}

export function computeAxHash(elements: PrunedAxElement[]): string {
  const normalized = elements.map((el) => ({
    role: el.role,
    label: el.label,
    identifier: el.automation_id,
    enabled: el.enabled,
    value: el.value,
  }));
  return crypto.createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

export function pruneAxElements(rawElements: WindowElement[]): PrunedAxSnapshot {
  const byIndex = new Map<string, WindowElement>();
  const siblingBuckets = new Map<string, number>();
  const siblingIndexByElement = new Map<string, number>();

  for (const el of rawElements) {
    const key = el.elementIndex.toString();
    byIndex.set(key, el);
    const parentKey = el.parentIndex !== undefined && el.parentIndex !== null
      ? el.parentIndex.toString()
      : "root";
    const sibIdx = siblingBuckets.get(parentKey) ?? 0;
    siblingBuckets.set(parentKey, sibIdx + 1);
    siblingIndexByElement.set(key, sibIdx);
  }

  const pruned: PrunedAxElement[] = [];
  for (const el of rawElements) {
    if (!isMeaningfulElement(el)) {
      continue;
    }
    const key = el.elementIndex.toString();
    const axIndex = pruned.length;
    pruned.push({
      ax_index: axIndex,
      element_index: Number(el.elementIndex),
      element_token: el.elementToken ?? null,
      role: el.role,
      label: el.label ?? null,
      value: el.value ?? null,
      automation_id: el.automationId ?? null,
      enabled: el.enabled ?? null,
      selected: el.selected ?? null,
      in_web_content: el.inWebContent ?? null,
      actions: el.actions ? [...el.actions] : [],
      ancestor_roles: computeAncestorRoles(el, byIndex),
      sibling_index: siblingIndexByElement.get(key) ?? 0,
      frame: el.frame
        ? { x: el.frame.x, y: el.frame.y, w: el.frame.w, h: el.frame.h }
        : null,
    });
  }

  return {
    elements: pruned,
    ax_hash: computeAxHash(pruned),
    tree_text: formatPrunedAxTree(pruned),
  };
}
