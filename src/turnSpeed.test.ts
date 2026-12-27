import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { queryTurnSpeeds, queryTurnSpeedsWithRoots, TurnSpeedReader, type TurnSpeedStats } from "./turnSpeed";

interface Database {
  exec(sql: string): void;
  prepare(sql: string): { run(...args: unknown[]): unknown };
  close(): void;
}
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (file: string) => Database };

type Row = {
  id: string;
  session_id?: string;
  turn_id?: string | null;
  assistant_message_id?: string | null;
  parent_user_message_id?: string | null;
  query_source?: string;
  status?: string;
  started_at?: number;
  first_token_at?: number | null;
  completed_at?: number | null;
  duration_ms?: number | null;
  time_to_first_token_ms?: number | null;
  output_tokens?: number;
  reasoning_tokens?: number;
  tool_call_count?: number;
};

/** A user message and the turn its anchor points to. */
type Anchor = { origin?: string; turnId?: string };

const SESSION = "sess_test";

function insertUsage(db: Database, r: Row): void {
  db.prepare(`INSERT INTO model_usage
    (id, session_id, turn_id, assistant_message_id, parent_user_message_id, query_source, status, started_at,
     first_token_at, completed_at, duration_ms, time_to_first_token_ms,
     output_tokens, reasoning_tokens, tool_call_count)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    r.id, r.session_id ?? SESSION, r.turn_id ?? null, r.assistant_message_id ?? null,
    r.parent_user_message_id ?? null,
    r.query_source ?? "main_turn", r.status ?? "completed",
    r.started_at ?? 1000, r.first_token_at === undefined ? 2000 : r.first_token_at,
    r.completed_at === undefined ? 3000 : r.completed_at,
    r.duration_ms === undefined ? 2000 : r.duration_ms,
    r.time_to_first_token_ms === undefined ? 1000 : r.time_to_first_token_ms,
    r.output_tokens ?? 100, r.reasoning_tokens ?? 0, r.tool_call_count ?? 0
  );
}

function fixture(
  t: TestContext,
  rows: Row[] = [],
  anchors: Record<string, Anchor> = {},
  options: { messageTable?: boolean } = {}
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-turn-speed-test-"));
  const dbPath = path.join(root, "db.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT,
    assistant_message_id TEXT, parent_user_message_id TEXT, query_source TEXT NOT NULL, status TEXT NOT NULL,
    started_at INTEGER NOT NULL, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER,
    output_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
    tool_call_count INTEGER NOT NULL DEFAULT 0
  )`);
  // One transaction for the seed rows: committing each insert on its own costs tens of seconds at scale.
  db.exec("BEGIN");
  if (options.messageTable !== false) {
    db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)");
    const insert = db.prepare("INSERT INTO message (id, session_id, data) VALUES (?,?,?)");
    for (const [id, anchor] of Object.entries(anchors)) {
      insert.run(id, SESSION, JSON.stringify({ role: "user", anchor }));
    }
  }
  for (const r of rows) insertUsage(db, r);
  db.exec("COMMIT");
  db.close();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return dbPath;
}

function row(id: string, turnId: string, overrides: Partial<Row> = {}): Row {
  return { id, turn_id: turnId, ...overrides };
}

test("single-request turn uses timestamp delta and output_tokens only", t => {
  const dbPath = fixture(t, [row("r1", "turn_1", {
    output_tokens: 400, reasoning_tokens: 120, tool_call_count: 2,
    started_at: 1000, first_token_at: 1500, completed_at: 3500,
    duration_ms: 2500, time_to_first_token_ms: 500,
  })]);
  const speeds = queryTurnSpeeds(dbPath, SESSION, ["turn_1"]);
  assert.deepEqual(speeds.turn_1, {
    tps: 200, outputTokens: 400, reasoningTokens: 120, requests: 1, avgTtftMs: 500, genMs: 2000,
  });
});

test("multi-request turn sums tokens and generation time, excludes tool gaps and ttft", t => {
  const dbPath = fixture(t, [
    row("r1", "turn_multi", { output_tokens: 100, reasoning_tokens: 20, started_at: 1000, first_token_at: 1300, completed_at: 1800, duration_ms: 800, time_to_first_token_ms: 300 }),
    row("r2", "turn_multi", { output_tokens: 300, reasoning_tokens: 50, started_at: 9000, first_token_at: 9200, completed_at: 9700, duration_ms: 700, time_to_first_token_ms: 200, tool_call_count: 3 }),
  ]);
  const stats = queryTurnSpeeds(dbPath, SESSION, ["turn_multi"]).turn_multi;
  assert.deepEqual(stats, {
    tps: 400, outputTokens: 400, reasoningTokens: 70, requests: 2, avgTtftMs: 250, genMs: 1000,
  });
});

