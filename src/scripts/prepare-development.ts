import { resolve } from "node:path";
import { getDatabasePath } from "../db.js";
import { prepareDevelopmentDatabase } from "../prepare-development.js";

// 只为本机默认开发库提供首次启动便利，远程监听和自定义数据库仍由开发者显式初始化。
const host = process.env.HOST ?? "127.0.0.1";
const databasePath = getDatabasePath();
if (
  process.env.NODE_ENV !== "production" &&
  ["127.0.0.1", "localhost", "::1"].includes(host) &&
  databasePath === resolve("data/app.db")
) {
  await prepareDevelopmentDatabase(
    databasePath,
    process.env.ADMIN_USERNAME?.trim() || "admin",
    process.env.ADMIN_PASSWORD,
  );
}
