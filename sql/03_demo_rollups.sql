-- Demo rollups for fast pivots (materialized views)
-- Run AFTER data is loaded into demo.discharges.
--
-- Goal:
-- - Make common "top-N" pivots instant (no 2.1M-row GROUP BY at runtime)
-- - Keep the base table available for arbitrary pivots when needed
--
-- Notes:
-- - Materialized views must be refreshed if demo.discharges changes.
-- - For the demo dataset (mostly static), you can build once after import.

BEGIN;

-- Top diagnoses (overall)
DROP MATERIALIZED VIEW IF EXISTS demo.mv_diagnosis_counts;
CREATE MATERIALIZED VIEW demo.mv_diagnosis_counts AS
SELECT
  ccsr_diagnosis_code,
  -- Use MAX(description) as a stable representative label (should be 1:1 in clean data)
  MAX(ccsr_diagnosis_description) AS ccsr_diagnosis_description,
  COUNT(*)::bigint AS discharges
FROM demo.discharges
GROUP BY ccsr_diagnosis_code;

CREATE UNIQUE INDEX IF NOT EXISTS mv_diagnosis_counts_pk
  ON demo.mv_diagnosis_counts (ccsr_diagnosis_code);

-- Speeds ORDER BY discharges DESC LIMIT N
CREATE INDEX IF NOT EXISTS mv_diagnosis_counts_discharges_desc
  ON demo.mv_diagnosis_counts (discharges DESC);

ANALYZE demo.mv_diagnosis_counts;

-- Top diagnoses by year (even though demo has 1 year today, this keeps the demo extensible)
DROP MATERIALIZED VIEW IF EXISTS demo.mv_diagnosis_counts_by_year;
CREATE MATERIALIZED VIEW demo.mv_diagnosis_counts_by_year AS
SELECT
  discharge_year,
  ccsr_diagnosis_code,
  MAX(ccsr_diagnosis_description) AS ccsr_diagnosis_description,
  COUNT(*)::bigint AS discharges
FROM demo.discharges
GROUP BY discharge_year, ccsr_diagnosis_code;

CREATE UNIQUE INDEX IF NOT EXISTS mv_diagnosis_counts_by_year_pk
  ON demo.mv_diagnosis_counts_by_year (discharge_year, ccsr_diagnosis_code);

CREATE INDEX IF NOT EXISTS mv_diagnosis_counts_by_year_discharges_desc
  ON demo.mv_diagnosis_counts_by_year (discharge_year, discharges DESC);

ANALYZE demo.mv_diagnosis_counts_by_year;

COMMIT;


