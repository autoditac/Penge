import { randomUUID } from "node:crypto";
import pg from "pg";
import { z } from "zod/v3";

import { DatabasePolicyError } from "./errors.js";
import type { EncryptedEnvelope } from "./identity.js";

const { Pool } = pg;

export const StoredToolEntrySchema = z
  .object({
    name: z.string().min(1),
    status: z.enum(["started", "running", "complete", "failed"]),
    detail: z.string(),
    startedAt: z.string().datetime().optional(),
  })
  .strict();

export const StoredEvidenceEntrySchema = z
  .object({
    title: z.string().min(1),
    source: z.string().min(1),
    coverage: z.enum(["full", "partial", "missing"]),
    freshness: z.enum(["fresh", "stale", "missing"]),
    currency: z.enum(["EUR", "DKK", "mixed"]),
    summary: z.string(),
  })
  .strict();

export const ConversationMessageSchema = z
  .object({
    id: z.string().min(1),
    conversationId: z.string().min(1),
    actorId: z.string().min(1),
    sequence: z.number().int().nonnegative(),
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    status: z.enum(["complete", "cancelled", "error", "interrupted"]),
    tools: z.array(StoredToolEntrySchema),
    evidence: z.array(StoredEvidenceEntrySchema),
    assumptions: z.array(z.string()),
    createdAt: z.string().datetime(),
  })
  .strict();

export const ConversationSummarySchema = z
  .object({
    id: z.string().min(1),
    actorId: z.string().min(1),
    title: z.string().min(1).max(160),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    messageCount: z.number().int().nonnegative(),
  })
  .strict();

export const ConversationDetailSchema = z
  .object({
    id: z.string().min(1),
    actorId: z.string().min(1),
    title: z.string().min(1).max(160),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    messages: z.array(ConversationMessageSchema),
  })
  .strict();

export type StoredToolEntry = z.infer<typeof StoredToolEntrySchema>;
export type StoredEvidenceEntry = z.infer<typeof StoredEvidenceEntrySchema>;
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;

export interface AppendConversationMessageInput {
  conversationId: string;
  actorId: string;
  role: "user" | "assistant";
  content: string;
  status: "complete" | "cancelled" | "error" | "interrupted";
  tools?: StoredToolEntry[];
  evidence?: StoredEvidenceEntry[];
  assumptions?: string[];
}

