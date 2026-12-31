import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDevelopmentDatabase } from "../src/prepare-development.js";
import { verifyPassword } from "../src/password.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMigrations, openDatabase } from "../src/db.js";
import { importFlightDemo } from "../src/flight-demo.js";

test("飞行示例可重复导入，保留垂直航段和已有记录", () => {
  const db = openDatabase(":memory:");
  try {
    applyMigrations(db);
    assert.deepEqual(importFlightDemo(db), { addedUnits: 3, addedAirlines: 6 });
    const before = db.prepare("SELECT * FROM airlines ORDER BY id").all();
    const vertical = before.find((row) => row.name === "模拟A01 · 垂直爬升");
    assert.equal(vertical?.length, 0);
    assert.equal(vertical?.waypoint_count, 2);
    assert.deepEqual(importFlightDemo(db), { addedUnits: 0, addedAirlines: 0 });
    assert.deepEqual(db.prepare("SELECT * FROM airlines ORDER BY id").all(), before);
    assert.equal(db.prepare("SELECT count(*) AS n FROM users").get()?.n, 0);
  } finally {
    db.close();
  }
});

test("同名航线被本地修改后停止导入，并回滚本轮补入的单位", () => {
  const db = openDatabase(":memory:");
  try {
    applyMigrations(db);
    importFlightDemo(db);
    db.exec("DELETE FROM key_units");
    db.prepare("UPDATE airlines SET speed = 99 WHERE name = ?").run("模拟C02 · 闭合绕飞");
    assert.throws(() => importFlightDemo(db), /同名航线内容不同/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM key_units").get()?.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM airlines WHERE speed = 99").get()?.n, 1);
  } finally {
    db.close();
  }
});

test("新电脑首次启动可用本机随机密码登录，再次启动保留用户修改", async () => {
  const directory = mkdtempSync(join(tmpdir(), "flight-demo-"));
  const path = join(directory, "app.db");
  const file = join(directory, "initial-admin.txt");
  try {
    await prepareDevelopmentDatabase(path, "admin", undefined);
    const password = readFileSync(file, "utf8").split("初始密码：")[1].trim();
    const db = openDatabase(path);
    try {
      const user = db.prepare("SELECT password_hash FROM users WHERE username = 'admin'").get();
      assert.ok(await verifyPassword(password, String(user?.password_hash)));
      assert.equal(db.prepare("SELECT count(*) AS n FROM key_units").get()?.n, 3);
      assert.equal(db.prepare("SELECT count(*) AS n FROM airlines").get()?.n, 6);
      db.exec("DELETE FROM airlines");
    } finally {
      db.close();
    }
    unlinkSync(file);
    await prepareDevelopmentDatabase(path, "admin", undefined);
    assert.equal(existsSync(file), false);
    const reopened = openDatabase(path);
    try {
      assert.equal(reopened.prepare("SELECT count(*) AS n FROM airlines").get()?.n, 0);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
