import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { saveSessionRestoreIntent, loadSessionExecutionState, persistEmptySessionMode, disposeSqliteSnapshots, listSessionQuestions, loadTaskFlags, setTaskArchived, setTaskDeleted, setTaskPinned, SessionSyncError } from "./taskIndex";

const os = require("os") as typeof import("os");
const loader = require("module") as { _load(name: string, ...args: unknown[]): unknown };
interface Database {
  exec(sql: string): void;
  prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): Record<string, unknown> };
  close(): void;
}
interface NativeOptions { readOnly?: boolean; timeout?: number }
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (file: string, options?: NativeOptions) => Database;
};
const readonlyPosix = {
  skip: process.platform === "win32" || process.getuid?.() === 0 ? "requires POSIX permissions without root's bypass; Windows ACLs are covered by the host suite" : false,
};

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-native-sqlite-test-"));
  const originalHome = os.homedir, originalTmp = os.tmpdir;
  const temp = path.join(root, "temp");
  fs.mkdirSync(temp);
  os.homedir = () => root;
  os.tmpdir = () => temp;
  const index = path.join(root, ".zcode/v2/tasks-index.sqlite");
  const cli = path.join(root, ".zcode/cli/db/db.sqlite");
  fs.mkdirSync(path.dirname(index), { recursive: true });
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  t.after(() => {
    disposeSqliteSnapshots();
    os.homedir = originalHome;
    os.tmpdir = originalTmp;
    for (const dir of [path.dirname(index), path.dirname(cli)]) fs.chmodSync(dir, 0o700);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, index, cli, temp };
}

function tasks(file: string): Database {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE tasks(workspace_key TEXT, task_id TEXT, archived INTEGER DEFAULT 0,
    deleted INTEGER DEFAULT 0, updated_at INTEGER);
    INSERT INTO tasks(workspace_key,task_id) VALUES('/project','session');`);
  return db;
}

function questions(file: string): Database {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY, time_archived INTEGER, time_updated INTEGER);
    INSERT INTO session(id) VALUES('session');
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, sequence INTEGER, data TEXT);
    CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT, sequence INTEGER, data TEXT);`);
  return db;
}

function addQuestion(db: Database, id: string, sequence: number): void {
  db.prepare("INSERT INTO message VALUES(?, 'session', ?, ?, ?)")
    .run(id, 1700000000 + sequence, sequence, JSON.stringify({ role: "user" }));
  db.prepare("INSERT INTO part VALUES(?, ?, 1, ?)")
    .run(`part-${id}`, id, JSON.stringify({ type: "text", text: id }));
}

/** Observe the real native engine; any WASM load is a regression. */
function observeNative(t: TestContext, missing = false) {
  const opened: Array<{ file: string; options?: NativeOptions }> = [];
  let wasmLoads = 0;
  const original = loader._load;
  loader._load = function(name, ...args) {
    if (name.includes("node-sqlite3-wasm")) wasmLoads++;
    assert.equal(name.includes("node-sqlite3-wasm"), false, "storage attempted to load WASM SQLite");
    if (name === "node:sqlite") {
      if (missing) throw new Error("test runtime lacks node:sqlite");
      return { DatabaseSync: new Proxy(DatabaseSync, {
        construct(target, [file, options]: [string, NativeOptions?]) {
          opened.push({ file, options });
          const db = new target(file, { ...options, timeout: 1 });
          // Exercise real lock errors without waiting five seconds for each assertion.
          const exec = db.exec.bind(db);
          db.exec = sql => exec(sql.replace(/busy_timeout\s*=\s*5000/gi, "busy_timeout=1"));
          return db;
        },
      }) };
    }
    return original.call(this, name, ...args);
  };
  t.after(() => { loader._load = original; assert.equal(wasmLoads, 0, "storage attempted to load WASM SQLite"); });
  return opened;
}

