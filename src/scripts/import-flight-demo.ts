import { checkDatabaseReady, getDatabasePath, openDatabase } from "../db.js";
import { importFlightDemo } from "../flight-demo.js";

try {
  checkDatabaseReady();
  const database = openDatabase();
  try {
    const { addedUnits, addedAirlines } = importFlightDemo(database);
    console.log(`已导入 ${getDatabasePath()}，新增重点单位 ${addedUnits} 个、航线 ${addedAirlines} 条。相同记录已跳过。`);
  } finally {
    database.close();
  }
} catch (error) {
  console.error("示例导入失败，本次未新增记录。", error instanceof Error ? error.message : "未知错误");
  process.exitCode = 1;
}
