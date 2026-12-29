import { WARM_INK_TOKENS_CSS } from "@deskqa/core";

export function renderRecorderHtml(initialTitle: string): string {
  const safeTitle = initialTitle
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DeskQA Record — ${safeTitle}</title>
  <style>
${WARM_INK_TOKENS_CSS}
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg-app);
      color: var(--text-primary);
      font-family: var(--font-ui);
      min-height: 100vh;
      line-height: 1.5;
    }
    :is(button, input, select, textarea, summary):focus-visible,
    #stage:focus-visible,
    #step-list:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .shell {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(290px, 360px);
      min-height: 100vh;
      gap: 1rem;
      padding: clamp(0.625rem, 2.5vw, 1rem);
    }
    .shell > * { min-width: 0; }
    .canvas-pane, .control-pane {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 10px;
      padding: clamp(0.75rem, 2.5vw, 1rem);
      display: flex;
      flex-direction: column;
      gap: 0.875rem;
      min-width: 0;
    }
    .pane-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 0.75rem;
      min-width: 0;
    }
    h1 {
      margin: 0;
      font-family: var(--font-display);
      font-size: 1.35rem;
      font-weight: 600;
    }
    h2 {
      margin: 0;
      font-family: var(--font-display);
      font-size: 1.1rem;
      font-weight: 600;
    }
    .hint {
      margin: 0.25rem 0 0;
      font-size: 0.8125rem;
      color: var(--text-secondary);
      max-width: 72ch;
    }
    .stage-wrap {
      position: relative;
      border: 1px solid var(--border-control);
      border-radius: 8px;
      background: var(--bg-alt);
      overflow: visible;
      cursor: crosshair;
      user-select: none;
      touch-action: none;
      min-width: 0;
    }
    .stage-wrap.stage-disabled {
      cursor: default;
      border-style: dashed;
    }
    #frame-img {
      display: block;
      width: 100%;
      height: auto;
      aspect-ratio: 16 / 10;
      border-radius: 7px;
      object-fit: contain;
      pointer-events: none;
    }
    #selection-box {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      display: none;
      overflow: visible;
    }
    #selection-rect-halo {
      fill: none;
      stroke: var(--bg-surface);
      stroke-width: 4;
    }
    #selection-rect {
      stroke: var(--accent);
      stroke-width: 2;
      fill: color-mix(in srgb, var(--accent) 16%, transparent);
    }
    #click-dot {
      position: absolute;
      top: 0;
      left: 0;
      width: 14px;
      height: 14px;
      border-radius: 999px;
      background: var(--accent);
      border: 2px solid var(--bg-surface);
      pointer-events: none;
      display: none;
    }
    .step-form {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
      font-size: 0.8125rem;
      font-weight: 600;
    }
    label[hidden] { display: none; }
    .select-wrap {
      position: relative;
      display: flex;
      align-items: center;
    }
    .select-wrap::after {
      content: "";
      position: absolute;
      inset-inline-end: 0.9rem;
      width: 0.45rem;
      height: 0.45rem;
      border-inline-end: 2px solid var(--text-secondary);
      border-block-end: 2px solid var(--text-secondary);
      transform: translateY(-20%) rotate(45deg);
      pointer-events: none;
    }
    input, select, textarea {
      width: 100%;
      min-height: 44px;
      padding: 0.5rem 0.65rem;
      border-radius: 8px;
      border: 1px solid var(--border-control);
      background: var(--bg-app);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 0.875rem;
    }
    .select-wrap select {
      appearance: none;
      -webkit-appearance: none;
      padding-inline-end: 2.3rem;
    }
    .select-wrap:has(select:disabled)::after {
      opacity: 0.55;
    }
    input:disabled, select:disabled, textarea:disabled {
      background: var(--bg-alt);
      color: var(--text-secondary);
      border-style: dashed;
      cursor: not-allowed;
    }
    input::placeholder, textarea::placeholder {
      color: var(--text-secondary);
      opacity: 1;
    }
    .coords-disclosure {
      border-top: 1px solid var(--border-subtle);
      padding-top: 0.5rem;
    }
    .coords-summary {
      list-style: none;
      cursor: pointer;
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      gap: 0.45rem;
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text-secondary);
      border-radius: 6px;
      padding-inline: 0.15rem;
    }
    .coords-summary::-webkit-details-marker { display: none; }
    .coords-summary::before {
      content: "";
      display: inline-block;
      width: 0.4rem;
      height: 0.4rem;
      border-inline-end: 2px solid var(--text-secondary);
      border-block-end: 2px solid var(--text-secondary);
      transform: rotate(-45deg);
      transition: transform 140ms var(--ease);
    }
    .coords-disclosure[open] .coords-summary::before {
      transform: rotate(45deg);
    }
    .coords-summary:hover { color: var(--accent); }
    .coords-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0.5rem;
      margin-top: 0.35rem;
    }
    .btn-row { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    button {
      min-height: 44px;
      min-width: 44px;
      padding: 0.55rem 0.9rem;
      border-radius: 8px;
      border: 1px solid var(--border-control);
      background: var(--bg-alt);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 0.875rem;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 140ms var(--ease), border-color 140ms var(--ease), color 140ms var(--ease);
    }
    button:hover:not(:disabled) {
      background: var(--bg-alt-hover);
      border-color: var(--accent);
    }
    button:active:not(:disabled) {
      opacity: 0.9;
    }
    .btn-primary {
      background: var(--accent);
      color: var(--accent-text);
      border-color: var(--accent);
      flex: 1 1 160px;
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .btn-commit {
      width: 100%;
      background: var(--bg-surface);
      color: var(--accent);
      border: 1.5px solid var(--accent);
    }
    .btn-commit:hover:not(:disabled) {
      background: var(--accent-soft);
      border-color: var(--accent-hover);
    }
    button:disabled {
      background: var(--bg-alt);
      color: var(--text-secondary);
      border: 1px dashed var(--border-control);
      cursor: not-allowed;
    }
    .status {
      font-size: 0.8125rem;
      padding: 0.5rem 0.65rem;
      border: 1px solid transparent;
      border-radius: 8px;
      background: var(--bg-alt);
      color: var(--text-secondary);
      overflow-wrap: anywhere;
    }
    .status.ok { background: var(--pass-bg); color: var(--pass-text); }
    .status.err { background: var(--fail-bg); color: var(--fail-text); }
    .live-empty {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }
    .coords-status { flex: 1 1 200px; }
    .section-divider {
      border-top: 1px solid var(--border-subtle);
      padding-top: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
    }
    .step-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      max-height: 36vh;
      overflow-y: auto;
    }
    .step-card {
      border-top: 1px solid var(--border-subtle);
      padding: 0.5rem 0.25rem 0.25rem;
      display: flex;
      gap: 0.6rem;
      align-items: center;
    }
    .step-card:first-child { border-top: none; padding-top: 0; }
    .step-card img {
      width: 64px;
      height: 36px;
      object-fit: contain;
      border-radius: 4px;
      border: 1px solid var(--border-control);
      background: var(--bg-alt);
      flex-shrink: 0;
    }
    .step-card-text { min-width: 0; flex: 1; font-size: 0.8125rem; overflow-wrap: anywhere; }
    .empty-steps {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--text-secondary);
    }
    .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
    @media (max-width: 860px) {
      .shell { grid-template-columns: minmax(0, 1fr); }
    }
    @media (forced-colors: active) {
      #selection-rect-halo { stroke: Canvas; }
      #selection-rect {
        stroke: Highlight;
        fill: color-mix(in srgb, Highlight 18%, transparent);
      }
      #click-dot {
        background: Highlight;
        border-color: Canvas;
      }
      .btn-primary,
      .btn-primary:hover:not(:disabled) {
        forced-color-adjust: none;
        background: Highlight;
        color: HighlightText;
        border-color: Highlight;
      }
      .btn-primary:hover:not(:disabled),
      .btn-primary:focus-visible {
        outline: 2px solid Highlight;
        outline-offset: 2px;
      }
      .btn-commit {
        border-color: Highlight;
        color: Highlight;
      }
      .select-wrap:has(select:disabled)::after {
        border-color: GrayText;
        opacity: 1;
      }
      .stage-wrap.stage-disabled {
        border-color: GrayText;
      }
      button:disabled {
        color: GrayText;
        border-color: GrayText;
        background: Canvas;
        opacity: 1;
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
  <div class="shell">
    <main class="canvas-pane" aria-label="Live Window Canvas">
      <div class="pane-head">
        <div>
          <h1>DeskQA Visual Recorder</h1>
          <p id="stage-hint" class="hint">Click a control (or drag a box around it). Keyboard: Arrows move crosshair (Shift for fine), Space marks box corners, Escape clears (on canvas), Enter describes step.</p>
        </div>
        <button type="button" id="refresh-btn">Refresh Frame</button>
      </div>
      <div
        class="stage-wrap"
        id="stage"
        tabindex="0"
        role="application"
        aria-label="Target window screenshot canvas"
        aria-describedby="stage-hint coords-readout"
      >
        <img id="frame-img" decoding="async" alt="Live target application window screenshot" src="/api/frame.png" />
        <svg id="selection-box" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
          <rect id="selection-rect-halo" x="0" y="0" width="0" height="0" vector-effect="non-scaling-stroke" />
          <rect id="selection-rect" x="0" y="0" width="0" height="0" vector-effect="non-scaling-stroke" />
        </svg>
        <div id="click-dot" aria-hidden="true"></div>
      </div>
      <div class="btn-row">
        <div id="coords-readout" class="status coords-status" role="status" aria-live="polite">No target selected yet</div>
        <button type="button" id="clear-selection-btn" disabled>Clear Selection</button>
      </div>
    </main>

    <aside class="control-pane" aria-label="Recorder Controls">
      <h2>Step Builder</h2>
      <form id="step-form" class="step-form" novalidate>
        <label for="action-select">
          Action
          <span class="select-wrap">
            <select id="action-select">
              <option value="click">click</option>
              <option value="double_click">double_click</option>
              <option value="right_click">right_click</option>
              <option value="type">type</option>
              <option value="wait">wait</option>
            </select>
          </span>
        </label>
        <label for="prompt-input">
          Visual prompt (plain English)
          <input id="prompt-input" type="text" placeholder="e.g. Sidebar button to create a new item" />
        </label>
        <label id="value-label" for="value-input" hidden>
          Text to type
          <input id="value-input" type="text" placeholder="Sample text" />
        </label>
        <details class="coords-disclosure">
          <summary class="coords-summary">Keyboard coordinates (0–1)</summary>
          <div class="coords-grid">
            <label for="coord-x">
              X
              <input id="coord-x" type="number" min="0" max="1" step="0.001" placeholder="0.500" />
            </label>
            <label for="coord-y">
              Y
              <input id="coord-y" type="number" min="0" max="1" step="0.001" placeholder="0.500" />
            </label>
          </div>
        </details>
        <div class="btn-row">
          <button type="submit" class="btn-primary" id="record-btn">Execute &amp; Record</button>
          <button type="button" id="undo-btn" disabled>Undo</button>
        </div>
      </form>
      <div id="status-bar" class="status" role="status" aria-live="polite">Ready</div>
      <div id="error-alert" class="live-empty" role="alert"></div>

      <div class="section-divider">
        <h2 id="steps-heading">Recorded Steps (<span id="step-count">0</span>)</h2>
        <ul id="step-list" class="step-list" tabindex="0" aria-labelledby="steps-heading">
          <li class="empty-steps">No steps recorded yet. Select a control and press Execute &amp; Record.</li>
        </ul>
      </div>

      <div class="section-divider">
        <label for="suite-name">
          Suite name
          <input id="suite-name" type="text" value="${safeTitle}" />
        </label>
        <button type="button" class="btn-commit" id="save-btn" disabled>Save YAML &amp; Patch Cache</button>
      </div>
    </aside>
  </div>

  <script>
    (function () {
      const stage = document.getElementById("stage");
      const frameImg = document.getElementById("frame-img");
      const selBox = document.getElementById("selection-box");
      const selRectHalo = document.getElementById("selection-rect-halo");
      const selRect = document.getElementById("selection-rect");
      const clickDot = document.getElementById("click-dot");
      const coordsReadout = document.getElementById("coords-readout");
      const clearSelectionBtn = document.getElementById("clear-selection-btn");
      const stepForm = document.getElementById("step-form");
      const actionSelect = document.getElementById("action-select");
      const promptInput = document.getElementById("prompt-input");
      const valueLabel = document.getElementById("value-label");
      const valueInput = document.getElementById("value-input");
      const coordXInput = document.getElementById("coord-x");
      const coordYInput = document.getElementById("coord-y");
      const recordBtn = document.getElementById("record-btn");
      const undoBtn = document.getElementById("undo-btn");
      const refreshBtn = document.getElementById("refresh-btn");
      const saveBtn = document.getElementById("save-btn");
      const statusBar = document.getElementById("status-bar");
      const errorAlert = document.getElementById("error-alert");
      const stepCount = document.getElementById("step-count");
      const stepList = document.getElementById("step-list");
      const suiteNameInput = document.getElementById("suite-name");

      let dragStart = null;
      let dragRect = null;
      let dragExceededThreshold = false;
      let pendingRefreshAnnounce = false;
      let kbdBoxStart = null;
      let selectedPoint = null;
      let selectedBox = null;
      let rafPending = false;
      let currentStepsCount = 0;
      let sessionSaved = false;
      let isSaving = false;
      let isBusy = false;
      let clampNoticeActive = false;
      let renderedStepIds = [];
      let renderedStepSigs = [];

      function isLocked() {
        return sessionSaved || isSaving || isBusy;
      }

      frameImg.addEventListener("load", () => {
        if (isLocked()) {
          pendingRefreshAnnounce = false;
          return;
        }
        if (frameImg.naturalWidth > 0 && frameImg.naturalHeight > 0) {
          frameImg.style.aspectRatio =
            frameImg.naturalWidth + " / " + frameImg.naturalHeight;
        }
        if (selectedPoint || selectedBox) {
          scheduleOverlay();
        }
        if (pendingRefreshAnnounce) {
          pendingRefreshAnnounce = false;
          setStatus("Frame refreshed", "ok");
        }
      });

      frameImg.addEventListener("error", () => {
        if (isLocked()) {
          pendingRefreshAnnounce = false;
          return;
        }
        if (pendingRefreshAnnounce) {
          pendingRefreshAnnounce = false;
        }
        setStatus("Unable to load target window screenshot.", "err");
      });

      function clamp01(n) {
        return Math.min(1, Math.max(0, Number(n) || 0));
      }

      function setStatus(text, kind) {
        if (kind === "err") {
          statusBar.className = "live-empty";
          statusBar.textContent = "";
          errorAlert.className = "status err";
          errorAlert.textContent = text;
        } else {
          errorAlert.className = "live-empty";
          errorAlert.textContent = "";
          statusBar.className = "status" + (kind ? " " + kind : "");
          statusBar.textContent = text;
        }
      }

      function syncValueVisibility() {
        valueLabel.hidden = actionSelect.value !== "type";
      }

      function refreshFrame() {
        frameImg.src = "/api/frame.png?t=" + Date.now();
      }

      function toNormWithRect(clientX, clientY, rect) {
        const w = Math.max(1, rect.width);
        const h = Math.max(1, rect.height);
        const x = clamp01((clientX - rect.left) / w);
        const y = clamp01((clientY - rect.top) / h);
        return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
      }

      // GPU/SVG overlay only (safe to run at 60Hz during drag without live-region spam)
      function applyOverlayOnly() {
        rafPending = false;
        const stageW = Math.max(1, stage.clientWidth);
        const stageH = Math.max(1, stage.clientHeight);
        if (selectedBox) {
          const bx = (selectedBox[0] * 1000).toFixed(1);
          const by = (selectedBox[1] * 1000).toFixed(1);
          const bw = Math.max(1, (selectedBox[2] - selectedBox[0]) * 1000).toFixed(1);
          const bh = Math.max(1, (selectedBox[3] - selectedBox[1]) * 1000).toFixed(1);
          selBox.style.display = "block";
          selRectHalo.setAttribute("x", bx);
          selRectHalo.setAttribute("y", by);
          selRectHalo.setAttribute("width", bw);
          selRectHalo.setAttribute("height", bh);
          selRect.setAttribute("x", bx);
          selRect.setAttribute("y", by);
          selRect.setAttribute("width", bw);
          selRect.setAttribute("height", bh);
        } else {
          selBox.style.display = "none";
        }
        if (selectedPoint) {
          const px = selectedPoint.x * stageW - 7;
          const py = selectedPoint.y * stageH - 7;
          clickDot.style.display = "block";
          clickDot.style.transform =
            "translate(" + px.toFixed(1) + "px, " + py.toFixed(1) + "px)";
        } else {
          clickDot.style.display = "none";
        }
      }

      function scheduleOverlay() {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(applyOverlayOnly);
      }

      // Updates ARIA live readout, Clear button, and numeric coordinate fields
      function syncSelectionMeta(customEmptyText, preserveInputs) {
        if (selectedPoint) {
          if (!preserveInputs) {
            if (document.activeElement !== coordXInput) {
              coordXInput.value = selectedPoint.x.toFixed(3);
            }
            if (document.activeElement !== coordYInput) {
              coordYInput.value = selectedPoint.y.toFixed(3);
            }
          }
          clearSelectionBtn.disabled = isLocked();
          coordsReadout.innerHTML = "";
          const labelSpan = document.createElement("span");
          labelSpan.textContent = "point=";
          const ptMono = document.createElement("span");
          ptMono.className = "mono";
          ptMono.textContent =
            "(" + selectedPoint.x.toFixed(3) + ", " + selectedPoint.y.toFixed(3) + ")";
          coordsReadout.appendChild(labelSpan);
          coordsReadout.appendChild(ptMono);
          if (selectedBox) {
            const boxLabel = document.createElement("span");
            boxLabel.textContent = " box=";
            const boxMono = document.createElement("span");
            boxMono.className = "mono";
            boxMono.textContent =
              "[" + selectedBox.map((n) => n.toFixed(3)).join(", ") + "]";
            coordsReadout.appendChild(boxLabel);
            coordsReadout.appendChild(boxMono);
          } else if (kbdBoxStart) {
            const kbdHint = document.createElement("span");
            kbdHint.textContent = " (box start set — press Space to complete)";
            coordsReadout.appendChild(kbdHint);
          }
        } else {
          if (!preserveInputs) {
            if (document.activeElement !== coordXInput) coordXInput.value = "";
            if (document.activeElement !== coordYInput) coordYInput.value = "";
          }
          clearSelectionBtn.disabled = true;
          coordsReadout.textContent = customEmptyText || "No target selected yet";
        }
      }

      function resetClampNotice() {
        if (clampNoticeActive) {
          clampNoticeActive = false;
          if (statusBar.textContent === "Coordinate clamped to [0, 1].") {
            setStatus("Ready", "");
          }
        }
      }

      function clearSelection(emptyText) {
        dragStart = null;
        dragRect = null;
        dragExceededThreshold = false;
        kbdBoxStart = null;
        selectedPoint = null;
        selectedBox = null;
        resetClampNotice();
        scheduleOverlay();
        syncSelectionMeta(emptyText, false);
      }

      function syncButtons() {
        const locked = isLocked();
        recordBtn.disabled = locked;
        refreshBtn.disabled = locked;
        undoBtn.disabled = locked || currentStepsCount === 0;
        saveBtn.disabled = locked || currentStepsCount === 0;
        actionSelect.disabled = locked;
        promptInput.disabled = locked;
        valueInput.disabled = locked;
        coordXInput.disabled = locked;
        coordYInput.disabled = locked;
        suiteNameInput.disabled = locked;
        stage.setAttribute("aria-disabled", locked ? "true" : "false");
        stage.tabIndex = locked ? -1 : 0;
        stage.classList.toggle("stage-disabled", locked);
        clearSelectionBtn.disabled = locked || !selectedPoint;
      }

      stage.addEventListener("pointerdown", (e) => {
        if (isLocked()) return;
        if (e.button !== 0 && e.pointerType === "mouse") return;
        stage.focus({ preventScroll: true });
        dragRect = frameImg.getBoundingClientRect();
        dragStart = toNormWithRect(e.clientX, e.clientY, dragRect);
        dragExceededThreshold = false;
        kbdBoxStart = null;
        selectedPoint = dragStart;
        selectedBox = null;
        resetClampNotice();
        if (stage.setPointerCapture) {
          try {
            stage.setPointerCapture(e.pointerId);
          } catch {
            // ignore synthetic pointer events
          }
        }
        scheduleOverlay();
      });

      stage.addEventListener("pointermove", (e) => {
        if (isLocked() || !dragStart || !dragRect) return;
        const cur = toNormWithRect(e.clientX, e.clientY, dragRect);
        const dx = Math.abs(cur.x - dragStart.x);
        const dy = Math.abs(cur.y - dragStart.y);
        if (dx > 0.01 || dy > 0.01) {
          dragExceededThreshold = true;
          selectedBox = [
            Math.min(dragStart.x, cur.x),
            Math.min(dragStart.y, cur.y),
            Math.max(dragStart.x, cur.x),
            Math.max(dragStart.y, cur.y),
          ];
          selectedPoint = {
            x: Number(((selectedBox[0] + selectedBox[2]) / 2).toFixed(4)),
            y: Number(((selectedBox[1] + selectedBox[3]) / 2).toFixed(4)),
          };
        } else {
          selectedBox = null;
          selectedPoint = dragExceededThreshold ? null : dragStart;
        }
        scheduleOverlay();
      });

      function endDrag() {
        if (!dragStart) return;
        const cancelledDrag = dragExceededThreshold && !selectedBox;
        dragStart = null;
        dragRect = null;
        dragExceededThreshold = false;
        if (isLocked()) return;
        if (cancelledDrag) {
          clearSelection("Drag cancelled — no target selected");
          return;
        }
        scheduleOverlay();
        syncSelectionMeta(undefined, false);
      }
      stage.addEventListener("pointerup", endDrag);
      stage.addEventListener("pointercancel", endDrag);
      stage.addEventListener("lostpointercapture", endDrag);

      stage.addEventListener("keydown", (e) => {
        if (isLocked()) return;
        const step = e.shiftKey ? 0.005 : 0.02;
        if (
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "ArrowUp" ||
          e.key === "ArrowDown"
        ) {
          e.preventDefault();
          const cur = selectedPoint || { x: 0.5, y: 0.5 };
          let nx = cur.x;
          let ny = cur.y;
          if (e.key === "ArrowLeft") nx -= step;
          if (e.key === "ArrowRight") nx += step;
          if (e.key === "ArrowUp") ny -= step;
          if (e.key === "ArrowDown") ny += step;
          resetClampNotice();
          selectedPoint = {
            x: Number(clamp01(nx).toFixed(4)),
            y: Number(clamp01(ny).toFixed(4)),
          };
          if (kbdBoxStart) {
            const x1 = Math.min(kbdBoxStart.x, selectedPoint.x);
            const y1 = Math.min(kbdBoxStart.y, selectedPoint.y);
            const x2 = Math.max(kbdBoxStart.x, selectedPoint.x);
            const y2 = Math.max(kbdBoxStart.y, selectedPoint.y);
            selectedBox = x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null;
          } else {
            selectedBox = null;
          }
          scheduleOverlay();
          syncSelectionMeta();
        } else if (e.key === " ") {
          e.preventDefault();
          const cur = selectedPoint || { x: 0.5, y: 0.5 };
          selectedPoint = cur;
          if (!kbdBoxStart) {
            kbdBoxStart = { x: cur.x, y: cur.y };
            selectedBox = null;
            setStatus("Box start set. Move with arrows and press Space again to finish.", "");
          } else {
            const x1 = Math.min(kbdBoxStart.x, cur.x);
            const y1 = Math.min(kbdBoxStart.y, cur.y);
            const x2 = Math.max(kbdBoxStart.x, cur.x);
            const y2 = Math.max(kbdBoxStart.y, cur.y);
            selectedBox = x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null;
            kbdBoxStart = null;
            setStatus(selectedBox ? "Bounding box selected." : "Box too small; point kept.", "ok");
          }
          scheduleOverlay();
          syncSelectionMeta();
        } else if (e.key === "Escape") {
          e.preventDefault();
          clearSelection("Selection cleared — no target selected");
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (!selectedPoint) {
            selectedPoint = { x: 0.5, y: 0.5 };
            scheduleOverlay();
            syncSelectionMeta();
          }
          promptInput.focus();
        }
      });

      function onNumericCoordInput() {
        if (isLocked()) return;
        const xText = coordXInput.value.trim();
        const yText = coordYInput.value.trim();
        if (xText === "" && yText === "") {
          selectedPoint = null;
          selectedBox = null;
          kbdBoxStart = null;
          if (clampNoticeActive) {
            clampNoticeActive = false;
            setStatus("Ready", "");
          }
          scheduleOverlay();
          syncSelectionMeta("Selection cleared — no target selected", true);
          return;
        }
        const rawX = xText === "" ? 0.5 : Number(xText);
        const rawY = yText === "" ? 0.5 : Number(yText);
        if (!Number.isFinite(rawX) && !Number.isFinite(rawY)) return;
        const cur = selectedPoint || { x: 0.5, y: 0.5 };
        const clampedX = xText !== "" && Number.isFinite(rawX) && (rawX < 0 || rawX > 1);
        const clampedY = yText !== "" && Number.isFinite(rawY) && (rawY < 0 || rawY > 1);
        const hadBox = selectedBox !== null;
        selectedPoint = {
          x: Number(clamp01(Number.isFinite(rawX) ? rawX : cur.x).toFixed(3)),
          y: Number(clamp01(Number.isFinite(rawY) ? rawY : cur.y).toFixed(3)),
        };
        kbdBoxStart = null;
        selectedBox = null;
        if (clampedX || clampedY) {
          clampNoticeActive = true;
          setStatus("Coordinate clamped to [0, 1].", "");
        } else if (hadBox) {
          clampNoticeActive = false;
          setStatus("Bounding box cleared; point updated.", "");
        } else if (clampNoticeActive) {
          clampNoticeActive = false;
          setStatus("Ready", "");
        }
        scheduleOverlay();
        syncSelectionMeta(undefined, true);
      }
      function formatCoordOnBlur(inputEl, axis) {
        if (isLocked()) return;
        if (selectedPoint && inputEl.value.trim() !== "") {
          inputEl.value = selectedPoint[axis].toFixed(3);
        }
      }
      coordXInput.addEventListener("input", onNumericCoordInput);
      coordYInput.addEventListener("input", onNumericCoordInput);
      coordXInput.addEventListener("blur", () => formatCoordOnBlur(coordXInput, "x"));
      coordYInput.addEventListener("blur", () => formatCoordOnBlur(coordYInput, "y"));
      clearSelectionBtn.addEventListener("click", () => {
        if (isLocked()) return;
        clearSelection("Selection cleared — no target selected");
      });

      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => {
          if (selectedPoint || selectedBox) scheduleOverlay();
        });
        ro.observe(stage);
      }
      window.addEventListener("resize", () => {
        if (selectedPoint || selectedBox) scheduleOverlay();
      });

      actionSelect.addEventListener("change", syncValueVisibility);

      function buildStepCard(s, index) {
        const li = document.createElement("li");
        li.className = "step-card";
        li.setAttribute("data-step-id", s.id);
        if (s.patch_base64) {
          const img = document.createElement("img");
          img.src = "data:image/png;base64," + s.patch_base64;
          img.alt = "Patch for " + s.id;
          img.decoding = "async";
          li.appendChild(img);
        }
        const txt = document.createElement("div");
        txt.className = "step-card-text";
        const title = document.createElement("div");
        const strong = document.createElement("strong");
        strong.className = "mono";
        strong.textContent = String(index + 1).padStart(2, "0") + " " + s.action;
        title.appendChild(strong);
        const sub = document.createElement("div");
        sub.className = "hint";
        sub.textContent = s.prompt || s.id;
        txt.appendChild(title);
        txt.appendChild(sub);
        li.appendChild(txt);
        return li;
      }

      function renderSteps(steps) {
        currentStepsCount = steps.length;
        stepCount.textContent = String(steps.length);
        syncButtons();

        if (steps.length === 0) {
          renderedStepIds = [];
          renderedStepSigs = [];
          stepList.innerHTML = "";
          const empty = document.createElement("li");
          empty.className = "empty-steps";
          empty.textContent = "No steps recorded yet. Select a control and press Execute & Record.";
          stepList.appendChild(empty);
          return;
        }

        const existingEmpty = stepList.querySelector(".empty-steps");
        if (existingEmpty) {
          existingEmpty.remove();
        }

        const incomingIds = steps.map((s) => s.id);
        const incomingSigs = steps.map(
          (s) =>
            s.id +
            "\\0" +
            s.action +
            "\\0" +
            (s.prompt || "") +
            "\\0" +
            (s.patch_base64 || "")
        );
        const isPrefixMatch =
          renderedStepIds.every((id, i) => incomingIds[i] === id && renderedStepSigs[i] === incomingSigs[i]);
        const isTrimMatch =
          incomingIds.every((id, i) => renderedStepIds[i] === id && incomingSigs[i] === renderedStepSigs[i]);

        if (isPrefixMatch && incomingIds.length >= renderedStepIds.length) {
          for (let i = renderedStepIds.length; i < steps.length; i += 1) {
            stepList.appendChild(buildStepCard(steps[i], i));
          }
        } else if (isTrimMatch && incomingIds.length < renderedStepIds.length) {
          while (stepList.children.length > incomingIds.length) {
            stepList.lastElementChild?.remove();
          }
        } else {
          stepList.innerHTML = "";
          steps.forEach((s, i) => {
            stepList.appendChild(buildStepCard(s, i));
          });
        }
        renderedStepIds = incomingIds;
        renderedStepSigs = incomingSigs;
      }

      async function loadState() {
        syncValueVisibility();
        try {
          const res = await fetch("/api/state");
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Failed to load state");
          renderSteps(data.steps || []);
        } catch (err) {
          setStatus(err.message || "Unable to load recorder state.", "err");
        }
      }

      refreshBtn.addEventListener("click", () => {
        if (isLocked()) return;
        pendingRefreshAnnounce = true;
        refreshFrame();
      });

      stepForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (isLocked()) return;
        const action = actionSelect.value;
        if (action !== "wait" && !selectedPoint) {
          setStatus("Click a target on the screenshot first (or use keyboard coordinates).", "err");
          stage.focus();
          return;
        }
        isBusy = true;
        syncButtons();
        setStatus("Executing " + action + "...", "");
        try {
          const res = await fetch("/api/step", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action,
              prompt: promptInput.value.trim() || undefined,
              value: action === "type" ? valueInput.value : undefined,
              norm_x: selectedPoint ? selectedPoint.x : 0.5,
              norm_y: selectedPoint ? selectedPoint.y : 0.5,
              target_box: selectedBox,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Step failed");
          clampNoticeActive = false;
          renderSteps(data.steps || []);
          refreshFrame();
          clearSelection();
          promptInput.value = "";
          valueInput.value = "";
          setStatus("Recorded step " + data.steps.length, "ok");
        } catch (err) {
          setStatus(err.message || "Step execution failed", "err");
        } finally {
          isBusy = false;
          syncButtons();
        }
      });

      undoBtn.addEventListener("click", async () => {
        if (isLocked() || currentStepsCount === 0) return;
        isBusy = true;
        syncButtons();
        try {
          const res = await fetch("/api/undo", { method: "POST" });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Undo failed");
          renderSteps(data.steps || []);
          setStatus("Undid last step", "ok");
        } catch (err) {
          setStatus(err.message || "Undo failed", "err");
        } finally {
          isBusy = false;
          syncButtons();
        }
      });

      saveBtn.addEventListener("click", async () => {
        if (isLocked() || currentStepsCount === 0) return;
        isSaving = true;
        endDrag();
        syncButtons();
        setStatus("Saving YAML & patch cache...", "");
        try {
          const res = await fetch("/api/save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: suiteNameInput.value.trim() }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Save failed");
          isSaving = false;
          sessionSaved = true;
          syncButtons();
          setStatus("Saved " + data.spec_path + " (closing session)", "ok");
        } catch (err) {
          isSaving = false;
          setStatus(err.message || "Save failed", "err");
          syncButtons();
        }
      });

      loadState();
    })();
  </script>
</body>
</html>
`;
}
