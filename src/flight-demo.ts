import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  createKeyUnit,
  getKeyUnit,
  validateKeyUnit,
} from "./modules/key-units/service.js";
import {
  createAirline,
  getAirline,
  validateAirline,
} from "./modules/airlines/service.js";

// 示例只包含业务字段。与页面保存时一样，由服务端生成编号、时间、航点序号和长度。
export function importFlightDemo(database: DatabaseSync) {
  const file = new URL("../data/flight-demo.json", import.meta.url);
  const demo = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(demo.keyUnits) || !Array.isArray(demo.airlines)) {
    throw new Error("示例文件缺少重点单位或航线数组");
  }

  let addedUnits = 0;
  let addedAirlines = 0;
  // 同一事务内检查和写入。任一记录冲突时撤销本轮新增，避免单位和航线只导入一半。
  database.exec("BEGIN IMMEDIATE");
  try {
    const findUnits = database.prepare("SELECT id FROM key_units WHERE name = ?");
    for (const input of demo.keyUnits) {
      const unit = validateKeyUnit(input);
      const matches = findUnits.all(unit.name);
      if (matches.length === 0) {
        createKeyUnit(database, unit);
        addedUnits++;
        continue;
      }
      // 管理页允许重名。只有同名且内容一致时才视为已经导入。
      const exists = matches.some(({ id }) =>
        isDeepStrictEqual(validateKeyUnit(getKeyUnit(database, String(id))), unit),
      );
      if (!exists) throw new Error(`同名重点单位内容不同：${unit.name}`);
    }

    const findAirlines = database.prepare("SELECT id FROM airlines WHERE name = ?");
    for (const input of demo.airlines) {
      const airline = validateAirline(input);
      const matches = findAirlines.all(airline.name);
      if (matches.length === 0) {
        createAirline(database, airline);
        addedAirlines++;
        continue;
      }
      const exists = matches.some(({ id }) =>
        isDeepStrictEqual(validateAirline(getAirline(database, String(id))), airline),
      );
      if (!exists) throw new Error(`同名航线内容不同：${airline.name}`);
    }

    database.exec("COMMIT");
    return { addedUnits, addedAirlines };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
