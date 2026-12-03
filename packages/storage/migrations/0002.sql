CREATE TABLE product_settings (
 id TEXT PRIMARY KEY, created_at TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)), hash TEXT NOT NULL
);
CREATE TABLE product_executions (
 id TEXT PRIMARY KEY, prompt_version_id TEXT NOT NULL REFERENCES versions(id),
 created_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), hash TEXT NOT NULL
);
CREATE TABLE product_outcomes (
 execution_id TEXT PRIMARY KEY REFERENCES product_executions(id),
 created_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), hash TEXT NOT NULL
);
CREATE TRIGGER product_settings_no_update BEFORE UPDATE ON product_settings BEGIN SELECT RAISE(ABORT,'append-only product settings'); END;
CREATE TRIGGER product_settings_no_delete BEFORE DELETE ON product_settings BEGIN SELECT RAISE(ABORT,'append-only product settings'); END;
CREATE TRIGGER product_executions_no_update BEFORE UPDATE ON product_executions BEGIN SELECT RAISE(ABORT,'append-only product executions'); END;
CREATE TRIGGER product_executions_no_delete BEFORE DELETE ON product_executions BEGIN SELECT RAISE(ABORT,'append-only product executions'); END;
CREATE TRIGGER product_outcomes_no_update BEFORE UPDATE ON product_outcomes BEGIN SELECT RAISE(ABORT,'append-only product outcomes'); END;
CREATE TRIGGER product_outcomes_no_delete BEFORE DELETE ON product_outcomes BEGIN SELECT RAISE(ABORT,'append-only product outcomes'); END;
