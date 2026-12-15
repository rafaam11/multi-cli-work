import { contextBridge, ipcRenderer } from "electron";
import type { GitGraphWindowApi } from "@shared/git-graph-types";

// Git Graph 창의 브리지. 채널은 src/main/git-graph/git-graph-ipc.ts와 git-graph-windows.ts(알림)가 받는다.
// 이 파일은 타입 말고는 electron만 import한다: sandbox preload는 분리된 청크를 불러올 수 없다.
function subscribe<T>(channel: string) {
  return (listener: (value: T) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

const api: GitGraphWindowApi = {
  context: () => ipcRenderer.invoke("graph-window:get-context"),
  onContextChange: subscribe("graph-window:context"),
  appearance: () => ipcRenderer.invoke("graph-window:get-appearance"),
  onAppearanceChange: subscribe("graph-window:appearance"),
  load: (query) => ipcRenderer.invoke("graph-window:load", query),
  onRepositoryChange: subscribe("graph-window:repository"),
  commitDetails: (hash) => ipcRenderer.invoke("graph-window:commit-details", hash),
  changedFiles: (range) => ipcRenderer.invoke("graph-window:changed-files", range),
  fileDiff: (request) => ipcRenderer.invoke("graph-window:file-diff", request),
  tagDetails: (name) => ipcRenderer.invoke("graph-window:tag-details", name),
  run: (action, seenHead) => ipcRenderer.invoke("graph-window:run", action, seenHead),
  workingSessions: () => ipcRenderer.invoke("graph-window:working-sessions"),
  copyText: (text) => ipcRenderer.invoke("graph-window:copy-text", text),
  openExternal: (url) => ipcRenderer.invoke("graph-window:open-external", url),
  minimize: () => ipcRenderer.invoke("graph-window:minimize"),
  toggleMaximize: () => ipcRenderer.invoke("graph-window:toggle-maximize"),
  close: () => ipcRenderer.invoke("graph-window:close"),
  windowState: () => ipcRenderer.invoke("graph-window:get-window-state"),
  onWindowState: subscribe("graph-window:window-state"),
};

contextBridge.exposeInMainWorld("gitGraph", api);
