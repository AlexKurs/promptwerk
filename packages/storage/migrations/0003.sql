CREATE TABLE experiment_jobs (
 id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('generation','evaluation')),
 token TEXT NOT NULL UNIQUE, owner_pid INTEGER NOT NULL, worker_pid INTEGER,
 status TEXT NOT NULL CHECK(status IN ('starting','running','pausing','paused','completed','blocked','interrupted','failed')),
 pause_requested INTEGER NOT NULL DEFAULT 0 CHECK(pause_requested IN (0,1)),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT,
 approval_id TEXT, message TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX experiment_single_active_job ON experiment_jobs((1)) WHERE status IN ('starting','running','pausing');
CREATE INDEX experiment_jobs_plan ON experiment_jobs(plan_id,created_at);
