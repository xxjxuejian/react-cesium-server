import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { applyMigrations, openDatabase } from "../src/db.js";
import { captureSnapshot } from "../src/business-data.js";
import { initializeAdmin } from "../src/initialize-admin.js";
import { createAirline } from "../src/modules/airlines/service.js";
import { importFlightDemo } from "../src/flight-demo.js";

test("两台电脑通过快照同步增删改，冲突和坏文件不会破坏本机数据", async () => {
  // 在隔离目录执行真实命令，既不读写开发库，也不修改仓库的业务快照。
  const root = mkdtempSync(resolve("data", "sync-test-"));
  const file = join(root, "data/business-data.json");
  const first = join(root, "first.db");
  const second = join(root, "second.db");
  const a = openDatabase(first);
  const b = openDatabase(second);
  function run(path: string, action: string, ...args: string[]) {
    const result = spawnSync(process.execPath, [
      "--import", "tsx", "src/scripts/sync-business.ts", action, ...args,
    ], {
      cwd: root,
      env: { ...process.env, DATABASE_PATH: path },
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result;
  }
  try {
    for (const name of ["package.json", "src", "migrations"]) {
      cpSync(name, join(root, name), { recursive: true });
    }
    mkdirSync(join(root, "data"));
    applyMigrations(a);
    applyMigrations(b);
    importFlightDemo(a);
    await initializeAdmin(a, "only-on-a", "sample-password-for-tests");
    await initializeAdmin(b, "only-on-b", "another-password-for-tests");
    b.exec(`INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at) VALUES ('test','local',
      (SELECT id FROM users LIMIT 1),'2099-01-01','2026-01-01')`);
    const user = b.prepare("SELECT * FROM users").get();
    const session = b.prepare("SELECT * FROM sessions").get();

    const initial = run(first, "export");
    assert.equal(initial.status, 0, initial.stderr);
    const original = readFileSync(file, "utf8");
    assert.doesNotMatch(original, /only-on-a|password_hash|token_hash|sessions|users/);
    assert.equal(run(first, "export").status, 0);
    assert.equal(readFileSync(file, "utf8"), original);

    // 已有库没有上次同步记录，首次替换必须显式选择。
    assert.match(run(second, "import").stderr, /本地有未导出的改动/);
    const restored = run(second, "import", "--replace");
    assert.equal(restored.status, 0, restored.stderr);
    assert.deepEqual(captureSnapshot(b), captureSnapshot(a));
    const backupFiles = readdirSync(join(root, "backups"));
    assert.equal(backupFiles.length, 1);
    const backup = openDatabase(join(root, "backups", backupFiles[0]));
    try {
      assert.equal(captureSnapshot(backup).airlines.length, 0);
    } finally {
      backup.close();
    }

    // 修改、同名新增、删除整类数据都要传播，账号和登录会话留在本机。
    const source = captureSnapshot(a).airlines[0];
    createAirline(a, { ...source, speed: 25 });
    a.prepare("UPDATE airlines SET speed=20 WHERE id=?").run(source.id);
    a.exec("DELETE FROM key_units");
    assert.equal(run(first, "export").status, 0);
    assert.match(run(second, "export").stderr, /JSON 与上次同步/);
    assert.equal(run(second, "import").status, 0);
    assert.deepEqual(captureSnapshot(b), captureSnapshot(a));
    assert.deepEqual(b.prepare("SELECT * FROM users").get(), user);
    assert.deepEqual(b.prepare("SELECT * FROM sessions").get(), session);

    b.exec("DELETE FROM airlines");
    assert.match(run(second, "import").stderr, /本地有未导出的改动/);
    const before = captureSnapshot(b);
    writeFileSync(file, '{"version":1,"shelters":[],"airlines":[]}');
    assert.match(run(second, "import", "--replace").stderr, /缺少业务数组/);
    assert.deepEqual(captureSnapshot(b), before);

    // 在替换途中制造数据库写入失败，验证整批回滚。
    writeFileSync(file, original);
    b.exec("CREATE TRIGGER fail_units BEFORE INSERT ON key_units BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    assert.match(run(second, "import", "--replace").stderr, /blocked/);
    assert.deepEqual(captureSnapshot(b), before);
  } finally {
    a.close();
    b.close();
    rmSync(root, { recursive: true, force: true });
  }
});
