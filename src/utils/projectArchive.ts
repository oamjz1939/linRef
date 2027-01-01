import JSZip from 'jszip';
import {
  CanvasNode,
  ColorAdjustments,
  CurvePoint,
  DEFAULT_COLOR_ADJUSTMENTS,
  DEFAULT_CROP,
  ImageCanvasNode,
  NormalizedCrop,
  ProjectFileMeta,
  TextCanvasNode,
  ViewportState
} from '../types';
import { MIN_CROP_SIZE } from './imageProcessor';

export interface SkippedProjectNode {
  id: string;
  name: string;
  reason: string;
}

function toFiniteNumber(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function toMinNumber(val: unknown, min: number, fallback: number): number {
  const num = toFiniteNumber(val, fallback);
  return num >= min ? num : fallback;
}

function sanitizeRotation(val: unknown): 0 | 90 | 180 | 270 {
  if (val === 0 || val === 90 || val === 180 || val === 270) {
    return val;
  }
  return 0;
}

function sanitizeCrop(raw: unknown): NormalizedCrop {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CROP };
  }
  const obj = raw as Record<string, unknown>;
  const x = Math.max(0, Math.min(1 - MIN_CROP_SIZE, toFiniteNumber(obj.x, 0)));
  const y = Math.max(0, Math.min(1 - MIN_CROP_SIZE, toFiniteNumber(obj.y, 0)));
  const width = Math.max(MIN_CROP_SIZE, Math.min(1 - x, toFiniteNumber(obj.width, 1)));
  const height = Math.max(MIN_CROP_SIZE, Math.min(1 - y, toFiniteNumber(obj.height, 1)));
  return { x, y, width, height };
}

function sanitizeCurvePoints(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_COLOR_ADJUSTMENTS.curvePoints.map((p) => ({ ...p }));
  }
  const valid: CurvePoint[] = [];
  for (const pt of raw) {
    if (pt && typeof pt === 'object') {
      const p = pt as Record<string, unknown>;
      if (typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y)) {
        valid.push({
          x: Math.max(0, Math.min(255, Math.round(p.x))),
          y: Math.max(0, Math.min(255, Math.round(p.y)))
        });
      }
    }
  }
  return valid.length >= 2
    ? valid
    : DEFAULT_COLOR_ADJUSTMENTS.curvePoints.map((p) => ({ ...p }));
}

function sanitizeAdjustments(raw: unknown): ColorAdjustments {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_COLOR_ADJUSTMENTS,
      curvePoints: DEFAULT_COLOR_ADJUSTMENTS.curvePoints.map((p) => ({ ...p }))
    };
  }
  const obj = raw as Record<string, unknown>;
  return {
    grayscale: Boolean(obj.grayscale),
    brightness: toFiniteNumber(obj.brightness, DEFAULT_COLOR_ADJUSTMENTS.brightness),
    contrast: toFiniteNumber(obj.contrast, DEFAULT_COLOR_ADJUSTMENTS.contrast),
    levelsBlack: toFiniteNumber(obj.levelsBlack, DEFAULT_COLOR_ADJUSTMENTS.levelsBlack),
    levelsWhite: toFiniteNumber(obj.levelsWhite, DEFAULT_COLOR_ADJUSTMENTS.levelsWhite),
    levelsGamma: toMinNumber(obj.levelsGamma, 0.2, DEFAULT_COLOR_ADJUSTMENTS.levelsGamma),
    curvePoints: sanitizeCurvePoints(obj.curvePoints),
    terminatorMode: Boolean(obj.terminatorMode),
    terminatorThreshold: toFiniteNumber(
      obj.terminatorThreshold,
      DEFAULT_COLOR_ADJUSTMENTS.terminatorThreshold
    )
  };
}

function sanitizeViewport(raw: unknown): ViewportState {
  if (!raw || typeof raw !== 'object') {
    return { x: 0, y: 0, scale: 1, flipHorizontal: false };
  }
  const obj = raw as Record<string, unknown>;
  return {
    x: toFiniteNumber(obj.x, 0),
    y: toFiniteNumber(obj.y, 0),
    scale: Math.max(0.05, Math.min(10, toFiniteNumber(obj.scale, 1))),
    flipHorizontal: Boolean(obj.flipHorizontal)
  };
}

export function getExtensionFromMimeType(mimeType: string): string {
  const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
  if (cleanMime.includes('jpeg') || cleanMime.includes('jpg')) return 'jpg';
  if (cleanMime.includes('webp')) return 'webp';
  if (cleanMime.includes('gif')) return 'gif';
  if (cleanMime.includes('svg')) return 'svg';
  if (cleanMime.includes('bmp')) return 'bmp';
  return 'png';
}

