CREATE TABLE IF NOT EXISTS versions (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, entity_id TEXT NOT NULL,
 project_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 created_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), hash TEXT NOT NULL,
 UNIQUE(entity_id,version)
);
CREATE INDEX IF NOT EXISTS versions_project ON versions(project_id,kind);
CREATE TRIGGER IF NOT EXISTS versions_no_update BEFORE UPDATE ON versions BEGIN SELECT RAISE(ABORT,'append-only versions'); END;
CREATE TRIGGER IF NOT EXISTS versions_no_delete BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT,'append-only versions'); END;
CREATE TABLE IF NOT EXISTS events (
 id TEXT PRIMARY KEY, stream TEXT NOT NULL, type TEXT NOT NULL,
 created_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_stream ON events(stream);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'append-only events'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'append-only events'); END;
