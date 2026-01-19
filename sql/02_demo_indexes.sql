-- Indexes for demo.discharges
-- Run AFTER data is loaded (creating indexes on empty table is fast but less optimal)
--
-- These indexes support common MCP pivot operations:
-- - Grouping by diagnosis, facility, admission type, etc.
-- - Filtering by year, severity, ED indicator

BEGIN;

-- Year (most common filter)
CREATE INDEX IF NOT EXISTS idx_discharges_year
  ON demo.discharges (discharge_year);

-- Facility (for facility-level analysis)
CREATE INDEX IF NOT EXISTS idx_discharges_facility
  ON demo.discharges (facility_name);

-- Diagnosis (for diagnosis-level pivots)
CREATE INDEX IF NOT EXISTS idx_discharges_diagnosis
  ON demo.discharges (ccsr_diagnosis_code);

-- Diagnosis description (common pivot in the UI / LLM prompts)
-- Helps GROUP BY / ORDER BY patterns and can enable index-only plans after VACUUM.
CREATE INDEX IF NOT EXISTS idx_discharges_diagnosis_description
  ON demo.discharges (ccsr_diagnosis_description);

-- Severity (for severity analysis)
CREATE INDEX IF NOT EXISTS idx_discharges_severity
  ON demo.discharges (apr_severity_of_illness_code);

-- Admission type (for ED vs non-ED analysis)
CREATE INDEX IF NOT EXISTS idx_discharges_admission
  ON demo.discharges (type_of_admission, emergency_department_indicator);

-- Payment (for payer mix analysis)
CREATE INDEX IF NOT EXISTS idx_discharges_payment
  ON demo.discharges (payment_typology_1);

-- Composite index for common multi-column pivots
CREATE INDEX IF NOT EXISTS idx_discharges_composite
  ON demo.discharges (discharge_year, facility_name, ccsr_diagnosis_code);

-- Composite index for "top diagnoses by year" pivots when grouping by DESCRIPTION
-- (If you standardize pivots on *_code instead, prefer indexing *_code and joining/mapping to description.)
CREATE INDEX IF NOT EXISTS idx_discharges_year_diagnosis_description
  ON demo.discharges (discharge_year, ccsr_diagnosis_description);

-- Analyze the table for query optimizer
ANALYZE demo.discharges;

-- Optional but recommended for stable index-only scan behavior on mostly-static datasets:
-- VACUUM (ANALYZE) demo.discharges;

COMMIT;
