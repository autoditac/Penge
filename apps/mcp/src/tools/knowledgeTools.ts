/**
 * Read-only MCP tools for navigating an Open Knowledge Format (OKF) bundle:
 *   - `list_knowledge_concepts`
 *   - `read_knowledge_concept`
 *
 * Strictly confined to `knowledgeDir` (no symlink traversal, no path escape),
 * bounded file count and byte size, and respects `PENGE_MCP_REDACT_TEXT`.
 */

import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { z } from "zod/v3";

import { ToolInputError } from "../errors.js";
import { redactTextBounded } from "../redact.js";
import type { ToolDefinition } from "../registry.js";

const MAX_CONCEPTS = 100;
const MAX_CONCEPT_BYTES = 16 * 1024;
const MAX_DEPTH = 6;

const ConceptIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,160}$/;

const ListInputSchema = z
  .object({
    prefix: z
      .string()
      .regex(/^[a-zA-Z0-9/_-]{1,80}$/)
      .optional(),
    tag: z.string().min(1).max(60).optional(),
  })
  .strict();

export type ListKnowledgeConceptsInput = z.infer<typeof ListInputSchema>;

const ConceptSummarySchema = z
  .object({
    id: z.string().min(1).max(200),
    path: z.string().min(1).max(220),
    type: z.string().max(80).nullable(),
    title: z.string().max(200).nullable(),
    description: z.string().max(400).nullable(),
    tags: z.array(z.string().max(60)).max(20),
    status: z.string().max(40).nullable(),
    verified: z.string().max(40).nullable(),
  })
  .strict();

const ListOutputSchema = z
  .object({
    available: z.boolean(),
    concept_count: z.number().int().nonnegative(),
    truncated: z.boolean(),
    concepts: z.array(ConceptSummarySchema).max(MAX_CONCEPTS),
  })
  .strict();

export type ListKnowledgeConceptsOutput = z.infer<typeof ListOutputSchema>;

const ReadInputSchema = z
  .object({
    id: z.string().regex(ConceptIdPattern, {
      message: "id must be a clean bundle-relative concept id without '..' or leading slash",
    }),
  })
  .strict();

export type ReadKnowledgeConceptInput = z.infer<typeof ReadInputSchema>;

const ReadOutputSchema = z
  .object({
    found: z.boolean(),
    id: z.string().min(1).max(200),
    type: z.string().max(80).nullable(),
    title: z.string().max(200).nullable(),
    description: z.string().max(400).nullable(),
    tags: z.array(z.string().max(60)).max(20),
    status: z.string().max(40).nullable(),
    verified: z.string().max(40).nullable(),
    truncated: z.boolean(),
    content: z.string().max(MAX_CONCEPT_BYTES).nullable(),
  })
  .strict();

export type ReadKnowledgeConceptOutput = z.infer<typeof ReadOutputSchema>;

interface ParsedFrontmatter {
  type: string | null;
  title: string | null;
  description: string | null;
  tags: string[];
  status: string | null;
  verified: string | null;
  body: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseSimpleYamlFrontmatter(raw: string): ParsedFrontmatter {
  const empty: ParsedFrontmatter = {
    type: null,
    title: null,
    description: null,
    tags: [],
    status: null,
    verified: null,
    body: raw,
  };
  if (!raw.startsWith("---\n") && !raw.startsWith("---\r\n")) {
    return empty;
  }
  const endMatch = raw.match(/\r?\n---\r?\n/);
  if (!endMatch || endMatch.index === undefined) {
    return empty;
  }
  const header = raw.slice(raw.indexOf("\n") + 1, endMatch.index);
  const body = raw.slice(endMatch.index + endMatch[0].length);
  const result: ParsedFrontmatter = { ...empty, tags: [], body };

  for (const line of header.split(/\r?\n/)) {
    if (line.startsWith(" ") || line.startsWith("\t") || line.trim() === "") continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (val === "") continue;
    if (key === "type") result.type = unquote(val).slice(0, 80);
    else if (key === "title") result.title = unquote(val).slice(0, 200);
    else if (key === "description") result.description = unquote(val).slice(0, 400);
    else if (key === "status") result.status = unquote(val).slice(0, 40);
    else if (key === "verified") result.verified = unquote(val).slice(0, 40);
    else if (key === "tags") {
      const cleaned = val.replace(/^\[/, "").replace(/\]$/, "");
      result.tags = cleaned
        .split(",")
        .map((item) => unquote(item).slice(0, 60))
        .filter((item) => item.length > 0)
        .slice(0, 20);
    }
  }
  return result;
}

function resolveKnowledgeRoot(knowledgeDir: string | undefined): string | null {
  if (!knowledgeDir || knowledgeDir.trim() === "") return null;
  try {
    const stat = lstatSync(knowledgeDir);
    if (!stat.isDirectory()) return null;
    return realpathSync(knowledgeDir);
  } catch {
    return null;
  }
}

function walkMarkdownFiles(root: string, dir: string, depth: number, acc: string[]): void {
  if (depth > MAX_DEPTH || acc.length > MAX_CONCEPTS * 2) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = join(dir, entry.name);
    let stat;
    try {
      stat = lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      walkMarkdownFiles(root, fullPath, depth + 1, acc);
    } else if (stat.isFile() && extname(entry.name).toLowerCase() === ".md") {
      const rel = relative(root, fullPath).split(sep).join("/");
      acc.push(rel);
    }
  }
}

