import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  PatchFile,
  RunSummary,
  RunTimeline,
} from "../schema/cache.js";
import { WARM_INK_TOKENS_CSS } from "./theme-tokens.js";

export interface HtmlReportInput {
  summary: RunSummary;
  timeline: RunTimeline;
  patch: PatchFile | null;
  stderrTail: string;
  runDir: string;
}

interface EmbeddedImage {
  uri: string;
  width: number | null;
  height: number | null;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function escapeHtml(text: string): string {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function readPngDimensions(buf: Buffer): { width: number | null; height: number | null } {
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG)) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }
  return { width: null, height: null };
}

function isWithinDirectory(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function readContainedPngBuffer(
  allowedRoot: string,
  relOrAbs: string | null | undefined
): Buffer | null {
  if (!relOrAbs) {
    return null;
  }
  const resolvedRoot = path.resolve(allowedRoot);
  const absPath = path.isAbsolute(relOrAbs)
    ? path.resolve(relOrAbs)
    : path.resolve(resolvedRoot, relOrAbs);
  if (!isWithinDirectory(resolvedRoot, absPath)) {
    return null;
  }
  if (!fs.existsSync(absPath)) {
    return null;
  }
  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.realpathSync(absPath);
    if (!isWithinDirectory(realRoot, realTarget)) {
      return null;
    }
    const stat = fs.statSync(realTarget);
    if (!stat.isFile()) {
      return null;
    }
    return fs.readFileSync(realTarget);
  } catch {
    return null;
  }
}

function formatImgKeyAttrs(
  key: string,
  img: EmbeddedImage,
  alt: string,
  className?: string
): string {
  const attrs = [
    className ? `class="${className}"` : "",
    `data-img-key="${key}"`,
    `alt="${escapeHtml(alt)}"`,
    'decoding="async"',
  ];
  if (img.width !== null && img.height !== null) {
    attrs.push(`width="${img.width}"`, `height="${img.height}"`);
  }
  return attrs.filter(Boolean).join(" ");
}