/**
 * Modern, robust conversion from image source (data: URL, blob: URL, etc.) to binary Uint8Array.
 * Uses browser-native fetch() for C++ stream processing without V8 string memory limits,
 * with safe base64 decoding fallback.
 */
export async function imageSourceToBytes(
  src: string
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (!src || typeof src !== 'string') {
    throw new Error('Image source is empty or invalid');
  }

  // 1. 优先使用浏览器原生 fetch 流式解析（C++层解析 data: 与 blob: 协议，天然兼容换行符、MIME 复杂参数）
  if (typeof fetch === 'function') {
    try {
      const res = await fetch(src);
      if (res.ok || res.type === 'opaque' || res.status === 0 || res.status === 200) {
        const blob = await res.blob();
        const arrayBuf = await blob.arrayBuffer();
        let mimeType = blob.type;
        if (!mimeType && src.startsWith('data:')) {
          const match = src.slice(5, 50).match(/^([^;]+)/);
          if (match) mimeType = match[1];
        }
        return {
          bytes: new Uint8Array(arrayBuf),
          mimeType: mimeType || 'image/png'
        };
      }
    } catch {
      // fetch 在某些受限环境或特殊协议下失败时，进入下方轻量级回退机制
    }
  }

  // 2. Data URL 轻量级回退机制
  if (src.startsWith('data:')) {
    const commaIndex = src.indexOf(',');
    if (commaIndex !== -1) {
      const metaPart = src.slice(5, commaIndex);
      const dataPart = src.slice(commaIndex + 1);
      const mimeType = metaPart.split(';')[0].trim() || 'image/png';
      const isBase64 = /;base64/i.test(metaPart);

      if (isBase64) {
        if (typeof Buffer !== 'undefined') {
          const buf = Buffer.from(dataPart, 'base64');
          return {
            bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
            mimeType
          };
        }
        const cleaned = dataPart.replace(/[\r\n\s]/g, '');
        const binary = atob(cleaned);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return { bytes, mimeType };
      } else {
        const decoded = decodeURIComponent(dataPart);
        const bytes = new TextEncoder().encode(decoded);
        return { bytes, mimeType };
      }
    }
  }

  throw new Error('Unsupported image source format');
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  if (typeof Buffer !== 'undefined') {
    return `data:${mimeType};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`;
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  const base64 = btoa(binary);
  return `data:${mimeType};base64,${base64}`;
}

/**
 * Serialize the entire project (nodes, images, adjustments, viewport, lock state) into a .lref ZIP archive,
 * returning both the binary payload and any skipped image nodes.
 */
export async function exportProjectToLrefWithReport(
  nodes: CanvasNode[],
  viewport: ViewportState,
  canvasLocked: boolean,
  noteFontSize?: number
): Promise<{ bytes: Uint8Array; skippedNodes: SkippedProjectNode[] }> {
  const zip = new JSZip();
  const imagesFolder = zip.folder('images');

  const metaNodes: ProjectFileMeta['nodes'] = [];
  const skippedNodes: SkippedProjectNode[] = [];

  for (const node of nodes) {
    if (node.type === 'image') {
      try {
        const { bytes, mimeType } = await imageSourceToBytes(node.src);
        const ext = getExtensionFromMimeType(mimeType);
        const filename = `${node.id}.${ext}`;
        const assetPath = `images/${filename}`;
        imagesFolder?.file(filename, bytes, { compression: 'STORE' });

        const { src: _unusedSrc, ...rest } = node;
        metaNodes.push({
          ...rest,
          assetPath,
          mimeType
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.warn(`[projectArchive] 导出图片节点 ${node.id} 失败，已跳过该图片:`, err);
        skippedNodes.push({
          id: node.id,
          name: node.name || node.id,
          reason
        });
      }
    } else {
      metaNodes.push({ ...node });
    }
  }

  const now = new Date().toISOString();
  const meta: ProjectFileMeta = {
    version: '1.5.8',
    createdAt: now,
    updatedAt: now,
    viewport,
    canvasLocked,
    ...(typeof noteFontSize === 'number' ? { noteFontSize } : {}),
    nodes: metaNodes
  };

  zip.file('meta.json', JSON.stringify(meta, null, 2), {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
  const bytes = await zip.generateAsync({
    type: 'uint8array'
  });
  return { bytes, skippedNodes };
}

/**
 * Serialize the entire project (nodes, images, adjustments, viewport, lock state) into a .lref ZIP archive.
 */
export async function exportProjectToLref(
  nodes: CanvasNode[],
  viewport: ViewportState,
  canvasLocked: boolean,
  noteFontSize?: number
): Promise<Uint8Array> {
  const { bytes } = await exportProjectToLrefWithReport(
    nodes,
    viewport,
    canvasLocked,
    noteFontSize
  );
  return bytes;
}

/**
 * Parse a .lref ZIP archive back into live CanvasNodes and ViewportState.
 */
export async function importProjectFromLref(
  data: ArrayBuffer | Uint8Array | Blob
): Promise<{
  nodes: CanvasNode[];
  viewport: ViewportState;
  canvasLocked: boolean;
  noteFontSize?: number;
  skippedNodes: SkippedProjectNode[];
}> {
  const zip = await JSZip.loadAsync(data);
  const metaFile = zip.file('meta.json');
  if (!metaFile) {
    throw new Error('Invalid .lref file: missing meta.json');
  }

  const metaText = await metaFile.async('string');
  let parsedMeta: unknown;
  try {
    parsedMeta = JSON.parse(metaText);
  } catch {
    throw new Error('Invalid .lref file: corrupted meta.json');
  }

  if (!parsedMeta || typeof parsedMeta !== 'object') {
    throw new Error('Invalid .lref file: meta.json must be an object');
  }

  const metaRecord = parsedMeta as Record<string, unknown>;
  if (!Array.isArray(metaRecord.nodes)) {
    throw new Error('Invalid .lref file: missing nodes array');
  }

  const nodes: CanvasNode[] = [];
  const skippedNodes: SkippedProjectNode[] = [];

  for (let idx = 0; idx < metaRecord.nodes.length; idx++) {
    const rawItem = metaRecord.nodes[idx];
    if (!rawItem || typeof rawItem !== 'object') {
      skippedNodes.push({
        id: `node_${idx}`,
        name: `节点 #${idx + 1}`,
        reason: '节点数据结构无效'
      });
      continue;
    }

    const item = rawItem as Record<string, unknown>;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id : `node_${idx}`;

    if (item.type === 'image') {
      const name = typeof item.name === 'string' && item.name.trim() ? item.name : id;
      const assetPath = typeof item.assetPath === 'string' ? item.assetPath : '';
      if (!assetPath) {
        skippedNodes.push({ id, name, reason: '缺少图片资源路径' });
        continue;
      }
      const imgFile = zip.file(assetPath);
      if (!imgFile) {
        skippedNodes.push({ id, name, reason: `未找到资源文件 ${assetPath}` });
        continue;
      }

      try {
        const bytes = await imgFile.async('uint8array');
        const mimeType =
          typeof item.mimeType === 'string' && item.mimeType.trim()
            ? item.mimeType
            : 'image/png';
        const src = bytesToDataUrl(bytes, mimeType);

        const imageNode: ImageCanvasNode = {
          id,
          type: 'image',
          name,
          src,
          naturalWidth: toMinNumber(item.naturalWidth, 1, 240),
          naturalHeight: toMinNumber(item.naturalHeight, 1, 240),
          x: toFiniteNumber(item.x, 0),
          y: toFiniteNumber(item.y, 0),
          width: toMinNumber(item.width, 20, 240),
          height: toMinNumber(item.height, 20, 240),
          zIndex: toFiniteNumber(item.zIndex, idx + 1),
          rotation: sanitizeRotation(item.rotation),
          flipX: Boolean(item.flipX),
          crop: sanitizeCrop(item.crop),
          adjustments: sanitizeAdjustments(item.adjustments)
        };
        nodes.push(imageNode);
      } catch (err) {
        skippedNodes.push({
          id,
          name,
          reason: err instanceof Error ? err.message : String(err)
        });
      }
    } else if (item.type === 'text') {
      const textNode: TextCanvasNode = {
        id,
        type: 'text',
        text: typeof item.text === 'string' ? item.text : '',
        x: toFiniteNumber(item.x, 0),
        y: toFiniteNumber(item.y, 0),
        width: toMinNumber(item.width, 20, 220),
        height: toMinNumber(item.height, 20, 90),
        fontSize: toMinNumber(item.fontSize, 10, 16),
        color: typeof item.color === 'string' && item.color ? item.color : '#f3f4f6',
        backgroundColor:
          typeof item.backgroundColor === 'string' && item.backgroundColor
            ? item.backgroundColor
            : 'rgba(34, 30, 44, 0.90)',
        zIndex: toFiniteNumber(item.zIndex, idx + 1)
      };
      nodes.push(textNode);
    } else {
      skippedNodes.push({
        id,
        name: id,
        reason: `未知节点类型: ${String(item.type)}`
      });
    }
  }

  return {
    nodes,
    viewport: sanitizeViewport(metaRecord.viewport),
    canvasLocked: Boolean(metaRecord.canvasLocked),
    noteFontSize:
      typeof metaRecord.noteFontSize === 'number' && Number.isFinite(metaRecord.noteFontSize)
        ? metaRecord.noteFontSize
        : undefined,
    skippedNodes
  };
}
