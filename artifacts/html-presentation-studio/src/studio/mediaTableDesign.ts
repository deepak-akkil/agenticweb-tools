export type CropAspect = 'original' | 'square' | 'landscape' | 'portrait';
export type ImageMask = 'none' | 'circle' | 'rounded' | 'diamond';
export type TableGrid = { rows: number; columns: number; merged: boolean; rectangular: boolean };
export type LockAwareElement = { closest: (selector: string) => unknown };

export function closestTableForSelection<T extends { matches: (selector: string) => boolean; closest: (selector: string) => T | null }>(
  element: T | null,
) {
  if (!element) return null;
  return element.matches('table') ? element : element.closest('table');
}

export function isDesignElementLocked(element: LockAwareElement | null) {
  return !!element?.closest('[data-studio-locked="true"]');
}

export function assertDesignElementUnlocked(element: LockAwareElement | null, subject: string) {
  if (isDesignElementLocked(element)) {
    throw new Error(`Cannot edit this locked ${subject}. Unlock it before making design changes.`);
  }
}

type ImageAssetFiles = Record<string, { blob: Blob }>;

function normalizeProjectPath(path: string) {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, '/').replace(/^\/+/, '').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function resolveAssetPath(page: string, relative: string) {
  const sourcePath = page.replace(/::\d+$/, '');
  const rooted = relative.startsWith('/');
  const base = rooted ? [] : sourcePath.replace(/\\/g, '/').split('/').slice(0, -1);
  return normalizeProjectPath([...base, relative].join('/'));
}

export function resolveImageReference(src: string, page: string, files: ImageAssetFiles) {
  const value = src.trim();
  if (!value) return { error: 'The selected image has no source URL.' } as const;
  if (/^(?:data:|blob:|[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) {
    return { source: value } as const;
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(value.split(/[?#]/, 1)[0]);
  } catch {
    return { error: 'The image source contains invalid URL encoding.' } as const;
  }
  const path = resolveAssetPath(page, pathname);
  const file = files[path];
  if (!file) return { error: `Project image not found: ${path}.` } as const;
  return { blob: file.blob, path } as const;
}

export function cropAspectRatio(aspect: CropAspect, frameWidth: number, frameHeight: number) {
  if (aspect === 'square') return 1;
  if (aspect === 'landscape') return 16 / 9;
  if (aspect === 'portrait') return 3 / 4;
  const width = Number.isFinite(frameWidth) && frameWidth > 0 ? frameWidth : 1;
  const height = Number.isFinite(frameHeight) && frameHeight > 0 ? frameHeight : 1;
  return width / height;
}

export function cropInsets(frameWidth: number, frameHeight: number, aspect: CropAspect) {
  const width = Number.isFinite(frameWidth) && frameWidth > 0 ? frameWidth : 1;
  const height = Number.isFinite(frameHeight) && frameHeight > 0 ? frameHeight : 1;
  if (aspect === 'original') return { top: 0, right: 0, bottom: 0, left: 0 };

  const frameRatio = width / height;
  const targetRatio = cropAspectRatio(aspect, width, height);
  if (targetRatio > frameRatio) {
    const inset = Math.max(0, (1 - frameRatio / targetRatio) * 50);
    return { top: inset, right: 0, bottom: inset, left: 0 };
  }
  const inset = Math.max(0, (1 - targetRatio / frameRatio) * 50);
  return { top: 0, right: inset, bottom: 0, left: inset };
}

function percent(value: number) {
  return `${Number(value.toFixed(4))}%`;
}

export function cropClipPath(
  frameWidth: number,
  frameHeight: number,
  aspect: CropAspect,
  mask: ImageMask,
) {
  const { top, right, bottom, left } = cropInsets(frameWidth, frameHeight, aspect);
  if (mask === 'diamond') {
    const x1 = left;
    const x2 = 100 - right;
    const y1 = top;
    const y2 = 100 - bottom;
    return `polygon(${percent((x1 + x2) / 2)} ${percent(y1)}, ${percent(x2)} ${percent((y1 + y2) / 2)}, ${percent((x1 + x2) / 2)} ${percent(y2)}, ${percent(x1)} ${percent((y1 + y2) / 2)})`;
  }
  if (mask === 'circle') {
    const leftPx = frameWidth * left / 100;
    const rightPx = frameWidth * right / 100;
    const topPx = frameHeight * top / 100;
    const bottomPx = frameHeight * bottom / 100;
    const cropWidth = Math.max(0, frameWidth - leftPx - rightPx);
    const cropHeight = Math.max(0, frameHeight - topPx - bottomPx);
    const radius = Math.min(cropWidth, cropHeight) / 2;
    const centerX = left + (100 - left - right) / 2;
    const centerY = top + (100 - top - bottom) / 2;
    return `circle(${Number(radius.toFixed(4))}px at ${percent(centerX)} ${percent(centerY)})`;
  }
  const inset = `inset(${percent(top)} ${percent(right)} ${percent(bottom)} ${percent(left)}`;
  if (mask === 'rounded') return `${inset} round 14px)`;
  return `${inset})`;
}

export function validateTableDimensions(rows: number, columns: number) {
  if (!Number.isInteger(rows) || rows < 1 || rows > 30) {
    throw new Error('Table rows must be a whole number between 1 and 30.');
  }
  if (!Number.isInteger(columns) || columns < 1 || columns > 30) {
    throw new Error('Table columns must be a whole number between 1 and 30.');
  }
  return { rows, columns };
}

export function inspectTableGrid(
  rows: Array<{ cells: Array<{ colSpan?: number; rowSpan?: number }> }>,
): TableGrid {
  const columns = rows[0]?.cells.length || 0;
  return {
    rows: rows.length,
    columns,
    rectangular: rows.length > 0 && columns > 0 && rows.every(row => row.cells.length === columns),
    merged: rows.some(row => row.cells.some(cell =>
      (cell.colSpan !== undefined && Number(cell.colSpan) !== 1)
      || (cell.rowSpan !== undefined && Number(cell.rowSpan) !== 1))),
  };
}

export function assertSafeTableGrid(grid: TableGrid, action = 'change this table') {
  if (grid.merged) {
    throw new Error(`Cannot ${action}: this imported table contains merged cells.`);
  }
  if (!grid.rectangular) {
    throw new Error(`Cannot ${action}: this table has an uneven row or column structure.`);
  }
}

export function assertTableCanChange(grid: TableGrid, action: 'add row' | 'add column' | 'delete row' | 'delete column') {
  assertSafeTableGrid(grid, action);
  if (action === 'delete row' && grid.rows <= 1) throw new Error('A table must keep at least one row.');
  if (action === 'delete column' && grid.columns <= 1) throw new Error('A table must keep at least one column.');
  if (action === 'add row' && grid.rows >= 30) throw new Error('A table cannot contain more than 30 rows.');
  if (action === 'add column' && grid.columns >= 30) throw new Error('A table cannot contain more than 30 columns.');
}