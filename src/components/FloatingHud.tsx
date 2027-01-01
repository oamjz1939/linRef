import React, { useState, useEffect } from 'react';
import { X, Minus, Square } from 'lucide-react';
import {
  isElectron,
  minimizeWindow,
  toggleMaximizeWindow,
  closeWindow
} from '../utils/platformBridge';

export interface FloatingHudProps {
  /** Controlled help modal visibility (optional) */
  showShortcutsModal?: boolean;
  /** Callback when help modal visibility changes */
  onToggleShortcutsModal?: (show: boolean) => void;
  /** Whether the canvas content is locked */
  canvasLocked?: boolean;
  /** Whether the window is pinned always on top */
  alwaysOnTop?: boolean;
  /** Whether the project has unsaved changes */
  isDirty?: boolean;
}

interface ShortcutEntry {
  keys: string;
  description: string;
}

const SHORTCUT_LIST: ShortcutEntry[] = [
  { keys: 'Space + 左键拖动 / 中键拖动', description: '平移画布视角' },
  { keys: '滚轮 / X + 左右拖动', description: '以光标为中心缩放画布（右移放大，左移缩小）' },
  { keys: 'V', description: '视角全局居中并适配所有内容' },
  { keys: 'A', description: '选中或全部参考图自动紧凑网格排列' },
  { keys: 'T', description: '在当前位置新建文字便签（双击便签编辑）' },
  { keys: 'B', description: '开启 / 关闭选中图片的一键黑白观察模式' },
  { keys: 'H', description: '选中图片单图水平镜像翻转' },
  { keys: 'R / Shift + R', description: '顺时针 / 逆时针旋转图片 90°' },
  { keys: 'C', description: '进入选中图片的交互式剪裁模式' },
  { keys: 'L', description: '锁定 / 解锁画布内容（防误触拖动）' },
  { keys: 'P', description: '切换窗口置顶 (Always on Top)' },
  { keys: 'Cmd/Ctrl + V', description: '直接从剪贴板粘贴参考图到画布' },
  { keys: 'Cmd/Ctrl + C', description: '复制当前选中图片到系统剪贴板' },
  { keys: 'Cmd/Ctrl + Z / Shift + Z', description: '撤销 / 重做上一步画布操作' },
  { keys: 'Cmd/Ctrl + S / O', description: '保存 / 打开 .lref 工程文件' },
  { keys: 'Cmd/Ctrl + E', description: '导出当前画布为整张无损 PNG 图片' },
  { keys: 'Delete / Backspace', description: '删除当前选中的图片或文字便签' },
  { keys: '?', description: '打开 / 关闭快捷键说明弹窗' }
];

