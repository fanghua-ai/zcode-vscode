import * as fs from "node:fs";
import * as path from "node:path";
import { cliDir } from "./credentials";
import { logWarn } from "./log";
import { nativeSqliteAvailable, withReadOnlySqlite } from "./taskIndex";

export interface TurnSpeedStats {
  tps: number;
  outputTokens: number;
  reasoningTokens: number;
  requests: number;
  avgTtftMs: number;
  genMs: number;
}

export type TurnSpeedMap = Record<string, TurnSpeedStats>;

export interface TurnSpeedResult {
  speeds: TurnSpeedMap;
  /** Maps continuation turn ids and user question ids to their canonical root turn id. */
  roots: Record<string, string>;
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

interface UsageMessageRow {
  turn_id: string;
  parent_user_message_id: string;
}

const CHUNK_SIZE = 400;
const MAX_CACHE = 2000;
// Guards against a cyclic anchor chain; real replies nest two or three levels at most.
const MAX_HOPS = 16;

let warnedNoSqlite = false;

/** Mirrors taskIndex.sessionDbPath(): chat bodies live in ~/.zcode/cli/db/db.sqlite. */
export function turnSpeedDbPath(): string {
  return path.join(cliDir(), "db", "db.sqlite");
}

function hasSqlite(): boolean {
  if (nativeSqliteAvailable()) return true;
  if (!warnedNoSqlite) {
    warnedNoSqlite = true;
    logWarn("turnSpeed: node:sqlite unavailable; token/s stays hidden");
  }
  return false;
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

// Background continuations and live projection turnHeaders can key off the injected
// parent_user_message_id even when that message is not a realUser prompt.
const USAGE_MESSAGES_SQL = `SELECT DISTINCT turn_id, parent_user_message_id
  FROM model_usage
  WHERE session_id = ?
    AND query_source = 'main_turn'
    AND turn_id IS NOT NULL AND turn_id <> ''
    AND parent_user_message_id IS NOT NULL AND parent_user_message_id <> ''`;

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
 * Read-only, reply-level token/s aggregation plus continuation/question-to-root mappings.
 * Never writes, checkpoints or indexes. Any database failure degrades silently to empty.
 */
export function queryTurnSpeedsWithRoots(
  dbPath: string,
  sessionId: string,
  keys: string[]
): TurnSpeedResult {
  const speeds: TurnSpeedMap = {};
  const rootsMap: Record<string, string> = {};
  const requested = [...new Set(keys)].filter(id => typeof id === "string" && id.length > 0 && id.length <= 256);
  if (!sessionId || !requested.length) return { speeds, roots: rootsMap };
  if (!fs.existsSync(dbPath)) return { speeds, roots: rootsMap };
  if (!hasSqlite()) return { speeds, roots: rootsMap };
  try {
    withReadOnlySqlite(dbPath, db => {
      const tableRows = db.all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('model_usage', 'message')"
      ) as Array<{ name?: string }>;
      const tables = new Set(tableRows.map(row => row.name));
      // Older ZCode desktops predate model_usage; stay quiet instead of warning on every read.
      if (!tables.has("model_usage")) return;
      const hasMessageTable = tables.has("message");

      // Without the message table each turn stands alone, which is still a correct figure.
      const edges = new Map<string, string>();
      const turnByMessage = new Map<string, string>();
      // The question the transcript labels a reply with, by the turn that started it.
      const questionByTurn = new Map<string, string>();
      if (hasMessageTable) {
        for (const row of db.all(EDGES_SQL, [sessionId]) as EdgeRow[]) {
          if (row.turn_id && row.anchor) edges.set(String(row.turn_id), String(row.anchor));
        }
        for (const row of db.all(USER_MESSAGES_SQL, [sessionId]) as UserMessageRow[]) {
          if (!row.id || !row.turn_id) continue;
          const turnId = String(row.turn_id);
          turnByMessage.set(String(row.id), turnId);
          if (row.origin === "realUser" && !questionByTurn.has(turnId)) questionByTurn.set(turnId, String(row.id));
        }
      }
      const usageParentMessages: Array<[string, string]> = [];
      for (const row of db.all(USAGE_MESSAGES_SQL, [sessionId]) as UsageMessageRow[]) {
        if (!row.turn_id || !row.parent_user_message_id) continue;
        const msgId = String(row.parent_user_message_id);
        const turnId = String(row.turn_id);
        usageParentMessages.push([msgId, turnId]);
        if (!turnByMessage.has(msgId)) turnByMessage.set(msgId, turnId);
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
        const rows = db.all(aggregateSql(chunk.map(() => "?").join(",")), [sessionId, ...chunk]) as AggregateRow[];
        for (const row of rows) {
          const stats = toStats(row);
          if (!stats) continue;
          const turnId = String(row.turn_id);
          const root = rootOf(turnId);
          const list = parts.get(root);
          if (list) list.push(stats);
          else parts.set(root, [stats]);
          if (turnId !== root) rootsMap[turnId] = root;
        }
      }
      for (const [root, list] of parts) {
        const stats = list.length === 1 ? list[0] : mergeStats(list);
        speeds[root] = stats;
        const question = questionByTurn.get(root);
        if (question) {
          speeds[question] = stats;
          if (question !== root) rootsMap[question] = root;
        }
      }
      for (const turnId of edges.keys()) {
        const root = rootOf(turnId);
        if (turnId !== root && root in speeds) rootsMap[turnId] = root;
      }
      for (const [msgId, turnId] of turnByMessage) {
        const root = rootOf(turnId);
        if (msgId !== root && root in speeds) rootsMap[msgId] = root;
      }
      for (const [msgId, turnId] of usageParentMessages) {
        const root = rootOf(turnId);
        if (msgId !== root && root in speeds) rootsMap[msgId] = root;
      }
    });
  } catch (error) {
    logWarn("turnSpeed query failed; token/s stays hidden", error);
    return { speeds: {}, roots: {} };
  }
  return { speeds, roots: rootsMap };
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
  return queryTurnSpeedsWithRoots(dbPath, sessionId, keys).speeds;
}

function cacheKey(sessionId: string, turnId: string): string {
  return `${sessionId}\0${turnId}`;
}

function trimMap<V>(map: Map<string, V>, limit: number): void {
  while (map.size > limit) {
    const first = map.keys().next().value;
    if (first === undefined) break;
    map.delete(first);
  }
}

/** Caches completed turns; retries can force a fresh read when model_usage rows land late. */
export class TurnSpeedReader {
  private readonly cache = new Map<string, TurnSpeedStats>();
  private readonly rootCache = new Map<string, string>();

