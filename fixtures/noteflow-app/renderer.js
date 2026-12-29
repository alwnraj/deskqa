"use strict";

(() => {
  const state = {
    notes: [
      {
        id: 1,
        title: "Untitled Note 1",
        content: "",
      },
    ],
    activeNoteId: 1,
    nextId: 2,
    isExporting: false,
    config: {
      mutateUi: false,
      injectBug: false,
      testProfileDir: "/tmp/noteflow-profile",
    },
  };

  const appShellEl = document.getElementById("app-shell");
  let primaryNoteBtn = document.getElementById("new-note-btn");
  const noteListEl = document.getElementById("note-list");
  const activeTitleEl = document.getElementById("active-note-title");
  const statusPillEl = document.getElementById("status-pill");
  const exportPdfBtn = document.getElementById("export-pdf-btn");
  const editorEl = document.getElementById("note-editor");
  const errorBackdropEl = document.getElementById("error-modal-backdrop");
  const errorModalEl = document.getElementById("error-modal");
  const errorTitleEl = document.getElementById("error-modal-title");
  const errorDescEl = document.getElementById("error-modal-desc");
  const errorCloseBtn = document.getElementById("error-modal-close");

  /** @type {Map<number, { btn: HTMLButtonElement, titleSpan: HTMLSpanElement, previewSpan: HTMLSpanElement }>} */
  const noteNodeMap = new Map();
  let lastFocusedBeforeModal = null;

  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeNoteId) || state.notes[0];
  }

  function getNonEmptyLines(content) {
    return String(content || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  function deriveTitle(note, index) {
    const lines = getNonEmptyLines(note.content);
    return lines.length > 0 ? lines[0].slice(0, 40) : `Untitled Note ${index + 1}`;
  }

  function derivePreview(note) {
    const lines = getNonEmptyLines(note.content);
    if (lines.length === 0) {
      return "Empty note";
    }
    if (lines.length === 1) {
      return "No additional text";
    }
    return lines[1].slice(0, 52);
  }

  function updateActiveNoteSelection() {
    for (const [noteId, entry] of noteNodeMap.entries()) {
      const isActive = noteId === state.activeNoteId;
      entry.btn.classList.toggle("active", isActive);
      if (isActive) {
        entry.btn.setAttribute("aria-current", "true");
      } else {
        entry.btn.removeAttribute("aria-current");
      }
    }
  }

  function updateNoteListItemInPlace(note, index) {
    const entry = noteNodeMap.get(note.id);
    if (!entry) return;
    const label = note.title || `Untitled Note ${index + 1}`;
    entry.btn.setAttribute("aria-label", label);
    entry.titleSpan.textContent = label;
    entry.previewSpan.textContent = derivePreview(note);
  }

  function renderNoteList() {
    noteListEl.innerHTML = "";
    noteNodeMap.clear();
    state.notes.forEach((note, index) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      const isActive = note.id === state.activeNoteId;
      const label = note.title || `Untitled Note ${index + 1}`;

      btn.type = "button";
      btn.className = `note-item${isActive ? " active" : ""}`;
      btn.setAttribute("aria-label", label);
      if (isActive) {
        btn.setAttribute("aria-current", "true");
      }

      const titleSpan = document.createElement("span");
      titleSpan.className = "note-item-title";
      titleSpan.textContent = label;

      const previewSpan = document.createElement("span");
      previewSpan.className = "note-item-preview";
      previewSpan.textContent = derivePreview(note);

      btn.appendChild(titleSpan);
      btn.appendChild(previewSpan);
      btn.addEventListener("click", () => {
        if (!errorBackdropEl.hidden) return;
        state.activeNoteId = note.id;
        syncEditor();
        updateActiveNoteSelection();
        editorEl.focus();
      });

      noteNodeMap.set(note.id, { btn, titleSpan, previewSpan });
      li.appendChild(btn);
      noteListEl.appendChild(li);
    });
  }

  function syncEditor() {
    const active = getActiveNote();
    const index = state.notes.indexOf(active);
    activeTitleEl.textContent = active.title || `Untitled Note ${index + 1}`;
    if (editorEl.value !== active.content) {
      editorEl.value = active.content;
    }
  }

  function setStatus(text, variant) {
    statusPillEl.textContent = text;
    statusPillEl.className = "status-pill";
    if (variant === "success") {
      statusPillEl.classList.add("success");
    } else if (variant === "error") {
      statusPillEl.classList.add("error");
    }
  }

  function getFocusableInModal() {
    return Array.from(
      errorModalEl.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
  }

  function getExportFilename(exportPath) {
    if (typeof exportPath !== "string" || exportPath.trim().length === 0) {
      return "the PDF";
    }
    const parts = exportPath.trim().split(/[\\/]/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : "the PDF";
  }

  function showErrorModal(message, exportPath) {
    lastFocusedBeforeModal =
      document.activeElement instanceof HTMLElement ? document.activeElement : exportPdfBtn;
    errorTitleEl.textContent = message || "Export Failed: Disk Error";
    if (errorDescEl) {
      errorDescEl.textContent = `Unable to write ${getExportFilename(exportPath)} to disk. The export operation has been aborted.`;
    }
    appShellEl.inert = true;
    errorBackdropEl.hidden = false;
    errorCloseBtn.focus();
  }

  function hideErrorModal() {
    errorBackdropEl.hidden = true;
    appShellEl.inert = false;
    const returnTarget =
      lastFocusedBeforeModal && lastFocusedBeforeModal.isConnected
        ? lastFocusedBeforeModal
        : exportPdfBtn;
    lastFocusedBeforeModal = null;
    returnTarget.focus();
  }

  function createNewNote() {
    const id = state.nextId;
    state.nextId += 1;
    const note = {
      id,
      title: `Untitled Note ${state.notes.length + 1}`,
      content: "",
    };
    state.notes.unshift(note);
    state.activeNoteId = note.id;
    syncEditor();
    renderNoteList();
    setStatus("New note created", "default");
    editorEl.focus();
  }

  function applyUiMutation() {
    if (!primaryNoteBtn) return;
    primaryNoteBtn.id = "create-note-btn";
    primaryNoteBtn.textContent = "Create Note";
    primaryNoteBtn.setAttribute("aria-label", "Create Note");
    primaryNoteBtn.classList.add("mutated-layout");
  }

  document.addEventListener("keydown", (event) => {
    if (errorBackdropEl.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      hideErrorModal();
      return;
    }
    if (event.key === "Tab") {
      const focusable = getFocusableInModal();
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !errorModalEl.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !errorModalEl.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  primaryNoteBtn.addEventListener("click", () => {
    if (!errorBackdropEl.hidden) return;
    createNewNote();
  });

  editorEl.addEventListener("input", () => {
    const active = getActiveNote();
    const index = state.notes.indexOf(active);
    active.content = editorEl.value;
    active.title = deriveTitle(active, index);
    activeTitleEl.textContent = active.title;
    updateNoteListItemInPlace(active, index);
    setStatus("Edited", "default");
  });

  exportPdfBtn.addEventListener("click", async () => {
    if (!errorBackdropEl.hidden || state.isExporting) return;
    state.isExporting = true;
    const active = getActiveNote();
    setStatus("Exporting...", "default");
    try {
      const result = await window.noteflow.exportPdf({
        title: active.title,
        content: active.content,
      });
      if (result && result.ok) {
        setStatus(`Exported ${getExportFilename(result.path)}`, "success");
      } else {
        setStatus("Export Failed", "error");
        showErrorModal(
          (result && result.error) || "Export Failed: Disk Error",
          result && result.path
        );
      }
    } catch (err) {
      setStatus("Export Failed", "error");
      showErrorModal(err && err.message ? err.message : "Export Failed: Disk Error");
    } finally {
      state.isExporting = false;
    }
  });

  errorCloseBtn.addEventListener("click", () => {
    hideErrorModal();
  });

  async function init() {
    renderNoteList();
    syncEditor();
    if (window.noteflow && typeof window.noteflow.getConfig === "function") {
      try {
        const cfg = await window.noteflow.getConfig();
        state.config = cfg;
        if (cfg && cfg.mutateUi) {
          applyUiMutation();
        }
      } catch {
        // Ignore config lookup errors in isolated preview
      }
    }
  }

  init();
})();
