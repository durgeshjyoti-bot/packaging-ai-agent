const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  chooseJobFolder: () => ipcRenderer.invoke("choose-job-folder"),
  chooseJobFiles: () => ipcRenderer.invoke("choose-job-files"),
  readFile: (filePath) => ipcRenderer.invoke("read-file", filePath),
  chooseJsonFile: (startDir) => ipcRenderer.invoke("choose-json-file", startDir),
  saveReportFile: (args) => ipcRenderer.invoke("save-report-file", args),
  revealInFolder: (filePath) => ipcRenderer.invoke("reveal-in-folder", filePath),
  submitForApproval: (args) => ipcRenderer.invoke("submit-for-approval", args),
  flushPendingApprovals: (args) => ipcRenderer.invoke("flush-pending-approvals", args),
  pendingApprovalCount: () => ipcRenderer.invoke("pending-approval-count")
});
