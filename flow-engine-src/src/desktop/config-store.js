// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 42036-42065.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import * as import_node_fs2 from "node:fs";
import * as path4 from "node:path";
import { migrateConfig, defaultConfig } from "../core/config";

var ConfigStore = class {
  constructor(file) {
    this.file = file;
    try {
      this.cfg = migrateConfig(JSON.parse((0, import_node_fs2.readFileSync)(file, "utf8")));
    } catch {
      this.cfg = defaultConfig();
    }
  }
  file;
  cfg;
  get() {
    return this.cfg;
  }
  /** Applies a change, re-validates it, and writes atomically (temp file + rename). */
  update(change) {
    const next = structuredClone(this.cfg);
    change(next);
    const validated = migrateConfig(next);
    (0, import_node_fs2.mkdirSync)(path4.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    (0, import_node_fs2.writeFileSync)(tmp, JSON.stringify(validated, null, 2));
    (0, import_node_fs2.renameSync)(tmp, this.file);
    this.cfg = validated;
    return this.cfg;
  }
};

export { ConfigStore };