export const OAuthLinkSchema = z
  .object({
    actorId: z.string().min(1),
    githubUserId: z.number().int().positive(),
    githubLogin: z.string().min(1),
    tokenEnvelope: z.unknown(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const AuditEventSchema = z
  .object({
    actorId: z.string().min(1),
    sessionId: z.string().min(1).nullable(),
    tool: z.string().min(1).nullable(),
    status: z.enum(["started", "completed", "cancelled", "timeout", "error", "denied"]),
    durationMs: z.number().int().nonnegative().nullable(),
    argumentKeys: z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/)).max(32),
  })
  .strict();

export type OAuthLink = z.infer<typeof OAuthLinkSchema>;
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export interface LockedOAuthActorStore {
  putState(stateHash: string, stateEnvelope: EncryptedEnvelope, expiresAt: string): Promise<void>;
  consumeState(stateHash: string, now?: Date): Promise<EncryptedEnvelope | null>;
  deletePendingStates(): Promise<void>;
  getLink(): Promise<OAuthLink | null>;
  upsertLink(
    githubUserId: number,
    githubLogin: string,
    tokenEnvelope: EncryptedEnvelope,
  ): Promise<void>;
  deleteLink(): Promise<void>;
}

export interface ChatStore {
  withOAuthActorLock<T>(
    actorId: string,
    operation: (lockedStore: LockedOAuthActorStore) => Promise<T>,
  ): Promise<T>;
  withOAuthCallbackLock<T>(
    actorId: string,
    stateHash: string,
    operation: (
      stateEnvelope: EncryptedEnvelope | null,
      lockedStore: LockedOAuthActorStore,
    ) => Promise<T>,
  ): Promise<T>;
  putOAuthState(
    actorId: string,
    stateHash: string,
    stateEnvelope: EncryptedEnvelope,
    expiresAt: string,
  ): Promise<void>;
  consumeOAuthState(
    actorId: string,
    stateHash: string,
    now?: Date,
  ): Promise<EncryptedEnvelope | null>;
  upsertOAuthLink(
    actorId: string,
    githubUserId: number,
    githubLogin: string,
    tokenEnvelope: EncryptedEnvelope,
  ): Promise<void>;
  getOAuthLink(actorId: string): Promise<OAuthLink | null>;
  deleteOAuthLink(actorId: string): Promise<void>;
  appendAudit(event: AuditEvent): Promise<void>;
  listConversations(actorId: string, limit?: number): Promise<ConversationSummary[]>;
  getConversation(actorId: string, conversationId: string): Promise<ConversationDetail | null>;
  createConversation(actorId: string, title: string, id?: string): Promise<ConversationSummary>;
  appendConversationMessage(input: AppendConversationMessageInput): Promise<ConversationMessage>;
  renameConversation(
    actorId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationSummary | null>;
  deleteConversation(actorId: string, conversationId: string): Promise<boolean>;
  close(): Promise<void>;
}

interface Queryable {
  query(
    query: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Array<{ table_name: string; table_schema: string }> }>;
}

export interface PostgresChatStoreOptions {
  timeoutMs?: number;
  connectionTimeoutMs?: number;
  oauthTransactionTimeoutMs?: number;
  onPoolError?: (error: Error) => void;
}

function isDatabaseTimeout(error: unknown): boolean {
  return error instanceof Error && /timeout|canceling statement/i.test(error.message);
}

export class PostgresChatStore implements ChatStore {
  private constructor(private readonly pool: pg.Pool) {}

  static async connect(
    databaseUrl: string,
    expectedRole: string,
    options: PostgresChatStoreOptions = {},
  ): Promise<PostgresChatStore> {
    const timeoutMs = options.timeoutMs ?? 5_000;
    const connectionTimeoutMs = options.connectionTimeoutMs ?? timeoutMs;
    const oauthTransactionTimeoutMs =
      options.oauthTransactionTimeoutMs ?? Math.max(timeoutMs, 20_000);
    const pool = new Pool({
      connectionString: databaseUrl,
      max: 4,
      application_name: "penge-chat",
      connectionTimeoutMillis: connectionTimeoutMs,
      query_timeout: timeoutMs,
      statement_timeout: timeoutMs,
      lock_timeout: timeoutMs,
      idle_in_transaction_session_timeout: oauthTransactionTimeoutMs,
    });
    pool.on("error", (error) => {
      options.onPoolError?.(error);
    });
    try {
      const result = await pool.query<{ role: string }>("SELECT current_user::text AS role");
      if (result.rows[0]?.role !== expectedRole) {
        throw new DatabasePolicyError(
          `chat database connection must use role ${expectedRole}, got ${result.rows[0]?.role ?? "unknown"}`,
        );
      }

      await assertNoFinanceTableAccess(pool);
      return new PostgresChatStore(pool);
    } catch (error) {
      await pool.end();
      throw error;
    }
  }

  async withOAuthActorLock<T>(
    actorId: string,
    operation: (lockedStore: LockedOAuthActorStore) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [actorId]);
      const result = await operation(this.lockedActorStore(client, actorId));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      discard = isDatabaseTimeout(error);
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async withOAuthCallbackLock<T>(
    actorId: string,
    stateHash: string,
    operation: (
      stateEnvelope: EncryptedEnvelope | null,
      lockedStore: LockedOAuthActorStore,
    ) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let locked = false;
    let discard = false;
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [actorId]);
      locked = true;
      await client.query("BEGIN");
      const stateResult = await client.query<{
        state_envelope: EncryptedEnvelope;
        expires_at: Date;
      }>(
        `DELETE FROM chat_oauth_state
         WHERE state_hash = $1 AND actor_id = $2
         RETURNING state_envelope, expires_at`,
        [stateHash, actorId],
      );
      await client.query("COMMIT");
      const row = stateResult.rows[0];
      const stateEnvelope =
        row === undefined || row.expires_at.getTime() <= Date.now() ? null : row.state_envelope;
      return await operation(stateEnvelope, this.lockedActorStore(client, actorId));
    } catch (error) {
      discard = isDatabaseTimeout(error);
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      if (locked) {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [actorId]);
        } catch {
          discard = true;
        }
      }
      client.release(discard);
    }
  }

  private lockedActorStore(client: pg.PoolClient, actorId: string): LockedOAuthActorStore {
    return {
      putState: async (stateHash, stateEnvelope, expiresAt) => {
        await client.query("DELETE FROM chat_oauth_state WHERE expires_at <= now()");
        await client.query(
          `INSERT INTO chat_oauth_state
             (state_hash, actor_id, state_envelope, expires_at)
           VALUES ($1, $2, $3::jsonb, $4)
           ON CONFLICT (actor_id) DO UPDATE SET
             state_hash = EXCLUDED.state_hash,
             state_envelope = EXCLUDED.state_envelope,
             created_at = now(),
             expires_at = EXCLUDED.expires_at`,
          [stateHash, actorId, JSON.stringify(stateEnvelope), expiresAt],
        );
      },
      consumeState: async (stateHash, now = new Date()) => {
        const stateResult = await client.query<{
          state_envelope: EncryptedEnvelope;
          expires_at: Date;
        }>(
          `DELETE FROM chat_oauth_state
           WHERE state_hash = $1 AND actor_id = $2
           RETURNING state_envelope, expires_at`,
          [stateHash, actorId],
        );
        const row = stateResult.rows[0];
        return row === undefined || row.expires_at.getTime() <= now.getTime()
          ? null
          : row.state_envelope;
      },
      deletePendingStates: async () => {
        await client.query("DELETE FROM chat_oauth_state WHERE actor_id = $1", [actorId]);
      },
      getLink: async () => {
        const result = await client.query<{
          actor_id: string;
          github_user_id: string;
          github_login: string;
          token_envelope: unknown;
          updated_at: Date;
        }>(
          `SELECT actor_id, github_user_id, github_login, token_envelope, updated_at
           FROM chat_oauth_link WHERE actor_id = $1`,
          [actorId],
        );
        const row = result.rows[0];
        return row === undefined
          ? null
          : OAuthLinkSchema.parse({
              actorId: row.actor_id,
              githubUserId: Number(row.github_user_id),
              githubLogin: row.github_login,
              tokenEnvelope: row.token_envelope,
              updatedAt: row.updated_at.toISOString(),
            });
      },
      upsertLink: async (githubUserId, githubLogin, tokenEnvelope) => {
        await client.query(
          `INSERT INTO chat_oauth_link
             (actor_id, github_user_id, github_login, token_envelope)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (actor_id) DO UPDATE SET
             github_user_id = EXCLUDED.github_user_id,
             github_login = EXCLUDED.github_login,
             token_envelope = EXCLUDED.token_envelope,
             updated_at = now()`,
          [actorId, githubUserId, githubLogin, JSON.stringify(tokenEnvelope)],
        );
      },
      deleteLink: async () => {
        await client.query("DELETE FROM chat_oauth_link WHERE actor_id = $1", [actorId]);
      },
    };
  }

  async putOAuthState(
    actorId: string,
    stateHash: string,
    stateEnvelope: EncryptedEnvelope,
    expiresAt: string,
  ): Promise<void> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      await client.query(
        `DELETE FROM chat_oauth_state
         WHERE expires_at <= now()`,
      );
      await client.query(
        `INSERT INTO chat_oauth_state
           (state_hash, actor_id, state_envelope, expires_at)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (actor_id) DO UPDATE SET
           state_hash = EXCLUDED.state_hash,
           state_envelope = EXCLUDED.state_envelope,
           created_at = now(),
           expires_at = EXCLUDED.expires_at`,
        [stateHash, actorId, JSON.stringify(stateEnvelope), expiresAt],
      );
      await client.query("COMMIT");
    } catch (error) {
      discard = isDatabaseTimeout(error);
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async consumeOAuthState(
    actorId: string,
    stateHash: string,
    now = new Date(),
  ): Promise<EncryptedEnvelope | null> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      const result = await client.query<{
        state_envelope: EncryptedEnvelope;
        expires_at: Date;
      }>(
        `DELETE FROM chat_oauth_state
         WHERE state_hash = $1 AND actor_id = $2
         RETURNING state_envelope, expires_at`,
        [stateHash, actorId],
      );
      await client.query("COMMIT");
      const row = result.rows[0];
      if (row === undefined || row.expires_at.getTime() <= now.getTime()) {
        return null;
      }
      return row.state_envelope;
    } catch (error) {
      discard = isDatabaseTimeout(error);
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async upsertOAuthLink(
    actorId: string,
    githubUserId: number,
    githubLogin: string,
    tokenEnvelope: EncryptedEnvelope,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO chat_oauth_link
         (actor_id, github_user_id, github_login, token_envelope)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (actor_id) DO UPDATE SET
         github_user_id = EXCLUDED.github_user_id,
         github_login = EXCLUDED.github_login,
         token_envelope = EXCLUDED.token_envelope,
         updated_at = now()`,
      [actorId, githubUserId, githubLogin, JSON.stringify(tokenEnvelope)],
    );
  }

  async getOAuthLink(actorId: string): Promise<OAuthLink | null> {
    const result = await this.pool.query<{
      actor_id: string;
      github_user_id: string;
      github_login: string;
      token_envelope: unknown;
      updated_at: Date;
    }>(
      `SELECT actor_id, github_user_id, github_login, token_envelope, updated_at
       FROM chat_oauth_link WHERE actor_id = $1`,
      [actorId],
    );
    const row = result.rows[0];
    return row === undefined
      ? null
      : OAuthLinkSchema.parse({
          actorId: row.actor_id,
          githubUserId: Number(row.github_user_id),
          githubLogin: row.github_login,
          tokenEnvelope: row.token_envelope,
          updatedAt: row.updated_at.toISOString(),
        });
  }

  async deleteOAuthLink(actorId: string): Promise<void> {
    await this.pool.query("DELETE FROM chat_oauth_link WHERE actor_id = $1", [actorId]);
  }

  async appendAudit(event: AuditEvent): Promise<void> {
    const parsed = AuditEventSchema.parse(event);
    await this.pool.query(
      `INSERT INTO chat_audit_event
         (actor_id, session_id, tool_name, status, duration_ms, argument_keys)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        parsed.actorId,
        parsed.sessionId,
        parsed.tool,
        parsed.status,
        parsed.durationMs,
        JSON.stringify(parsed.argumentKeys),
      ],
    );
  }

  async listConversations(actorId: string, limit = 100): Promise<ConversationSummary[]> {
    const boundedLimit = Math.max(1, Math.min(limit, 200));
    const result = await this.pool.query<{
      id: string;
      actor_id: string;
      title: string;
      created_at: Date;
      updated_at: Date;
      message_count: string | number;
    }>(
      `SELECT
         c.id,
         c.actor_id,
         c.title,
         c.created_at,
         c.updated_at,
         COUNT(m.id)::int AS message_count
       FROM chat_conversation AS c
       LEFT JOIN chat_message AS m ON m.conversation_id = c.id
       WHERE c.actor_id = $1
       GROUP BY c.id, c.actor_id, c.title, c.created_at, c.updated_at
       ORDER BY c.updated_at DESC, c.id DESC
       LIMIT $2`,
      [actorId, boundedLimit],
    );
    return result.rows.map((row) =>
      ConversationSummarySchema.parse({
        id: row.id,
        actorId: row.actor_id,
        title: row.title,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
        messageCount: Number(row.message_count),
      }),
    );
  }

  async getConversation(
    actorId: string,
    conversationId: string,
  ): Promise<ConversationDetail | null> {
    const convResult = await this.pool.query<{
      id: string;
      actor_id: string;
      title: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, actor_id, title, created_at, updated_at
       FROM chat_conversation
       WHERE id = $1 AND actor_id = $2`,
      [conversationId, actorId],
    );
    const conv = convResult.rows[0];
    if (conv === undefined) {
      return null;
    }
    const msgResult = await this.pool.query<{
      id: string;
      conversation_id: string;
      actor_id: string;
      sequence: number;
      role: "user" | "assistant";
      content: string;
      status: "complete" | "cancelled" | "error" | "interrupted";
      tools_json: unknown;
      evidence_json: unknown;
      assumptions_json: unknown;
      created_at: Date;
    }>(
      `SELECT
         id, conversation_id, actor_id, sequence, role, content, status,
         tools_json, evidence_json, assumptions_json, created_at
       FROM chat_message
       WHERE conversation_id = $1 AND actor_id = $2
       ORDER BY sequence ASC`,
      [conversationId, actorId],
    );
    return ConversationDetailSchema.parse({
      id: conv.id,
      actorId: conv.actor_id,
      title: conv.title,
      createdAt: conv.created_at.toISOString(),
      updatedAt: conv.updated_at.toISOString(),
      messages: msgResult.rows.map((row) => ({
        id: row.id,
        conversationId: row.conversation_id,
        actorId: row.actor_id,
        sequence: row.sequence,
        role: row.role,
        content: row.content,
        status: row.status,
        tools: Array.isArray(row.tools_json) ? row.tools_json : [],
        evidence: Array.isArray(row.evidence_json) ? row.evidence_json : [],
        assumptions: Array.isArray(row.assumptions_json) ? row.assumptions_json : [],
        createdAt: row.created_at.toISOString(),
      })),
    });
  }

  async createConversation(
    actorId: string,
    title: string,
    id = randomUUID(),
  ): Promise<ConversationSummary> {
    const safeTitle = title.trim().slice(0, 160) || "New conversation";
    const result = await this.pool.query<{
      id: string;
      actor_id: string;
      title: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO chat_conversation (id, actor_id, title)
       VALUES ($1, $2, $3)
       RETURNING id, actor_id, title, created_at, updated_at`,
      [id, actorId, safeTitle],
    );
    const row = result.rows[0]!;
    return ConversationSummarySchema.parse({
      id: row.id,
      actorId: row.actor_id,
      title: row.title,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      messageCount: 0,
    });
  }

  async appendConversationMessage(
    input: AppendConversationMessageInput,
  ): Promise<ConversationMessage> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const convCheck = await client.query<{ id: string }>(
        `SELECT id FROM chat_conversation WHERE id = $1 AND actor_id = $2 FOR UPDATE`,
        [input.conversationId, input.actorId],
      );
      if (convCheck.rows.length === 0) {
        throw new DatabasePolicyError("conversation not found for actor");
      }
      const seqResult = await client.query<{ next_seq: number }>(
        `SELECT COALESCE(MAX(sequence) + 1, 0)::int AS next_seq
         FROM chat_message
         WHERE conversation_id = $1`,
        [input.conversationId],
      );
      const nextSeq = seqResult.rows[0]?.next_seq ?? 0;
      const msgId = randomUUID();
      const tools = (input.tools ?? []).map((t) => StoredToolEntrySchema.parse(t));
      const evidence = (input.evidence ?? []).map((e) => StoredEvidenceEntrySchema.parse(e));
      const assumptions = input.assumptions ?? [];
      const insertResult = await client.query<{ created_at: Date }>(
        `INSERT INTO chat_message
           (id, conversation_id, actor_id, sequence, role, content, status, tools_json, evidence_json, assumptions_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb)
         RETURNING created_at`,
        [
          msgId,
          input.conversationId,
          input.actorId,
          nextSeq,
          input.role,
          input.content,
          input.status,
          JSON.stringify(tools),
          JSON.stringify(evidence),
          JSON.stringify(assumptions),
        ],
      );
      await client.query(
        `UPDATE chat_conversation SET updated_at = now() WHERE id = $1 AND actor_id = $2`,
        [input.conversationId, input.actorId],
      );
      await client.query("COMMIT");
      return ConversationMessageSchema.parse({
        id: msgId,
        conversationId: input.conversationId,
        actorId: input.actorId,
        sequence: nextSeq,
        role: input.role,
        content: input.content,
        status: input.status,
        tools,
        evidence,
        assumptions,
        createdAt: insertResult.rows[0]!.created_at.toISOString(),
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async renameConversation(
    actorId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationSummary | null> {
    const safeTitle = title.trim().slice(0, 160);
    if (safeTitle === "") return null;
    const result = await this.pool.query<{
      id: string;
      actor_id: string;
      title: string;
      created_at: Date;
      updated_at: Date;
      message_count: string | number;
    }>(
      `UPDATE chat_conversation
       SET title = $3, updated_at = now()
       WHERE id = $1 AND actor_id = $2
       RETURNING
         id,
         actor_id,
         title,
         created_at,
         updated_at,
         (SELECT COUNT(*)::int FROM chat_message WHERE conversation_id = chat_conversation.id) AS message_count`,
      [conversationId, actorId, safeTitle],
    );
    const row = result.rows[0];
    if (row === undefined) return null;
    return ConversationSummarySchema.parse({
      id: row.id,
      actorId: row.actor_id,
      title: row.title,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      messageCount: Number(row.message_count),
    });
  }

  async deleteConversation(actorId: string, conversationId: string): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM chat_conversation WHERE id = $1 AND actor_id = $2`,
      [conversationId, actorId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export async function assertNoFinanceTableAccess(queryable: Queryable): Promise<void> {
  // information_schema.tables omits materialized views, so inspect every data-bearing relation kind.
  const result = await queryable.query(
    `SELECT n.nspname AS table_schema, c.relname AS table_name
     FROM pg_catalog.pg_class AS c
     INNER JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg\\_toast%'
       AND NOT (
         n.nspname = 'public'
         AND c.relname = ANY($1::text[])
       )
       AND (
         has_table_privilege(
           current_user,
           c.oid,
           'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
         )
         OR has_any_column_privilege(
           current_user,
           c.oid,
           'SELECT,INSERT,UPDATE,REFERENCES'
         )
       )`,
    [
      [
        "chat_oauth_state",
        "chat_oauth_link",
        "chat_audit_event",
        "chat_conversation",
        "chat_message",
      ],
    ],
  );
  if (result.rows.length > 0) {
    throw new DatabasePolicyError(
      `chat database role has unexpected table access: ${result.rows
        .map((row) => `${row.table_schema}.${row.table_name}`)
        .sort()
        .join(", ")}`,
    );
  }
}

export class InMemoryChatStore implements ChatStore {
  readonly audits: AuditEvent[] = [];
  private readonly states = new Map<
    string,
    { actorId: string; envelope: EncryptedEnvelope; expiresAt: string }
  >();
  private readonly links = new Map<string, OAuthLink>();
  private readonly oauthActorLocks = new Map<string, Promise<void>>();
  private readonly conversations = new Map<string, ConversationDetail>();

  constructor(private readonly maxAuditEntries = 1_000) {}

  async withOAuthActorLock<T>(
    actorId: string,
    operation: (lockedStore: LockedOAuthActorStore) => Promise<T>,
  ): Promise<T> {
    const previous = this.oauthActorLocks.get(actorId) ?? Promise.resolve();
    let release = (): void => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.oauthActorLocks.set(actorId, current);
    await previous;
    try {
      return await operation({
        putState: async (stateHash, stateEnvelope, expiresAt) => {
          await this.putOAuthState(actorId, stateHash, stateEnvelope, expiresAt);
        },
        consumeState: async (stateHash, now) => this.consumeOAuthState(actorId, stateHash, now),
        deletePendingStates: async () => {
          for (const [stateHash, state] of this.states) {
            if (state.actorId === actorId) {
              this.states.delete(stateHash);
            }
          }
        },
        getLink: async () => this.getOAuthLink(actorId),
        upsertLink: async (githubUserId, githubLogin, tokenEnvelope) => {
          await this.upsertOAuthLink(actorId, githubUserId, githubLogin, tokenEnvelope);
        },
        deleteLink: async () => {
          await this.deleteOAuthLink(actorId);
        },
      });
    } finally {
      release();
      if (this.oauthActorLocks.get(actorId) === current) {
        this.oauthActorLocks.delete(actorId);
      }
    }
  }

  async withOAuthCallbackLock<T>(
    actorId: string,
    stateHash: string,
    operation: (
      stateEnvelope: EncryptedEnvelope | null,
      lockedStore: LockedOAuthActorStore,
    ) => Promise<T>,
  ): Promise<T> {
    return this.withOAuthActorLock(actorId, async (lockedStore) => {
      const stateEnvelope = await lockedStore.consumeState(stateHash);
      return operation(stateEnvelope, lockedStore);
    });
  }

  async putOAuthState(
    actorId: string,
    stateHash: string,
    stateEnvelope: EncryptedEnvelope,
    expiresAt: string,
  ): Promise<void> {
    this.states.set(stateHash, { actorId, envelope: stateEnvelope, expiresAt });
  }

  async consumeOAuthState(
    actorId: string,
    stateHash: string,
    now = new Date(),
  ): Promise<EncryptedEnvelope | null> {
    const value = this.states.get(stateHash);
    this.states.delete(stateHash);
    if (
      value === undefined ||
      value.actorId !== actorId ||
      new Date(value.expiresAt).getTime() <= now.getTime()
    ) {
      return null;
    }
    return value.envelope;
  }

  async upsertOAuthLink(
    actorId: string,
    githubUserId: number,
    githubLogin: string,
    tokenEnvelope: EncryptedEnvelope,
  ): Promise<void> {
    this.links.set(
      actorId,
      OAuthLinkSchema.parse({
        actorId,
        githubUserId,
        githubLogin,
        tokenEnvelope,
        updatedAt: new Date().toISOString(),
      }),
    );
  }

  async getOAuthLink(actorId: string): Promise<OAuthLink | null> {
    return this.links.get(actorId) ?? null;
  }

  async deleteOAuthLink(actorId: string): Promise<void> {
    this.links.delete(actorId);
  }

  async appendAudit(event: AuditEvent): Promise<void> {
    const parsed = AuditEventSchema.parse(event);
    if (this.audits.length >= this.maxAuditEntries) {
      this.audits.shift();
    }
    this.audits.push(parsed);
  }

  async listConversations(actorId: string, limit = 100): Promise<ConversationSummary[]> {
    const boundedLimit = Math.max(1, Math.min(limit, 200));
    return [...this.conversations.values()]
      .filter((conv) => conv.actorId === actorId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
      .slice(0, boundedLimit)
      .map((conv) => ({
        id: conv.id,
        actorId: conv.actorId,
        title: conv.title,
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
        messageCount: conv.messages.length,
      }));
  }

  async getConversation(
    actorId: string,
    conversationId: string,
  ): Promise<ConversationDetail | null> {
    const conv = this.conversations.get(conversationId);
    if (conv === undefined || conv.actorId !== actorId) {
      return null;
    }
    return { ...conv, messages: [...conv.messages] };
  }

  async createConversation(
    actorId: string,
    title: string,
    id = randomUUID(),
  ): Promise<ConversationSummary> {
    const now = new Date().toISOString();
    const safeTitle = title.trim().slice(0, 160) || "New conversation";
    const detail: ConversationDetail = {
      id,
      actorId,
      title: safeTitle,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.conversations.set(id, detail);
    return {
      id,
      actorId,
      title: safeTitle,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
    };
  }

  async appendConversationMessage(
    input: AppendConversationMessageInput,
  ): Promise<ConversationMessage> {
    const conv = this.conversations.get(input.conversationId);
    if (conv === undefined || conv.actorId !== input.actorId) {
      throw new DatabasePolicyError("conversation not found for actor");
    }
    const now = new Date().toISOString();
    const message: ConversationMessage = ConversationMessageSchema.parse({
      id: randomUUID(),
      conversationId: input.conversationId,
      actorId: input.actorId,
      sequence: conv.messages.length,
      role: input.role,
      content: input.content,
      status: input.status,
      tools: input.tools ?? [],
      evidence: input.evidence ?? [],
      assumptions: input.assumptions ?? [],
      createdAt: now,
    });
    conv.messages.push(message);
    conv.updatedAt = now;
    return message;
  }

  async renameConversation(
    actorId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationSummary | null> {
    const conv = this.conversations.get(conversationId);
    if (conv === undefined || conv.actorId !== actorId) {
      return null;
    }
    const safeTitle = title.trim().slice(0, 160);
    if (safeTitle === "") return null;
    conv.title = safeTitle;
    conv.updatedAt = new Date().toISOString();
    return {
      id: conv.id,
      actorId: conv.actorId,
      title: conv.title,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      messageCount: conv.messages.length,
    };
  }

  async deleteConversation(actorId: string, conversationId: string): Promise<boolean> {
    const conv = this.conversations.get(conversationId);
    if (conv === undefined || conv.actorId !== actorId) {
      return false;
    }
    return this.conversations.delete(conversationId);
  }

  async close(): Promise<void> {
    this.states.clear();
    this.links.clear();
    this.conversations.clear();
  }
}