function normalizeConceptId(rawId: string): string {
  const cleaned = rawId.trim().replace(/^\/+/, "").replace(/\.md$/i, "");
  if (
    cleaned === "" ||
    cleaned.includes("..") ||
    cleaned.includes("\\") ||
    !ConceptIdPattern.test(cleaned)
  ) {
    throw new ToolInputError(`invalid knowledge concept id: ${rawId}`);
  }
  return cleaned;
}

export interface KnowledgeToolOptions {
  knowledgeDir?: string | undefined;
}

export function listKnowledgeConceptsTool(
  options: KnowledgeToolOptions,
): ToolDefinition<ListKnowledgeConceptsInput, ListKnowledgeConceptsOutput> {
  return {
    name: "list_knowledge_concepts",
    description:
      "Read-only catalog of Open Knowledge Format (OKF) household finance context documents " +
      "(family profile, goals, property plans, non-Penge pension entitlements, DK/DE tax context). " +
      "Call this first to discover concept IDs, then read specific concepts with read_knowledge_concept.",
    inputSchema: ListInputSchema,
    outputSchema: ListOutputSchema,
    handler: async (input) => {
      const root = resolveKnowledgeRoot(options.knowledgeDir);
      if (root === null) {
        return { available: false, concept_count: 0, truncated: false, concepts: [] };
      }

      const files: string[] = [];
      walkMarkdownFiles(root, root, 0, files);

      const normalizedPrefix = input.prefix?.replace(/^\/+|\/+$/g, "").toLowerCase();
      const normalizedTag = input.tag?.trim().toLowerCase();
      const matched: z.infer<typeof ConceptSummarySchema>[] = [];

      for (const relPath of files) {
        const id = relPath.replace(/\.md$/i, "");
        if (normalizedPrefix !== undefined && !id.toLowerCase().startsWith(normalizedPrefix)) {
          continue;
        }
        let raw: string;
        try {
          raw = readFileSync(join(root, relPath), "utf8");
        } catch {
          continue;
        }
        const meta = parseSimpleYamlFrontmatter(raw);
        if (
          normalizedTag !== undefined &&
          !meta.tags.some((t) => t.toLowerCase() === normalizedTag)
        ) {
          continue;
        }
        matched.push({
          id,
          path: relPath,
          type: meta.type,
          title: meta.title === null ? null : redactTextBounded(meta.title, 200),
          description: meta.description === null ? null : redactTextBounded(meta.description, 400),
          tags: meta.tags,
          status: meta.status,
          verified: meta.verified,
        });
      }

      const truncated = matched.length > MAX_CONCEPTS;
      return {
        available: true,
        concept_count: matched.length,
        truncated,
        concepts: matched.slice(0, MAX_CONCEPTS),
      };
    },
  };
}

export function readKnowledgeConceptTool(
  options: KnowledgeToolOptions,
): ToolDefinition<ReadKnowledgeConceptInput, ReadKnowledgeConceptOutput> {
  return {
    name: "read_knowledge_concept",
    description:
      "Read a single Open Knowledge Format (OKF) household finance concept Markdown file by " +
      "its bundle-relative concept ID (e.g. 'index', 'goals/fire-and-retirement', " +
      "'household/income-and-pensions'). Live balances still come from Penge MCP data tools.",
    inputSchema: ReadInputSchema,
    outputSchema: ReadOutputSchema,
    handler: async (input) => {
      const id = normalizeConceptId(input.id);
      const root = resolveKnowledgeRoot(options.knowledgeDir);
      if (root === null) {
        return {
          found: false,
          id,
          type: null,
          title: null,
          description: null,
          tags: [],
          status: null,
          verified: null,
          truncated: false,
          content: null,
        };
      }

      const candidate = resolve(root, `${id}.md`);
      const relCheck = relative(root, candidate);
      if (relCheck.startsWith("..") || relCheck.startsWith(sep) || relCheck === "") {
        throw new ToolInputError(`knowledge concept escapes root: ${id}`);
      }

      let stat;
      try {
        stat = lstatSync(candidate);
      } catch {
        return {
          found: false,
          id,
          type: null,
          title: null,
          description: null,
          tags: [],
          status: null,
          verified: null,
          truncated: false,
          content: null,
        };
      }
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new ToolInputError(`knowledge concept must be a regular file: ${id}`);
      }
      const real = realpathSync(candidate);
      if (!real.startsWith(`${root}${sep}`)) {
        throw new ToolInputError(`knowledge concept realpath escapes root: ${id}`);
      }

      const raw = readFileSync(real, "utf8");
      const meta = parseSimpleYamlFrontmatter(raw);
      const bodyRedacted = redactTextBounded(meta.body.trim(), MAX_CONCEPT_BYTES);
      const truncated = meta.body.trim().length > MAX_CONCEPT_BYTES;

      return {
        found: true,
        id,
        type: meta.type,
        title: meta.title === null ? null : redactTextBounded(meta.title, 200),
        description: meta.description === null ? null : redactTextBounded(meta.description, 400),
        tags: meta.tags,
        status: meta.status,
        verified: meta.verified,
        truncated,
        content: bodyRedacted,
      };
    },
  };
}