test("filters non main_turn, unfinished, cancelled, zero-token and non-positive generation", t => {
  const dbPath = fixture(t, [
    row("ok", "turn_mix", { output_tokens: 500, started_at: 0, first_token_at: 100, completed_at: 1100, duration_ms: 1100, time_to_first_token_ms: 100 }),
    row("sub", "turn_mix", { query_source: "subagent", output_tokens: 900, started_at: 0, first_token_at: 100, completed_at: 200, duration_ms: 200, time_to_first_token_ms: 100 }),
    row("compact", "turn_mix", { query_source: "compact", output_tokens: 900, started_at: 0, first_token_at: 100, completed_at: 200, duration_ms: 200, time_to_first_token_ms: 100 }),
    row("err", "turn_mix", { status: "error", output_tokens: 900, started_at: 0, first_token_at: 100, completed_at: 200, duration_ms: 200, time_to_first_token_ms: 100 }),
    row("cancel", "turn_mix", { status: "cancelled", output_tokens: 900, started_at: 0, first_token_at: 100, completed_at: 200, duration_ms: 200, time_to_first_token_ms: 100 }),
    row("running", "turn_mix", { status: "running", output_tokens: 900, completed_at: null }),
    row("zero", "turn_mix", { output_tokens: 0, started_at: 0, first_token_at: 100, completed_at: 1100 }),
    row("nofirst", "turn_mix", { first_token_at: null, completed_at: 2000 }),
    row("noend", "turn_mix", { completed_at: null }),
    row("flat", "turn_mix", { output_tokens: 900, started_at: 0, first_token_at: 100, completed_at: 100, duration_ms: 100, time_to_first_token_ms: 100 }),
  ]);
  const speeds = queryTurnSpeeds(dbPath, SESSION, ["turn_mix"]);
  assert.equal(speeds.turn_mix?.requests, 1);
  assert.equal(speeds.turn_mix?.outputTokens, 500);
  assert.equal(speeds.turn_mix?.tps, 500);
  assert.equal("turn_other" in speeds, false);
});

test("retries sharing assistant_message_id are counted once; null or empty ids stay distinct", t => {
  const dbPath = fixture(t, [
    row("a1", "turn_dup", { assistant_message_id: "msg_dup", output_tokens: 100, started_at: 0, first_token_at: 100, completed_at: 600, duration_ms: 600, time_to_first_token_ms: 100 }),
    row("a2", "turn_dup", { assistant_message_id: "msg_dup", output_tokens: 999, started_at: 1000, first_token_at: 1100, completed_at: 1600, duration_ms: 600, time_to_first_token_ms: 100 }),
    row("b1", "turn_dup", { assistant_message_id: null, output_tokens: 200, started_at: 2000, first_token_at: 2100, completed_at: 2600, duration_ms: 600, time_to_first_token_ms: 100 }),
    row("b2", "turn_dup", { assistant_message_id: null, output_tokens: 200, started_at: 3000, first_token_at: 3100, completed_at: 3600, duration_ms: 600, time_to_first_token_ms: 100 }),
    row("c1", "turn_dup", { assistant_message_id: "", output_tokens: 200, started_at: 4000, first_token_at: 4100, completed_at: 4600, duration_ms: 600, time_to_first_token_ms: 100 }),
    row("c2", "turn_dup", { assistant_message_id: "", output_tokens: 200, started_at: 5000, first_token_at: 5100, completed_at: 5600, duration_ms: 600, time_to_first_token_ms: 100 }),
  ]);
  const stats = queryTurnSpeeds(dbPath, SESSION, ["turn_dup"]).turn_dup;
  assert.equal(stats.requests, 5);
  assert.equal(stats.outputTokens, 900);
  assert.equal(stats.genMs, 2500);
  assert.equal(stats.tps, 900 * 1000 / 2500);
});

test("a reply continued after a background task folds into the turn that started it", t => {
  const dbPath = fixture(t, [
    row("q1", "turn_root", { parent_user_message_id: "msg_question", output_tokens: 600, started_at: 0, first_token_at: 100, completed_at: 3100, duration_ms: 3100, time_to_first_token_ms: 100 }),
    row("q2", "turn_cont", { parent_user_message_id: "msg_result", output_tokens: 300, started_at: 9000, first_token_at: 9200, completed_at: 10200, duration_ms: 1200, time_to_first_token_ms: 200 }),
  ], {
    msg_question: { origin: "realUser", turnId: "turn_root" },
    msg_result: { origin: "backgroundResult", turnId: "turn_root" },
  });
  const expected = { tps: 225, outputTokens: 900, reasoningTokens: 0, requests: 2, avgTtftMs: 150, genMs: 4000 };
  const reply = { turn_root: expected, msg_question: expected };
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["turn_root"]), reply);
  // The transcript labels the reply by its question, a completion event by the continued turn.
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["msg_question"]), reply);
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["turn_cont"]), reply);
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["turn_other"]), {});
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["msg_unknown"]), {});
});

