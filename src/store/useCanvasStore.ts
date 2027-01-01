import { useState, useCallback, useRef } from 'react';
import {
  CanvasNode,
  ColorAdjustments,
  DEFAULT_COLOR_ADJUSTMENTS,
  DEFAULT_CROP,
  ImageCanvasNode,
  NormalizedCrop,
  Point,
  TextCanvasNode,
  ViewportState
} from '../types';
import {
  MIN_CROP_SIZE,
  computeUncroppedWorldBox,
  getOrientedDimensions,
  transformCropFlipX,
  transformCropRotateCCW,
  transformCropRotateCW
} from '../utils/imageProcessor';
import { computeFitViewport, computeGridLayout } from '../utils/layoutAndSnap';

const MAX_HISTORY = 50;
const NOTE_FONT_SIZE_STORAGE_KEY = 'linref.noteFontSize';
const MIN_NOTE_FONT_SIZE = 10;
const MAX_NOTE_FONT_SIZE = 64;
const DEFAULT_NOTE_FONT_SIZE = 16;

function clampNoteFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_NOTE_FONT_SIZE;
  return Math.max(MIN_NOTE_FONT_SIZE, Math.min(MAX_NOTE_FONT_SIZE, Math.round(size)));
}

function readPersistedNoteFontSize(): number {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(NOTE_FONT_SIZE_STORAGE_KEY);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return clampNoteFontSize(parsed);
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_NOTE_FONT_SIZE;
}

function writePersistedNoteFontSize(size: number): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(NOTE_FONT_SIZE_STORAGE_KEY, String(size));
    }
  } catch {
    // Ignore storage write errors
  }
}

function cloneNodes(nodes: CanvasNode[]): CanvasNode[] {
  return nodes.map((n) => {
    if (n.type === 'image') {
      return {
        ...n,
        crop: { ...n.crop },
        adjustments: {
          ...n.adjustments,
          curvePoints: n.adjustments.curvePoints.map((p) => ({ ...p }))
        }
      };
    }
    return { ...n };
  });
}

interface HistoryState {
  past: CanvasNode[][];
  present: CanvasNode[];
  future: CanvasNode[][];
  isDirty: boolean;
}

