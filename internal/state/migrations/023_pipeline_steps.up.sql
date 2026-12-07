-- A pipeline's steps when they are known before it runs (a dbt project's
-- models), as JSON: [{"name", "dataset", "after": [names]}]. '' for none.
ALTER TABLE build_pipelines ADD COLUMN steps_json TEXT NOT NULL DEFAULT '';