test("nested background continuations resolve to the original question turn", t => {
  const dbPath = fixture(t, [
    row("a1", "turn_root", { parent_user_message_id: "msg_q", output_tokens: 100, started_at: 0, first_token_at: 100, completed_at: 1100, duration_ms: 1100, time_to_first_token_ms: 100 }),
    row("b1", "turn_c1", { parent_user_message_id: "msg_bg1", output_tokens: 100, started_at: 2000, first_token_at: 2100, completed_at: 3100, duration_ms: 1100, time_to_first_token_ms: 100 }),
    row("c1", "turn_c2", { parent_user_message_id: "msg_bg2", output_tokens: 100, started_at: 4000, first_token_at: 4100, completed_at: 5100, duration_ms: 1100, time_to_first_token_ms: 100 }),
  ], {
    msg_q: { origin: "realUser", turnId: "turn_root" },
    msg_bg1: { origin: "backgroundResult", turnId: "turn_root" },
    msg_bg2: { origin: "backgroundResult", turnId: "turn_c1" },
  });
  const reply = { tps: 100, outputTokens: 300, reasoningTokens: 0, requests: 3, avgTtftMs: 100, genMs: 3000 };
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["turn_c2"]), { turn_root: reply, msg_q: reply });
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["msg_q"]), { turn_root: reply, msg_q: reply });
});

test("a message whose anchor is its own turn is not folded elsewhere", t => {
  const dbPath = fixture(t, [
    row("s1", "turn_solo", { parent_user_message_id: "msg_reminder", output_tokens: 100, started_at: 0, first_token_at: 100, completed_at: 1100, duration_ms: 1100, time_to_first_token_ms: 100 }),
  ], { msg_reminder: { origin: "synthetic", turnId: "turn_solo" } });
  assert.deepEqual(Object.keys(queryTurnSpeeds(dbPath, SESSION, ["turn_solo"])), ["turn_solo"]);
  // A hidden reminder still locates its turn, but it is not the label of the reply.
  assert.deepEqual(Object.keys(queryTurnSpeeds(dbPath, SESSION, ["msg_reminder"])), ["turn_solo"]);
});

test("without a message table each turn stays on its own", t => {
  const dbPath = fixture(t, [
    row("q1", "turn_root", { parent_user_message_id: "msg_question", output_tokens: 600, started_at: 0, first_token_at: 100, completed_at: 3100, duration_ms: 3100, time_to_first_token_ms: 100 }),
    row("q2", "turn_cont", { parent_user_message_id: "msg_result", output_tokens: 300, started_at: 9000, first_token_at: 9200, completed_at: 10200, duration_ms: 1200, time_to_first_token_ms: 200 }),
  ], {}, { messageTable: false });
  assert.equal(queryTurnSpeeds(dbPath, SESSION, ["turn_root"]).turn_root?.outputTokens, 600);
  assert.equal(queryTurnSpeeds(dbPath, SESSION, ["turn_cont"]).turn_cont?.outputTokens, 300);
});

test("empty results, missing database and bad SQL degrade silently; reader caches until forced", t => {
  const dbPath = fixture(t, [row("r1", "turn_late", { output_tokens: 200, started_at: 0, first_token_at: 100, completed_at: 1100, duration_ms: 1100, time_to_first_token_ms: 100 })]);
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, []), {});
  assert.deepEqual(queryTurnSpeeds(path.join(path.dirname(dbPath), "missing.sqlite"), SESSION, ["turn_late"]), {});
  assert.deepEqual(queryTurnSpeeds(dbPath, "sess_other", ["turn_late"]), {});

  const reader = new TurnSpeedReader(dbPath);
  assert.deepEqual(reader.read(SESSION, ["turn_absent"]), {});
  const first = reader.read(SESSION, ["turn_late"]) as Record<string, TurnSpeedStats>;
  assert.equal(first.turn_late.outputTokens, 200);
  const db = new DatabaseSync(dbPath);
  insertUsage(db, row("r2", "turn_late", { assistant_message_id: "msg_2", started_at: 2000, first_token_at: 2100, completed_at: 3100, duration_ms: 1100, time_to_first_token_ms: 100, output_tokens: 400 }));
  db.close();
  assert.equal(reader.read(SESSION, ["turn_late"]).turn_late.outputTokens, 200, "cached until forced");
  assert.equal(reader.read(SESSION, ["turn_late"], true).turn_late.outputTokens, 600, "forced retry picks up late rows");
  reader.clear();
});

