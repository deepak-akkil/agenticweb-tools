import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { DesignToolsApi } from './designToolsApi';
import { getAtPath, pageParts, parseHtml } from './preview';
import { readEmbeddedSlides } from './embeddedSlides';
import { insertionPointAfter } from './insertionPoint';
import {
  assertDesignElementUnlocked, assertSafeTableGrid, assertTableCanChange, closestTableForSelection, cropAspectRatio,
  cropClipPath, inspectTableGrid, isDesignElementLocked,
  resolveImageReference, validateTableDimensions, type CropAspect, type ImageMask, type TableGrid,
} from './mediaTableDesign';
import './mediaTableDesign.css';

type Props = { api: DesignToolsApi };
type ImageDesign = { aspect: CropAspect; mask: ImageMask; position: { x: number; y: number } };
type CropDrag = {
  pointerId: number; x: number; y: number; width: number; height: number;
  originX: number; originY: number; moved: boolean;
};

const aspectChoices: Array<{ value: CropAspect; label: string }> = [
  { value: 'original', label: 'Original' },
  { value: 'square', label: 'Square' },
  { value: 'landscape', label: 'Landscape' },
  { value: 'portrait', label: 'Portrait' },
];
const maskChoices: Array<{ value: ImageMask; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'circle', label: 'Circle' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'diamond', label: 'Diamond' },
];
const defaultTableAppearance = {
  border: '#c9c3bd', borderWidth: 1, padding: 8, textColor: '#28252a', headerBackground: '#f2e9e1',
};

function colorInputValue(value: string | undefined, fallback: string) {
  if (!value) return fallback;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const rgb = value.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
  if (!rgb) return fallback;
  return `#${rgb.slice(1, 4).map(channel => Number(channel).toString(16).padStart(2, '0')).join('')}`;
}

function sourceDocument(files: DesignToolsApi['files'], page: string) {
  const { path, index } = pageParts(page);
  const source = files[path]?.text || '';
  const embedded = index === null ? null : readEmbeddedSlides(source);
  const html = embedded ? embedded.slides[index!]?.html || '' : source;
  return { path, doc: parseHtml(html) };
}

function selectedElement(api: DesignToolsApi, doc?: Document) {
  if (!api.activePage || !api.selected) return null;
  const source = doc || sourceDocument(api.files, api.activePage).doc;
  const element = getAtPath(source, api.selected.path);
  return element && element.tagName.toLowerCase() === api.selected.tag.toLowerCase() ? element : null;
}

function positionOfCell(table: HTMLTableElement | null, cell: Element | null) {
  if (!table || !cell || !table.contains(cell)) return null;
  const row = cell.closest('tr');
  const tableCell = cell.closest('td,th') as HTMLTableCellElement | null;
  if (!row || !tableCell || tableCell.closest('table') !== table) return null;
  return { row: row.rowIndex, column: tableCell.cellIndex };
}

function firstSourceFromSrcset(value: string) {
  const trimmed = value.trim();
  if (/^data:/i.test(trimmed)) return trimmed.split(/\s+/, 1)[0].replace(/,$/, '');
  return trimmed.split(/[,\s]/, 1)[0] || '';
}

function sourceImage(element: Element | null) {
  if (!element || element.tagName.toLowerCase() !== 'img') return null;
  const image = element as HTMLImageElement;
  const src = image.getAttribute('src') || image.getAttribute('data-src') || firstSourceFromSrcset(image.getAttribute('srcset') || '');
  return {
    src,
    aspect: (image.dataset.studioCropAspect as CropAspect) || 'original',
    mask: (image.dataset.studioCropMask as ImageMask) || 'none',
    originalStyles: {
      clipPath: image.style.getPropertyValue('clip-path'),
      clipPathPriority: image.style.getPropertyPriority('clip-path'),
      objectFit: image.style.getPropertyValue('object-fit'),
      objectFitPriority: image.style.getPropertyPriority('object-fit'),
      objectPosition: image.style.getPropertyValue('object-position'),
      objectPositionPriority: image.style.getPropertyPriority('object-position'),
    },
  };
}

function parsePosition(value: string | undefined): { x: number; y: number } {
  const number = (part: string | undefined, axis: 'x' | 'y', fallback: number) => {
    if (!part) return fallback;
    if (part === 'left') return axis === 'x' ? 0 : fallback;
    if (part === 'right') return axis === 'x' ? 100 : fallback;
    if (part === 'top') return axis === 'y' ? 0 : fallback;
    if (part === 'bottom') return axis === 'y' ? 100 : fallback;
    if (part === 'center') return 50;
    const parsed = Number.parseFloat(part);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : fallback;
  };
  const parts = (value || '50% 50%').trim().split(/\s+/);
  if (parts.length === 1) {
    return parts[0] === 'top' || parts[0] === 'bottom'
      ? { x: 50, y: number(parts[0], 'y', 50) }
      : { x: number(parts[0], 'x', 50), y: 50 };
  }
  const verticalFirst = ['top', 'bottom'].includes(parts[0]) && ['left', 'right'].includes(parts[1]);
  return verticalFirst
    ? { x: number(parts[1], 'x', 50), y: number(parts[0], 'y', 50) }
    : { x: number(parts[0], 'x', 50), y: number(parts[1], 'y', 50) };
}

