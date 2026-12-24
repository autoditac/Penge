import { useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { householdCategoryDisplayName } from "../../household/defaultCategories";
import type { HouseholdCategory } from "../../household/types";
import { LineIcon } from "../LineIcon";

type CategoryTreeProps = {
  readonly categories: readonly HouseholdCategory[];
  readonly selectedId: string | null;
  readonly onSelect: (categoryId: string) => void;
  readonly onCreateRoot?: (kind: HouseholdCategory["kind"]) => void;
  readonly onCreateChild?: (parentId: string) => void;
  readonly onRename?: (category: HouseholdCategory) => void;
  readonly onReparent?: (category: HouseholdCategory) => void;
  readonly onArchive?: (category: HouseholdCategory) => void;
};

export function CategoryTree({
  categories,
  selectedId,
  onSelect,
  onCreateRoot,
  onCreateChild,
  onRename,
  onReparent,
  onArchive,
}: CategoryTreeProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(categories.map((category) => category.id)),
  );

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: "wrap" }}>
        {onCreateRoot !== undefined ? (
          <>
            <Button
              size="small"
              startIcon={<LineIcon name="add" />}
              onClick={() => onCreateRoot("expense")}
            >
              {t("categoryTree.addExpense")}
            </Button>
            <Button
              size="small"
              startIcon={<LineIcon name="add" />}
              onClick={() => onCreateRoot("income")}
            >
              {t("categoryTree.addIncome")}
            </Button>
          </>
        ) : null}
      </Stack>
      {categories.length === 0 ? (
        <Typography role="status" color="text.secondary">
          {t("categoryTree.empty")}
        </Typography>
      ) : (
        <Box component="ul" role="tree" aria-label={t("categoryTree.label")} sx={treeListSx}>
          {categories.map((category) => (
            <CategoryTreeItem
              key={category.id}
              category={category}
              level={1}
              selectedId={selectedId}
              expandedIds={expandedIds}
              setExpandedIds={setExpandedIds}
              onSelect={onSelect}
              onCreateChild={onCreateChild}
              onRename={onRename}
              onReparent={onReparent}
              onArchive={onArchive}
            />
          ))}
        </Box>
      )}
    </Stack>
  );
}

function CategoryTreeItem({
  category,
  level,
  selectedId,
  expandedIds,
  setExpandedIds,
  onSelect,
  onCreateChild,
  onRename,
  onReparent,
  onArchive,
}: {
  readonly category: HouseholdCategory;
  readonly level: number;
  readonly selectedId: string | null;
  readonly expandedIds: ReadonlySet<string>;
  readonly setExpandedIds: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void;
  readonly onSelect: (categoryId: string) => void;
  readonly onCreateChild?: ((parentId: string) => void) | undefined;
  readonly onRename?: ((category: HouseholdCategory) => void) | undefined;
  readonly onReparent?: ((category: HouseholdCategory) => void) | undefined;
  readonly onArchive?: ((category: HouseholdCategory) => void) | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const name = householdCategoryDisplayName(category.id, category.label);
  const hasChildren = category.children.length > 0;
  const expanded = expandedIds.has(category.id);
  const selected = selectedId === category.id;

  return (
    <Box
      component="li"
      role="treeitem"
      aria-label={name}
      aria-level={level}
      aria-expanded={hasChildren ? expanded : undefined}
    >
      <Stack
        direction="row"
        useFlexGap
        spacing={0.5}
        sx={{
          alignItems: "center",
          flexWrap: "wrap",
          minHeight: 44,
          pl: (level - 1) * 2,
        }}
      >
        {hasChildren ? (
          <IconButton
            size="small"
            aria-label={t(expanded ? "categoryTree.collapse" : "categoryTree.expand", { name })}
            onClick={() =>
              setExpandedIds((current) => {
                const next = new Set(current);
                if (next.has(category.id)) {
                  next.delete(category.id);
                } else {
                  next.add(category.id);
                }
                return next;
              })
            }
          >
            <LineIcon
              name="chevron"
              aria-hidden="true"
              sx={{ transform: expanded ? "rotate(90deg)" : undefined }}
            />
          </IconButton>
        ) : (
          <Box aria-hidden="true" sx={{ width: 40, flexShrink: 0 }} />
        )}
        <Button
          variant={selected ? "contained" : "text"}
          aria-current={selected ? "true" : undefined}
          disabled={category.archived}
          onClick={() => onSelect(category.id)}
          sx={{ justifyContent: "flex-start", textTransform: "none", minHeight: 40 }}
        >
          {name}
          {category.archived ? t("archivedSuffix") : ""}
        </Button>
        {onCreateChild !== undefined && !category.archived ? (
          <IconButton
            size="small"
            aria-label={t("categoryTree.addChild", { name })}
            onClick={() => onCreateChild(category.id)}
          >
            <LineIcon name="add" />
          </IconButton>
        ) : null}
        {onRename !== undefined && !category.archived ? (
          <IconButton
            size="small"
            aria-label={t("categoryTree.rename", { name })}
            onClick={() => onRename(category)}
          >
            <LineIcon name="edit" />
          </IconButton>
        ) : null}
        {onReparent !== undefined && !category.archived ? (
          <IconButton
            size="small"
            aria-label={t("categoryTree.move", { name })}
            onClick={() => onReparent(category)}
          >
            <LineIcon name="move" />
          </IconButton>
        ) : null}
        {onArchive !== undefined && !category.archived ? (
          <IconButton
            size="small"
            aria-label={t("categoryTree.archive", { name })}
            onClick={() => onArchive(category)}
          >
            <LineIcon name="archive" />
          </IconButton>
        ) : null}
      </Stack>
      {hasChildren && expanded ? (
        <Box component="ul" role="group" sx={treeListSx}>
          {category.children.map((child) => (
            <CategoryTreeItem
              key={child.id}
              category={child}
              level={level + 1}
              selectedId={selectedId}
              expandedIds={expandedIds}
              setExpandedIds={setExpandedIds}
              onSelect={onSelect}
              onCreateChild={onCreateChild}
              onRename={onRename}
              onReparent={onReparent}
              onArchive={onArchive}
            />
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

const treeListSx = {
  listStyle: "none",
  m: 0,
  p: 0,
} as const;
