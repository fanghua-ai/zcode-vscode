import * as fs from "node:fs";
import * as path from "node:path";
import { cliDir } from "./credentials";
import { logWarn } from "./log";

export interface TurnSpeedStats {
  tps: number;
  outputTokens: number;
  reasoningTokens: number;
  requests: number;
  avgTtftMs: number;
  genMs: number;
}

export type TurnSpeedMap = Record<string, TurnSpeedStats>;

interface SqliteStatement {
  all(...values: unknown[]): unknown[];
  get(...values: unknown[]): unknown;
}

interface SqliteDb {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => SqliteDb;
}

interface AggregateRow {
  turn_id: string;
  output_tokens: number;
  reasoning_tokens: number;
  requests: number;
  avg_ttft_ms: number | null;
  gen_ms: number;
}

interface EdgeRow {
  turn_id: string;
  anchor: string | null;
}

interface UserMessageRow {
  id: string;
  turn_id: string | null;
  origin: string | null;
}

const CHUNK_SIZE = 400;
const MAX_CACHE = 2000;
// Guards against a cyclic anchor chain; real replies nest two or three levels at most.
const MAX_HOPS = 16;

/** Mirrors taskIndex.sessionDbPath(): chat bodies live in ~/.zcode/cli/db/db.sqlite. */
export function turnSpeedDbPath(): string {
  return path.join(cliDir(), "db", "db.sqlite");
}

function loadSqlite(): SqliteModule | null {
  try {
    const mod = require("node:sqlite") as SqliteModule;
    return typeof mod?.DatabaseSync === "function" ? mod : null;
  } catch (error) {
    logWarn("turnSpeed: node:sqlite unavailable; token/s stays hidden", error);
    return null;
  }
}

// One row per model request, aggregated per turn. Deduplicate retries that share an
// assistant_message_id; rows without an assistant message keep their own unique row id.
function aggregateSql(placeholders: string): string {
  return `WITH ranked AS (
    SELECT turn_id, output_tokens, reasoning_tokens,
           COALESCE(time_to_first_token_ms, first_token_at - started_at) AS ttft_ms,
           completed_at - first_token_at AS gen_ms,
           ROW_NUMBER() OVER (
             PARTITION BY turn_id, CASE WHEN assistant_message_id IS NOT NULL AND assistant_message_id <> ''
                                          THEN 'm:' || assistant_message_id ELSE 'r:' || id END
             ORDER BY started_at ASC, id ASC
           ) AS rn
    FROM model_usage
    WHERE session_id = ? AND turn_id IN (${placeholders})
      AND query_source = 'main_turn'
      AND status = 'completed'
      AND output_tokens > 0
      AND first_token_at IS NOT NULL
      AND completed_at IS NOT NULL
      AND (completed_at - first_token_at) > 0
  )
  SELECT turn_id,
         SUM(output_tokens) AS output_tokens,
         SUM(reasoning_tokens) AS reasoning_tokens,
         COUNT(*) AS requests,
         AVG(ttft_ms) AS avg_ttft_ms,
         SUM(gen_ms) AS gen_ms
  FROM ranked
  WHERE rn = 1
  GROUP BY turn_id`;
}

// A background task that completes after its reply already ended starts a new turn. Its
// parent user message is the injected result, whose anchor names the turn that launched
// the task. Each row is such a turn and the turn it has to be folded into.
const EDGES_SQL = `SELECT DISTINCT u.turn_id AS turn_id, json_extract(m.data, '$.anchor.turnId') AS anchor
  FROM model_usage u
  JOIN message m ON m.id = u.parent_user_message_id
  WHERE u.session_id = ?
    AND json_extract(m.data, '$.anchor.turnId') IS NOT NULL
    AND json_extract(m.data, '$.anchor.turnId') <> u.turn_id`;

// The transcript labels a reply by the user message that started it, while completion
// events and model_usage use the turn id. Every user message carries its turn in the anchor.
const USER_MESSAGES_SQL = `SELECT id, json_extract(data, '$.anchor.turnId') AS turn_id, json_extract(data, '$.anchor.origin') AS origin
  FROM message
  WHERE session_id = ? AND json_extract(data, '$.role') = 'user'`;

function toStats(row: AggregateRow): TurnSpeedStats | null {
  const genMs = Number(row.gen_ms);
  if (!Number.isFinite(genMs) || genMs <= 0) return null;
  const outputTokens = Number(row.output_tokens) || 0;
  if (outputTokens <= 0) return null;
  return {
    tps: (outputTokens * 1000) / genMs,
    outputTokens,
    reasoningTokens: Number(row.reasoning_tokens) || 0,
    requests: Number(row.requests) || 0,
    avgTtftMs: Number(row.avg_ttft_ms) || 0,
    genMs,
  };
}

/** Sums the turns of one reply first, then divides, so long turns carry their real weight. */
function mergeStats(parts: TurnSpeedStats[]): TurnSpeedStats {
  const total = parts.reduce((sum, part) => ({
    outputTokens: sum.outputTokens + part.outputTokens,
    reasoningTokens: sum.reasoningTokens + part.reasoningTokens,
    requests: sum.requests + part.requests,
    genMs: sum.genMs + part.genMs,
    ttftMs: sum.ttftMs + part.avgTtftMs * part.requests,
  }), { outputTokens: 0, reasoningTokens: 0, requests: 0, genMs: 0, ttftMs: 0 });
  return {
    tps: (total.outputTokens * 1000) / total.genMs,
    outputTokens: total.outputTokens,
    reasoningTokens: total.reasoningTokens,
    requests: total.requests,
    avgTtftMs: total.requests ? total.ttftMs / total.requests : 0,
    genMs: total.genMs,
  };
}