function frameDimensions(api: DesignToolsApi) {
  const styles = api.selected?.styles || {};
  const width = Number.parseFloat(styles.__computedWidth || styles.width || '');
  const height = Number.parseFloat(styles.__computedHeight || styles.height || '');
  return {
    width: Number.isFinite(width) && width > 0 ? width : 1,
    height: Number.isFinite(height) && height > 0 ? height : 1,
  };
}

function saveImageDesign(
  api: DesignToolsApi,
  aspect: CropAspect,
  mask: ImageMask,
  position?: { x: number; y: number },
  sourceOriginalStyles?: Record<string, string>,
) {
  const selection = api.selected;
  if (!selection || !api.activePage) return;
  const dimensions = frameDimensions(api);
  try {
    api.editActive(doc => {
      const element = getAtPath(doc, selection.path) as HTMLImageElement | null;
      if (!element || element.tagName.toLowerCase() !== 'img') throw new Error('Select an image before applying crop or mask settings.');
      assertDesignElementUnlocked(element, 'image');
      let original: Record<string, string> = {};
      try {
        original = JSON.parse(element.dataset.studioCropOriginal || '{}');
      } catch {
        original = {};
      }
      if (!element.hasAttribute('data-studio-crop-original')) {
        original = sourceOriginalStyles || {
          clipPath: element.style.getPropertyValue('clip-path'),
          clipPathPriority: element.style.getPropertyPriority('clip-path'),
          objectFit: element.style.getPropertyValue('object-fit'),
          objectFitPriority: element.style.getPropertyPriority('object-fit'),
          objectPosition: element.style.getPropertyValue('object-position'),
          objectPositionPriority: element.style.getPropertyPriority('object-position'),
        };
        element.dataset.studioCropOriginal = JSON.stringify(original);
      }

      const isReset = aspect === 'original' && mask === 'none';
      if (isReset) {
        const restore = (name: string, value: string, priority: string) => {
          if (value) element.style.setProperty(name, value, priority);
          else element.style.removeProperty(name);
        };
        restore('clip-path', original.clipPath || '', original.clipPathPriority || '');
        restore('object-fit', original.objectFit || '', original.objectFitPriority || '');
        restore('object-position', original.objectPosition || '', original.objectPositionPriority || '');
        delete element.dataset.studioCropOriginal;
        delete element.dataset.studioCropAspect;
        delete element.dataset.studioCropMask;
        return;
      }

      element.dataset.studioCropAspect = aspect;
      element.dataset.studioCropMask = mask;
      element.style.setProperty('object-fit', 'cover');
      if (position) element.style.setProperty('object-position', `${position.x}% ${position.y}%`);
      else if (!element.style.getPropertyValue('object-position')) element.style.setProperty('object-position', '50% 50%');
      element.style.setProperty('clip-path', cropClipPath(dimensions.width, dimensions.height, aspect, mask));
    }, 'Update image crop and mask');
  } catch (error) {
    api.status(error instanceof Error ? error.message : 'Image crop could not be updated.');
  }
}

function clearImageCrop(api: DesignToolsApi, originalStyles: Record<string, string>) {
  const selection = api.selected;
  if (!selection || !api.activePage) return;
  try {
    api.editActive(doc => {
      const element = getAtPath(doc, selection.path) as HTMLImageElement | null;
      if (!element || element.tagName.toLowerCase() !== 'img') throw new Error('Select an image before clearing its crop.');
      assertDesignElementUnlocked(element, 'image');
      let restore = originalStyles;
      try {
        if (element.dataset.studioCropOriginal) restore = JSON.parse(element.dataset.studioCropOriginal);
      } catch {
        // The original source styles remain a safe reset target if metadata is malformed.
      }
      const apply = (name: string, value: string, priority: string) => {
        if (value) element.style.setProperty(name, value, priority);
        else element.style.removeProperty(name);
      };
      apply('clip-path', restore.clipPath || '', restore.clipPathPriority || '');
      apply('object-fit', restore.objectFit || '', restore.objectFitPriority || '');
      apply('object-position', restore.objectPosition || '', restore.objectPositionPriority || '');
      delete element.dataset.studioCropOriginal;
      delete element.dataset.studioCropAspect;
      delete element.dataset.studioCropMask;
    }, 'Clear image crop');
  } catch (error) {
    api.status(error instanceof Error ? error.message : 'The image crop could not be cleared.');
  }
}

function tableRows(table: HTMLTableElement) {
  return Array.from(table.rows);
}

function getGrid(table: HTMLTableElement): TableGrid {
  return inspectTableGrid(tableRows(table).map(row => ({
    cells: Array.from(row.cells).map(cell => ({ colSpan: cell.colSpan, rowSpan: cell.rowSpan })),
  })));
}

