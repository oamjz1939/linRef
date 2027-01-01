import {
  CanvasNode,
  DEFAULT_CROP,
  ImageCanvasNode,
  TextCanvasNode
} from '../types';
import {
  getOrientedDimensions,
  renderProcessedImage
} from './imageProcessor';

export const EXPORT_BACKGROUND_COLOR = '#16151b';
export const DEFAULT_EXPORT_PADDING = 0;
export const MAX_EXPORT_CANVAS_SIDE = 16384;
export const MAX_EXPORT_CANVAS_PIXELS = 200_000_000;

/**
 * 从工程文件路径或名称中提取项目名称（不含 .lref 扩展名），为空时回退为 untitled。
 */
export function extractProjectName(projectPathOrName?: string): string {
  if (!projectPathOrName) return 'untitled';
  const trimmed = projectPathOrName.trim();
  if (!trimmed) return 'untitled';
  const segments = trimmed.split(/[\\/]/).filter(Boolean);
  const baseName = segments[segments.length - 1] || '';
  const withoutExt = baseName.replace(/\.lref$/i, '').trim();
  const sanitized = withoutExt.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return sanitized || 'untitled';
}

/**
 * 按项目名称和本地精确时间生成默认导出文件名（如 myProject_2026-12-12_10-37-01.png）。
 */
export function formatExportPngFilename(
  date: Date = new Date(),
  projectPathOrName?: string
): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  const seconds = pad2(date.getSeconds());
  const projectName = extractProjectName(projectPathOrName);
  return `${projectName}_${year}-${month}-${day}_${hours}-${minutes}-${seconds}.png`;
}

export interface ExportLayout {
  worldX: number;
  worldY: number;
  worldWidth: number;
  worldHeight: number;
  desiredScale: number;
  scale: number;
  outputWidth: number;
  outputHeight: number;
  clamped: boolean;
}

export interface ExportCanvasOptions {
  backgroundColor?: string;
  padding?: number;
  maxSide?: number;
  maxPixels?: number;
}

export interface ExportCanvasResult {
  bytes: Uint8Array;
  width: number;
  height: number;
  clamped: boolean;
}

/**
 * 计算画布全部内容的最小外接矩形与无损清晰度导出倍率。
 * 保证每张图片在导出结果中不低于其剪裁后的原图像素清晰度，
 * 并在超出浏览器 Canvas 安全尺寸上限时自动等比限幅。
 */
export function computeExportLayout(
  nodes: CanvasNode[],
  options?: Pick<ExportCanvasOptions, 'padding' | 'maxSide' | 'maxPixels'>
): ExportLayout | null {
  if (!nodes || nodes.length === 0) {
    return null;
  }

  const padding = options?.padding ?? DEFAULT_EXPORT_PADDING;
  const maxSide = options?.maxSide ?? MAX_EXPORT_CANVAS_SIDE;
  const maxPixels = options?.maxPixels ?? MAX_EXPORT_CANVAS_PIXELS;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  let hasImageNode = false;
  let maxImageDensity = 1;

  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);

    if (node.type === 'image') {
      hasImageNode = true;
      const { width: orientedW, height: orientedH } = getOrientedDimensions(
        Math.max(1, node.naturalWidth),
        Math.max(1, node.naturalHeight),
        node.rotation
      );
      const crop = node.crop || DEFAULT_CROP;
      const croppedNatW = Math.max(1, crop.width * orientedW);
      const croppedNatH = Math.max(1, crop.height * orientedH);
      const densityX = croppedNatW / Math.max(1, node.width);
      const densityY = croppedNatH / Math.max(1, node.height);
      const nodeDensity = Math.max(densityX, densityY);
      if (nodeDensity > maxImageDensity) {
        maxImageDensity = nodeDensity;
      }
    }
  }

  const worldX = minX - padding;
  const worldY = minY - padding;
  const worldWidth = Math.max(1, maxX - minX + padding * 2);
  const worldHeight = Math.max(1, maxY - minY + padding * 2);

  // 纯便签画布默认使用 2x 清晰度渲染文字；包含图片时按最高原图像素密度反推
  const desiredScale = hasImageNode ? Math.max(1, maxImageDensity) : 2;

  let scale = desiredScale;
  const rawW = worldWidth * scale;
  const rawH = worldHeight * scale;

  if (rawW > maxSide || rawH > maxSide) {
    const sideFactor = Math.min(maxSide / rawW, maxSide / rawH);
    scale *= sideFactor;
  }

  const area = worldWidth * scale * (worldHeight * scale);
  if (area > maxPixels) {
    scale *= Math.sqrt(maxPixels / area);
  }

  const clamped = scale < desiredScale - 1e-6;
  const outputWidth = Math.max(1, Math.round(worldWidth * scale));
  const outputHeight = Math.max(1, Math.round(worldHeight * scale));

  return {
    worldX,
    worldY,
    worldWidth,
    worldHeight,
    desiredScale,
    scale,
    outputWidth,
    outputHeight,
    clamped
  };
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push('');
      continue;
    }

    let currentLine = '';
    for (const char of para) {
      const testLine = currentLine + char;
      if (ctx.measureText(testLine).width > maxWidth && currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = char;
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
  }

  return lines;
}

