import { app, BrowserWindow, ipcMain, clipboard, nativeImage, dialog, Menu } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import * as path from 'path';
import * as fs from 'fs';

interface NativeContextMenuItemPayload {
  type?: 'normal' | 'separator' | 'checkbox';
  id?: string;
  label?: string;
  accelerator?: string;
  checked?: boolean;
  enabled?: boolean;
}

let mainWindow: BrowserWindow | null = null;
let isDocumentDirty = false;
let isForceClosing = false;
let isPromptingClose = false;
let isPromptingOpenFile = false;
let isAppQuitting = false;
let isRendererReady = false;
const authorizedOpenPaths = new Set<string>();
let pendingOpenFilePath: string | null = extractLrefPathFromArgv(process.argv);
if (pendingOpenFilePath) {
  authorizedOpenPaths.add(pendingOpenFilePath);
}

function extractLrefPathFromArgv(argv: string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    if (!arg.toLowerCase().endsWith('.lref')) continue;
    const resolved = path.resolve(arg);
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        return resolved;
      }
    } catch {
      // 忽略无法访问的路径
    }
  }
  return null;
}

async function handleExternalOpenFile(rawFilePath: string): Promise<void> {
  if (!rawFilePath || !rawFilePath.toLowerCase().endsWith('.lref')) {
    return;
  }
  const resolvedPath = path.resolve(rawFilePath);
  try {
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      return;
    }
  } catch {
    return;
  }

  authorizedOpenPaths.add(resolvedPath);

  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingOpenFilePath = resolvedPath;
    if (app.isReady()) {
      createWindow();
    }
    return;
  }

  if (!isRendererReady) {
    pendingOpenFilePath = resolvedPath;
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();

  if (!isDocumentDirty) {
    mainWindow.webContents.send('app:open-project-file', resolvedPath);
    return;
  }

  if (isPromptingOpenFile || isPromptingClose) {
    return;
  }

  isPromptingOpenFile = true;
  try {
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['保存', '不保存', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      title: '未保存的更改',
      message: '打开新工程前，是否保存对当前工程的更改？',
      detail: '如果选择“不保存”，您所做的修改将会丢失。'
    });

    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }

    if (choice.response === 0) {
      mainWindow.webContents.send('app:request-save-and-open', resolvedPath);
    } else if (choice.response === 1) {
      mainWindow.webContents.send('app:open-project-file', resolvedPath);
    }
  } catch (err) {
    console.error('切换工程确认弹窗异常:', err);
  } finally {
    isPromptingOpenFile = false;
  }
}

function getAppIconPath(): string | undefined {
  const isMac = process.platform === 'darwin';
  const iconFile = isMac
    ? 'icon-mac.png'
    : process.platform === 'win32'
    ? 'icon.ico'
    : 'icon-win.png';
  const candidate = path.join(__dirname, '..', 'assets', 'icons', iconFile);
  return fs.existsSync(candidate) ? candidate : undefined;
}

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  const iconPath = getAppIconPath();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 480,
    minHeight: 360,
    backgroundColor: '#16151b',
    icon: iconPath,
    frame: isMac ? true : false,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 14, y: 14 } : undefined,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.setAlwaysOnTop(true, 'floating');

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else if (!app.isPackaged && process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    const distIndex = path.join(__dirname, '../dist/index.html');
    if (fs.existsSync(distIndex)) {
      mainWindow.loadFile(distIndex);
    } else {
      mainWindow.loadURL('http://localhost:5173');
    }
  }

  mainWindow.on('close', async (e) => {
    // 强制关闭流程直接放行
    if (isForceClosing) {
      return;
    }
    // 无未保存改动直接放行
    if (!isDocumentDirty) {
      return;
    }

    // 拦截默认关闭动作
    e.preventDefault();

    // 避免重复触发弹窗导致多重对话框卡死
    if (isPromptingClose) {
      return;
    }

    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }

    isPromptingClose = true;

    try {
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['保存', '不保存', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        title: '未保存的更改',
        message: '是否保存对当前工程的更改？',
        detail: '如果选择“不保存”，您所做的修改将会丢失。'
      });

      if (choice.response === 0) {
        // 用户选择保存：请求渲染进程组装数据并弹出系统保存对话框
        mainWindow.webContents.send('app:request-save-and-close');
      } else if (choice.response === 1) {
        // 用户选择不保存：立即强制销毁窗口或退出，不触发任何卸载阻塞
        isForceClosing = true;
        isDocumentDirty = false;
        if (isAppQuitting || process.platform !== 'darwin') {
          app.exit(0);
        } else {
          mainWindow.destroy();
        }
      } else {
        // 用户选择取消：重置退出标志，停留在画板中继续操作
        isAppQuitting = false;
      }
    } catch (err) {
      console.error('退出确认弹窗异常:', err);
    } finally {
      isPromptingClose = false;
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    isForceClosing = false;
    isPromptingClose = false;
    isPromptingOpenFile = false;
    isRendererReady = false;
  });
}