  constructor(private readonly dbPath?: string) {}

  readWithRoots(sessionId: string, turnIds: Iterable<string>, force = false): TurnSpeedResult {
    const unique = [...new Set(turnIds)].filter(id => typeof id === "string" && id.length > 0 && id.length <= 256);
    if (!sessionId || !unique.length) return { speeds: {}, roots: {} };
    const speeds: TurnSpeedMap = {};
    const roots: Record<string, string> = {};
    const missing: string[] = [];
    for (const turnId of unique) {
      const key = cacheKey(sessionId, turnId);
      const cachedRoot = force ? undefined : this.rootCache.get(key);
      const cachedDirect = force ? undefined : this.cache.get(key);
      const cached = cachedDirect ?? (cachedRoot ? this.cache.get(cacheKey(sessionId, cachedRoot)) : undefined);
      if (cached) {
        if (cachedDirect) speeds[turnId] = cachedDirect;
        if (cachedRoot) {
          roots[turnId] = cachedRoot;
          speeds[cachedRoot] = cached;
        }
      } else {
        missing.push(turnId);
      }
    }
    if (missing.length) {
      const fresh = queryTurnSpeedsWithRoots(this.dbPath ?? turnSpeedDbPath(), sessionId, missing);
      for (const [turnId, stats] of Object.entries(fresh.speeds)) {
        this.cache.set(cacheKey(sessionId, turnId), stats);
        speeds[turnId] = stats;
      }
      for (const [alias, root] of Object.entries(fresh.roots)) {
        this.rootCache.set(cacheKey(sessionId, alias), root);
        roots[alias] = root;
      }
      trimMap(this.cache, MAX_CACHE);
      trimMap(this.rootCache, MAX_CACHE);
    }
    return { speeds, roots };
  }

  read(sessionId: string, turnIds: Iterable<string>, force = false): TurnSpeedMap {
    return this.readWithRoots(sessionId, turnIds, force).speeds;
  }

  clear(): void {
    this.cache.clear();
    this.rootCache.clear();
  }
}
