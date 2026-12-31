import { randomBytes, randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyMigrations, openDatabase } from "./db.js";
import { markSynced, readSnapshot, replaceBusinessData } from "./business-data.js";
import { initializeAdmin } from "./initialize-admin.js";

// 仅由本地开发命令调用。先在临时文件中准备完整数据库，失败后下次启动还能重试。
export async function prepareDevelopmentDatabase(
  databasePath: string,
  username: string,
  configuredPassword: string | undefined,
) {
  if (existsSync(databasePath)) return;

  const snapshot = readSnapshot();
  const directory = dirname(databasePath);
  mkdirSync(directory, { recursive: true });
  const temporaryPath = join(directory, `setup-${randomUUID()}.db`);
  const passwordFile = join(directory, "initial-admin.txt");
  const password = configuredPassword || randomBytes(18).toString("base64url");
  let createdPasswordFile = false;
  try {
    const database = openDatabase(temporaryPath);
    try {
      applyMigrations(database);
      await initializeAdmin(database, username, password);
      // 新电脑以当前快照为准，不再补入历史示例，避免已删除的记录重新出现。
      database.exec("BEGIN IMMEDIATE");
      replaceBusinessData(database, snapshot);
      database.exec("COMMIT");
    } finally {
      database.close();
    }

    // 随机初始密码只写入被 Git 忽略的本机文件，不输出到日志，也不覆盖旧文件。
    if (!configuredPassword) {
      writeFileSync(passwordFile, `用户名：${username}\n初始密码：${password}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      createdPasswordFile = true;
    }
    // 并发启动时已有的数据库优先，绝不覆盖。
    copyFileSync(temporaryPath, databasePath, constants.COPYFILE_EXCL);
  } catch (error) {
    if (createdPasswordFile) unlinkSync(passwordFile);
    throw error;
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }

  markSynced(databasePath, snapshot);
  console.log("本机开发数据库已初始化，已创建管理员并恢复业务快照。");
  console.log(configuredPassword
    ? "请使用配置的管理员账号和密码登录。"
    : "登录信息见 data/initial-admin.txt，请妥善保管，登录改密后可删除该文件。");
}
