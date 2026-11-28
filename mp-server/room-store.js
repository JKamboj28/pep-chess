"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

class RoomStore {
  constructor(filename) {
    if (filename !== ":memory:") {
      fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
      // A process-held OS lock is released automatically after a crash. Only
      // one clock and one authoritative game engine can own this store.
      this.owner = new DatabaseSync(filename + ".owner");
      try {
        this.owner.exec("BEGIN EXCLUSIVE");
      } catch (err) {
        this.owner.close();
        throw new Error("Another game server owns " + filename, { cause: err });
      }
    }
    this.db = new DatabaseSync(filename);
    if (filename !== ":memory:") fs.chmodSync(filename, 0o600);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
    );
    this.put = this.db.prepare("INSERT INTO rooms(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data");
    this.del = this.db.prepare("DELETE FROM rooms WHERE id=?");
    this.putMeta = this.db.prepare("INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  }
  all() {
    return this.db.prepare("SELECT data FROM rooms").all().map(row => JSON.parse(row.data));
  }
  save(game) {
    const { chess: _engine, ...data } = game;
    this.put.run(game.id, JSON.stringify(data));
  }
  remove(id) { this.del.run(id); }
  heartbeat(ms) { this.putMeta.run("lastSeen", String(ms)); }
  lastSeen() {
    const row = this.db.prepare("SELECT value FROM meta WHERE key='lastSeen'").get();
    return row ? Number(row.value) : 0;
  }
  close() {
    this.db.close();
    this.owner?.close();
  }
}

module.exports = { RoomStore };
