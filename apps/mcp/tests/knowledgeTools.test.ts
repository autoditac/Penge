import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { setTextRedactionEnabled } from "../src/redact.js";
import {
  listKnowledgeConceptsTool,
  readKnowledgeConceptTool,
} from "../src/tools/knowledgeTools.js";

const CTX = { serverName: "penge-mcp", serverVersion: "0.0.0-test" };
const tempDirs: string[] = [];

function createBundle(): string {
  const dir = mkdtempSync(join(tmpdir(), "penge-okf-test-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "goals"), { recursive: true });
  writeFileSync(
    join(dir, "index.md"),
    [
      "---",
      "type: Index",
      "title: Synthetic Household OKF",
      "description: Root overview of synthetic household plans.",
      "tags: [okf, household]",
      "status: stable",
      "verified: human-reviewed",
      "---",
      "",
      "# Root",
      "See [Goals](/goals/fire.md).",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "goals", "fire.md"),
    [
      "---",
      "type: Goal",
      "title: Early Retirement Target",
      "description: Synthetic age-60 retirement plan.",
      "tags: [fire, retirement]",
      "status: stable",
      "---",
      "",
      "Target reserve: 50,000 EUR. Ref 1234567890.",
    ].join("\n"),
  );
  return dir;
}

afterEach(() => {
  setTextRedactionEnabled(true);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("OKF knowledge MCP tools", () => {
  it("lists concepts with parsed frontmatter and supports prefix/tag filtering", async () => {
    const dir = createBundle();
    const listTool = listKnowledgeConceptsTool({ knowledgeDir: dir });

    const all = listTool.outputSchema.parse(await listTool.handler({}, CTX));
    expect(all.available).toBe(true);
    expect(all.concept_count).toBe(2);
    expect(all.concepts.map((c) => c.id)).toEqual(["goals/fire", "index"]);
    expect(all.concepts[0]).toMatchObject({
      type: "Goal",
      title: "Early Retirement Target",
      tags: ["fire", "retirement"],
      status: "stable",
    });

    const filtered = listTool.outputSchema.parse(
      await listTool.handler({ prefix: "goals", tag: "fire" }, CTX),
    );
    expect(filtered.concepts.map((c) => c.id)).toEqual(["goals/fire"]);
  });

  it("reads a concept by ID, applies redaction when enabled, and blocks traversal/symlinks", async () => {
    const dir = createBundle();
    const outside = mkdtempSync(join(tmpdir(), "penge-okf-outside-"));
    tempDirs.push(outside);
    writeFileSync(join(outside, "secret.md"), "top secret");
    symlinkSync(join(outside, "secret.md"), join(dir, "leak.md"));

    const readTool = readKnowledgeConceptTool({ knowledgeDir: dir });
    setTextRedactionEnabled(true);
    const goal = readTool.outputSchema.parse(await readTool.handler({ id: "goals/fire" }, CTX));
    expect(goal.found).toBe(true);
    expect(goal.content).toContain("50,000 EUR");
    expect(goal.content).toContain("[REDACTED]");

    await expect(readTool.handler({ id: "leak" }, CTX)).rejects.toThrow(/regular file/);
    expect(() => readTool.inputSchema.parse({ id: "../secret" })).toThrow();
  });

  it("returns available=false / found=false cleanly when knowledgeDir is unset", async () => {
    const listTool = listKnowledgeConceptsTool({});
    const readTool = readKnowledgeConceptTool({});
    expect(await listTool.handler({}, CTX)).toEqual({
      available: false,
      concept_count: 0,
      truncated: false,
      concepts: [],
    });
    expect((await readTool.handler({ id: "index" }, CTX)).found).toBe(false);
  });
});
