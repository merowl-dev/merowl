-- 问答默认保持原有单轮行为。两轮分析分别授权、计费、核对。
ALTER TABLE code_questions ADD COLUMN analysis_id uuid,
 ADD COLUMN phase text CHECK (phase IN ('plan','report')),
 ADD COLUMN context jsonb,
 ADD COLUMN result jsonb,
 ADD CONSTRAINT analysis_phase CHECK ((analysis_id IS NULL)=(phase IS NULL)),
 ADD CONSTRAINT one_phase UNIQUE(analysis_id,phase);
--> statement-breakpoint
CREATE INDEX analysis_history ON code_questions(workspace_id,repo_id,snapshot_id,actor_id,created_at DESC) WHERE phase='plan';
--> statement-breakpoint
CREATE TABLE analysis_reviews(
 report_id uuid REFERENCES code_questions ON DELETE CASCADE,
 version integer CHECK(version>1),actor_id uuid NOT NULL REFERENCES users,
 rating text NOT NULL CHECK(rating IN ('correct','partial','incorrect','confirmed')),
 note text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(report_id,version)
);
