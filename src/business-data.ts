import type { ShelterValues } from "./modules/shelters/types.js";
import type { AirlineValues } from "./modules/airlines/types.js";
import type { KeyUnitValues } from "./modules/key-units/types.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { createShelter, getShelter, validateShelter } from "./modules/shelters/service.js";
import { createAirline, getAirline, validateAirline } from "./modules/airlines/service.js";
import { createKeyUnit, getKeyUnit, validateKeyUnit } from "./modules/key-units/service.js";

export const businessFile = fileURLToPath(new URL("../data/business-data.json", import.meta.url));

/** 仅本地快照恢复时传给创建函数。普通 HTTP 新增请求不能指定这些值。 */
export interface SnapshotIdentity {
  /** 原记录的 UUID，用于区分同名数据并保持跨电脑引用。 */
  id: string;
  /** 首次创建时间，保留数据库中的 UTC 毫秒精度。 */
  createdAt: string;
  /** 最近修改时间，恢复时不改成导入时间。 */
  updatedAt: string;
}

function identity(row: SnapshotIdentity) {
  if (typeof row.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id)) {
    throw new Error("业务记录编号无效");
  }
  for (const time of [row.createdAt, row.updatedAt]) {
    if (typeof time !== "string" || !Number.isFinite(Date.parse(time)) ||
        new Date(time).toISOString() !== time) {
      throw new Error("业务记录时间必须为 UTC 格式");
    }
  }
  return { id: row.id, createdAt: row.createdAt, updatedAt: row.updatedAt };
}

// 三个数组都必须存在。缺失代表文件损坏，空数组才表示该类记录已全部删除。
function validateSnapshot(input: unknown): BusinessSnapshot {
  if (!input || typeof input !== "object") throw new Error("业务快照格式无效");
  const data = input as Record<string, unknown>;
  if (data.version !== 1 || !Array.isArray(data.shelters) ||
      !Array.isArray(data.airlines) || !Array.isArray(data.keyUnits)) {
    throw new Error("快照版本不支持或缺少业务数组");
  }
  const result = {
    version: 1,
    shelters: data.shelters.map(row => ({ ...identity(row), ...validateShelter(row) })),
    airlines: data.airlines.map(row => ({ ...identity(row), ...validateAirline(row) })),
    keyUnits: data.keyUnits.map(row => ({ ...identity(row), ...validateKeyUnit(row) })),
  };
  // 固定顺序，避免相同数据在不同电脑上导出时产生无关差异。
  for (const rows of [result.shelters, result.airlines, result.keyUnits]) {
    rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (new Set(rows.map(row => row.id)).size !== rows.length) {
      throw new Error("同一业务表中有重复编号");
    }
  }
  return result;
}

export function readSnapshot(file = businessFile) {
  return validateSnapshot(JSON.parse(readFileSync(file, "utf8")));
}

// 调用方使用事务，让三张表来自同一时刻。表名仅取自下面的固定列表。
// 详情接口会把日期转为北京时间，这里单独读取原始时间，避免每次导入丢失毫秒。
export function captureSnapshot(db: DatabaseSync) {
  function records(table: "shelters" | "airlines" | "key_units") {
    return db.prepare(`SELECT id, created_at, updated_at FROM ${table}`).all().map(row => {
      const id = String(row.id);
      return { id, createdAt: String(row.created_at), updatedAt: String(row.updated_at) };
    });
  }
  return validateSnapshot({
    version: 1,
    shelters: records("shelters").map(row => ({ ...getShelter(db, row.id), ...row })),
    airlines: records("airlines").map(row => ({ ...getAirline(db, row.id), ...row })),
    keyUnits: records("key_units").map(row => ({ ...getKeyUnit(db, row.id), ...row })),
  });
}

/** 三张业务表的完整快照，不包含用户、密码、会话或迁移记录。 */
export interface BusinessSnapshot {
  /** 当前文件格式版本，变更结构时需要升级。 */
  version: number;
  /** 避难场所完整资料，包括联系人与电话。 */
  shelters: (SnapshotIdentity & ShelterValues)[];
  /** 航线及按飞行顺序排列的航点。 */
  airlines: (SnapshotIdentity & AirlineValues)[];
  /** 重点单位、中心和三层范围。 */
  keyUnits: (SnapshotIdentity & KeyUnitValues)[];
}

// 仅在事务内调用。完整替换才能传播删除操作，校验和派生字段由业务模块维护。
export function replaceBusinessData(db: DatabaseSync, snapshot: BusinessSnapshot) {
  if (!db.isTransaction) throw new Error("恢复业务数据需要事务");
  db.exec("DELETE FROM shelters; DELETE FROM airlines; DELETE FROM key_units;");
  for (const row of snapshot.shelters) createShelter(db, row, row);
  for (const row of snapshot.airlines) createAirline(db, row, row);
  for (const row of snapshot.keyUnits) createKeyUnit(db, row, row);
}

// 先写完临时文件再替换目标，避免导出中断时破坏上一次的快照。
export function writeSnapshot(snapshot: BusinessSnapshot, file = businessFile) {
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, file);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

// 本机仅记录上次同步内容的摘要，用于识别尚未导出的编辑和刚拉取的新快照。
export function fingerprint(snapshot: BusinessSnapshot) {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

export function markSynced(path: string, snapshot: BusinessSnapshot) {
  writeFileSync(path + ".business-sync", fingerprint(snapshot), "utf8");
}