export function renderHtmlReport(input: HtmlReportInput): string {
  const { summary, timeline, patch, stderrTail, runDir } = input;
  const resolvedRunDir = path.resolve(runDir);
  const repoRoot = path.resolve(resolvedRunDir, "../..");

  const images: Record<string, EmbeddedImage> = {};
  const registerBuffer = (buf: Buffer | null): string | null => {
    if (!buf) {
      return null;
    }
    const key = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 24);
    if (!images[key]) {
      const { width, height } = readPngDimensions(buf);
      images[key] = {
        uri: `data:image/png;base64,${buf.toString("base64")}`,
        width,
        height,
      };
    }
    return key;
  };

  const stepPayloads = timeline.steps.map((step) => {
    const beforeKey = registerBuffer(
      readContainedPngBuffer(resolvedRunDir, step.before_screenshot)
    );
    const afterKey = registerBuffer(
      readContainedPngBuffer(resolvedRunDir, step.after_screenshot)
    );
    const annotatedKey = registerBuffer(
      readContainedPngBuffer(resolvedRunDir, step.annotated_screenshot)
    );
    return {
      step_id: step.step_id,
      action: step.action,
      prompt: step.prompt,
      tier: step.tier,
      ok: step.ok,
      duration_ms: step.duration_ms,
      match_score: step.match_score,
      clicked_norm_x: step.clicked_norm_x,
      clicked_norm_y: step.clicked_norm_y,
      target_box: step.target_box,
      reasoning: step.reasoning,
      beforeKey,
      afterKey,
      annotatedKey,
    };
  });

  const patchPayloads = (patch?.patches ?? []).map((entry) => {
    const oldKey = entry.old_patch_relpath
      ? registerBuffer(readContainedPngBuffer(repoRoot, entry.old_patch_relpath))
      : null;
    const newKey = entry.new_patch_relpath
      ? registerBuffer(readContainedPngBuffer(repoRoot, entry.new_patch_relpath))
      : null;
    return {
      step_id: entry.step_id,
      strategy: entry.strategy,
      vlm_reasoning: entry.vlm_reasoning,
      oldKey,
      newKey,
    };
  });

  const visualBugKey = summary.visual_bug?.has_bug
    ? registerBuffer(
        readContainedPngBuffer(resolvedRunDir, path.join("screenshots", "visual-bug.png"))
      )
    : null;

  const assertionFailKey = summary.assertions.some((a) => !a.ok)
    ? registerBuffer(
        readContainedPngBuffer(
          resolvedRunDir,
          path.join("screenshots", "assertion-failed.png")
        )
      )
    : null;

  const safeJson = JSON.stringify({
    images,
    steps: stepPayloads,
  })
    .replace(/<\/(script)/gi, "<\\/$1")
    .replaceAll("<!--", "\\u003c!--")
    .replaceAll("-->", "--\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

  const statusLabel = summary.status.toUpperCase();
  const statusClass =
    summary.status === "passed"
      ? "pill-pass"
      : summary.status === "failed"
        ? "pill-fail"
        : "pill-error";

  const assertionsHtml = summary.assertions
    .map(
      (a) => `
      <tr>
        <td class="mono id-cell">${escapeHtml(a.id)}</td>
        <td class="mono type-cell">${escapeHtml(a.type)}</td>
        <td class="result-cell"><span class="pill ${a.ok ? "pill-pass" : "pill-fail"}">${a.ok ? "PASS" : "FAIL"}</span></td>
        <td class="detail-cell">${escapeHtml(a.detail)}</td>
      </tr>`
    )
    .join("\n");

  const bugSectionHtml = summary.visual_bug?.has_bug
    ? `
    <section class="callout-danger" aria-labelledby="bug-heading">
      <div class="section-head">
        <h2 id="bug-heading">Visual Bug Triage</h2>
        <span class="pill pill-fail">${escapeHtml(summary.visual_bug.bug_category)} · ${escapeHtml(summary.visual_bug.severity)}</span>
      </div>
      <p class="body-copy">${escapeHtml(summary.visual_bug.reasoning)}</p>
      ${
        visualBugKey && images[visualBugKey]
          ? `<figure class="shot-frame"><img ${formatImgKeyAttrs(
              visualBugKey,
              images[visualBugKey]!,
              `Visual bug screenshot: ${summary.visual_bug.bug_category} (${summary.visual_bug.severity})`
            )} /></figure>`
          : ""
      }
    </section>`
    : "";

  const assertShotHtml =
    !summary.visual_bug?.has_bug && assertionFailKey && images[assertionFailKey]
      ? `
    <section class="callout-danger" aria-labelledby="assert-shot-heading">
      <div class="section-head">
        <h2 id="assert-shot-heading">Failure Screenshot</h2>
      </div>
      <figure class="shot-frame"><img ${formatImgKeyAttrs(
        assertionFailKey,
        images[assertionFailKey]!,
        "Annotated assertion failure screenshot"
      )} /></figure>
    </section>`
      : "";

  const patchSectionHtml =
    patchPayloads.length > 0
      ? `
    <section class="section" aria-labelledby="heal-heading">
      <div class="section-head">
        <h2 id="heal-heading">Self-Heal Patch Review</h2>
        <code class="cmd-pill">deskqa approve ${escapeHtml(summary.run_id)}</code>
      </div>
      <div class="patch-list">
        ${patchPayloads
          .map(
            (p) => `
          <article class="patch-row">
            <div class="patch-meta">
              <strong class="mono">${escapeHtml(p.step_id)}</strong>
              <span class="pill pill-warn">${escapeHtml(p.strategy)}</span>
            </div>
            <p class="body-copy">${escapeHtml(p.vlm_reasoning)}</p>
            <div class="patch-diff-grid">
              <figure class="patch-figure">
                <figcaption class="micro-label">Previous Patch</figcaption>
                ${
                  p.oldKey && images[p.oldKey]
                    ? `<img ${formatImgKeyAttrs(
                        p.oldKey,
                        images[p.oldKey]!,
                        `Previous cached patch for ${p.step_id}`,
                        "patch-img"
                      )} />`
                    : `<div class="patch-empty">No prior patch</div>`
                }
              </figure>
              <figure class="patch-figure">
                <figcaption class="micro-label">Healed Patch</figcaption>
                ${
                  p.newKey && images[p.newKey]
                    ? `<img ${formatImgKeyAttrs(
                        p.newKey,
                        images[p.newKey]!,
                        `Healed patch for ${p.step_id}`,
                        "patch-img"
                      )} />`
                    : `<div class="patch-empty">No patch image</div>`
                }
              </figure>
            </div>
          </article>`
          )
          .join("\n")}
      </div>
    </section>`
      : "";

  const stepButtonsHtml = stepPayloads
    .map(
      (s, i) => `
      <button
        type="button"
        class="step-item${i === 0 ? " active" : ""}"
        data-step-idx="${i}"
        aria-pressed="${i === 0 ? "true" : "false"}"
        aria-controls="step-detail"
      >
        <span class="step-row-top">
          <span class="step-num">${String(i + 1).padStart(2, "0")}</span>
          <span class="step-id mono">${escapeHtml(s.step_id)}</span>
        </span>
        <span class="step-row-sub">
          <span class="step-meta">${escapeHtml(s.action)}${s.match_score !== null ? ` · ZNCC ${s.match_score.toFixed(3)}` : ""} · ${Math.round(s.duration_ms)} ms</span>
          <span class="pill ${s.ok ? "pill-pass" : "pill-fail"}">${escapeHtml(s.tier)}</span>
        </span>
      </button>`
    )
    .join("\n");

  const lineCount = stderrTail.trim().length > 0 ? stderrTail.trim().split("\n").length : 0;
  const stderrSectionHtml = `
    <section class="section" aria-labelledby="stderr-heading">
      <h2 id="stderr-heading" class="sr-only">Application stderr log</h2>
      <details class="stderr-panel"${lineCount > 0 ? " open" : ""}>
        <summary class="stderr-summary">App stderr (${lineCount > 0 ? `${lineCount} line${lineCount === 1 ? "" : "s"}` : "clean"})</summary>
        <pre class="stderr-log">${escapeHtml(stderrTail.trim().length > 0 ? stderrTail : "(empty)")}</pre>
      </details>
    </section>`;

  // Pre-hydrate first step image attributes so frame renders immediately without CLS
  const firstStep = stepPayloads[0] ?? null;
  const firstMode = firstStep
    ? firstStep.annotatedKey
      ? "annotated"
      : firstStep.afterKey
        ? "after"
        : "before"
    : "annotated";
  const firstKey = firstStep
    ? firstStep.annotatedKey || firstStep.afterKey || firstStep.beforeKey
    : null;
  const firstImg = firstKey ? images[firstKey] : null;
  const firstShotHtml =
    firstKey && firstImg
      ? `<img id="active-shot-img" src="${firstImg.uri}" alt="${escapeHtml(firstStep!.step_id)} ${firstMode} screenshot" decoding="async"${firstImg.width && firstImg.height ? ` width="${firstImg.width}" height="${firstImg.height}"` : ""} />`
      : firstStep
        ? `<div id="active-shot-empty" class="shot-empty">No annotated screenshot recorded for this step.</div>`
        : `<div id="active-shot-empty" class="shot-empty">No screenshots available.</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DeskQA Report — ${escapeHtml(summary.suite)} (${escapeHtml(summary.run_id)})</title>
  <style>
${WARM_INK_TOKENS_CSS}
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: clamp(1rem, 2.5vw, 2rem);
      background: var(--bg-app);
      color: var(--text-primary);
      font-family: var(--font-ui);
      line-height: 1.5;
    }
    :is(button, summary, .table-scroll):focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .page {
      max-width: 1180px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 1.75rem;
      min-width: 0;
    }
    .main-content {
      display: flex;
      flex-direction: column;
      gap: 1.75rem;
      min-width: 0;
    }
    .header {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 10px;
      padding: clamp(0.875rem, 3vw, 1.25rem) clamp(0.875rem, 3vw, 1.5rem);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-end;
      gap: 1rem 1.5rem;
      min-width: 0;
    }
    .header-main { min-width: 0; flex: 1 1 320px; }
    .header-title-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem;
    }
    .header h1 {
      margin: 0;
      font-family: var(--font-display);
      font-size: clamp(1.45rem, 2.4vw, 1.85rem);
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .header-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem 1rem;
      margin-top: 0.45rem;
      color: var(--text-secondary);
      font-size: 0.875rem;
      overflow-wrap: anywhere;
    }
    .metrics-strip {
      margin: 0;
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem 1.5rem;
      align-items: baseline;
    }
    .metric-pair {
      display: flex;
      align-items: baseline;
      gap: 0.4rem;
    }
    .metric-pair dt {
      font-size: 0.75rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary);
    }
    .metric-pair dd {
      margin: 0;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-size: 0.9375rem;
      font-weight: 700;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 0.2rem 0.6rem;
      border: 1px solid transparent;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }
    .pill-pass { background: var(--pass-bg); color: var(--pass-text); }
    .pill-fail, .pill-error { background: var(--fail-bg); color: var(--fail-text); }
    .pill-warn { background: var(--warn-bg); color: var(--warn-text); }
    .mono { font-family: var(--font-mono); }
    .section {
      border-top: 1px solid var(--border-subtle);
      padding-top: 1.35rem;
      display: flex;
      flex-direction: column;
      gap: 1rem;
      min-width: 0;
    }
    .callout-danger {
      background: var(--bg-surface);
      border: 1.5px solid var(--fail-text);
      border-radius: 10px;
      padding: clamp(0.875rem, 3vw, 1.25rem) clamp(0.875rem, 3vw, 1.35rem);
      display: flex;
      flex-direction: column;
      gap: 0.875rem;
      min-width: 0;
    }
    .section-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
    }
    h2 {
      margin: 0;
      font-family: var(--font-display);
      font-size: clamp(1.15rem, 1.8vw, 1.35rem);
      font-weight: 600;
    }
    .cmd-pill {
      font-family: var(--font-mono);
      font-size: 0.8125rem;
      background: var(--bg-alt);
      border: 1px solid var(--border-control);
      padding: 0.35rem 0.65rem;
      border-radius: 6px;
      max-width: 100%;
      overflow-wrap: anywhere;
      user-select: all;
    }
    .timeline-layout {
      display: grid;
      grid-template-columns: minmax(250px, 320px) minmax(0, 1fr);
      gap: 1.25rem;
      align-items: start;
      min-width: 0;
    }
    .timeline-layout > * { min-width: 0; }
    .step-list {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .step-item {
      width: 100%;
      min-height: 44px;
      text-align: start;
      background: var(--bg-alt);
      border: 1px solid var(--border-control);
      border-radius: 8px;
      padding: 0.65rem 0.8rem;
      color: var(--text-primary);
      font-family: inherit;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      transition: border-color 140ms var(--ease), background-color 140ms var(--ease), box-shadow 140ms var(--ease);
    }
    .step-item:hover {
      background: var(--bg-alt-hover);
      border-color: var(--accent);
    }
    .step-item.active {
      background: var(--bg-surface);
      border-color: var(--accent);
      box-shadow: inset 0 0 0 1px var(--accent);
    }
    .step-item.active:hover {
      background: var(--bg-surface-hover);
    }
    .step-row-top {
      display: flex;
      align-items: baseline;
      gap: 0.5rem;
      min-width: 0;
    }
    .step-num {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-size: 0.75rem;
      font-weight: 700;
      color: var(--text-secondary);
      flex-shrink: 0;
    }
    .step-item.active .step-num {
      color: var(--accent);
    }
    .step-id {
      font-size: 0.875rem;
      font-weight: 600;
      flex: 1 1 auto;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .step-row-sub {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.35rem 0.5rem;
      font-size: 0.75rem;
      color: var(--text-secondary);
    }
    .step-meta {
      font-variant-numeric: tabular-nums;
    }
    #step-detail {
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
      min-width: 0;
    }
    .viewer-toolbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: baseline;
      gap: 0.35rem 1rem;
      min-width: 0;
    }
    .mode-group { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    .mode-btn {
      min-height: 44px;
      padding: 0.4rem 0.9rem;
      border-radius: 8px;
      border: 1px solid var(--border-control);
      background: var(--bg-alt);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 0.8125rem;
      font-weight: 600;
      cursor: pointer;
      transition: border-color 140ms var(--ease), background-color 140ms var(--ease);
    }
    .mode-btn:hover {
      background: var(--bg-alt-hover);
      border-color: var(--accent);
    }
    .mode-btn.active {
      background: var(--accent);
      color: var(--accent-text);
      border-color: var(--accent);
    }
    .mode-btn.active:hover {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .shot-frame {
      margin: 0;
      border: 1px solid var(--border-control);
      border-radius: 8px;
      background: var(--bg-alt);
      overflow: hidden;
    }
    .shot-frame img {
      display: block;
      width: 100%;
      height: auto;
    }
    .shot-empty {
      padding: 2rem 1rem;
      text-align: center;
      color: var(--text-secondary);
      font-size: 0.875rem;
    }
    .body-copy {
      margin: 0;
      max-width: 72ch;
      color: var(--text-secondary);
      font-size: 0.9375rem;
      overflow-wrap: anywhere;
    }
    .patch-list {
      display: flex;
      flex-direction: column;
    }
    .patch-row {
      padding: 1rem 0;
      border-top: 1px solid var(--border-subtle);
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
    }
    .patch-row:first-child {
      padding-top: 0.25rem;
      border-top: none;
    }
    .patch-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem;
      align-items: center;
    }
    .patch-diff-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
      gap: 1rem;
    }
    .patch-figure {
      margin: 0;
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      min-width: 0;
    }
    .patch-img {
      box-sizing: content-box;
      display: block;
      max-width: calc(100% - 2px);
      height: auto;
      border-radius: 6px;
      border: 1px solid var(--border-control);
      background: var(--bg-alt);
    }
    .micro-label {
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--text-secondary);
    }
    .patch-empty {
      font-size: 0.8125rem;
      color: var(--text-secondary);
      padding: 0.75rem;
      border: 1px dashed var(--border-control);
      border-radius: 6px;
    }
    .table-scroll {
      width: 100%;
      max-width: 100%;
      overflow-x: auto;
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      background:
        linear-gradient(to right, var(--bg-app) 30%, transparent) left center / 28px 100% no-repeat local,
        linear-gradient(to left, var(--bg-app) 30%, transparent) right center / 28px 100% no-repeat local,
        radial-gradient(farthest-side at 0 50%, color-mix(in srgb, var(--text-primary) 24%, transparent), transparent) left center / 14px 100% no-repeat scroll,
        radial-gradient(farthest-side at 100% 50%, color-mix(in srgb, var(--text-primary) 24%, transparent), transparent) right center / 14px 100% no-repeat scroll;
    }
    .assert-table {
      width: 100%;
      min-width: 560px;
      border-collapse: collapse;
      font-size: 0.875rem;
    }
    .assert-table th, .assert-table td {
      text-align: start;
      padding: 0.65rem 0.75rem;
      border-top: 1px solid var(--border-subtle);
      vertical-align: top;
    }
    .assert-table thead th {
      border-top: none;
      background: color-mix(in srgb, var(--bg-alt) 90%, transparent);
      font-weight: 700;
      white-space: nowrap;
    }
    .id-cell { min-width: 140px; max-width: 30ch; overflow-wrap: anywhere; }
    .type-cell, .result-cell { white-space: nowrap; }
    .detail-cell { min-width: 240px; max-width: 60ch; overflow-wrap: anywhere; }
    .stderr-summary {
      list-style: none;
      cursor: pointer;
      font-weight: 600;
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      color: var(--text-primary);
      border-radius: 6px;
      padding-inline: 0.25rem;
    }
    .stderr-summary::-webkit-details-marker { display: none; }
    .stderr-summary::before {
      content: "";
      display: inline-block;
      width: 0.45rem;
      height: 0.45rem;
      border-inline-end: 2px solid var(--text-secondary);
      border-block-end: 2px solid var(--text-secondary);
      transform: rotate(-45deg);
      transition: transform 150ms var(--ease);
      flex-shrink: 0;
    }
    .stderr-panel[open] .stderr-summary::before {
      transform: rotate(45deg);
    }
    .stderr-summary:hover {
      color: var(--accent);
    }
    .stderr-log {
      margin: 0.25rem 0 0;
      padding: 0.875rem 1rem;
      background: var(--bg-alt);
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      font-family: var(--font-mono);
      font-size: 0.8125rem;
      overflow-x: auto;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    @media (max-width: 820px) {
      .timeline-layout { grid-template-columns: minmax(0, 1fr); }
    }
    @media (max-width: 520px) {
      .assert-table th, .assert-table td {
        padding: 0.5rem 0.6rem;
      }
    }
    .step-mode-note {
      font-size: 0.75rem;
      color: var(--text-secondary);
      font-weight: 600;
    }
    .step-mode-note:empty { display: none; }
    @media (forced-colors: active) {
      .mode-btn.active,
      .mode-btn.active:hover {
        forced-color-adjust: none;
        background: Highlight;
        color: HighlightText;
        border-color: Highlight;
      }
      .mode-btn.active:hover,
      .mode-btn.active:focus-visible {
        outline: 2px solid Highlight;
        outline-offset: 2px;
      }
      .step-item.active {
        outline: 2px solid Highlight;
        outline-offset: -2px;
      }
      .step-item.active:focus-visible {
        outline-offset: 2px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        transition-duration: 0.01ms !important;
        scroll-behavior: auto !important;
      }
    }
  </style>
</head>
<body>
  <div class="page">
    <header class="header">
      <div class="header-main">
        <div class="header-title-row">
          <h1>${escapeHtml(summary.suite)}</h1>
          <span class="pill ${statusClass}">${escapeHtml(statusLabel)}</span>
        </div>
        <div class="header-meta">
          <span class="mono">${escapeHtml(summary.run_id)}</span>
          <span>mode: <strong class="mono">${escapeHtml(summary.mode)}</strong></span>
          ${summary.vlm_base_url ? `<span>VLM: <strong class="mono">${escapeHtml(summary.vlm_model ?? "unknown")}</strong> @ <span class="mono">${escapeHtml(summary.vlm_base_url)}</span></span>` : `<span>VLM: <strong>none (0 LLM calls)</strong></span>`}
        </div>
      </div>
      <dl class="metrics-strip">
        <div class="metric-pair"><dt>Duration</dt><dd>${Math.round(summary.duration_ms)} ms</dd></div>
        <div class="metric-pair"><dt>LLM Calls</dt><dd>${summary.llm_calls}</dd></div>
        <div class="metric-pair"><dt>Exit</dt><dd>${summary.exit_code}</dd></div>
      </dl>
    </header>
    <main class="main-content">
      <noscript><p class="body-copy">JavaScript is required to load deduplicated report images and switch steps interactively.</p></noscript>

    ${bugSectionHtml}
    ${assertShotHtml}
    ${patchSectionHtml}

    <section class="section" aria-labelledby="timeline-heading">
      <div class="section-head">
        <h2 id="timeline-heading">Visual Step Timeline</h2>
        <div class="mode-group" role="group" aria-label="Screenshot mode">
          <button type="button" class="mode-btn active" data-shot-mode="annotated" aria-pressed="true" aria-controls="step-detail">Annotated</button>
          <button type="button" class="mode-btn" data-shot-mode="before" aria-pressed="false" aria-controls="step-detail">Before</button>
          <button type="button" class="mode-btn" data-shot-mode="after" aria-pressed="false" aria-controls="step-detail">After</button>
        </div>
      </div>
      <div class="timeline-layout">
        <div class="step-list" role="group" aria-label="Recorded Steps">
          ${stepButtonsHtml || `<p class="body-copy">No steps executed.</p>`}
        </div>
        <div id="step-detail">
          <p id="step-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></p>
          <div class="viewer-toolbar">
            <span id="step-prompt" class="body-copy">${escapeHtml(firstStep?.prompt || firstStep?.step_id || "")}</span>
            <span class="header-title-row">
              <span id="step-mode-note" class="step-mode-note">${firstStep && firstImg && firstMode !== "annotated" ? `(showing ${firstMode})` : ""}</span>
              <span id="step-coords" class="mono body-copy">${firstStep && firstStep.clicked_norm_x !== null && firstStep.clicked_norm_y !== null ? `(${firstStep.clicked_norm_x.toFixed(3)}, ${firstStep.clicked_norm_y.toFixed(3)})` : ""}</span>
            </span>
          </div>
          <figure class="shot-frame" id="shot-container">
            ${firstShotHtml}
          </figure>
          <p id="step-reasoning" class="body-copy">${escapeHtml(firstStep?.reasoning || "")}</p>
        </div>
      </div>
    </section>

    <section class="section" aria-labelledby="assert-heading">
      <h2 id="assert-heading">Deterministic &amp; Visual Assertions</h2>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Assertions table scroll area">
        <table class="assert-table">
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">Type</th>
              <th scope="col">Result</th>
              <th scope="col">Detail</th>
            </tr>
          </thead>
          <tbody>${assertionsHtml || '<tr><td colspan="4">No assertions defined.</td></tr>'}</tbody>
        </table>
      </div>
    </section>

    ${stderrSectionHtml}
    </main>
  </div>

  <script>
    (function () {
      const DATA = ${safeJson};
      // Hydrate static deduplicated images (bug shot, failure shot, patch diffs)
      document.querySelectorAll("img[data-img-key]").forEach((imgEl) => {
        const key = imgEl.getAttribute("data-img-key");
        const entry = key ? DATA.images[key] : null;
        if (entry && entry.uri) {
          imgEl.src = entry.uri;
        }
      });

      let currentIdx = 0;
      let lastIdx = 0;
      let shotMode = "annotated";
      let lastKey = null;
      let lastEmptyMode = "annotated";
      const stepBtns = Array.from(document.querySelectorAll(".step-item"));
      const modeBtns = Array.from(document.querySelectorAll(".mode-btn"));
      const promptEl = document.getElementById("step-prompt");
      const modeNoteEl = document.getElementById("step-mode-note");
      const coordsEl = document.getElementById("step-coords");
      const shotContainer = document.getElementById("shot-container");
      const reasoningEl = document.getElementById("step-reasoning");
      const announcerEl = document.getElementById("step-announcer");
      let activeImg = document.getElementById("active-shot-img");

      const firstStep = DATA.steps[0];
      if (firstStep) {
        lastKey = firstStep.annotatedKey || firstStep.afterKey || firstStep.beforeKey || null;
      }

      function render(isUserInteraction) {
        stepBtns.forEach((btn, i) => {
          const active = i === currentIdx;
          btn.classList.toggle("active", active);
          btn.setAttribute("aria-pressed", active ? "true" : "false");
        });
        modeBtns.forEach((btn) => {
          const active = btn.getAttribute("data-shot-mode") === shotMode;
          btn.classList.toggle("active", active);
          btn.setAttribute("aria-pressed", active ? "true" : "false");
        });

        const step = DATA.steps[currentIdx];
        if (!step) return;

        if (isUserInteraction && currentIdx !== lastIdx) {
          promptEl.textContent = step.prompt || step.step_id;
          coordsEl.textContent =
            step.clicked_norm_x !== null && step.clicked_norm_y !== null
              ? "(" + step.clicked_norm_x.toFixed(3) + ", " + step.clicked_norm_y.toFixed(3) + ")"
              : "";
          reasoningEl.textContent = step.reasoning || "";
          lastIdx = currentIdx;
        }

        const resolvedMode =
          shotMode === "before"
            ? "before"
            : shotMode === "after"
              ? "after"
              : step.annotatedKey
                ? "annotated"
                : step.afterKey
                  ? "after"
                  : "before";
        const imgKey =
          shotMode === "before"
            ? step.beforeKey
            : shotMode === "after"
              ? step.afterKey
              : step.annotatedKey || step.afterKey || step.beforeKey;

        const nextAlt = step.step_id + " " + resolvedMode + " screenshot";
        const entry = imgKey ? DATA.images[imgKey] : null;
        if (modeNoteEl) {
          const nextNote =
            entry && entry.uri && shotMode !== resolvedMode
              ? "(showing " + resolvedMode + ")"
              : "";
          if (modeNoteEl.textContent !== nextNote) {
            modeNoteEl.textContent = nextNote;
          }
        }

        if (isUserInteraction && announcerEl) {
          announcerEl.textContent =
            "Step " +
            (currentIdx + 1) +
            ": " +
            step.step_id +
            " — " +
            (entry && entry.uri ? resolvedMode + " screenshot" : "no " + shotMode + " screenshot");
        }

        if (imgKey === lastKey && (activeImg || (!imgKey && shotMode === lastEmptyMode))) {
          if (activeImg && activeImg.alt !== nextAlt) {
            activeImg.alt = nextAlt;
          }
          if (activeImg && entry) {
            if (entry.width && entry.height) {
              activeImg.width = entry.width;
              activeImg.height = entry.height;
            } else {
              activeImg.removeAttribute("width");
              activeImg.removeAttribute("height");
            }
          }
          return;
        }
        lastKey = imgKey || null;

        if (entry && entry.uri) {
          if (!activeImg) {
            shotContainer.innerHTML = "";
            activeImg = document.createElement("img");
            activeImg.id = "active-shot-img";
            activeImg.decoding = "async";
            shotContainer.appendChild(activeImg);
          }
          activeImg.src = entry.uri;
          activeImg.alt = nextAlt;
          if (entry.width && entry.height) {
            activeImg.width = entry.width;
            activeImg.height = entry.height;
          } else {
            activeImg.removeAttribute("width");
            activeImg.removeAttribute("height");
          }
        } else {
          activeImg = null;
          lastEmptyMode = shotMode;
          shotContainer.innerHTML = "";
          const empty = document.createElement("div");
          empty.className = "shot-empty";
          empty.textContent = "No " + shotMode + " screenshot recorded for this step.";
          shotContainer.appendChild(empty);
        }
      }

      stepBtns.forEach((btn, i) => {
        btn.addEventListener("click", () => {
          currentIdx = i;
          render(true);
        });
      });
      modeBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          shotMode = btn.getAttribute("data-shot-mode") || "annotated";
          render(true);
        });
      });
    })();
  </script>
</body>
</html>
`;
}

export function writeHtmlReport(runDir: string, input: HtmlReportInput): string {
  fs.mkdirSync(runDir, { recursive: true });
  const reportPath = path.join(runDir, "report.html");
  fs.writeFileSync(reportPath, renderHtmlReport(input), "utf8");
  return reportPath;
}
