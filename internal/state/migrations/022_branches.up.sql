-- Branches: runs and the data versions they build carry a branch; '' is main.
ALTER TABLE runs ADD COLUMN branch TEXT NOT NULL DEFAULT '';
ALTER TABLE data_versions ADD COLUMN branch TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_data_versions_branch ON data_versions(tenant, dataset, partition, branch, committed_at)
    WHERE state = 'committed';

-- A data version a run on one branch reused that another branch built: from
-- reused_at on, it is that branch's too, as if built there. A branch's latest
-- data version of a partition is the newest it built or reused this way.
CREATE TABLE branch_reuses (
    tenant           TEXT NOT NULL,
    branch           TEXT NOT NULL,
    data_version_id  TEXT NOT NULL REFERENCES data_versions(id),
    reused_at        TEXT NOT NULL,
    PRIMARY KEY (tenant, branch, data_version_id)
);
CREATE INDEX idx_branch_reuses_data_version ON branch_reuses(data_version_id);