function drawTextNoteNode(
  ctx: CanvasRenderingContext2D,
  node: TextCanvasNode
): void {
  ctx.save();

  drawRoundedRectPath(ctx, node.x, node.y, node.width, node.height, 8);
  ctx.fillStyle = node.backgroundColor || 'rgba(34, 30, 44, 0.90)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const textX = node.x + 12;
  const textY = node.y + 10;
  const textW = Math.max(20, node.width - 24);
  const textH = Math.max(20, node.height - 20);
  const fontSize = node.fontSize || 16;
  const lineHeight = fontSize * 1.4;

  ctx.beginPath();
  ctx.rect(textX, textY, textW, textH);
  ctx.clip();

  ctx.font = `${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
  ctx.fillStyle = node.color || '#f3f4f6';
  ctx.textBaseline = 'top';

  const lines = wrapTextLines(ctx, node.text || '', textW);
  for (let i = 0; i < lines.length; i++) {
    const lineY = textY + i * lineHeight;
    if (lineY > textY + textH) break;
    ctx.fillText(lines[i], textX, lineY);
  }

  ctx.restore();
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('画布导出 PNG 失败'));
      }
    }, 'image/png');
  });
}

/**
 * 将当前画布上的全部节点渲染为一张无损 PNG 字节数组。
 */
export async function exportCanvasToPngBytes(
  nodes: CanvasNode[],
  options?: ExportCanvasOptions
): Promise<ExportCanvasResult> {
  const layout = computeExportLayout(nodes, options);
  if (!layout) {
    throw new Error('画布为空，没有可导出的内容');
  }

  const canvas = document.createElement('canvas');
  canvas.width = layout.outputWidth;
  canvas.height = layout.outputHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法创建画布渲染上下文');
  }

  // 填充与界面一致的深色背景
  ctx.fillStyle = options?.backgroundColor ?? EXPORT_BACKGROUND_COLOR;
  ctx.fillRect(0, 0, layout.outputWidth, layout.outputHeight);

  ctx.save();
  ctx.scale(layout.scale, layout.scale);
  ctx.translate(-layout.worldX, -layout.worldY);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const sortedNodes = [...nodes].sort((a, b) => a.zIndex - b.zIndex);

  for (const node of sortedNodes) {
    if (node.type === 'image') {
      const img = await loadImageElement((node as ImageCanvasNode).src);
      const processedCanvas = renderProcessedImage(img, node);
      ctx.drawImage(processedCanvas, node.x, node.y, node.width, node.height);
    } else if (node.type === 'text') {
      drawTextNoteNode(ctx, node);
    }
  }

  ctx.restore();

  const blob = await canvasToPngBlob(canvas);
  const buffer = await blob.arrayBuffer();

  return {
    bytes: new Uint8Array(buffer),
    width: layout.outputWidth,
    height: layout.outputHeight,
    clamped: layout.clamped
  };
}
