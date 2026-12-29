"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("noteflow", {
  getConfig: () => ipcRenderer.invoke("noteflow:get-config"),
  exportPdf: (payload) => ipcRenderer.invoke("noteflow:export-pdf", payload),
});