export function useCanvasStore() {
  const [historyState, setHistoryState] = useState<HistoryState>({
    past: [],
    present: [],
    future: [],
    isDirty: false
  });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [croppingNodeId, setCroppingNodeId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [canvasLocked, setCanvasLocked] = useState<boolean>(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);
  const [noteFontSize, setNoteFontSize] = useState<number>(() => readPersistedNoteFontSize());
  const [viewport, setViewport] = useState<ViewportState>({
    x: 0,
    y: 0,
    scale: 1,
    flipHorizontal: false
  });

  const nodes = historyState.present;
  const isDirty = historyState.isDirty;

  const lastColorAdjustmentCommitTimeRef = useRef<number>(0);
  const lastTextCommitTimeRef = useRef<number>(0);

  const setIsDirty = useCallback((value: boolean | ((prev: boolean) => boolean)) => {
    setHistoryState((prev) => {
      const nextDirty = typeof value === 'function' ? value(prev.isDirty) : value;
      if (nextDirty === prev.isDirty) return prev;
      return {
        ...prev,
        isDirty: nextDirty
      };
    });
  }, []);

  const updatePresentOnly = useCallback(
    (updater: (prev: CanvasNode[]) => CanvasNode[], markDirty = false) => {
      setHistoryState((prev) => {
        const nextPresent = updater(prev.present);
        if (nextPresent === prev.present) return prev;
        return {
          ...prev,
          present: nextPresent,
          isDirty: markDirty ? true : prev.isDirty
        };
      });
    },
    []
  );

  const commitWithHistory = useCallback(
    (updater: (prev: CanvasNode[]) => CanvasNode[]) => {
      setHistoryState((prev) => {
        const nextPresent = updater(prev.present);
        if (nextPresent === prev.present) return prev;
        return {
          past: [...prev.past.slice(-(MAX_HISTORY - 1)), cloneNodes(prev.present)],
          present: nextPresent,
          future: [],
          isDirty: true
        };
      });
    },
    []
  );

  const undo = useCallback(() => {
    if (canvasLocked) return;
    setHistoryState((prev) => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1];
      return {
        past: prev.past.slice(0, -1),
        present: cloneNodes(previous),
        future: [cloneNodes(prev.present), ...prev.future],
        isDirty: true
      };
    });
    setCroppingNodeId(null);
  }, [canvasLocked]);

  const redo = useCallback(() => {
    if (canvasLocked) return;
    setHistoryState((prev) => {
      if (prev.future.length === 0) return prev;
      const next = prev.future[0];
      return {
        past: [...prev.past, cloneNodes(prev.present)],
        present: cloneNodes(next),
        future: prev.future.slice(1),
        isDirty: true
      };
    });
    setCroppingNodeId(null);
  }, [canvasLocked]);

  const addImages = useCallback(
    (
      items: Array<{
        name: string;
        src: string;
        naturalWidth: number;
        naturalHeight: number;
      }>,
      dropCenterWorld: Point
    ) => {
      if (canvasLocked || items.length === 0) return;

      const timestamp = Date.now();
      const createdIds = items.map(
        (_, idx) => `img_${timestamp}_${Math.random().toString(36).slice(2, 8)}_${idx}`
      );
      commitWithHistory((prev) => {
        const maxZ = prev.reduce((max, n) => Math.max(max, n.zIndex), 0);
        const cols = Math.ceil(Math.sqrt(items.length));
        const gap = 24;

        const newNodes: ImageCanvasNode[] = items.map((item, idx) => {
          const id = createdIds[idx];

          const maxInitialDim = 420;
          const scale = Math.min(
            1,
            maxInitialDim / Math.max(1, item.naturalWidth, item.naturalHeight)
          );
          const width = Math.max(40, Math.round(item.naturalWidth * scale));
          const height = Math.max(40, Math.round(item.naturalHeight * scale));

          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const x = Math.round(dropCenterWorld.x + (col - (cols - 1) / 2) * (width + gap) - width / 2);
          const y = Math.round(dropCenterWorld.y + row * (height + gap) - height / 2);

          return {
            id,
            type: 'image',
            name: item.name,
            src: item.src,
            naturalWidth: item.naturalWidth,
            naturalHeight: item.naturalHeight,
            x,
            y,
            width,
            height,
            zIndex: maxZ + idx + 1,
            rotation: 0,
            flipX: false,
            crop: { ...DEFAULT_CROP },
            adjustments: {
              ...DEFAULT_COLOR_ADJUSTMENTS,
              curvePoints: DEFAULT_COLOR_ADJUSTMENTS.curvePoints.map((p) => ({ ...p }))
            }
          };
        });

        return [...prev, ...newNodes];
      });

      setSelectedIds(createdIds);
    },
    [canvasLocked, commitWithHistory]
  );

  const addTextNote = useCallback(
    (centerWorld: Point, initialText = '双击编辑便签 / Note') => {
      if (canvasLocked) return;
      const id = `txt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      commitWithHistory((prev) => {
        const maxZ = prev.reduce((max, n) => Math.max(max, n.zIndex), 0);
        const textNode: TextCanvasNode = {
          id,
          type: 'text',
          text: initialText,
          x: Math.round(centerWorld.x - 110),
          y: Math.round(centerWorld.y - 45),
          width: 220,
          height: 90,
          fontSize: noteFontSize,
          color: '#f3f4f6',
          backgroundColor: 'rgba(34, 30, 44, 0.90)',
          zIndex: maxZ + 1
        };
        return [...prev, textNode];
      });

      setSelectedIds([id]);
      setEditingTextId(id);
      return id;
    },
    [canvasLocked, commitWithHistory, noteFontSize]
  );

  const changeGlobalNoteFontSize = useCallback(
    (delta: number) => {
      if (canvasLocked) return;
      const nextSize = clampNoteFontSize(noteFontSize + delta);
      if (nextSize === noteFontSize) return;
      setNoteFontSize(nextSize);
      writePersistedNoteFontSize(nextSize);
      commitWithHistory((prev) =>
        prev.map((node) => {
          if (node.type !== 'text') return node;
          return {
            ...node,
            fontSize: nextSize
          };
        })
      );
    },
    [canvasLocked, commitWithHistory, noteFontSize]
  );

  const updateNodesTransient = useCallback(
    (
      updates: Map<
        string,
        Partial<Pick<CanvasNode, 'x' | 'y' | 'width' | 'height' | 'zIndex'>>
      >
    ) => {
      if (canvasLocked) return;
      updatePresentOnly((prev) =>
        prev.map((node) => {
          const patch = updates.get(node.id);
          if (!patch) return node;
          return { ...node, ...patch };
        })
      );
    },
    [canvasLocked, updatePresentOnly]
  );

  const recordSnapshotForBeforeDrag = useCallback(
    (snapshotBeforeDrag: CanvasNode[]) => {
      if (canvasLocked) return;
      setHistoryState((prev) => ({
        ...prev,
        past: [...prev.past.slice(-(MAX_HISTORY - 1)), cloneNodes(snapshotBeforeDrag)],
        future: [],
        isDirty: true
      }));
    },
    [canvasLocked]
  );

  const deleteSelected = useCallback(() => {
    if (canvasLocked || selectedIds.length === 0) return;
    const toRemove = new Set(selectedIds);
    commitWithHistory((prev) => prev.filter((n) => !toRemove.has(n.id)));
    setSelectedIds([]);
    setCroppingNodeId(null);
    setEditingTextId(null);
  }, [canvasLocked, commitWithHistory, selectedIds]);

  const bringToFront = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      updatePresentOnly((prev) => {
        let maxZ = prev.reduce((m, n) => Math.max(m, n.zIndex), 0);
        return prev.map((n) => (idSet.has(n.id) ? { ...n, zIndex: ++maxZ } : n));
      });
    },
    [updatePresentOnly]
  );

  const sendToBack = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      updatePresentOnly((prev) => {
        let minZ = prev.reduce((m, n) => Math.min(m, n.zIndex), 0);
        return prev.map((n) => (idSet.has(n.id) ? { ...n, zIndex: --minZ } : n));
      });
    },
    [updatePresentOnly]
  );

  const rotateSelected = useCallback(
    (direction: 'cw' | 'ccw') => {
      if (canvasLocked || selectedIds.length === 0) return;
      const idSet = new Set(selectedIds);

      commitWithHistory((prev) =>
        prev.map((node) => {
          if (!idSet.has(node.id) || node.type !== 'image') return node;

          const rotationDelta =
            direction === 'cw'
              ? node.flipX
                ? 270
                : 90
              : node.flipX
              ? 90
              : 270;
          const nextRotation = ((node.rotation + rotationDelta) % 360) as 0 | 90 | 180 | 270;

          const nextCrop =
            direction === 'cw'
              ? transformCropRotateCW(node.crop)
              : transformCropRotateCCW(node.crop);

          const centerX = node.x + node.width / 2;
          const centerY = node.y + node.height / 2;
          const nextWidth = node.height;
          const nextHeight = node.width;

          return {
            ...node,
            rotation: nextRotation,
            crop: nextCrop,
            x: Math.round(centerX - nextWidth / 2),
            y: Math.round(centerY - nextHeight / 2),
            width: nextWidth,
            height: nextHeight
          };
        })
      );
    },
    [canvasLocked, commitWithHistory, selectedIds]
  );

  const flipSelectedHorizontal = useCallback(() => {
    if (canvasLocked || selectedIds.length === 0) return;
    const idSet = new Set(selectedIds);

    commitWithHistory((prev) =>
      prev.map((node) => {
        if (!idSet.has(node.id) || node.type !== 'image') return node;
        return {
          ...node,
          flipX: !node.flipX,
          crop: transformCropFlipX(node.crop)
        };
      })
    );
  }, [canvasLocked, commitWithHistory, selectedIds]);

  const toggleSelectedGrayscale = useCallback(() => {
    if (canvasLocked || selectedIds.length === 0) return;
    const idSet = new Set(selectedIds);

    commitWithHistory((prev) => {
      const selectedImages = prev.filter(
        (n): n is ImageCanvasNode => idSet.has(n.id) && n.type === 'image'
      );
      if (selectedImages.length === 0) return prev;
      const shouldEnable = !selectedImages.every((img) => img.adjustments.grayscale);

      return prev.map((node) => {
        if (!idSet.has(node.id) || node.type !== 'image') return node;
        return {
          ...node,
          adjustments: {
            ...node.adjustments,
            grayscale: shouldEnable
          }
        };
      });
    });
  }, [canvasLocked, commitWithHistory, selectedIds]);

  const updateImageAdjustments = useCallback(
    (
      nodeIds: string[],
      patch: Partial<ColorAdjustments>,
      recordHistory = true
    ) => {
      if (canvasLocked || nodeIds.length === 0) return;
      const idSet = new Set(nodeIds);

      const updater = (prev: CanvasNode[]) =>
        prev.map((node) => {
          if (!idSet.has(node.id) || node.type !== 'image') return node;
          return {
            ...node,
            adjustments: {
              ...node.adjustments,
              ...patch,
              curvePoints: patch.curvePoints
                ? patch.curvePoints.map((p) => ({ ...p }))
                : node.adjustments.curvePoints
            }
          };
        });

      if (recordHistory) {
        const now = Date.now();
        const shouldPushSnapshot = now - lastColorAdjustmentCommitTimeRef.current > 450;
        lastColorAdjustmentCommitTimeRef.current = now;
        if (shouldPushSnapshot) {
          commitWithHistory(updater);
        } else {
          updatePresentOnly(updater, true);
        }
      } else {
        updatePresentOnly(updater, true);
      }
    },
    [canvasLocked, commitWithHistory, updatePresentOnly]
  );

  const resetImageAdjustments = useCallback(
    (nodeIds: string[]) => {
      if (canvasLocked || nodeIds.length === 0) return;
      updateImageAdjustments(
        nodeIds,
        {
          ...DEFAULT_COLOR_ADJUSTMENTS,
          curvePoints: DEFAULT_COLOR_ADJUSTMENTS.curvePoints.map((p) => ({ ...p }))
        },
        true
      );
    },
    [canvasLocked, updateImageAdjustments]
  );

  const applyImageCrop = useCallback(
    (nodeId: string, newCrop: NormalizedCrop) => {
      if (canvasLocked) return;
      commitWithHistory((prev) =>
        prev.map((node) => {
          if (node.id !== nodeId || node.type !== 'image') return node;

          // Calculate the full uncropped world box from current node box + old crop
          const fullBox = computeUncroppedWorldBox(node);

          const nextX = fullBox.x + newCrop.x * fullBox.width;
          const nextY = fullBox.y + newCrop.y * fullBox.height;
          const nextW = Math.max(20, fullBox.width * newCrop.width);
          const nextH = Math.max(20, fullBox.height * newCrop.height);

          return {
            ...node,
            x: Math.round(nextX),
            y: Math.round(nextY),
            width: Math.round(nextW),
            height: Math.round(nextH),
            crop: { ...newCrop }
          };
        })
      );
      setCroppingNodeId(null);
    },
    [canvasLocked, commitWithHistory]
  );

  const resetImageCrop = useCallback(
    (nodeId: string) => {
      if (canvasLocked) return;
      commitWithHistory((prev) =>
        prev.map((node) => {
          if (node.id !== nodeId || node.type !== 'image') return node;
          const oriented = getOrientedDimensions(
            node.naturalWidth,
            node.naturalHeight,
            node.rotation
          );
          const fullWorldWidth = node.width / Math.max(MIN_CROP_SIZE, node.crop.width);
          const aspect = oriented.width / Math.max(1, oriented.height);
          const fullWorldHeight = fullWorldWidth / aspect;

          const centerX = node.x + node.width / 2;
          const centerY = node.y + node.height / 2;

          return {
            ...node,
            x: Math.round(centerX - fullWorldWidth / 2),
            y: Math.round(centerY - fullWorldHeight / 2),
            width: Math.round(fullWorldWidth),
            height: Math.round(fullWorldHeight),
            crop: { ...DEFAULT_CROP }
          };
        })
      );
      setCroppingNodeId(null);
    },
    [canvasLocked, commitWithHistory]
  );

  const updateTextNode = useCallback(
    (
      nodeId: string,
      patch: Partial<Pick<TextCanvasNode, 'text' | 'fontSize' | 'color' | 'backgroundColor' | 'width' | 'height'>>
    ) => {
      if (canvasLocked) return;
      const now = Date.now();
      const shouldPushSnapshot = now - lastTextCommitTimeRef.current > 600;
      lastTextCommitTimeRef.current = now;
      const updater = (prev: CanvasNode[]) =>
        prev.map((node) => {
          if (node.id !== nodeId || node.type !== 'text') return node;
          return { ...node, ...patch };
        });
      if (shouldPushSnapshot) {
        commitWithHistory(updater);
      } else {
        updatePresentOnly(updater, true);
      }
    },
    [canvasLocked, commitWithHistory, updatePresentOnly]
  );

  const packGrid = useCallback(() => {
    if (canvasLocked || nodes.length === 0) return;
    const targetSet =
      selectedIds.length > 1
        ? new Set(selectedIds)
        : new Set(nodes.map((n) => n.id));

    commitWithHistory((prev) => {
      const targetNodes = prev.filter((n) => targetSet.has(n.id));
      const layoutMap = computeGridLayout(targetNodes);
      return prev.map((node) => {
        const box = layoutMap.get(node.id);
        if (!box) return node;
        return {
          ...node,
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height
        };
      });
    });
  }, [canvasLocked, commitWithHistory, nodes, selectedIds]);

  const fitAllToViewport = useCallback(
    (viewportWidth: number, viewportHeight: number) => {
      const nextVp = computeFitViewport(
        nodes,
        viewportWidth,
        viewportHeight,
        12,
        viewport.flipHorizontal
      );
      setViewport(nextVp);
    },
    [nodes, viewport.flipHorizontal]
  );

  const toggleGlobalFlipHorizontal = useCallback(() => {
    setViewport((prev) => ({
      ...prev,
      flipHorizontal: !prev.flipHorizontal
    }));
  }, []);

  const loadProjectState = useCallback(
    (loaded: {
      nodes: CanvasNode[];
      viewport: ViewportState;
      canvasLocked: boolean;
      noteFontSize?: number;
    }) => {
      const resolvedFontSize =
        typeof loaded.noteFontSize === 'number'
          ? clampNoteFontSize(loaded.noteFontSize)
          : readPersistedNoteFontSize();
      setNoteFontSize(resolvedFontSize);
      writePersistedNoteFontSize(resolvedFontSize);
      setHistoryState({
        past: [],
        present: loaded.nodes.map((n) =>
          n.type === 'text' ? { ...n, fontSize: resolvedFontSize } : n
        ),
        future: [],
        isDirty: false
      });
      setViewport({
        ...loaded.viewport,
        flipHorizontal: false
      });
      setCanvasLocked(loaded.canvasLocked);
      setSelectedIds([]);
      setCroppingNodeId(null);
      setEditingTextId(null);
    },
    []
  );

  const clearCanvas = useCallback(() => {
    if (canvasLocked || nodes.length === 0) return;
    commitWithHistory(() => []);
    setSelectedIds([]);
    setCroppingNodeId(null);
    setEditingTextId(null);
  }, [canvasLocked, commitWithHistory, nodes.length]);

  return {
    nodes,
    selectedIds,
    setSelectedIds,
    croppingNodeId,
    setCroppingNodeId,
    editingTextId,
    setEditingTextId,
    canvasLocked,
    setCanvasLocked,
    alwaysOnTop,
    setAlwaysOnTop,
    isDirty,
    setIsDirty,
    noteFontSize,
    changeGlobalNoteFontSize,
    viewport,
    setViewport,
    canUndo: historyState.past.length > 0 && !canvasLocked,
    canRedo: historyState.future.length > 0 && !canvasLocked,
    undo,
    redo,
    addImages,
    addTextNote,
    updateNodesTransient,
    recordSnapshotForBeforeDrag,
    deleteSelected,
    bringToFront,
    sendToBack,
    rotateSelected,
    flipSelectedHorizontal,
    toggleSelectedGrayscale,
    updateImageAdjustments,
    resetImageAdjustments,
    applyImageCrop,
    resetImageCrop,
    updateTextNode,
    packGrid,
    fitAllToViewport,
    toggleGlobalFlipHorizontal,
    loadProjectState,
    clearCanvas,
    cloneNodes
  };
}

export type CanvasStore = ReturnType<typeof useCanvasStore>;
