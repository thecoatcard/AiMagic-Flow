// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 43229-43291.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import * as import_node_crypto from "node:crypto";
import * as import_node_fs4 from "node:fs";
import * as path8 from "node:path";
import { matches } from "./hotkey";

var MAX_HISTORY = 300;
var HistoryStore = class {
  constructor(file, now = () => /* @__PURE__ */ new Date(), makeId = import_node_crypto.randomUUID) {
    this.file = file;
    this.now = now;
    this.makeId = makeId;
    try {
      const raw = JSON.parse((0, import_node_fs4.readFileSync)(file, "utf8"));
      if (Array.isArray(raw)) {
        for (const e2 of raw) {
          if (typeof e2 === "object" && e2 !== null && typeof e2.id === "string" && typeof e2.at === "string" && typeof e2.text === "string") {
            const { id, at, text, app: app3 } = e2;
            this.items.push({ id, at, text, app: typeof app3 === "string" ? app3 : "" });
          }
        }
        this.items = this.items.slice(0, MAX_HISTORY);
      }
    } catch {
    }
  }
  file;
  now;
  makeId;
  items = [];
  add(text, app3 = "") {
    if (!text.trim()) return;
    const entry = { id: this.makeId(), at: this.now().toISOString(), app: app3, text };
    this.save([entry, ...this.items].slice(0, MAX_HISTORY));
  }
  /** Newest first. The query matches the text or the app, ignoring case. */
  list(query = "") {
    const q = query.trim().toLowerCase();
    if (!q) return [...this.items];
    return this.items.filter((e2) => e2.text.toLowerCase().includes(q) || e2.app.includes(q));
  }
  get(id) {
    return this.items.find((e2) => e2.id === id);
  }
  /** Replaces an entry's text (a correction). Returns false when the entry no longer exists. */
  update(id, text) {
    const entry = this.items.find((e2) => e2.id === id);
    if (!entry || !text.trim()) return false;
    this.save(this.items.map((item) => item === entry ? { ...item, text } : item));
    return true;
  }
  remove(id) {
    this.save(this.items.filter((e2) => e2.id !== id));
  }
  clear() {
    this.save([]);
  }
  save(next) {
    (0, import_node_fs4.mkdirSync)(path8.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    (0, import_node_fs4.writeFileSync)(tmp, JSON.stringify(next));
    (0, import_node_fs4.renameSync)(tmp, this.file);
    this.items = next;
  }
};

export { MAX_HISTORY, HistoryStore };
