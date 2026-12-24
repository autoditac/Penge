import { householdCategoryDisplayName } from "./defaultCategories";
import type { HouseholdCategory } from "./types";

export type HouseholdCategoryOption = {
  readonly id: string;
  readonly path: string;
  readonly kind: HouseholdCategory["kind"];
  readonly archived: boolean;
};

/** Category options with display paths in the active UI language. Call this
 * during render so paths follow a language switch. */
export function flattenHouseholdCategories(
  categories: readonly HouseholdCategory[],
  parentPath = "",
): readonly HouseholdCategoryOption[] {
  return categories.flatMap((category) => {
    const label = householdCategoryDisplayName(category.id, category.label);
    const path = parentPath === "" ? label : `${parentPath} / ${label}`;
    return [
      { id: category.id, path, kind: category.kind, archived: category.archived },
      ...flattenHouseholdCategories(category.children, path),
    ];
  });
}
