export type ReorderKind = "item" | "row" | "column";

export type ReorderTarget = {
  kind: ReorderKind;
  label: string;
  path: number[];
  before: boolean;
  after: boolean;
  reason?: string;
};

/**
 * Discover reorderable structures around an element. This function deliberately
 * keeps every helper local: the studio embeds its source in the preview iframe.
 */
export function getReorderTargets(element: Element, root: Element): ReorderTarget[] {
  const targets: ReorderTarget[] = [];
  const body = element.ownerDocument?.body;
  if (!body || element === root || !root.contains(element) || !body.contains(element)) return targets;

  function tag(node: Element | null | undefined) {
    return node?.tagName?.toLowerCase() || "";
  }

  function excluded(node: Element) {
    const name = tag(node);
    if (name === "script" || name === "style" || name === "link" || name === "meta") return true;
    for (const attribute of [
      "data-studio-outline", "data-studio-handle", "data-studio-bridge",
      "data-studio-helper", "data-studio-overlay", "data-studio-menu",
      "data-studio-context-menu", "data-studio-selection-outline",
      "data-studio-drag-handle",
    ]) {
      if (node.hasAttribute(attribute)) return true;
    }
    const identity = `${node.id || ""} ${node.getAttribute("class") || ""}`.toLowerCase();
    return /(?:^|\s)studio-(?:helper|overlay|outline|handle|context-menu|menu)(?:\s|$)/.test(identity);
  }

  function isHidden(node: Element) {
    if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") return true;
    const inlineStyle = (node as HTMLElement).style;
    const styleText = node.getAttribute("style") || "";
    if (inlineStyle?.display === "none" || inlineStyle?.visibility === "hidden" || inlineStyle?.visibility === "collapse") return true;
    if (/(?:^|;)\s*display\s*:\s*none(?:\s*!important)?\s*(?:;|$)/i.test(styleText)) return true;
    if (/(?:^|;)\s*visibility\s*:\s*(?:hidden|collapse)(?:\s*!important)?\s*(?:;|$)/i.test(styleText)) return true;
    if (typeof getComputedStyle === "function") {
      try {
        const computed = getComputedStyle(node);
        if (computed.display === "none" || computed.visibility === "hidden" || computed.visibility === "collapse") return true;
      } catch {
        // A detached or cross-document element may not be accepted by this window.
      }
    }
    return false;
  }

  function eligible(node: Element) {
    return node !== root && node !== body && tag(node) !== "html" && tag(node) !== "body" && !excluded(node) && !isHidden(node);
  }

  function pathOf(node: Element): number[] | null {
    if (node === body || !root.contains(node)) return null;
    const path: number[] = [];
    let current: Element | null = node;
    while (current && current !== body) {
      const parent: Element | null = current.parentElement;
      if (!parent) return null;
      const index = Array.prototype.indexOf.call(parent.children, current);
      if (index < 0) return null;
      path.unshift(index);
      current = parent;
    }
    return current === body ? path : null;
  }

  function accessibleSiblings(node: Element): Element[] {
    const parent = node.parentElement;
    if (!parent) return [];
    return Array.from(parent.children).filter((sibling): sibling is Element => eligible(sibling));
  }

  function directions(node: Element, siblings = accessibleSiblings(node)) {
    const index = siblings.indexOf(node);
    return { before: index > 0, after: index >= 0 && index < siblings.length - 1 };
  }

  function constraintReason(node: Element, parent: Element): string | undefined {
    let childStyle: CSSStyleDeclaration | undefined;
    let parentStyle: CSSStyleDeclaration | undefined;
    if (typeof getComputedStyle === "function") {
      try {
        childStyle = getComputedStyle(node);
        parentStyle = getComputedStyle(parent);
      } catch {
        // Continue with inline styles when computed styles are unavailable.
      }
    }
    const inline = (node as HTMLElement).style;
    const order = childStyle?.order || inline?.order || "";
    const position = childStyle?.position || inline?.position || "";
    const columnStart = childStyle?.gridColumnStart || inline?.gridColumnStart || "";
    const columnEnd = childStyle?.gridColumnEnd || inline?.gridColumnEnd || "";
    const rowStart = childStyle?.gridRowStart || inline?.gridRowStart || "";
    const rowEnd = childStyle?.gridRowEnd || inline?.gridRowEnd || "";
    const parentDirection = parentStyle?.flexDirection || (parent as HTMLElement).style?.flexDirection || "";
    const explicitGridPlacement = (value: string) => !!value && value !== "auto" && value !== "initial";
    if ((order && order !== "0" && order !== "normal") ||
        position === "absolute" || position === "fixed" ||
        explicitGridPlacement(columnStart) || explicitGridPlacement(columnEnd) ||
        explicitGridPlacement(rowStart) || explicitGridPlacement(rowEnd) ||
        /^(?:row|column)-reverse$/.test(parentDirection)) {
      return "CSS positioning or ordering overrides DOM order here; visual reordering is unsupported.";
    }
    return undefined;
  }

  function addTarget(kind: ReorderKind, label: string, node: Element, reason?: string) {
    const path = pathOf(node);
    if (!path || !eligible(node)) return;
    const available = directions(node);
    targets.push({
      kind,
      label,
      path,
      before: reason ? false : available.before,
      after: reason ? false : available.after,
      ...(reason ? { reason } : {}),
    });
  }

  // Do not offer controls for an element hidden inside an inactive slide.
  for (let current: Element | null = element; current && current !== root; current = current.parentElement) {
    if (isHidden(current) || excluded(current)) return targets;
  }

  // Table actions are derived from the nearest cell/row and never cross row groups.
  let cell: Element | null = null;
  let row: Element | null = null;
  let table: Element | null = null;
  for (let current: Element | null = element; current && current !== root; current = current.parentElement) {
    const name = tag(current);
    if (!cell && (name === "td" || name === "th")) cell = current;
    if (!row && name === "tr") row = current;
    if (name === "table") {
      table = current;
      break;
    }
  }
  if (table && row && root.contains(table) && eligible(row)) {
    const group = row.parentElement;
    const groupTag = tag(group);
    if (group && (groupTag === "thead" || groupTag === "tbody" || groupTag === "tfoot" || groupTag === "table")) {
      const groupRows = Array.from(group.children).filter((child): child is Element => tag(child) === "tr");
      const rowPath = pathOf(row);
      if (rowPath) {
        const rowIndex = groupRows.indexOf(row);
        const hasRowspan = groupRows.some(groupRow =>
          Array.from(groupRow.children).some(candidate => {
            const cellTag = tag(candidate);
            if (cellTag !== "td" && cellTag !== "th") return false;
            const value = candidate.getAttribute("rowspan");
            return value !== null && value !== "" && value !== "1";
          }),
        );
        const reason = hasRowspan ? "Row reorder is unavailable because this row group contains a rowspan." : undefined;
        targets.push({
          kind: "row",
          label: "Row",
          path: rowPath,
          before: !reason && rowIndex > 0,
          after: !reason && rowIndex >= 0 && rowIndex < groupRows.length - 1,
          ...(reason ? { reason } : {}),
        });
      }

      if (cell) {
        const rowCells = Array.from(row.children).filter(candidate => tag(candidate) === "td" || tag(candidate) === "th");
        const columnIndex = rowCells.indexOf(cell);
        const allRows: Element[] = [];
        function collectRows(parent: Element) {
          for (const child of Array.from(parent.children)) {
            const childTag = tag(child);
            if (childTag === "table" && child !== table) continue;
            if (childTag === "tr") allRows.push(child);
            else collectRows(child);
          }
        }
        collectRows(table);
        const allCells = allRows.map(tableRow =>
          Array.from(tableRow.children).filter(candidate => tag(candidate) === "td" || tag(candidate) === "th"),
        );
        const unequalRows = allCells.some(cells => cells.length !== (allCells[0]?.length || 0));
        const mergedCells = allRows.some(tableRow =>
          Array.from(tableRow.children).some(candidate => {
            const cellTag = tag(candidate);
            if (cellTag !== "td" && cellTag !== "th") return false;
            const rowspan = candidate.getAttribute("rowspan");
            const colspan = candidate.getAttribute("colspan");
            return (rowspan !== null && rowspan !== "" && rowspan !== "1") ||
              (colspan !== null && colspan !== "" && colspan !== "1");
          }),
        );
        const colgroups = Array.from(table.children).filter(child => tag(child) === "colgroup");
        let complexColgroup = false;
        let colNodes: Element[] = [];
        if (colgroups.length > 0) {
          if (colgroups.length !== 1) complexColgroup = true;
          else {
            const colgroup = colgroups[0];
            colNodes = Array.from(colgroup.children).filter(child => tag(child) === "col");
            if (colNodes.length !== colgroup.children.length || colNodes.length === 0 ||
                (colgroup.hasAttribute("span") && colgroup.getAttribute("span") !== "1") ||
                colNodes.some(col => col.hasAttribute("span") && col.getAttribute("span") !== "1") ||
                colNodes.length !== (allCells[0]?.length || 0)) {
              complexColgroup = true;
            }
          }
        }
        const columnReason = mergedCells
          ? "Column reorder is unavailable because this table contains a rowspan or colspan."
          : unequalRows
            ? "Column reorder is unavailable because table rows have unequal cell counts."
            : complexColgroup
              ? "Column reorder is unavailable for this complex or unsupported colgroup structure."
              : undefined;
        const columnPath = pathOf(cell);
        if (columnIndex >= 0 && columnPath) {
          const width = allCells[0]?.length || 0;
          targets.push({
            kind: "column",
            label: "Column",
            path: columnPath,
            before: !columnReason && columnIndex > 0,
            after: !columnReason && columnIndex >= 0 && columnIndex < width - 1,
            ...(columnReason ? { reason: columnReason } : {}),
          });
        }
      }
      return targets;
    }
  }

  // Prefer the nearest child that is a grid/flex item or a managed column.
  for (let current: Element | null = element; current && current !== root; current = current.parentElement) {
    const parent = current.parentElement;
    if (!parent || !root.contains(parent) || !eligible(current)) continue;
    let display = "";
    if (typeof getComputedStyle === "function") {
      try {
        display = getComputedStyle(parent).display;
      } catch {
        display = "";
      }
    }
    display ||= (parent as HTMLElement).style?.display || "";
    const managedGrid = parent.hasAttribute("data-studio-columns");
    const isColumn = current.hasAttribute("data-studio-column");
    if (managedGrid || display === "grid" || display === "inline-grid" || display === "flex" || display === "inline-flex" || isColumn) {
      const label = isColumn ? "Column" : "Grid item";
      addTarget("item", label, current, constraintReason(current, parent));
      return targets;
    }
  }

  // For semantic document structure, move a section/article as a whole rather than its text.
  for (let current: Element | null = element; current && current !== root; current = current.parentElement) {
    const name = tag(current);
    if ((name === "section" || name === "article") && eligible(current) && accessibleSiblings(current).length > 1) {
      addTarget("item", "Section", current, current.parentElement ? constraintReason(current, current.parentElement) : undefined);
      return targets;
    }
  }

  // Last resort: the nearest element with reorderable element siblings.
  for (let current: Element | null = element; current && current !== root; current = current.parentElement) {
    if (eligible(current) && accessibleSiblings(current).length > 1) {
      addTarget("item", "Element", current, current.parentElement ? constraintReason(current, current.parentElement) : undefined);
      return targets;
    }
  }
  return targets;
}