function tableForEdit(doc: Document, selectionPath: number[] | undefined, preferredIndex: number | null) {
  const selected = selectionPath ? getAtPath(doc, selectionPath) : null;
  const selectedTable = selected?.matches('table') ? selected : selected?.closest('table');
  const table = preferredIndex === null
    ? selectedTable || doc.querySelector('table[data-studio-editor-selected]')
    : doc.querySelectorAll('table').item(preferredIndex);
  if (!table || table.tagName.toLowerCase() !== 'table') throw new Error('Select a table or cell before editing table design.');
  if (selected && selectedTable === table) assertDesignElementUnlocked(selected, 'table');
  assertDesignElementUnlocked(table, 'table');
  doc.querySelectorAll('table[data-studio-editor-selected]').forEach(other => {
    if (other !== table) other.removeAttribute('data-studio-editor-selected');
  });
  table.setAttribute('data-studio-editor-selected', '');
  return table as HTMLTableElement;
}

function runTableEdit(api: DesignToolsApi, label: string, tableIndex: number | null, edit: (table: HTMLTableElement) => void) {
  const selection = api.selected;
  if (!api.activePage || tableIndex === null) return false;
  try {
    api.editActive(doc => edit(tableForEdit(doc, selection?.path, tableIndex)), label);
    return true;
  } catch (error) {
    api.status(error instanceof Error ? error.message : 'The table could not be edited.');
    return false;
  }
}

function makeTable(doc: Document, rows: number, columns: number) {
  const dimensions = validateTableDimensions(rows, columns);
  const table = doc.createElement('table');
  table.dataset.studioEditorSelected = '';
  table.style.borderCollapse = 'collapse';
  table.style.width = '100%';
  for (let rowIndex = 0; rowIndex < dimensions.rows; rowIndex++) {
    const row = table.insertRow();
    for (let columnIndex = 0; columnIndex < dimensions.columns; columnIndex++) {
      const cell = doc.createElement(rowIndex === 0 ? 'th' : 'td');
      cell.style.border = '1px solid #c9c3bd';
      cell.style.padding = '8px';
      if (rowIndex === 0) cell.style.backgroundColor = '#f2e9e1';
      row.append(cell);
    }
  }
  return table;
}

function replaceCellTag(cell: HTMLTableCellElement, tagName: 'td' | 'th') {
  if (cell.tagName.toLowerCase() === tagName) return cell;
  const replacement = cell.ownerDocument.createElement(tagName);
  for (const attribute of Array.from(cell.attributes)) replacement.setAttribute(attribute.name, attribute.value);
  while (cell.firstChild) replacement.append(cell.firstChild);
  cell.replaceWith(replacement);
  return replacement;
}

function assertTableStructure(table: HTMLTableElement, action: 'add row' | 'add column' | 'delete row' | 'delete column') {
  const grid = getGrid(table);
  assertTableCanChange(grid, action);
  return grid;
}

function changeHeader(table: HTMLTableElement, enabled: boolean, background: string) {
  const grid = getGrid(table);
  assertSafeTableGrid(grid, 'toggle the header row');
  const firstRow = tableRows(table)[0];
  if (!firstRow) throw new Error('The table has no header row to change.');
  for (const cell of Array.from(firstRow.cells)) {
    const replacement = replaceCellTag(cell, enabled ? 'th' : 'td');
    if (enabled) {
      if (!replacement.hasAttribute('data-studio-table-original-background')) {
        replacement.dataset.studioTableOriginalBackground = replacement.style.backgroundColor;
      }
      replacement.style.backgroundColor = background;
    } else if (replacement.hasAttribute('data-studio-table-original-background')) {
      const previous = replacement.dataset.studioTableOriginalBackground || '';
      if (previous) replacement.style.backgroundColor = previous;
      else replacement.style.removeProperty('background-color');
      delete replacement.dataset.studioTableOriginalBackground;
    }
  }
}

function applyTableAppearance(
  table: HTMLTableElement,
  settings: { border: string; borderWidth: number; padding: number; textColor: string; headerBackground: string },
) {
  const borderWidth = Math.max(0, Math.min(8, settings.borderWidth));
  const padding = Math.max(0, Math.min(40, settings.padding));
  table.style.borderCollapse = 'collapse';
  for (const row of tableRows(table)) {
    for (const cell of Array.from(row.cells)) {
      cell.style.border = `${borderWidth}px solid ${settings.border}`;
      cell.style.padding = `${padding}px`;
      cell.style.color = settings.textColor;
      if (cell.tagName.toLowerCase() === 'th') {
        if (!cell.hasAttribute('data-studio-table-original-background')) {
          cell.dataset.studioTableOriginalBackground = cell.style.backgroundColor;
        }
        cell.style.backgroundColor = settings.headerBackground;
      }
    }
  }
}