/**
 * Read-only, reply-level token/s aggregation. Never writes, checkpoints or indexes.
 * Accepts turn ids or the ids of the user messages that started the replies, and returns
 * each reply under both keys. Any database failure degrades silently to an empty result.
 */
export function queryTurnSpeeds(
  dbPath: string,
  sessionId: string,
  keys: string[]
): TurnSpeedMap {
  const result: TurnSpeedMap = {};
  const requested = [...new Set(keys)].filter(id => typeof id === "string" && id.length > 0 && id.length <= 256);
  if (!sessionId || !requested.length) return result;
  if (!fs.existsSync(dbPath)) return result;
  const sqlite = loadSqlite();
  if (!sqlite) return result;
  let db: SqliteDb | undefined;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const hasMessageTable = db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'message'")
      .get() != null;

    // Without the message table each turn stands alone, which is still a correct figure.
    const edges = new Map<string, string>();
    const turnByMessage = new Map<string, string>();
    // The question the transcript labels a reply with, by the turn that started it.
    const questionByTurn = new Map<string, string>();
    if (hasMessageTable) {
      for (const row of db.prepare(EDGES_SQL).all(sessionId) as EdgeRow[]) {
        if (row.turn_id && row.anchor) edges.set(String(row.turn_id), String(row.anchor));
      }
      for (const row of db.prepare(USER_MESSAGES_SQL).all(sessionId) as UserMessageRow[]) {
        if (!row.id || !row.turn_id) continue;
        const turnId = String(row.turn_id);
        turnByMessage.set(String(row.id), turnId);
        if (row.origin === "realUser" && !questionByTurn.has(turnId)) questionByTurn.set(turnId, String(row.id));
      }
    }
    const rootOf = (turnId: string): string => {
      let current = turnId;
      for (let hop = 0; hop < MAX_HOPS; hop++) {
        const parent = edges.get(current);
        if (!parent || parent === current) break;
        current = parent;
      }
      return current;
    };
    const requestedTurns = requested.map(key => turnByMessage.get(key) ?? key);
    // A completion event may name the continued turn; resolve every request to its reply first.
    const roots = new Set(requestedTurns.map(rootOf));
    const ids = new Set<string>(roots);
    for (const turnId of [...edges.keys(), ...edges.values()]) {
      if (roots.has(rootOf(turnId))) ids.add(turnId);
    }

    const parts = new Map<string, TurnSpeedStats[]>();
    const chunkList = [...ids];
    for (let offset = 0; offset < chunkList.length; offset += CHUNK_SIZE) {
      const chunk = chunkList.slice(offset, offset + CHUNK_SIZE);
      const rows = db.prepare(aggregateSql(chunk.map(() => "?").join(",")))
        .all(sessionId, ...chunk) as AggregateRow[];
      for (const row of rows) {
        const stats = toStats(row);
        if (!stats) continue;
        const root = rootOf(String(row.turn_id));
        const list = parts.get(root);
        if (list) list.push(stats);
        else parts.set(root, [stats]);
      }
    }
    for (const [root, list] of parts) {
      const stats = list.length === 1 ? list[0] : mergeStats(list);
      result[root] = stats;
      const question = questionByTurn.get(root);
      if (question) result[question] = stats;
    }
  } catch (error) {
    logWarn("turnSpeed query failed; token/s stays hidden", error);
    return {};
  } finally {
    try { db?.close(); } catch { /* best effort */ }
  }
  return result;
}

function cacheKey(sessionId: string, turnId: string): string {
  return `${sessionId}\0${turnId}`;
}

/** Caches completed turns; retries can force a fresh read when model_usage rows land late. */
export class TurnSpeedReader {
  private readonly cache = new Map<string, TurnSpeedStats>();

  constructor(private readonly dbPath: string = turnSpeedDbPath()) {}

  read(sessionId: string, turnIds: Iterable<string>, force = false): TurnSpeedMap {
    const unique = [...new Set(turnIds)].filter(id => typeof id === "string" && id.length > 0 && id.length <= 256);
    if (!sessionId || !unique.length) return {};
    const result: TurnSpeedMap = {};
    const missing: string[] = [];
    for (const turnId of unique) {
      const key = cacheKey(sessionId, turnId);
      const cached = force ? undefined : this.cache.get(key);
      if (cached) result[turnId] = cached;
      else missing.push(turnId);
    }
    if (missing.length) {
      const fresh = queryTurnSpeeds(this.dbPath, sessionId, missing);
      for (const [turnId, stats] of Object.entries(fresh)) {
        this.cache.set(cacheKey(sessionId, turnId), stats);
        result[turnId] = stats;
      }
      while (this.cache.size > MAX_CACHE) {
        const first = this.cache.keys().next().value;
        if (first === undefined) break;
        this.cache.delete(first);
      }
    }
    return result;
  }

  clear(): void {
    this.cache.clear();
  }
}