function digest(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("native SQLite reads and durably updates ordinary task databases without snapshots", t => {
  const f = fixture(t), db = tasks(f.index);
  db.close();
  questions(f.cli).close();
  const opened = observeNative(t);
  assert.deepEqual(loadTaskFlags("/project"), { archived: [], deleted: [], pinned: [] });
  setTaskArchived("/project", "session", true);
  assert.deepEqual(loadTaskFlags("/project"), { archived: ["session"], deleted: [], pinned: [] });
  setTaskDeleted("/project", "session");
  const verify = new DatabaseSync(f.index);
  try {
    assert.deepEqual({ ...verify.prepare("SELECT archived,deleted FROM tasks").get() }, { archived: 0, deleted: 1 });
  } finally { verify.close(); }
  assert.ok(opened.length >= 4);
  assert.ok(opened.every(open => open.file === f.index || open.file === f.cli));
  assert.deepEqual(fs.readdirSync(f.temp), []);
});

test("native WAL readers see committed JSON questions and exclude uncommitted messages", t => {
  let db!: Database;
  t.after(() => db?.close());
  const f = fixture(t);
  db = questions(f.cli);
  addQuestion(db, "baseline", 1);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  addQuestion(db, "committed", 2);
  db.exec("BEGIN");
  addQuestion(db, "pending", 3);
  const opened = observeNative(t);
  assert.deepEqual(listSessionQuestions("session").map(q => q.text), ["baseline", "committed"]);
  db.exec("COMMIT");
  assert.deepEqual(listSessionQuestions("session").map(q => q.text), ["baseline", "committed", "pending"]);
  assert.ok(opened.every(open => open.file === f.cli));
  assert.deepEqual(fs.readdirSync(f.temp), []);
});

test("read-only WAL without SHM uses cached native snapshots, invalidates them, and refuses writes", readonlyPosix, t => {
  let writer!: Database;
  t.after(() => writer?.close());
  const f = fixture(t);
  const source = path.join(f.root, "source.sqlite");
  writer = questions(source);
  addQuestion(writer, "baseline", 1);
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  addQuestion(writer, "wal-committed", 2);
  writer.exec("BEGIN");
  addQuestion(writer, "pending", 3);
  const publish = () => {
    fs.chmodSync(path.dirname(f.cli), 0o700);
    for (const suffix of ["", "-wal"]) {
      const file = f.cli + suffix;
      if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
      fs.copyFileSync(source + suffix, file);
      fs.chmodSync(file, 0o400);
    }
    fs.chmodSync(path.dirname(f.cli), 0o500);
  };
  publish();
  assert.equal(fs.existsSync(f.cli + "-shm"), false);
  const opened = observeNative(t);
  const expected = ["baseline", "wal-committed"];
  assert.deepEqual(listSessionQuestions("session").map(q => q.text), expected);
  const [first] = fs.readdirSync(f.temp);
  assert.ok(first, "no snapshot was materialized");
  assert.equal(fs.statSync(path.join(f.temp, first)).mode & 0o777, 0o600);
  assert.deepEqual(listSessionQuestions("session").map(q => q.text), expected);
  assert.deepEqual(fs.readdirSync(f.temp), [first], "an unchanged database rebuilt its snapshot");
  const snapshotOpens = () => opened.filter(open => path.dirname(open.file) === f.temp);
  assert.ok(snapshotOpens().length >= 2);
  assert.ok(snapshotOpens().every(open => open.options?.readOnly === true), "snapshots must only open read-only");

  const before = [digest(f.cli), digest(f.cli + "-wal")], beforeSnapshotOpens = snapshotOpens().length;
  assert.throws(() => setTaskArchived("/project", "session", true));
  assert.deepEqual([digest(f.cli), digest(f.cli + "-wal")], before, "a rejected write changed the source database");
  assert.equal(snapshotOpens().length, beforeSnapshotOpens, "a write was redirected to a snapshot");

  writer.exec("COMMIT");
  publish();
  assert.deepEqual(listSessionQuestions("session").map(q => q.text), [...expected, "pending"]);
  const [second, ...extra] = fs.readdirSync(f.temp);
  assert.ok(second);
  assert.notEqual(second, first, "a changed WAL reused stale data");
  assert.deepEqual(extra, [], "the old snapshot was not removed");
  disposeSqliteSnapshots();
  assert.deepEqual(fs.readdirSync(f.temp), []);
});

test("native SQLite preserves database lock errors instead of bypassing them with a snapshot", t => {
  let writer!: Database;
  t.after(() => writer?.close());
  const f = fixture(t);
  writer = tasks(f.index);
  writer.exec("BEGIN EXCLUSIVE; UPDATE tasks SET archived=1");
  const opened = observeNative(t);
  assert.deepEqual(loadTaskFlags("/project"), { archived: [], deleted: [], pinned: [] });
  assert.throws(() => setTaskArchived("/project", "session", false), /locked/i);
  assert.ok(opened.every(open => open.file === f.index));
  assert.deepEqual(fs.readdirSync(f.temp), []);
  writer.exec("ROLLBACK");
});

test("deleting a missing task is an error instead of a successful no-op", t => {
  const f = fixture(t);
  const db = tasks(f.index);
  db.close();
  assert.throws(() => setTaskDeleted("/project", "missing"), SessionSyncError);
  const verify = new DatabaseSync(f.index);
  try {
    assert.equal((verify.prepare("SELECT deleted FROM tasks").get() as { deleted: number }).deleted, 0);
  } finally { verify.close(); }
});

test("corrupt databases are rejected without constructing a misleading snapshot", t => {
  const f = fixture(t);
  fs.writeFileSync(f.index, "not a SQLite database");
  // A sidecar alone must not turn every SQLite error into a snapshot fallback.
  fs.writeFileSync(f.index + "-wal", "not a WAL");
  const opened = observeNative(t);
  assert.deepEqual(loadTaskFlags("/project"), { archived: [], deleted: [], pinned: [] });
  assert.throws(() => setTaskArchived("/project", "session", true), /not a database/i);
  assert.ok(opened.every(open => open.file === f.index));
  assert.deepEqual(fs.readdirSync(f.temp), []);
});

test("a WAL that cannot be checked is not replaced by the main database", readonlyPosix, t => {
  let writer!: Database;
  t.after(() => writer?.close());
  const f = fixture(t);
  const source = path.join(f.root, "source.sqlite");
  writer = questions(source);
  addQuestion(writer, "baseline", 1);
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  addQuestion(writer, "wal-committed", 2);
  const publish = () => {
    fs.chmodSync(path.dirname(f.cli), 0o700);
    for (const suffix of ["", "-wal"]) {
      const file = f.cli + suffix;
      if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
      fs.copyFileSync(source + suffix, file);
    }
    const wal = fs.readFileSync(f.cli + "-wal");
    wal.writeUInt32BE(0, 0);
    fs.writeFileSync(f.cli + "-wal", wal);
    fs.chmodSync(f.cli, 0o400);
    fs.chmodSync(f.cli + "-wal", 0o400);
    fs.chmodSync(path.dirname(f.cli), 0o500);
  };
  publish();
  assert.deepEqual(listSessionQuestions("session"), []);
  assert.notDeepEqual(listSessionQuestions("session").map(question => question.text), ["baseline"]);
});

test("a read-only snapshot retains commits before a rolled-back WAL tail", readonlyPosix, t => {
  let writer!: Database;
  t.after(() => writer?.close());
  const f = fixture(t);
  const source = path.join(f.root, "source.sqlite");
  writer = questions(source);
  writer.exec("CREATE TABLE spill(payload BLOB)");
  addQuestion(writer, "baseline", 1);
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA cache_size=2");
  addQuestion(writer, "before-rollback", 2);
  writer.exec(`BEGIN;
    WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<200)
    INSERT INTO spill SELECT zeroblob(4096) FROM rows;
    ROLLBACK;`);
  addQuestion(writer, "after-rollback", 3);

  const wal = fs.readFileSync(source + "-wal");
  const frameSize = 24 + wal.readUInt32BE(8);
  let lastCommit = 0;
  for (let offset = 32; offset + frameSize <= wal.length; offset += frameSize) {
    if (wal.readUInt32BE(offset + 4) !== 0) lastCommit = offset;
  }
  assert.ok(lastCommit >= 32 && lastCommit + 2 * frameSize <= wal.length, "SQLite did not leave complete frames after the last commit");
  const tail = lastCommit + frameSize;
  assert.ok(wal.subarray(16, 24).equals(wal.subarray(tail + 8, tail + 16)), "the tail must share the active generation's salt");
  fs.copyFileSync(source, f.cli);
  fs.writeFileSync(f.cli + "-wal", wal, { mode: 0o400 });
  fs.chmodSync(f.cli, 0o400);
  fs.chmodSync(path.dirname(f.cli), 0o500);

  assert.deepEqual(listSessionQuestions("session").map(question => question.text), ["baseline", "before-rollback", "after-rollback"]);
  assert.equal(fs.readdirSync(f.temp).length, 1, "did not exercise the read-only snapshot path");
});

test("a snapshot retries when the WAL changes during a failed read", readonlyPosix, t => {
  let writer!: Database;
  t.after(() => writer?.close());
  const f = fixture(t);
  const source = path.join(f.root, "source.sqlite");
  writer = questions(source);
  addQuestion(writer, "baseline", 1);
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  addQuestion(writer, "committed", 2);
  const walPath = f.cli + "-wal";
  fs.copyFileSync(source, f.cli);
  fs.copyFileSync(source + "-wal", walPath);
  fs.chmodSync(f.cli, 0o400);
  fs.chmodSync(walPath, 0o400);
  fs.chmodSync(path.dirname(f.cli), 0o500);

  const writableFs = require("node:fs") as typeof fs;
  const original = writableFs.readFileSync;
  let reads = 0;
  writableFs.readFileSync = ((file, options) => {
    const contents = Reflect.apply(original, writableFs, [file, options]) as string | Buffer;
    if (file !== walPath || ++reads !== 1) return contents;
    const next = new Date(Date.now() + 2000);
    fs.utimesSync(walPath, next, next);
    // Simulate an incomplete WAL read while the writer updates the source.
    return Buffer.from(contents).subarray(0, 16);
  }) as typeof fs.readFileSync;
  t.after(() => { writableFs.readFileSync = original; });
  assert.deepEqual(listSessionQuestions("session").map(question => question.text), ["baseline", "committed"]);
  assert.equal(reads, 2);
  assert.equal(fs.readdirSync(f.temp).length, 1);
});

test("a snapshot copy is redone once when the source changes during the write", readonlyPosix, t => {
  let writer!: Database;
  t.after(() => writer?.close());
  const f = fixture(t);
  const source = path.join(f.root, "source.sqlite");
  writer = questions(source);
  addQuestion(writer, "baseline", 1);
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  addQuestion(writer, "wal-committed", 2);
  fs.chmodSync(path.dirname(f.cli), 0o700);
  for (const suffix of ["", "-wal"]) {
    fs.copyFileSync(source + suffix, f.cli + suffix);
    fs.chmodSync(f.cli + suffix, 0o400);
  }
  fs.chmodSync(path.dirname(f.cli), 0o500);
  const writableFs = require("node:fs") as typeof fs;
  const original = writableFs.writeFileSync;
  let writes = 0;
  writableFs.writeFileSync = ((file, data, options) => {
    original.call(writableFs, file, data, options);
    if (!String(file).includes("zcode-sqlite")) return;
    writes += 1;
    if (writes !== 1) return;
    const wal = f.cli + "-wal";
    writableFs.chmodSync(path.dirname(f.cli), 0o700);
    writableFs.chmodSync(wal, 0o600);
    const next = new Date(Date.now() + writes * 1000);
    writableFs.utimesSync(wal, next, next);
    writableFs.chmodSync(wal, 0o400);
    writableFs.chmodSync(path.dirname(f.cli), 0o500);
  }) as typeof fs.writeFileSync;
  t.after(() => { writableFs.writeFileSync = original; });
  assert.deepEqual(listSessionQuestions("session").map(question => question.text), ["baseline", "wal-committed"]);
  assert.equal(writes, 2);
});

test("runtime without node:sqlite reports the runtime requirement and never loads WASM", t => {
  const f = fixture(t), db = tasks(f.index);
  db.close();
  observeNative(t, true);
  assert.throws(() => setTaskArchived("/project", "session", true), /SQLite.*VS Code|VS Code.*SQLite/);
  assert.deepEqual(fs.readdirSync(f.temp), []);
});

// A real desktop-like writer owns its connection in a separate process. Commands
// acknowledge transaction boundaries, so these tests do not depend on sleeps.
async function desktopWriter(file: string) {
  const child = spawn(process.execPath, ["-e", `
    const {DatabaseSync}=require('node:sqlite');
    const readline=require('node:readline');
    const db=new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    console.log('ready');
    readline.createInterface({input:process.stdin}).on('line', line=>{
      if(line==='stop'){db.close();process.exit(0);}
      db.exec(JSON.parse(line));console.log('done');
    });
  `, file], { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ready = await lines.next();
  assert.equal(ready.value, "ready", stderr);
  return {
    async exec(sql: string) {
      child.stdin.write(JSON.stringify(sql) + "\n");
      const reply = await lines.next();
      assert.equal(reply.value, "done", stderr);
    },
    async close() {
      child.stdin.end("stop\n");
      const [code] = await exited;
      assert.equal(code, 0, stderr);
    },
    async kill() { if (child.exitCode === null) { child.kill(); await exited; } },
  };
}

function questionSql(id: string, sequence: number): string {
  // Only fixed test identifiers are passed here.
  return `INSERT INTO message VALUES('${id}','session',${1700000000 + sequence},${sequence},'${JSON.stringify({ role: "user" })}');`
    + `INSERT INTO part VALUES('part-${id}','${id}',1,'${JSON.stringify({ type: "text", text: id })}');`;
}

test("successive refreshes follow another process's WAL commits and desktop restarts", { timeout: 15000 }, async t => {
  const f = fixture(t), db = questions(f.cli);
  addQuestion(db, "baseline", 1);
  db.close();
  let writer = await desktopWriter(f.cli);
  try {
    for (let i = 2; i <= 4; i++) {
      await writer.exec("BEGIN;" + questionSql(`message-${i}`, i));
      assert.equal(listSessionQuestions("session").length, i - 1, "uncommitted message leaked");
      await writer.exec("COMMIT");
      assert.deepEqual(listSessionQuestions("session").map(q => q.text),
        ["baseline", ...Array.from({ length: i - 1 }, (_, n) => `message-${n + 2}`)]);
    }
    await writer.close();
    assert.equal(listSessionQuestions("session").length, 4, "checkpoint/close lost history");
    writer = await desktopWriter(f.cli);
    await writer.exec(questionSql("after-restart", 5));
    assert.equal(listSessionQuestions("session").at(-1)?.text, "after-restart");
    await writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.equal(listSessionQuestions("session").length, 5, "WAL truncation lost history");
    await writer.close();
  } finally { await writer.kill(); }
});


test("empty session permission changes persist base mode and plan independently", t => {
  const { cli } = fixture(t);
  const db = questions(cli);
  db.exec(`CREATE TABLE session_entry(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);`);
  const saved = () => JSON.parse(String(db.prepare("SELECT data FROM session_entry WHERE session_id='session'").get()?.data));
  try {
    persistEmptySessionMode("session", "yolo", false);
    assert.deepEqual(saved(), { mode: "yolo", planEnabled: false });
    persistEmptySessionMode("session", "yolo", true);
    assert.deepEqual(saved(), { mode: "yolo", planEnabled: true });
    assert.deepEqual(loadSessionExecutionState("session"), { mode: "yolo", planEnabled: true });
    persistEmptySessionMode("session", "edit", false);
    assert.deepEqual(saved(), { mode: "edit", planEnabled: false });
    persistEmptySessionMode("missing", "yolo", false);
    assert.equal(db.prepare("SELECT count(*) AS n FROM session_entry").get().n, 1);
    addQuestion(db, "question", 1);
    assert.deepEqual(loadSessionExecutionState("session"), { mode: "edit", planEnabled: false }, "history-bearing chats still need the saved plan flag when snapshots omit it");
    persistEmptySessionMode("session", "build", false);
    assert.deepEqual(saved(), { mode: "edit", planEnabled: false }, "backend owns persistence after the first message");
  } finally { db.close(); }
});

test("failed empty-session permission persistence rolls back and can retry", t => {
  const { cli } = fixture(t);
  const db = questions(cli);
  try {
    assert.throws(() => persistEmptySessionMode("session", "yolo", false), /session_entry/);
    db.exec(`CREATE TABLE session_entry(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);`);
    persistEmptySessionMode("session", "yolo", false);
    assert.equal(JSON.parse(String(db.prepare("SELECT data FROM session_entry").get().data)).mode, "yolo");
  } finally { db.close(); }
});


test("a pending restore retains the full plan target across partial updates and allows explicit replacement", t => {
  const { cli } = fixture(t);
  const db = questions(cli);
  db.exec(`CREATE TABLE session_entry(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);`);
  try {
    persistEmptySessionMode("session", "yolo", true);
    saveSessionRestoreIntent("session", { mode: "yolo", planEnabled: true });
    persistEmptySessionMode("session", "yolo", false);
    assert.deepEqual(loadSessionExecutionState("session"), { mode: "yolo", planEnabled: true });
    saveSessionRestoreIntent("session");
    assert.deepEqual(loadSessionExecutionState("session"), { mode: "yolo", planEnabled: false });
    saveSessionRestoreIntent("session", { mode: "yolo", planEnabled: true });
    persistEmptySessionMode("session", "edit", false);
    assert.deepEqual(loadSessionExecutionState("session"), { mode: "edit", planEnabled: false }, "a newer saved base must take precedence over a stale restore target");
    persistEmptySessionMode("session", "yolo", true);
    saveSessionRestoreIntent("session");
    assert.deepEqual(loadSessionExecutionState("session"), { mode: "yolo", planEnabled: true });
    assert.equal(db.prepare("SELECT count(*) AS n FROM session_entry WHERE type='zcode-vscode/permission_restore'").get().n, 0);
  } finally { db.close(); }
});

test("setTaskPinned toggles pinned without changing updated_at and archiving clears pinned", t => {
  const f = fixture(t);
  const indexDb = new DatabaseSync(f.index);
  const cliDb = questions(f.cli);
  try {
    indexDb.exec(`CREATE TABLE tasks(
      workspace_key TEXT, workspace_path TEXT, workspace_identity TEXT, task_id TEXT,
      title TEXT, task_status TEXT, provider TEXT, mode TEXT, model TEXT,
      created_at INTEGER, updated_at INTEGER, last_unread_at INTEGER,
      pinned INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0,
      title_overridden INTEGER DEFAULT 0, meta_json TEXT, searchable_text TEXT,
      PRIMARY KEY(workspace_key, task_id)
    );
    INSERT INTO tasks(workspace_key, workspace_path, task_id, title, updated_at, pinned, archived, deleted)
    VALUES('/project', '/project', 'session', 'My Task', 123456, 0, 0, 0);`);

    setTaskPinned("/project", "session", true);
    assert.deepEqual(loadTaskFlags("/project").pinned, ["session"]);
    const afterPin = indexDb.prepare("SELECT pinned, updated_at FROM tasks WHERE task_id='session'").get();
    assert.equal(afterPin.pinned, 1);
    assert.equal(afterPin.updated_at, 123456, "pinning must not mutate updated_at");

    setTaskPinned("/project", "session", false);
    assert.deepEqual(loadTaskFlags("/project").pinned, []);

    setTaskPinned("/project", "session", true);
    setTaskArchived("/project", "session", true);
    assert.deepEqual(loadTaskFlags("/project").pinned, [], "archiving must clear pinned");
    assert.deepEqual(loadTaskFlags("/project").archived, ["session"]);
    assert.throws(() => setTaskPinned("/project", "session", true), SessionSyncError, "archived session cannot be pinned");

    setTaskArchived("/project", "session", false);
    setTaskPinned("/project", "session", true);
    assert.deepEqual(loadTaskFlags("/project").pinned, ["session"]);
  } finally {
    indexDb.close();
    cliDb.close();
  }
});