function replaceCellText(cell: HTMLTableCellElement, value: string) {
  if (cell.children.length) {
    throw new Error('This cell contains rich markup. Its text was not changed so the imported formatting stays intact.');
  }
  const textNodes = Array.from(cell.childNodes).filter(node => node.nodeType === Node.TEXT_NODE);
  if (textNodes.length) {
    textNodes[0].textContent = value;
    textNodes.slice(1).forEach(node => { node.textContent = ''; });
  } else {
    cell.append(cell.ownerDocument.createTextNode(value));
  }
}

function tableHeaderEnabled(table: HTMLTableElement | null) {
  const first = table ? tableRows(table)[0] : null;
  return !!first && first.cells.length > 0 && Array.from(first.cells).every(cell => cell.tagName.toLowerCase() === 'th');
}

export function MediaTableDesignControls({ api }: Props) {
  const selectionKey = `${api.activePage || ''}:${api.selected?.path.join('.') || ''}`;
  const activeDocument = useMemo(
    () => api.activePage ? sourceDocument(api.files, api.activePage).doc : null,
    [api.files, api.activePage],
  );
  const sourceSelection = useMemo(() => selectedElement(api, activeDocument || undefined), [activeDocument, selectionKey]);
  const sourceTables = useMemo(
    () => activeDocument ? Array.from(activeDocument.querySelectorAll('table')) as HTMLTableElement[] : [],
    [activeDocument],
  );
  const sourceSelectionTable = closestTableForSelection(sourceSelection);
  const markedTableIndex = sourceTables.findIndex(table => table.hasAttribute('data-studio-editor-selected'));
  const tableLikeSelection = ['table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']
    .includes(api.selected?.tag.toLowerCase() || '');
  const sourceTableIndex = sourceSelectionTable
    ? sourceTables.indexOf(sourceSelectionTable as HTMLTableElement)
    : markedTableIndex >= 0
      ? markedTableIndex
      : tableLikeSelection && sourceTables.length === 1 ? 0 : -1;
  const [explicitTableIndex, setExplicitTableIndex] = useState<number | null>(null);
  const [explicitCellKey, setExplicitCellKey] = useState('');
  const selectedTableIndex = explicitTableIndex
    ?? (sourceTableIndex >= 0 ? sourceTableIndex : sourceTables.length === 1 ? 0 : null);
  const selectedTableElement = selectedTableIndex === null ? null : sourceTables[selectedTableIndex] || null;
  const sourceCellPosition = positionOfCell(selectedTableElement, sourceSelection);
  const requestedCellPosition = explicitCellKey.split(':').map(Number);
  const explicitCellPosition = requestedCellPosition.length === 2
    && requestedCellPosition.every(Number.isInteger)
    && selectedTableElement?.rows[requestedCellPosition[0]]?.cells[requestedCellPosition[1]]
      ? { row: requestedCellPosition[0], column: requestedCellPosition[1] }
      : null;
  const selectedCellPosition = selectedTableElement
    ? explicitCellPosition || sourceCellPosition || (selectedTableElement.rows.length ? { row: 0, column: 0 } : null)
    : null;
  const selectedTableCell = selectedCellPosition
    ? selectedTableElement?.rows[selectedCellPosition.row]?.cells[selectedCellPosition.column] || null
    : null;
  const cellSelectionKey = selectedCellPosition ? `${selectedCellPosition.row}:${selectedCellPosition.column}` : '';
  const imageElement = sourceSelection;
  const image = useMemo(() => sourceImage(imageElement), [imageElement]);
  const imageLocked = !!image && isDesignElementLocked(imageElement);
  const tableLocked = isDesignElementLocked(selectedTableCell)
    || isDesignElementLocked(selectedTableElement)
    || (!!sourceSelectionTable && sourceSelectionTable === selectedTableElement && isDesignElementLocked(sourceSelection));
  const insertTargetLocked = !!imageElement && isDesignElementLocked(imageElement);
  const tableIsHeader = tableHeaderEnabled(selectedTableElement);
  const tableGrid = selectedTableElement ? getGrid(selectedTableElement) : null;
  const richCell = !!selectedTableCell?.children.length;
  const cellText = selectedTableCell?.textContent || '';
  const positionFromSelection = parsePosition(api.selected?.styles.objectPosition);
  const [imageDesign, setImageDesign] = useState<ImageDesign>({
    aspect: image?.aspect || 'original', mask: image?.mask || 'none', position: positionFromSelection,
  });
  const [previewSource, setPreviewSource] = useState('');
  const [imageError, setImageError] = useState('');
  const [cellDraft, setCellDraft] = useState(cellText);
  const [rowsToInsert, setRowsToInsert] = useState(3);
  const [columnsToInsert, setColumnsToInsert] = useState(3);
  const [tableAppearance, setTableAppearance] = useState(defaultTableAppearance);
  const originalImageStyles = useRef<Record<string, string>>({});
  const originalImagePosition = useRef(positionFromSelection);
  const frameRef = useRef<HTMLDivElement>(null);
  const cropDrag = useRef<CropDrag | null>(null);
  const lastAppliedCellDraft = useRef<{ key: string; text: string } | null>(null);

  useEffect(() => {
    setExplicitTableIndex(sourceTableIndex >= 0 ? sourceTableIndex : null);
    setExplicitCellKey('');
  }, [selectionKey]);

  useEffect(() => {
    originalImageStyles.current = image?.originalStyles || {};
    originalImagePosition.current = parsePosition(image?.originalStyles.objectPosition || api.selected?.styles.objectPosition);
  }, [selectionKey]);

  useEffect(() => {
    setImageDesign({
      aspect: image?.aspect || 'original',
      mask: image?.mask || 'none',
      position: parsePosition(api.selected?.styles.objectPosition),
    });
  }, [image?.aspect, image?.mask, selectionKey, api.selected?.styles.objectPosition]);

  useEffect(() => {
    setCellDraft(cellText);
    lastAppliedCellDraft.current = null;
  }, [cellText, selectionKey, cellSelectionKey]);

  useEffect(() => {
    if (!selectedTableElement) {
      setTableAppearance(defaultTableAppearance);
      return;
    }
    const first = selectedTableElement.rows[0]?.cells[0];
    if (!first) return;
    const borderWidth = Number.parseFloat(first.style.borderTopWidth || first.style.borderWidth);
    const padding = Number.parseFloat(first.style.paddingTop || first.style.padding);
    setTableAppearance({
      border: colorInputValue(first.style.borderTopColor || first.style.borderColor, defaultTableAppearance.border),
      borderWidth: Number.isFinite(borderWidth) ? borderWidth : defaultTableAppearance.borderWidth,
      padding: Number.isFinite(padding) ? padding : defaultTableAppearance.padding,
      textColor: colorInputValue(first.style.color, defaultTableAppearance.textColor),
      headerBackground: colorInputValue(first.style.backgroundColor, defaultTableAppearance.headerBackground),
    });
  }, [selectedTableElement, api.files, selectionKey]);

  useEffect(() => {
    setPreviewSource('');
    setImageError('');
    if (!image || !api.activePage) return;
    const resolved = resolveImageReference(image.src, api.activePage, api.files);
    if (resolved.error) {
      setImageError(resolved.error);
      return;
    }
    if (resolved.source) {
      setPreviewSource(resolved.source);
      return;
    }
    if (!resolved.blob) {
      setImageError('The selected image preview could not be resolved.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setPreviewSource(String(reader.result || ''));
    reader.onerror = () => setImageError('The project image could not be read for crop preview.');
    reader.readAsDataURL(resolved.blob);
    return () => {
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [api.files, api.activePage, image?.src, selectionKey]);

  const frame = frameDimensions(api);
  const displayedAspect = cropAspectRatio(imageDesign.aspect, frame.width, frame.height);
  const imageClipPath = cropClipPath(frame.width, frame.height, imageDesign.aspect, imageDesign.mask);
  const tableGridAllowsAddRow = tableGrid ? tableGrid.rectangular && !tableGrid.merged && tableGrid.rows < 30 : false;
  const tableGridAllowsAddColumn = tableGrid ? tableGrid.rectangular && !tableGrid.merged && tableGrid.columns < 30 : false;
  const tableGridAllowsDeleteRow = tableGrid ? tableGrid.rectangular && !tableGrid.merged && tableGrid.rows > 1 : false;
  const tableGridAllowsDeleteColumn = tableGrid ? tableGrid.rectangular && !tableGrid.merged && tableGrid.columns > 1 : false;

  const chooseAspect = (aspect: CropAspect) => {
    const next = {
      ...imageDesign, aspect,
      position: aspect === 'original' && imageDesign.mask === 'none' ? originalImagePosition.current : imageDesign.position,
    };
    setImageDesign(next);
    saveImageDesign(api, aspect, next.mask, next.position, originalImageStyles.current);
  };
  const chooseMask = (mask: ImageMask) => {
    const next = {
      ...imageDesign, mask,
      position: mask === 'none' && imageDesign.aspect === 'original' ? originalImagePosition.current : imageDesign.position,
    };
    setImageDesign(next);
    saveImageDesign(api, next.aspect, mask, next.position, originalImageStyles.current);
  };
  const updateCropPan = (event: ReactPointerEvent<HTMLDivElement>, final: boolean) => {
    if (imageLocked) {
      cropDrag.current = null;
      return;
    }
    const drag = cropDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const x = Math.max(0, Math.min(100, drag.originX - (event.clientX - drag.x) / drag.width * 100));
    const y = Math.max(0, Math.min(100, drag.originY - (event.clientY - drag.y) / drag.height * 100));
    const nextPosition = { x, y };
    drag.moved ||= Math.abs(x - drag.originX) + Math.abs(y - drag.originY) > 0.1;
    setImageDesign(previous => ({ ...previous, position: nextPosition }));
    if (!final) return;
    cropDrag.current = null;
    if (!drag.moved) return;
    api.updateStyles({ objectFit: 'cover', objectPosition: `${x.toFixed(2)}% ${y.toFixed(2)}%` });
  };
  const setCropPosition = (axis: 'x' | 'y', value: number) => {
    if (imageLocked || !Number.isFinite(value)) return;
    const position = { ...imageDesign.position, [axis]: Math.max(0, Math.min(100, value)) };
    setImageDesign(previous => ({ ...previous, position }));
    api.updateStyles({ objectFit: 'cover', objectPosition: `${position.x.toFixed(2)}% ${position.y.toFixed(2)}%` });
  };

  const insertTable = () => {
    if (!api.activePage) return;
    try {
      const dimensions = validateTableDimensions(rowsToInsert, columnsToInsert);
      const path = api.selected?.path;
      api.editActive((doc, root) => {
        const target = path ? getAtPath(doc, path) : null;
        assertDesignElementUnlocked(target || root, 'table');
        const table = makeTable(doc, dimensions.rows, dimensions.columns);
        const point = insertionPointAfter(root, target && target !== root && root.contains(target) ? target : null);
        point.parent.insertBefore(table, point.before);
      }, 'Insert editable table');
    } catch (error) {
      api.status(error instanceof Error ? error.message : 'The table could not be inserted.');
    }
  };

  const changeRows = (operation: 'add row' | 'delete row') => runTableEdit(api,
    operation === 'add row' ? 'Add table row' : 'Delete table row', selectedTableIndex, table => {
    const grid = assertTableStructure(table, operation);
    if (operation === 'add row') {
      const row = table.insertRow();
      for (let index = 0; index < grid.columns; index++) {
        const cell = table.ownerDocument.createElement('td');
        cell.style.border = '1px solid #c9c3bd';
        cell.style.padding = '8px';
        row.append(cell);
      }
    } else {
      table.deleteRow(table.rows.length - 1);
    }
  });

  const changeColumns = (operation: 'add column' | 'delete column') => runTableEdit(api,
    operation === 'add column' ? 'Add table column' : 'Delete table column', selectedTableIndex, table => {
    const grid = assertTableStructure(table, operation);
    for (const row of tableRows(table)) {
      if (operation === 'add column') {
        const cell = table.ownerDocument.createElement(row.cells[0]?.tagName.toLowerCase() === 'th' ? 'th' : 'td');
        cell.style.border = '1px solid #c9c3bd';
        cell.style.padding = '8px';
        row.append(cell);
      } else {
        row.deleteCell(row.cells.length - 1);
      }
    }
  });

  const setHeaderRow = (enabled: boolean) => runTableEdit(api, enabled ? 'Enable table header row' : 'Disable table header row',
    selectedTableIndex,
    table => changeHeader(table, enabled, tableAppearance.headerBackground));

  const updateTableAppearance = () => runTableEdit(api, 'Style table', selectedTableIndex,
    table => applyTableAppearance(table, tableAppearance));

  const commitCellText = () => {
    if (!selectedCellPosition || !selectedTableElement) return;
    if (cellDraft === cellText) return;
    const key = `${selectedTableIndex}:${selectedCellPosition.row}:${selectedCellPosition.column}`;
    if (lastAppliedCellDraft.current?.key === key && lastAppliedCellDraft.current.text === cellDraft) return;
    const applied = runTableEdit(api, 'Edit table cell text', selectedTableIndex, table => {
      const cell = table.rows[selectedCellPosition.row]?.cells[selectedCellPosition.column];
      if (!cell) throw new Error('Select a table cell before editing its text.');
      replaceCellText(cell, cellDraft);
    });
    if (applied) lastAppliedCellDraft.current = { key, text: cellDraft };
  };

  return <section className="media-table-design" aria-label="Image crop and table design controls" data-testid="media-table-design-controls">
    {image && <section className="mtd-panel" aria-label="Image crop and masks" data-testid="image-crop-controls">
      <div className="mtd-heading">
        <div><span className="mtd-kicker">IMAGE DESIGN</span><h3>Crop &amp; mask</h3></div>
        <span className="mtd-chip">Preserves frame</span>
      </div>
      <p className="mtd-help">Drag the image to pan inside its frame, or use the position sliders below. Focus a slider and use arrow keys to adjust by 1 percentage point. Crop presets clip the visible area without changing its layout size.</p>
      {imageLocked && <p className="mtd-warning" role="alert">This image is locked. Unlock it before changing its crop or mask.</p>}
      {imageError && <p className="mtd-error" role="alert">{imageError}</p>}
      {!imageError && !previewSource && <div className="mtd-image-placeholder" role="status">Loading project image…</div>}
      {previewSource && <div
        ref={frameRef}
        className={`mtd-crop-frame mtd-mask-${imageDesign.mask}${imageLocked ? ' is-locked' : ''}`}
        aria-disabled={imageLocked}
        style={{
          aspectRatio: String(displayedAspect),
          clipPath: imageClipPath,
          borderRadius: imageDesign.mask === 'rounded' ? 10 : undefined,
        }}
        onPointerDown={event => {
          if (imageLocked) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (!rect.width || !rect.height || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          cropDrag.current = {
            pointerId: event.pointerId, x: event.clientX, y: event.clientY,
            width: rect.width, height: rect.height,
            originX: imageDesign.position.x, originY: imageDesign.position.y, moved: false,
          };
        }}
        onPointerMove={event => updateCropPan(event, false)}
        onPointerUp={event => updateCropPan(event, true)}
        onPointerCancel={event => {
          if (cropDrag.current?.pointerId === event.pointerId) cropDrag.current = null;
        }}
        data-testid="image-crop-frame"
      >
        <img src={previewSource} alt="Selected image crop preview" draggable={false}
          style={{ objectFit: 'cover', objectPosition: `${imageDesign.position.x}% ${imageDesign.position.y}%` }} />
        <span className="mtd-crop-guide" aria-hidden="true" />
        <span className="mtd-crop-pan-hint">Drag to reposition</span>
      </div>}
      <div className="mtd-crop-position" role="group" aria-label="Image crop position">
        {(['x', 'y'] as const).map(axis => <label key={axis} className="mtd-position-label">
          <span>{axis === 'x' ? 'Horizontal' : 'Vertical'} position <span>{Math.round(imageDesign.position[axis])}%</span></span>
          <input type="range" min={0} max={100} step={1}
            value={imageDesign.position[axis]}
            aria-label={`${axis === 'x' ? 'Horizontal' : 'Vertical'} crop position`}
            aria-valuetext={`${Math.round(imageDesign.position[axis])}%`}
            disabled={imageLocked}
            onChange={event => setCropPosition(axis, event.currentTarget.valueAsNumber)}
            data-testid={`input-crop-position-${axis}`} />
        </label>)}
      </div>

      <div className="mtd-control-group">
        <span className="mtd-label">Crop aspect</span>
        <div className="mtd-choice-row" role="group" aria-label="Crop aspect">
          {aspectChoices.map(choice => <button type="button" key={choice.value}
            className={`mtd-choice${imageDesign.aspect === choice.value ? ' is-active' : ''}`}
            aria-pressed={imageDesign.aspect === choice.value}
            disabled={imageLocked}
            onClick={() => chooseAspect(choice.value)}>{choice.label}</button>)}
        </div>
      </div>
      <div className="mtd-control-group">
        <span className="mtd-label">Mask</span>
        <div className="mtd-choice-row" role="group" aria-label="Image mask">
          {maskChoices.map(choice => <button type="button" key={choice.value}
            className={`mtd-choice${imageDesign.mask === choice.value ? ' is-active' : ''}`}
            aria-pressed={imageDesign.mask === choice.value}
            disabled={imageLocked}
            onClick={() => chooseMask(choice.value)}>{choice.label}</button>)}
        </div>
      </div>
      <button type="button" className="mtd-reset" disabled={imageLocked} onClick={() => {
        if (imageDesign.mask === 'none') {
          clearImageCrop(api, originalImageStyles.current);
          setImageDesign({ aspect: 'original', mask: 'none', position: originalImagePosition.current });
        } else chooseAspect('original');
      }} data-testid="button-clear-crop">
        Clear crop
      </button>
    </section>}

    <section className="mtd-panel" aria-label="Editable table design" data-testid="table-design-controls">
      <div className="mtd-heading">
        <div><span className="mtd-kicker">TABLE DESIGN</span><h3>{selectedTableElement ? 'Edit table' : sourceTables.length ? 'Select a table' : 'Insert a table'}</h3></div>
        {tableGrid && <span className="mtd-chip">{tableGrid.rows} × {tableGrid.columns}</span>}
      </div>
      {sourceTables.length > 0 && <label className="mtd-selector">
        <span>Table</span>
        <select aria-label="Table to edit" value={selectedTableIndex ?? ''} onChange={event => {
          const next = Number(event.target.value);
          setExplicitTableIndex(Number.isInteger(next) ? next : null);
          setExplicitCellKey('');
        }}>
          <option value="">Choose a table</option>
          {sourceTables.map((table, index) => <option value={index} key={index}>
            Table {index + 1} · {table.rows.length} × {Math.max(0, ...Array.from(table.rows, row => row.cells.length))}
          </option>)}
        </select>
      </label>}
      {tableLocked && <p className="mtd-warning" role="alert">This table or selected cell is locked. Unlock it before changing table content or design.</p>}
      {!selectedTableElement && insertTargetLocked && <p className="mtd-warning" role="alert">The selected object is locked. Unlock it before inserting a table beside it.</p>}
      {selectedTableElement ? <>
        {selectedTableCell && <label className="mtd-selector">
          <span>Selected cell</span>
          <select aria-label="Table cell to edit" value={cellSelectionKey}
            onChange={event => setExplicitCellKey(event.target.value)} disabled={tableLocked}>
            {Array.from(selectedTableElement.rows).flatMap((row, rowIndex) =>
              Array.from(row.cells).map((cell, columnIndex) => {
                const text = (cell.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 48);
                const value = `${rowIndex}:${columnIndex}`;
                return <option value={value} key={value}>
                  Row {rowIndex + 1}, column {columnIndex + 1}{text ? ` — ${text}` : ' — empty'}
                </option>;
              }))}
          </select>
        </label>}
        {tableGrid?.merged && <p className="mtd-warning" role="status">This imported table has merged cells. Row and column changes are disabled to protect its layout.</p>}
        {tableGrid && !tableGrid.rectangular && <p className="mtd-warning" role="status">This table has uneven rows. Structural changes are disabled to protect its layout.</p>}
        <div className="mtd-table-actions">
          <button type="button" disabled={tableLocked || !tableGridAllowsAddRow} onClick={() => changeRows('add row')}>Add row</button>
          <button type="button" disabled={tableLocked || !tableGridAllowsDeleteRow} onClick={() => changeRows('delete row')}>Delete last row</button>
          <button type="button" disabled={tableLocked || !tableGridAllowsAddColumn} onClick={() => changeColumns('add column')}>Add column</button>
          <button type="button" disabled={tableLocked || !tableGridAllowsDeleteColumn} onClick={() => changeColumns('delete column')}>Delete last column</button>
        </div>
        <label className="mtd-checkbox">
          <input type="checkbox" checked={tableIsHeader} disabled={tableLocked} onChange={event => setHeaderRow(event.target.checked)} />
          <span>First row is a header</span>
        </label>
        {selectedTableCell && <div className="mtd-cell-editor">
          <label className="mtd-label" htmlFor="mtd-cell-text">Selected cell text</label>
          <textarea id="mtd-cell-text" value={cellDraft} onChange={event => setCellDraft(event.target.value)}
            onBlur={commitCellText} rows={2} disabled={richCell || tableLocked} data-testid="input-table-cell-text" />
          {richCell && <p className="mtd-note">This cell contains rich markup. Text editing is disabled to preserve its formatting.</p>}
          <button type="button" disabled={richCell || tableLocked || cellDraft === cellText} onClick={commitCellText} data-testid="button-apply-cell-text">Apply cell text</button>
        </div>}
        <div className="mtd-table-style-grid">
          <label><span>Border color</span><input aria-label="Table border color" type="color" value={tableAppearance.border}
            disabled={tableLocked}
            onChange={event => setTableAppearance(previous => ({ ...previous, border: event.target.value }))}
            onBlur={updateTableAppearance} /></label>
          <label><span>Border width</span><input aria-label="Table border width" type="number" min="0" max="8"
            disabled={tableLocked}
            value={tableAppearance.borderWidth} onChange={event => setTableAppearance(previous => ({ ...previous, borderWidth: Number(event.target.value) }))}
            onBlur={updateTableAppearance} /></label>
          <label><span>Cell padding</span><input aria-label="Table cell padding" type="number" min="0" max="40"
            disabled={tableLocked}
            value={tableAppearance.padding} onChange={event => setTableAppearance(previous => ({ ...previous, padding: Number(event.target.value) }))}
            onBlur={updateTableAppearance} /></label>
          <label><span>Header background</span><input aria-label="Table header background" type="color" value={tableAppearance.headerBackground}
            disabled={tableLocked}
            onChange={event => setTableAppearance(previous => ({ ...previous, headerBackground: event.target.value }))}
            onBlur={updateTableAppearance} /></label>
          <label><span>Text color</span><input aria-label="Table text color" type="color" value={tableAppearance.textColor}
            disabled={tableLocked}
            onChange={event => setTableAppearance(previous => ({ ...previous, textColor: event.target.value }))}
            onBlur={updateTableAppearance} /></label>
        </div>
      </> : sourceTables.length > 0 ? <>
        <p className="mtd-help">Choose a project table above to select a cell, edit its text, and manage rows, columns, and styling.</p>
      </> : <>
        <p className="mtd-help">Create a native HTML table. Its cells remain editable and retain their own source markup.</p>
        <div className="mtd-insert-grid">
          <label><span>Rows</span><input type="number" min="1" max="30" value={rowsToInsert}
            onChange={event => setRowsToInsert(Number(event.target.value))} aria-label="New table rows" /></label>
          <label><span>Columns</span><input type="number" min="1" max="30" value={columnsToInsert}
            onChange={event => setColumnsToInsert(Number(event.target.value))} aria-label="New table columns" /></label>
          <button type="button" onClick={insertTable} disabled={!api.activePage || insertTargetLocked} data-testid="button-insert-table">Insert table</button>
        </div>
        {api.selected && api.selected.tag !== 'table' && <p className="mtd-note">The new table is inserted next to the selected object when possible.</p>}
      </>}
    </section>
  </section>;
}