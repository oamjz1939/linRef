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

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
