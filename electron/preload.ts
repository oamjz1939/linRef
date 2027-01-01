import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface NativeContextMenuItem {
  type?: 'normal' | 'separator' | 'checkbox';
  id?: string;
  label?: string;
  accelerator?: string;
  checked?: boolean;
  enabled?: boolean;
}

export interface ElectronAPI {
  setAlwaysOnTop: (flag: boolean) => Promise<boolean>;
  getAlwaysOnTop: () => Promise<boolean>;
  minimizeWindow: () => Promise<void>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<void>;
  writeClipboardImage: (dataUrl: string) => Promise<boolean>;
  readClipboardImage: () => Promise<string | null>;
  saveProject: (payload: {
    data: Uint8Array;
    filePath?: string;
  }) => Promise<{ saved: boolean; filePath?: string; error?: string }>;
  openProject: (
    filePath?: string
  ) => Promise<{ canceled: boolean; filePath?: string; data?: Uint8Array; error?: string }>;
  exportCanvasPng: (payload: {
    data: Uint8Array;
    defaultName?: string;
  }) => Promise<{ saved: boolean; filePath?: string; error?: string }>;
  showContextMenu: (items: NativeContextMenuItem[]) => Promise<string | null>;
  setDocumentDirty: (dirty: boolean) => Promise<boolean>;
  forceCloseWindow: () => Promise<void>;
  cancelCloseWindow: () => Promise<void>;
  confirmUnsavedChanges: (options?: {
    title?: string;
    message?: string;
    detail?: string;
  }) => Promise<'save' | 'discard' | 'cancel'>;
  onRequestSaveAndClose: (callback: () => void) => () => void;
  consumePendingOpenFile: () => Promise<string | null>;
  onOpenProjectFile: (callback: (filePath: string) => void) => () => void;
  onRequestSaveAndOpen: (callback: (filePath: string) => void) => () => void;
  getPathForFile: (file: File) => string;
}

const api: ElectronAPI = {
  setAlwaysOnTop: (flag: boolean) => ipcRenderer.invoke('window:set-always-on-top', flag),
  getAlwaysOnTop: () => ipcRenderer.invoke('window:get-always-on-top'),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  writeClipboardImage: (dataUrl: string) => ipcRenderer.invoke('clipboard:write-image', dataUrl),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:read-image'),
  saveProject: (payload: { data: Uint8Array; filePath?: string }) =>
    ipcRenderer.invoke('project:save', payload),
  openProject: (filePath?: string) => ipcRenderer.invoke('project:open', filePath),
  exportCanvasPng: (payload: { data: Uint8Array; defaultName?: string }) =>
    ipcRenderer.invoke('canvas:export-png', payload),
  showContextMenu: (items: NativeContextMenuItem[]) =>
    ipcRenderer.invoke('context-menu:show', items),
  setDocumentDirty: (dirty: boolean) => ipcRenderer.invoke('window:set-dirty', dirty),
  forceCloseWindow: () => ipcRenderer.invoke('window:force-close'),
  cancelCloseWindow: () => ipcRenderer.invoke('window:cancel-close'),
  confirmUnsavedChanges: (options?: { title?: string; message?: string; detail?: string }) =>
    ipcRenderer.invoke('dialog:confirm-unsaved-changes', options),
  onRequestSaveAndClose: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('app:request-save-and-close', handler);
    return () => {
      ipcRenderer.removeListener('app:request-save-and-close', handler);
    };
  },
  consumePendingOpenFile: () => ipcRenderer.invoke('project:consume-pending-open'),
  onOpenProjectFile: (callback: (filePath: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, filePath: string) => callback(filePath);
    ipcRenderer.on('app:open-project-file', handler);
    return () => {
      ipcRenderer.removeListener('app:open-project-file', handler);
    };
  },
  onRequestSaveAndOpen: (callback: (filePath: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, filePath: string) => callback(filePath);
    ipcRenderer.on('app:request-save-and-open', handler);
    return () => {
      ipcRenderer.removeListener('app:request-save-and-open', handler);
    };
  },
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  }
};

contextBridge.exposeInMainWorld('electronAPI', api);