async function writeAtomicWithRetry(targetPath: string, data: Uint8Array): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.promises.mkdir(dir, { recursive: true });

  const tempPath = `${targetPath}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    await fs.promises.writeFile(tempPath, data);

    let attempts = 0;
    const maxAttempts = 3;
    while (attempts < maxAttempts) {
      try {
        await fs.promises.rename(tempPath, targetPath);
        return;
      } catch (renameErr: unknown) {
        attempts++;
        const code = (renameErr as { code?: string })?.code;
        if (
          attempts < maxAttempts &&
          (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')
        ) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        } else {
          throw renameErr;
        }
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) {
        await fs.promises.unlink(tempPath);
      }
    } catch {
      // 忽略清理临时文件时的异常
    }
    throw err;
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('window:set-always-on-top', (_event, flag: boolean) => {
    if (!mainWindow) return false;
    mainWindow.setAlwaysOnTop(Boolean(flag), 'floating');
    return mainWindow.isAlwaysOnTop();
  });

  ipcMain.handle('window:get-always-on-top', () => {
    if (!mainWindow) return false;
    return mainWindow.isAlwaysOnTop();
  });

  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    return mainWindow.isMaximized();
  });

  ipcMain.handle('window:close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('window:set-dirty', (_event, dirty: boolean) => {
    isDocumentDirty = Boolean(dirty);
    mainWindow?.setDocumentEdited?.(isDocumentDirty);
    return isDocumentDirty;
  });

  ipcMain.handle('window:force-close', () => {
    isForceClosing = true;
    isDocumentDirty = false;
    if (isAppQuitting || process.platform !== 'darwin') {
      app.exit(0);
    } else {
      mainWindow?.destroy();
    }
  });

  ipcMain.handle('window:cancel-close', () => {
    isAppQuitting = false;
  });

  ipcMain.handle(
    'dialog:confirm-unsaved-changes',
    async (
      _event,
      options?: { title?: string; message?: string; detail?: string }
    ): Promise<'save' | 'discard' | 'cancel'> => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return 'cancel';
      }
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['保存', '不保存', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        title: options?.title || '未保存的更改',
        message: options?.message || '打开新工程前，是否保存对当前工程的更改？',
        detail: options?.detail || '如果选择“不保存”，您所做的修改将会丢失。'
      });
      if (choice.response === 0) return 'save';
      if (choice.response === 1) return 'discard';
      return 'cancel';
    }
  );

  ipcMain.handle('project:consume-pending-open', () => {
    isRendererReady = true;
    const nextPath = pendingOpenFilePath;
    pendingOpenFilePath = null;
    return nextPath;
  });

  ipcMain.handle('clipboard:write-image', (_event, dataUrl: string) => {
    try {
      const img = nativeImage.createFromDataURL(dataUrl);
      if (img.isEmpty()) return false;
      clipboard.writeImage(img);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('clipboard:read-image', () => {
    try {
      const img = clipboard.readImage();
      if (img.isEmpty()) return null;
      return img.toDataURL();
    } catch {
      return null;
    }
  });

  ipcMain.handle(
    'project:save',
    async (_event, payload: { data: Uint8Array; filePath?: string }) => {
      if (!mainWindow) return { saved: false, error: '窗口已销毁' };

      try {
        let targetPath = payload.filePath;
        if (!targetPath || !path.isAbsolute(targetPath)) {
          const result = await dialog.showSaveDialog(mainWindow, {
            title: '保存 linRef 参考图工程',
            defaultPath: targetPath ? path.basename(targetPath) : 'untitled.lref',
            filters: [{ name: 'linRef Project', extensions: ['lref'] }]
          });
          if (result.canceled || !result.filePath) {
            return { saved: false };
          }
          targetPath = result.filePath;
        }

        if (!targetPath.toLowerCase().endsWith('.lref')) {
          targetPath += '.lref';
        }

        await writeAtomicWithRetry(targetPath, payload.data);
        return { saved: true, filePath: targetPath };
      } catch (err: unknown) {
        console.error('保存工程发生异常:', err);
        const errorMsg = err instanceof Error ? err.message : String(err);
        return { saved: false, error: errorMsg };
      }
    }
  );

  ipcMain.handle('project:open', async (_event, filePath?: string) => {
    if (!mainWindow) return { canceled: true, error: '窗口已销毁' };

    try {
      let targetPath: string;
      if (!filePath || !path.isAbsolute(filePath)) {
        const result = await dialog.showOpenDialog(mainWindow, {
          title: '打开 linRef 参考图工程',
          properties: ['openFile'],
          filters: [{ name: 'linRef Project', extensions: ['lref'] }]
        });
        if (result.canceled || result.filePaths.length === 0) {
          return { canceled: true };
        }
        targetPath = path.resolve(result.filePaths[0]);
      } else {
        targetPath = path.resolve(filePath);
        if (
          !targetPath.toLowerCase().endsWith('.lref') ||
          !authorizedOpenPaths.has(targetPath)
        ) {
          return { canceled: true, error: '未授权的工程文件路径' };
        }
      }

      const stat = await fs.promises.stat(targetPath);
      if (!stat.isFile()) {
        return { canceled: true, error: '目标路径不是有效文件' };
      }

      const buffer = await fs.promises.readFile(targetPath);
      return {
        canceled: false,
        filePath: targetPath,
        data: new Uint8Array(buffer)
      };
    } catch (err: unknown) {
      console.error('打开工程发生异常:', err);
      const errorMsg = err instanceof Error ? err.message : String(err);
      return { canceled: true, error: errorMsg };
    }
  });

  ipcMain.handle(
    'canvas:export-png',
    async (_event, payload: { data: Uint8Array; defaultName?: string }) => {
      if (!mainWindow) return { saved: false, error: '窗口已销毁' };

      try {
        const defaultName = payload.defaultName || 'linref-export.png';
        const result = await dialog.showSaveDialog(mainWindow, {
          title: '导出画布为 PNG 图片',
          defaultPath: defaultName,
          filters: [{ name: 'PNG Image', extensions: ['png'] }]
        });
        if (result.canceled || !result.filePath) {
          return { saved: false };
        }

        let targetPath = result.filePath;
        if (!targetPath.toLowerCase().endsWith('.png')) {
          targetPath += '.png';
        }

        await writeAtomicWithRetry(targetPath, payload.data);
        return { saved: true, filePath: targetPath };
      } catch (err: unknown) {
        console.error('导出 PNG 发生异常:', err);
        const errorMsg = err instanceof Error ? err.message : String(err);
        return { saved: false, error: errorMsg };
      }
    }
  );

  ipcMain.handle(
    'context-menu:show',
    async (_event, items: NativeContextMenuItemPayload[]) => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;

      return new Promise<string | null>((resolve) => {
        let settled = false;
        const finish = (id: string | null) => {
          if (settled) return;
          settled = true;
          resolve(id);
        };

        const template: MenuItemConstructorOptions[] = items.map((item) => {
          if (item.type === 'separator') {
            return { type: 'separator' };
          }
          return {
            type: item.type === 'checkbox' ? 'checkbox' : 'normal',
            label: item.label || '',
            accelerator: item.accelerator,
            registerAccelerator: false,
            checked: item.type === 'checkbox' ? Boolean(item.checked) : undefined,
            enabled: item.enabled !== false,
            click: () => {
              finish(item.id ?? null);
            }
          };
        });

        const menu = Menu.buildFromTemplate(template);
        menu.popup({
          window: mainWindow!,
          callback: () => {
            // macOS/Windows 上菜单关闭回调可能先于 click 触发，略微延迟确保 click 优先
            setTimeout(() => finish(null), 50);
          }
        });
      });
    }
  );
}

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const filePath = extractLrefPathFromArgv(commandLine);
    if (filePath) {
      void handleExternalOpenFile(filePath);
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    void handleExternalOpenFile(filePath);
  });

  app.whenReady().then(() => {
    if (process.platform === 'darwin' && app.dock) {
      const macIconPath = getAppIconPath();
      if (macIconPath) {
        const dockIcon = nativeImage.createFromPath(macIconPath);
        if (!dockIcon.isEmpty()) {
          app.dock.setIcon(dockIcon);
        }
      }
    }
    registerIpcHandlers();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('before-quit', () => {
    isAppQuitting = true;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
