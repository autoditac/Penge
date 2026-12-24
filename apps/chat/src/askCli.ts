#!/usr/bin/env node

import { fileURLToPath } from "node:url";

import { z } from "zod/v3";

import { loadConfig, type ChatConfig } from "./config.js";
import { ChatConfigError, PengeError } from "./errors.js";
import { AnswerLanguageSchema } from "./language.js";
import { verifyMcpServerContract } from "./mcp.js";
import { LocalTokenService } from "./oauth.js";
import { ChatRuntime } from "./runtime.js";
import { GitHubCopilotRuntime, type CopilotRuntime } from "./sdk.js";
import { InMemoryChatStore } from "./store.js";
import type { StreamEvent } from "./stream.js";

export const AskCliArgsSchema = z
  .object({
    question: z.string().trim().min(1, "provide a financial question to analyze"),
    model: z.string().trim().min(1).max(128).optional(),
    language: AnswerLanguageSchema.optional(),
    json: z.boolean().default(false),
    verifyMcp: z.boolean().default(false),
  })
  .strict();

export type AskCliArgs = z.infer<typeof AskCliArgsSchema>;

export interface WritableOutput {
  write(chunk: string): boolean;
}

export interface AskCliDependencies {
  env?: NodeJS.ProcessEnv;
  stdout?: WritableOutput;
  stderr?: WritableOutput;
  createCopilotRuntime?: (config: ChatConfig) => CopilotRuntime;
  verifyContract?: (config: ChatConfig) => Promise<unknown>;
}

export function parseAskCliArgs(argv: readonly string[]): AskCliArgs {
  let model: string | undefined;
  let language: string | undefined;
  let json = false;
  let verifyMcp = false;
  const positional: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--verify-mcp") {
      verifyMcp = true;
      continue;
    }
    if (arg === "--model" || arg === "-m") {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new ChatConfigError("--model requires a non-empty model identifier");
      }
      model = next;
      index += 1;
      continue;
    }
    if (arg.startsWith("--model=")) {
      model = arg.slice("--model=".length);
      continue;
    }
    if (arg === "--language") {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new ChatConfigError('--language requires "en" or "de"');
      }
      language = next;
      index += 1;
      continue;
    }
    if (arg.startsWith("--language=")) {
      language = arg.slice("--language=".length);
      continue;
    }
    if (arg.startsWith("-")) {
      throw new ChatConfigError(`unknown option: ${arg}`);
    }
    positional.push(arg);
  }

  const parsed = AskCliArgsSchema.safeParse({
    question: positional.join(" "),
    ...(model !== undefined ? { model } : {}),
    ...(language !== undefined ? { language } : {}),
    json,
    verifyMcp,
  });
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new ChatConfigError(
      `${detail}. Usage: pnpm --filter @penge/chat ask [--model <id>] [--language en|de] [--json] "<question>"`,
    );
  }
  return parsed.data;
}

const HELP_TEXT = `Usage: just ask [--model <id>] [--language en|de] [--json] [--verify-mcp] "<question>"
       pnpm --filter @penge/chat ask [--model <id>] [--language en|de] [--json] [--verify-mcp] "<question>"

Analyze local Penge financial data via the GitHub Copilot SDK over read-only Penge MCP tools.

Options:
  -m, --model <id>   Copilot model ID (default: PENGE_CHAT_MODEL or "auto")
  --language <code>  Answer language: "en" (default) or "de" (German)
  --json             Emit structured JSON { model, answer, events }
  --verify-mcp       Probe and verify all 17 Penge MCP tool registrations before running
  -h, --help         Show this help text
`;

export async function runAskCli(
  argv: readonly string[],
  dependencies: AskCliDependencies = {},
): Promise<number> {
  const stdout = dependencies.stdout ?? process.stdout;
  const stderr = dependencies.stderr ?? process.stderr;
  if (argv.includes("--help") || argv.includes("-h")) {
    stdout.write(HELP_TEXT);
    return 0;
  }
  let parsedArgs: AskCliArgs;
  try {
    parsedArgs = parseAskCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid CLI arguments";
    stderr.write(`Error: ${message}\n`);
    return 2;
  }

  const baseEnv: NodeJS.ProcessEnv = {
    ...(dependencies.env ?? process.env),
    PENGE_CHAT_RUNTIME_MODE: "local",
    ...(parsedArgs.model !== undefined ? { PENGE_CHAT_MODEL: parsedArgs.model } : {}),
  };

  let config: ChatConfig;
  try {
    config = loadConfig(baseEnv);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid local chat configuration";
    stderr.write(`Configuration error: ${message}\n`);
    return 2;
  }

  const store = new InMemoryChatStore();
  const copilot = dependencies.createCopilotRuntime?.(config) ?? new GitHubCopilotRuntime(config);
  const runtime = new ChatRuntime(config, copilot, new LocalTokenService(), store);
  const events: StreamEvent[] = [];
  let answerText = "";
  let exitCode = 0;

  try {
    if (parsedArgs.verifyMcp) {
      await (dependencies.verifyContract ?? verifyMcpServerContract)(config);
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      void runtime
        .start(
          "local-cli",
          parsedArgs.question,
          (event) => {
            if (parsedArgs.json) {
              events.push(event);
            }
            switch (event.type) {
              case "tool": {
                if (!parsedArgs.json) {
                  stderr.write(`[mcp:${event.status}] ${event.name}\n`);
                }
                break;
              }
              case "evidence": {
                if (!parsedArgs.json) {
                  stderr.write(
                    `[evidence] ${event.title} (coverage=${event.coverage}, freshness=${event.freshness}, currency=${event.currency})\n`,
                  );
                }
                break;
              }
              case "text": {
                answerText += event.delta;
                if (!parsedArgs.json) {
                  stdout.write(event.delta);
                }
                break;
              }
              case "completion": {
                if (!parsedArgs.json) {
                  if (answerText.length > 0 && !answerText.endsWith("\n")) {
                    stdout.write("\n");
                  }
                  stderr.write(
                    `[done] coverage=${event.coverage} freshness=${event.freshness} model=${config.model}\n`,
                  );
                }
                finish();
                break;
              }
              case "error": {
                exitCode = 1;
                if (!parsedArgs.json) {
                  if (answerText.length > 0 && !answerText.endsWith("\n")) {
                    stdout.write("\n");
                  }
                  stderr.write(`Error (${event.code}): ${event.message}\n`);
                }
                finish();
                break;
              }
            }
          },
          parsedArgs.language !== undefined ? { language: parsedArgs.language } : {},
        )
        .catch((error: unknown) => {
          if (!settled) {
            settled = true;
            reject(
              error instanceof Error ? error : new PengeError("chat/cli_failed", "CLI failed"),
            );
          }
        });
    });

    if (parsedArgs.json) {
      stdout.write(
        `${JSON.stringify(
          {
            model: config.model,
            answer: answerText,
            events,
          },
          null,
          2,
        )}\n`,
      );
    }
    return exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ask Penge CLI failed";
    stderr.write(`Error: ${message}\n`);
    return 1;
  } finally {
    await runtime.close().catch(() => undefined);
    await store.close().catch(() => undefined);
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isEntrypoint) {
  void runAskCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