export const FloatingHud: React.FC<FloatingHudProps> = ({
  showShortcutsModal: controlledShowHelp,
  onToggleShortcutsModal,
  canvasLocked = false,
  alwaysOnTop = false,
  isDirty = false
}) => {
  const [internalShowHelp, setInternalShowHelp] = useState(false);
  const isHelpOpen = controlledShowHelp ?? internalShowHelp;
  const setHelpOpen = (val: boolean) => {
    setInternalShowHelp(val);
    if (onToggleShortcutsModal) {
      onToggleShortcutsModal(val);
    }
  };

  useEffect(() => {
    if (!isHelpOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setHelpOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isHelpOpen]);

  const isWindowsOrLinuxElectron =
    isElectron() &&
    typeof navigator !== 'undefined' &&
    !/Mac/i.test(navigator.platform);

  const statusLabels: string[] = [];
  if (canvasLocked) statusLabels.push('L');
  if (alwaysOnTop) statusLabels.push('P');
  if (isDirty) statusLabels.push('已更改');

  return (
    <>
      {/* Top Drag Region Bar for Frameless Window */}
      <div
        className="app-drag-region"
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          height: 32,
          zIndex: 800,
          pointerEvents: 'none'
        }}
      />

      {/* Windows / Linux Custom Window Controls */}
      {isWindowsOrLinuxElectron && (
        <div
          className="app-no-drag"
          style={{
            position: 'fixed',
            top: 12,
            right: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            padding: 3,
            backgroundColor: 'rgba(24, 22, 30, 0.88)',
            border: '1px solid rgba(72, 66, 86, 0.82)',
            borderRadius: 8,
            zIndex: 900
          }}
        >
          <WindowControlButton
            icon={<Minus size={13} />}
            title="最小化"
            onClick={() => minimizeWindow()}
          />
          <WindowControlButton
            icon={<Square size={12} />}
            title="最大化 / 还原"
            onClick={() => toggleMaximizeWindow()}
          />
          <WindowControlButton
            icon={<X size={13} />}
            title="关闭窗口"
            onClick={() => closeWindow()}
          />
        </div>
      )}

      {/* Bottom-left subtle persistent status indicator */}
      {statusLabels.length > 0 && (
        <div
          aria-label="当前画布状态"
          style={{
            position: 'fixed',
            left: 12,
            bottom: 10,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            color: 'rgba(228, 228, 231, 0.38)',
            fontSize: 11.5,
            fontWeight: 500,
            lineHeight: 1,
            letterSpacing: '0.02em',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            zIndex: 850
          }}
        >
          {statusLabels.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
      )}

      {/* Shortcuts Help Modal */}
      {isHelpOpen && (
        <div
          className="app-no-drag"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(9, 9, 11, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2200
          }}
          onClick={() => setHelpOpen(false)}
        >
          <div
            style={{
              width: 520,
              maxWidth: 'calc(100vw - 32px)',
              maxHeight: 'calc(100vh - 64px)',
              overflowY: 'auto',
              backgroundColor: '#18161e',
              border: '1px solid rgba(72, 66, 86, 0.85)',
              borderRadius: 14,
              boxShadow: '0 24px 48px rgba(0, 0, 0, 0.65)',
              padding: '18px 20px',
              color: '#f4f4f5'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 12,
                marginBottom: 12,
                borderBottom: '1px solid #27272a'
              }}
            >
              <div>
                <div style={{ fontSize: 15, fontWeight: 700 }}>
                  linRef 绘画参考图工具 · 快捷键一览
                </div>
                <div style={{ fontSize: 12, color: '#a1a1aa', marginTop: 2 }}>
                  高频单键工作流，专为数位板与单手键盘操作设计
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#a1a1aa',
                  cursor: 'pointer',
                  padding: 4
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr',
                gap: 7
              }}
            >
              {SHORTCUT_LIST.map((item) => (
                <div
                  key={item.keys}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '6px 10px',
                    backgroundColor: 'rgba(39, 39, 42, 0.5)',
                    borderRadius: 7,
                    fontSize: 12.5
                  }}
                >
                  <span style={{ color: '#d4d4d8' }}>{item.description}</span>
                  <kbd
                    style={{
                      padding: '2px 7px',
                      backgroundColor: '#27272a',
                      border: '1px solid #3f3f46',
                      borderRadius: 5,
                      color: '#c0a0e0',
                      fontFamily: 'monospace',
                      fontSize: 11.5,
                      whiteSpace: 'nowrap',
                      flexShrink: 0
                    }}
                  >
                    {item.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

interface WindowControlButtonProps {
  icon: React.ReactNode;
  title?: string;
  onClick: () => void;
}

const WindowControlButton: React.FC<WindowControlButtonProps> = ({
  icon,
  title,
  onClick
}) => {
  const [hovered, setHovered] = useState(false);

  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: 'flex',
        alignItems: 'center',
        padding: '5px 7px',
        border: 'none',
        borderRadius: 7,
        backgroundColor: hovered ? 'rgba(63, 63, 70, 0.7)' : 'transparent',
        color: '#e4e4e7',
        cursor: 'pointer',
        fontSize: 11.5
      }}
    >
      {icon}
    </button>
  );
};

export default FloatingHud;