export function reorderLayout(
  doc: Document,
  targetPath: number[],
  kind: ReorderKind,
  direction: -1 | 1,
): { changed: boolean; error?: string } {
  let target: Element | null = doc.body;
  if (!targetPath.length) return { changed: false, error: "The document body cannot be reordered." };
  for (const index of targetPath) {
    if (!target || index < 0 || index >= target.children.length) {
      return { changed: false, error: "The selected element no longer exists." };
    }
    target = target.children.item(index);
  }
  if (!target) return { changed: false, error: "The selected element no longer exists." };
  if (target === doc.body || target === doc.documentElement ||
      target.tagName.toLowerCase() === "body" || target.tagName.toLowerCase() === "html" ||
      !target.parentElement) {
    return { changed: false, error: "The document body and html element cannot be reordered." };
  }

  function tag(node: Element | null | undefined) {
    return node?.tagName?.toLowerCase() || "";
  }

  function nearestTable(node: Element): Element | null {
    for (let current: Element | null = node; current; current = current.parentElement) {
      if (tag(current) === "table") return current;
    }
    return null;
  }

  function adjacentElements(parent: Element, expectedTag?: string) {
    return Array.from(parent.children).filter(child => {
      const name = tag(child);
      const identity = `${child.id || ""} ${child.getAttribute("class") || ""}`.toLowerCase();
      const helper = [
        "data-studio-outline", "data-studio-handle", "data-studio-bridge",
        "data-studio-helper", "data-studio-overlay", "data-studio-menu",
        "data-studio-context-menu", "data-studio-selection-outline",
        "data-studio-drag-handle",
      ].some(attribute => child.hasAttribute(attribute));
      return (!expectedTag || name === expectedTag) &&
        name !== "script" && name !== "style" && name !== "link" && name !== "meta" &&
        !helper && !/(?:^|\s)studio-(?:helper|overlay|outline|handle|context-menu|menu)(?:\s|$)/.test(identity) &&
        !child.hasAttribute("hidden") &&
        child.getAttribute("aria-hidden") !== "true" &&
        (child as HTMLElement).style?.display !== "none" &&
        !/(?:^|;)\s*display\s*:\s*none(?:\s*!important)?\s*(?:;|$)/i.test(child.getAttribute("style") || "");
    });
  }

  function moveNode(node: Element, neighbor: Element, moveAfter: boolean) {
    const parent = node.parentElement!;
    parent.insertBefore(node, moveAfter ? neighbor.nextSibling : neighbor);
  }

  if (kind === "item") {
    const parent = target.parentElement;
    if (!parent || tag(target) === "body" || tag(target) === "html" || target === doc.body || target === doc.documentElement) {
      return { changed: false, error: "Only elements inside the document body can be reordered." };
    }
    const siblings = adjacentElements(parent);
    const index = siblings.indexOf(target);
    if (index < 0) return { changed: false, error: "The selected element is not an eligible sibling." };
    const neighbor = siblings[index + direction];
    if (!neighbor) return { changed: false };
    moveNode(target, neighbor, direction > 0);
    return { changed: true };
  }

  if (kind === "row") {
    if (tag(target) !== "tr") return { changed: false, error: "A row reorder target must be a table row." };
    const group = target.parentElement;
    if (!group || !["table", "thead", "tbody", "tfoot"].includes(tag(group))) {
      return { changed: false, error: "The table row has no supported row group." };
    }
    const rows = adjacentElements(group, "tr");
    const index = rows.indexOf(target);
    if (index < 0) return { changed: false, error: "The selected row is not in its row group." };
    const neighbor = rows[index + direction];
    if (!neighbor) return { changed: false };
    const hasRowspan = rows.some(row => Array.from(row.children).some(cell => {
      const cellTag = tag(cell);
      const value = cell.getAttribute("rowspan");
      return (cellTag === "td" || cellTag === "th") && value !== null && value !== "" && value !== "1";
    }));
    if (hasRowspan) return { changed: false, error: "Row reorder is unavailable because this row group contains a rowspan." };
    moveNode(target, neighbor, direction > 0);
    return { changed: true };
  }

  if (kind !== "column") return { changed: false, error: "Unsupported reorder kind." };
  const table = nearestTable(target);
  if (!table || (tag(target) !== "td" && tag(target) !== "th")) {
    return { changed: false, error: "A column reorder target must be a table cell." };
  }
  const row = target.parentElement;
  if (!row || tag(row) !== "tr") return { changed: false, error: "The table cell has no supported row." };
  const rowCells = adjacentElements(row).filter(cell => tag(cell) === "td" || tag(cell) === "th");
  const columnIndex = rowCells.indexOf(target);

  const rows: Element[] = [];
  function collectRows(parent: Element) {
    for (const child of Array.from(parent.children)) {
      const childTag = tag(child);
      if (childTag === "table" && child !== table) continue;
      if (childTag === "tr") rows.push(child);
      else collectRows(child);
    }
  }
  collectRows(table);
  const cellsByRow = rows.map(tableRow =>
    Array.from(tableRow.children).filter(cell => tag(cell) === "td" || tag(cell) === "th"),
  );
  const width = cellsByRow[0]?.length || 0;
  if (columnIndex < 0 || columnIndex >= width) return { changed: false, error: "The selected table column no longer exists." };
  const neighborIndex = columnIndex + direction;
  if (neighborIndex < 0 || neighborIndex >= width) return { changed: false };

  const mergedCells = rows.some(tableRow => Array.from(tableRow.children).some(cell => {
    const cellTag = tag(cell);
    if (cellTag !== "td" && cellTag !== "th") return false;
    const rowspan = cell.getAttribute("rowspan");
    const colspan = cell.getAttribute("colspan");
    return (rowspan !== null && rowspan !== "" && rowspan !== "1") ||
      (colspan !== null && colspan !== "" && colspan !== "1");
  }));
  if (mergedCells) return { changed: false, error: "Column reorder is unavailable because this table contains a rowspan or colspan." };
  if (cellsByRow.some(cells => cells.length !== width)) {
    return { changed: false, error: "Column reorder is unavailable because table rows have unequal cell counts." };
  }

  const colgroups = Array.from(table.children).filter(child => tag(child) === "colgroup");
  let cols: Element[] = [];
  if (colgroups.length > 0) {
    if (colgroups.length !== 1) {
      return { changed: false, error: "Column reorder is unavailable for this complex or unsupported colgroup structure." };
    }
    const colgroup = colgroups[0];
    cols = Array.from(colgroup.children).filter(child => tag(child) === "col");
    if (cols.length !== colgroup.children.length || cols.length === 0 ||
        (colgroup.hasAttribute("span") && colgroup.getAttribute("span") !== "1") ||
        cols.some(col => col.hasAttribute("span") && col.getAttribute("span") !== "1") ||
        cols.length !== width) {
      return { changed: false, error: "Column reorder is unavailable for this complex or unsupported colgroup structure." };
    }
  }

  // All table constraints are checked before the first insertBefore call.
  for (const cells of cellsByRow) {
    const current = cells[columnIndex];
    const neighbor = cells[neighborIndex];
    if (!current?.parentElement || !neighbor?.parentElement || current.parentElement !== neighbor.parentElement) {
      return { changed: false, error: "Column reorder is unavailable because a table row has an unsupported cell structure." };
    }
  }
  if (cols.length && (!cols[columnIndex]?.parentElement || !cols[neighborIndex]?.parentElement)) {
    return { changed: false, error: "Column reorder is unavailable because the colgroup is incomplete." };
  }
  for (const cells of cellsByRow) {
    moveNode(cells[columnIndex], cells[neighborIndex], direction > 0);
  }
  if (cols.length) moveNode(cols[columnIndex], cols[neighborIndex], direction > 0);
  return { changed: true };
}