/** Seeded household category ids and their German display names. */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  defaultHouseholdCategories,
  householdCategoryDisplayName,
  householdCategoryNameToSave,
} from "../src/household/defaultCategories";
import { i18n } from "../src/i18n";

/** RFC 4122 namespaces, as used by Python's `uuid.NAMESPACE_URL` and `uuid.NAMESPACE_DNS`. */
const namespaceUrl = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";
const namespaceDns = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

/** Root names seeded by migrations `bae4c90085b4` and `7588128af8c9`. */
const seededNames = {
  expense: [
    "Housing",
    "Groceries",
    "Dining",
    "Transport",
    "Children",
    "Health",
    "Insurance",
    "Shopping",
    "Leisure",
    "Travel",
    "Subscriptions",
    "Taxes/Fees",
    "Donations",
    "Other",
  ],
  income: ["Salary", "Benefits", "Interest/Dividends", "Other"],
} as const;

/** Subcategories seeded by migrations `c884a9b4adca` and `7588128af8c9`. */
const seededSubcategories = [
  { kind: "expense", parent: "Transport", name: "Car" },
  { kind: "expense", parent: "Transport", name: "Train & Transit" },
  { kind: "expense", parent: "Transport", name: "Bike" },
  { kind: "expense", parent: "Health", name: "Private medical (PKV & Beihilfe)" },
  { kind: "expense", parent: "Leisure", name: "Club memberships" },
] as const;

/** RFC 4122 version-5 (SHA-1, name-based) UUID, equivalent to Python's `uuid.uuid5`. */
function uuid5(namespace: string, name: string): string {
  const bytes = createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(name, "utf8")
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function seedId(kind: "expense" | "income", name: string): string {
  return uuid5(namespaceUrl, `penge:household:${kind}:${name}`);
}

function seedSubcategoryId(kind: "expense" | "income", parent: string, name: string): string {
  return uuid5(namespaceUrl, `penge:household:${kind}:${parent}/${name}`);
}

const groceries = seedId("expense", "Groceries");
const donations = seedId("expense", "Donations");
const transportCar = seedSubcategoryId("expense", "Transport", "Car");
const healthPkv = seedSubcategoryId("expense", "Health", "Private medical (PKV & Beihilfe)");
const clubMemberships = seedSubcategoryId("expense", "Leisure", "Club memberships");

describe("default household categories", () => {
  it("hard-codes exactly the ids the migrations seed", () => {
    expect(uuid5(namespaceDns, "python.org")).toBe("886313e1-3b8a-5372-9b90-0c9aee199e5d");

    const seeded = [
      ...(["expense", "income"] as const).flatMap((kind) =>
        seededNames[kind].map((englishName) => ({
          id: seedId(kind, englishName),
          kind,
          englishName,
        })),
      ),
      ...seededSubcategories.map(({ kind, parent, name }) => ({
        id: seedSubcategoryId(kind, parent, name),
        kind,
        englishName: name,
      })),
    ];
    expect(defaultHouseholdCategories.size).toBe(seeded.length);
    for (const { id, kind, englishName } of seeded) {
      expect(defaultHouseholdCategories.get(id)).toMatchObject({ kind, englishName });
    }
  });

  it("shows German names only for seeded categories that keep their seed name", async () => {
    expect(householdCategoryDisplayName(groceries, "Groceries")).toBe("Groceries");
    expect(householdCategoryDisplayName(donations, "Donations")).toBe("Donations");
    expect(householdCategoryDisplayName(transportCar, "Car")).toBe("Car");
    expect(householdCategoryDisplayName(clubMemberships, "Club memberships")).toBe(
      "Club memberships",
    );
    expect(householdCategoryDisplayName(healthPkv, "Private medical (PKV & Beihilfe)")).toBe(
      "Private medical (PKV & Beihilfe)",
    );

    await i18n.changeLanguage("de");

    expect(householdCategoryDisplayName(groceries, "Groceries")).toBe("Lebensmittel");
    expect(householdCategoryDisplayName(donations, "Donations")).toBe("Spenden");
    expect(householdCategoryDisplayName(transportCar, "Car")).toBe("Auto");
    expect(householdCategoryDisplayName(clubMemberships, "Club memberships")).toBe(
      "Vereinsmitgliedschaften",
    );
    expect(
      householdCategoryDisplayName(
        seedSubcategoryId("expense", "Transport", "Train & Transit"),
        "Train & Transit",
      ),
    ).toBe("Bahn & ÖPNV");
    expect(
      householdCategoryDisplayName(seedSubcategoryId("expense", "Transport", "Bike"), "Bike"),
    ).toBe("Fahrrad");
    expect(householdCategoryDisplayName(healthPkv, "Private medical (PKV & Beihilfe)")).toBe(
      "PKV & Beihilfe (DE)",
    );
    expect(householdCategoryDisplayName(seedId("expense", "Taxes/Fees"), "Taxes/Fees")).toBe(
      "Steuern/Gebühren",
    );
    expect(householdCategoryDisplayName(seedId("expense", "Other"), "Other")).toBe("Sonstiges");
    expect(householdCategoryDisplayName(seedId("income", "Other"), "Other")).toBe("Sonstiges");
    expect(householdCategoryDisplayName(groceries, "Food")).toBe("Food");
    expect(householdCategoryDisplayName(groceries, "Housing")).toBe("Housing");
    expect(householdCategoryDisplayName("user-groceries", "Groceries")).toBe("Groceries");
  });

  it("keeps the stored English name when the displayed German name is saved unchanged", async () => {
    const seeded = { id: groceries, label: "Groceries" };
    const seededSub = { id: healthPkv, label: "Private medical (PKV & Beihilfe)" };
    expect(householdCategoryNameToSave(seeded, "Groceries")).toBe("Groceries");
    expect(householdCategoryNameToSave(seeded, "Food")).toBe("Food");

    await i18n.changeLanguage("de");

    expect(householdCategoryNameToSave(seeded, "Lebensmittel")).toBe("Groceries");
    expect(householdCategoryNameToSave(seededSub, "PKV & Beihilfe (DE)")).toBe(
      "Private medical (PKV & Beihilfe)",
    );
    expect(
      householdCategoryNameToSave(
        { id: clubMemberships, label: "Club memberships" },
        "Vereinsmitgliedschaften",
      ),
    ).toBe("Club memberships");
    expect(householdCategoryNameToSave({ id: donations, label: "Donations" }, "Spenden")).toBe(
      "Donations",
    );
    expect(householdCategoryNameToSave(seeded, "Lebensmittel & Drogerie")).toBe(
      "Lebensmittel & Drogerie",
    );
    expect(householdCategoryNameToSave({ id: groceries, label: "Food" }, "Lebensmittel")).toBe(
      "Lebensmittel",
    );
    expect(
      householdCategoryNameToSave({ id: "user-groceries", label: "Groceries" }, "Lebensmittel"),
    ).toBe("Lebensmittel");
  });
});