test("a 2,000-message session resolves every reply quickly", t => {
  // 1,000 questions with four model requests each; every other reply is continued by a
  // finished background task, which adds two more requests in a turn of their own.
  const rows: Row[] = [];
  const anchors: Record<string, Anchor> = {};
  for (let i = 0; i < 1000; i++) {
    const question = `msg_q${i}`;
    anchors[question] = { origin: "realUser", turnId: `turn_q${i}` };
    for (let r = 0; r < 4; r++) {
      const started = i * 1e7 + r * 4000;
      rows.push(row(`q${i}_${r}`, `turn_q${i}`, { parent_user_message_id: question, output_tokens: 200, started_at: started, first_token_at: started + 1000, completed_at: started + 3000, duration_ms: 3000, time_to_first_token_ms: 1000 }));
    }
    if (i % 2 === 0) {
      anchors[`msg_bg${i}`] = { origin: "backgroundResult", turnId: `turn_q${i}` };
      for (let r = 0; r < 2; r++) {
        const started = i * 1e7 + 20000 + r * 4000;
        rows.push(row(`c${i}_${r}`, `turn_c${i}`, { parent_user_message_id: `msg_bg${i}`, output_tokens: 200, started_at: started, first_token_at: started + 1000, completed_at: started + 3000, duration_ms: 3000, time_to_first_token_ms: 1000 }));
      }
    }
  }
  const dbPath = fixture(t, rows, anchors);
  const questions = Object.keys(anchors).filter(id => id.startsWith("msg_q"));

  const fullStarted = performance.now();
  const speeds = queryTurnSpeeds(dbPath, SESSION, questions);
  const fullMs = performance.now() - fullStarted;
  const oneStarted = performance.now();
  const single = queryTurnSpeeds(dbPath, SESSION, ["turn_c998"]);
  const oneMs = performance.now() - oneStarted;
  console.log(`turnSpeed: 1,500 user messages / ${rows.length} model requests -> ${questions.length} replies in ${fullMs.toFixed(0)} ms; one completed turn in ${oneMs.toFixed(0)} ms`);

  assert.equal(Object.keys(speeds).length, 2000);
  assert.deepEqual(speeds.msg_q0, { tps: 100, outputTokens: 1200, reasoningTokens: 0, requests: 6, avgTtftMs: 1000, genMs: 12000 });
  assert.deepEqual(speeds.msg_q1, { tps: 100, outputTokens: 800, reasoningTokens: 0, requests: 4, avgTtftMs: 1000, genMs: 8000 });
  assert.deepEqual(single.msg_q998, speeds.msg_q998);
});

test("older databases without model_usage return empty without error", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-turn-speed-old-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, "db.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)");
  db.close();
  assert.deepEqual(queryTurnSpeeds(dbPath, SESSION, ["turn_1"]), {});
  assert.deepEqual(queryTurnSpeedsWithRoots(dbPath, SESSION, ["turn_1"]), { speeds: {}, roots: {} });
});

test("queryTurnSpeedsWithRoots maps continuations and questions to their root and caches cleanly", t => {
  const dbPath = fixture(t, [
    row("q1", "turn_root", { parent_user_message_id: "msg_q", output_tokens: 400, started_at: 0, first_token_at: 100, completed_at: 2100, duration_ms: 2100, time_to_first_token_ms: 100 }),
    row("q2", "turn_cont", { parent_user_message_id: "msg_bg", output_tokens: 200, started_at: 3000, first_token_at: 3100, completed_at: 4100, duration_ms: 1100, time_to_first_token_ms: 100 }),
  ], {
    msg_q: { origin: "realUser", turnId: "turn_root" },
    msg_bg: { origin: "backgroundResult", turnId: "turn_root" },
  });
  const res = queryTurnSpeedsWithRoots(dbPath, SESSION, ["turn_cont"]);
  assert.equal(res.speeds.turn_root?.outputTokens, 600);
  assert.equal(res.speeds.msg_q?.outputTokens, 600);
  assert.equal(res.roots.turn_cont, "turn_root");
  assert.equal(res.roots.msg_q, "turn_root");
  assert.equal(res.roots.msg_bg, "turn_root");

  // Querying directly by the injected background message id (projection productTurnId) also resolves to root.
  const byBgMsg = queryTurnSpeedsWithRoots(dbPath, SESSION, ["msg_bg"]);
  assert.equal(byBgMsg.speeds.turn_root?.outputTokens, 600);
  assert.equal(byBgMsg.roots.msg_bg, "turn_root");
  assert.equal(byBgMsg.roots.turn_cont, "turn_root");

  const reader = new TurnSpeedReader(dbPath);
  const first = reader.readWithRoots(SESSION, ["msg_q", "msg_bg"]);
  assert.equal(first.roots.msg_bg, "turn_root");
  assert.equal(first.roots.turn_cont, "turn_root");
  const cached = reader.readWithRoots(SESSION, ["msg_bg"]);
  assert.equal(cached.roots.msg_bg, "turn_root");
  assert.equal(cached.speeds.turn_root?.outputTokens, 600);
});
