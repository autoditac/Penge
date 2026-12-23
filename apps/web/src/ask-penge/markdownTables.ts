/** Remark plugin that right-aligns numeric table columns in model answers.
 *
 * GFM only aligns a column when the author writes `---:`. Models rarely do, so
 * amounts end up left-aligned and hard to compare. Tabular figures only help
 * when the column is aligned (DESIGN.md "The Measure Rule"), so columns whose
 * body cells are all amounts are aligned right unless the author chose an
 * alignment explicitly.
 */

type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  align?: ReadonlyArray<"left" | "right" | "center" | null>;
};

const PLACEHOLDER = /^[-–—−]?$/;
const DECORATION = /[€$£%≈~()+\-−–]|\b(?:DKK|EUR|kr)\b\.?/gi;
const NUMBER = /^\d[\d.,\s\u00a0\u202f]*[kKmMbB]?$/;

function textOf(node: MarkdownNode): string {
  if (typeof node.value === "string") {
    return node.value;
  }
  return (node.children ?? []).map(textOf).join("");
}

/** True for amounts such as `1,234`, `€40.2K`, `-1.0M DKK` or `12.5%`. */
export function isNumericCell(text: string): boolean {
  const stripped = text.replace(DECORATION, "").trim();
  return NUMBER.test(stripped);
}

function alignTable(table: MarkdownNode): void {
  const [, ...bodyRows] = table.children ?? [];
  const existing = table.align ?? [];
  const columnCount = Math.max(existing.length, ...(table.children ?? []).map(rowLength));
  const next: Array<"left" | "right" | "center" | null> = [];

  for (let column = 0; column < columnCount; column += 1) {
    const chosen = existing[column] ?? null;
    if (chosen !== null) {
      next.push(chosen);
      continue;
    }
    const cells = bodyRows
      .map((row) => row.children?.[column])
      .filter((cell): cell is MarkdownNode => cell !== undefined)
      .map((cell) => textOf(cell).trim())
      .filter((text) => !PLACEHOLDER.test(text));
    next.push(cells.length > 0 && cells.every(isNumericCell) ? "right" : null);
  }
  table.align = next;
}

function rowLength(row: MarkdownNode): number {
  return row.children?.length ?? 0;
}

function visit(node: MarkdownNode): void {
  if (node.type === "table") {
    alignTable(node);
    return;
  }
  node.children?.forEach(visit);
}

export function remarkAlignNumericColumns(): (tree: MarkdownNode) => void {
  return (tree) => visit(tree);
}
