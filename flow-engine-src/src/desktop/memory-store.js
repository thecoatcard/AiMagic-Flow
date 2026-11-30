// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 43293-43323.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import * as import_node_fs5 from "node:fs";
import * as path9 from "node:path";
import { migrateMemory, emptyMemory } from "../core/memory";

var MemoryStore = class {
  constructor(file) {
    this.file = file;
    try {
      this.data = migrateMemory(JSON.parse((0, import_node_fs5.readFileSync)(file, "utf8")));
    } catch {
    }
  }
  file;
  data = emptyMemory();
  listeners = [];
  get() {
    return this.data;
  }
  /** Replaces the memory (after an add, clear, snooze or delete), saves it, and tells the listeners. */
  set(next) {
    if (next === this.data) return;
    (0, import_node_fs5.mkdirSync)(path9.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    (0, import_node_fs5.writeFileSync)(tmp, JSON.stringify(next));
    (0, import_node_fs5.renameSync)(tmp, this.file);
    this.data = next;
    for (const l of this.listeners) l();
  }
  onChange(listener) {
    this.listeners.push(listener);
  }
};

export { MemoryStore };
