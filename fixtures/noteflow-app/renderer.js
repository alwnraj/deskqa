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
    config: {
      mutateUi: false,
      injectBug: false,
      testProfileDir: "/tmp/noteflow-profile",
    },
  };

  let primaryNoteBtn = document.getElementById("new-note-btn");
  const noteListEl = document.getElementById("note-list");
  const activeTitleEl = document.getElementById("active-note-title");
  const statusPillEl = document.getElementById("status-pill");
  const exportPdfBtn = document.getElementById("export-pdf-btn");
  const editorEl = document.getElementById("note-editor");
  const errorBackdropEl = document.getElementById("error-modal-backdrop");
  const errorTitleEl = document.getElementById("error-modal-title");
  const errorCloseBtn = document.getElementById("error-modal-close");

  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeNoteId) || state.notes[0];
  }

  function deriveTitle(note, index) {
    const firstLine = (note.content || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return firstLine ? firstLine.slice(0, 40) : `Untitled Note ${index + 1}`;
  }

  function renderNoteList() {
    noteListEl.innerHTML = "";
    state.notes.forEach((note, index) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `note-item${note.id === state.activeNoteId ? " active" : ""}`;
      btn.setAttribute("aria-label", note.title || `Untitled Note ${index + 1}`);

      const titleSpan = document.createElement("span");
      titleSpan.className = "note-item-title";
      titleSpan.textContent = note.title || `Untitled Note ${index + 1}`;

      const previewSpan = document.createElement("span");
      previewSpan.className = "note-item-preview";
      previewSpan.textContent = note.content.trim() ? note.content.trim().slice(0, 48) : "Empty note";

      btn.appendChild(titleSpan);
      btn.appendChild(previewSpan);
      btn.addEventListener("click", () => {
        state.activeNoteId = note.id;
        syncEditor();
        renderNoteList();
        editorEl.focus();
      });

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

  function showErrorModal(message) {
    errorTitleEl.textContent = message || "Export Failed: Disk Error";
    errorBackdropEl.hidden = false;
    errorCloseBtn.focus();
  }

  function hideErrorModal() {
    errorBackdropEl.hidden = true;
    exportPdfBtn.focus();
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
    renderNoteList();
    setStatus("Edited", "default");
  });

  exportPdfBtn.addEventListener("click", async () => {
    if (!errorBackdropEl.hidden) return;
    const active = getActiveNote();
    setStatus("Exporting...", "default");
    try {
      const result = await window.noteflow.exportPdf({
        title: active.title,
        content: active.content,
      });
      if (result && result.ok) {
        setStatus("Exported q4-plan.pdf", "success");
      } else {
        setStatus("Export Failed", "error");
        showErrorModal((result && result.error) || "Export Failed: Disk Error");
      }
    } catch (err) {
      setStatus("Export Failed", "error");
      showErrorModal(err && err.message ? err.message : "Export Failed: Disk Error");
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
