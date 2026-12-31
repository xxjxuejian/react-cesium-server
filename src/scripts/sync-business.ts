import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkDatabaseReady, getDatabasePath, openDatabase } from "../db.js";
import { copyDatabase } from "../databaseBackup.js";
import {
  businessFile, captureSnapshot, fingerprint, markSynced,
  readSnapshot, replaceBusinessData, writeSnapshot,
} from "../business-data.js";

async function run() {
  const [action, ...options] = process.argv.slice(2);
  if (!["export", "import"].includes(action) || options.some(arg => arg !== "--replace")) {
    throw new Error("请使用 pnpm db:export 或 pnpm db:import，可选参数 --replace");
  }
  const replace = options.includes("--replace");
  const path = getDatabasePath();
  checkDatabaseReady(path);
  console.log("本地数据库", path);
  const db = openDatabase(path);
  try {
    // 导入期间锁定写操作，避免校验与备份之后还有页面写入被覆盖。
    db.exec(action === "import" ? "BEGIN IMMEDIATE" : "BEGIN");
    const local = captureSnapshot(db);
    const incoming = existsSync(businessFile) ? readSnapshot() : undefined;
    const marker = path + ".business-sync";
    const previous = existsSync(marker) ? readFileSync(marker, "utf8").trim() : undefined;
    const same = incoming && fingerprint(local) === fingerprint(incoming);
    let saved = local;
    if (action === "export") {
      if (!same && incoming && previous !== fingerprint(incoming) && !replace) {
        throw new Error("JSON 与上次同步的版本不同或没有同步记录。请先核对 git diff 和提交历史。确认以数据库覆盖文件时使用 pnpm db:export --replace。");
      }
      writeSnapshot(local);
      console.log("导出文件", businessFile);
      console.log("提交前请检查地址、联系人、手机号、坐标和备注是否可以公开。");
    } else {
      if (!incoming) throw new Error("缺少 data/business-data.json");
      if (!same) {
        if (!replace && previous !== fingerprint(local)) {
          throw new Error("本地有未导出的改动或没有同步记录。请先备份并核对，确认以 JSON 全量替换这三张表时使用 pnpm db:import --replace。");
        }
        const backup = resolve("backups", "before-import-" + randomUUID() + ".db");
        await copyDatabase(path, backup);
        console.log("替换前的本地备份", backup);
        replaceBusinessData(db, incoming);
        saved = incoming;
      } else {
        console.log("本地业务数据与文件一致，无需替换。");
      }
    }
    db.exec("COMMIT");
    markSynced(path, saved);
    console.log(`避难场所 ${saved.shelters.length} 个，航线 ${saved.airlines.length} 条，重点单位 ${saved.keyUnits.length} 个。`);
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

try {
  await run();
} catch (error) {
  console.error("业务数据同步失败。", error instanceof Error ? error.message : "未知错误");
  process.exitCode = 1;
}
