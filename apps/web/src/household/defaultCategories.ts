/** Display names for the household categories seeded by the categorization
 * migrations (`bae4c90085b4`, `c884a9b4adca`, `7588128af8c9`).
 *
 * The server stores and returns the English seed names. In the German UI a
 * seeded category is shown under its German name as long as it still has its
 * seed id and its stored name is unchanged; a renamed category, or a user
 * category that happens to share a seed name, always shows its stored name.
 */

import { currentLanguage, i18n } from "../i18n";
import type { HouseholdCategory } from "./types";

type DefaultCategoryKey =
  | "expense.housing"
  | "expense.groceries"
  | "expense.dining"
  | "expense.transport"
  | "expense.transportCar"
  | "expense.transportTrainTransit"
  | "expense.transportBike"
  | "expense.children"
  | "expense.health"
  | "expense.healthPkvBeihilfe"
  | "expense.insurance"
  | "expense.shopping"
  | "expense.leisure"
  | "expense.leisureClubMemberships"
  | "expense.travel"
  | "expense.subscriptions"
  | "expense.taxesFees"
  | "expense.donations"
  | "expense.other"
  | "income.salary"
  | "income.benefits"
  | "income.interestDividends"
  | "income.other";

export type DefaultHouseholdCategory = {
  readonly kind: HouseholdCategory["kind"];
  readonly englishName: string;
  readonly key: DefaultCategoryKey;
};

/** Seed UUID for the German private medical reimbursement subcategory (PKV & Beihilfe). */
export const PKV_CATEGORY_ID = "28beabf8-7716-55b5-ac9e-1d144660e5fa";

/** Seed ids are `uuid5(NAMESPACE_URL, "penge:household:{kind}:{name}")` for roots
 * and `uuid5(NAMESPACE_URL, "penge:household:{kind}:{parent}/{name}")` for subcategories.
 */
export const defaultHouseholdCategories: ReadonlyMap<string, DefaultHouseholdCategory> = new Map([
  [
    "ecfcd615-1a00-5083-9bb8-b30e3b714cf2",
    { kind: "expense", englishName: "Housing", key: "expense.housing" },
  ],
  [
    "483f3301-073f-51a6-8c8e-d3f5b899ce26",
    { kind: "expense", englishName: "Groceries", key: "expense.groceries" },
  ],
  [
    "bdb50735-d3aa-5473-93d7-ea8ca23dedb2",
    { kind: "expense", englishName: "Dining", key: "expense.dining" },
  ],
  [
    "0f28bb82-41a9-50c2-a911-636bd40af189",
    { kind: "expense", englishName: "Transport", key: "expense.transport" },
  ],
  [
    "03a22598-521d-5157-b823-e81a7c71b761",
    { kind: "expense", englishName: "Car", key: "expense.transportCar" },
  ],
  [
    "454bb13f-b49c-5694-9a34-6f41d7fbf7f7",
    {
      kind: "expense",
      englishName: "Train & Transit",
      key: "expense.transportTrainTransit",
    },
  ],
  [
    "21a549c7-dc60-5565-b3b6-33c98e8e8e3f",
    { kind: "expense", englishName: "Bike", key: "expense.transportBike" },
  ],
  [
    "8e25a800-1a3e-52f2-b72d-fe5e89adb89d",
    { kind: "expense", englishName: "Children", key: "expense.children" },
  ],
  [
    "6932732b-0bd8-547b-9231-368aadf44849",
    { kind: "expense", englishName: "Health", key: "expense.health" },
  ],
  [
    "28beabf8-7716-55b5-ac9e-1d144660e5fa",
    {
      kind: "expense",
      englishName: "Private medical (PKV & Beihilfe)",
      key: "expense.healthPkvBeihilfe",
    },
  ],
  [
    "fa1f8603-5745-5336-90de-a3f60990c2a5",
    { kind: "expense", englishName: "Insurance", key: "expense.insurance" },
  ],
  [
    "efed4f4b-0817-5d89-842d-f52d586c7cad",
    { kind: "expense", englishName: "Shopping", key: "expense.shopping" },
  ],
  [
    "99846c64-a460-5e47-8677-be9451f63650",
    { kind: "expense", englishName: "Leisure", key: "expense.leisure" },
  ],
  [
    "168c0473-aee7-5623-9ac3-6e9b8b6e6ea9",
    {
      kind: "expense",
      englishName: "Club memberships",
      key: "expense.leisureClubMemberships",
    },
  ],
  [
    "cd85cda0-190c-5d0b-b5dd-1f9d4b1ad54c",
    { kind: "expense", englishName: "Travel", key: "expense.travel" },
  ],
  [
    "e4414105-47fd-5d77-9c14-59b8a0d71cb1",
    { kind: "expense", englishName: "Subscriptions", key: "expense.subscriptions" },
  ],
  [
    "8c75abee-9789-57ef-b9a2-bdbdf30f67e4",
    { kind: "expense", englishName: "Taxes/Fees", key: "expense.taxesFees" },
  ],
  [
    "58f85dc4-4bf2-5434-b3e7-ef40d163619a",
    { kind: "expense", englishName: "Donations", key: "expense.donations" },
  ],
  [
    "c91a7570-6672-5725-bbf0-9bda3eac4afc",
    { kind: "expense", englishName: "Other", key: "expense.other" },
  ],
  [
    "379adaa8-2937-5bfe-bcc4-de297190938d",
    { kind: "income", englishName: "Salary", key: "income.salary" },
  ],
  [
    "6b8adb38-fd6e-50b5-b08a-2e85f9866606",
    { kind: "income", englishName: "Benefits", key: "income.benefits" },
  ],
  [
    "d5bca6ad-b0b9-5653-a95d-b567bf183d72",
    { kind: "income", englishName: "Interest/Dividends", key: "income.interestDividends" },
  ],
  [
    "b586fbdb-d1af-51bc-98ee-dea6d8ca27de",
    { kind: "income", englishName: "Other", key: "income.other" },
  ],
] satisfies readonly (readonly [string, DefaultHouseholdCategory])[]);

/** The seed definition when `id` is a seeded category still under its seed name. */
function unrenamedDefault(id: string, storedName: string): DefaultHouseholdCategory | null {
  const seed = defaultHouseholdCategories.get(id);
  return seed !== undefined && seed.englishName === storedName ? seed : null;
}

/** The name to show for a category: German seed names in the German UI, the
 * stored name everywhere else. */
export function householdCategoryDisplayName(id: string, storedName: string): string {
  if (currentLanguage() !== "de") {
    return storedName;
  }
  const seed = unrenamedDefault(id, storedName);
  return seed === null ? storedName : i18n.t(`household:defaultCategories.${seed.key}`);
}

/** The name to persist when a category form is submitted with `submittedName`.
 *
 * Submitting the displayed (translated) name of an unrenamed seed category
 * keeps its stored English name, so opening and saving a category editor never
 * silently renames it to the German display name.
 */
export function householdCategoryNameToSave(
  category: Pick<HouseholdCategory, "id" | "label">,
  submittedName: string,
): string {
  const seed = unrenamedDefault(category.id, category.label);
  if (
    seed !== null &&
    submittedName === householdCategoryDisplayName(category.id, category.label)
  ) {
    return category.label;
  }
  return submittedName;
}
