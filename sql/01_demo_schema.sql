-- Demo Schema for MCP Postgres
-- Creates a single typed table for hospital discharge data
--
-- This is the recommended approach for the MCP demo:
-- - One schema: demo
-- - One table: demo.discharges (typed, indexed)
-- - MCP does the analysis work (scope, pivot, etc.)

BEGIN;

-- Create demo schema
CREATE SCHEMA IF NOT EXISTS demo;

-- Drop and recreate the discharges table
-- (This allows re-running the import cleanly)
DROP TABLE IF EXISTS demo.discharges CASCADE;

CREATE TABLE demo.discharges (
  -- Auto-generated primary key
  discharge_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

  -- Location & Facility
  hospital_service_area text,
  hospital_county text,
  operating_certificate_number text,
  permanent_facility_id text,
  facility_name text,

  -- Patient Demographics
  age_group text,
  zip_code_3_digits text,
  gender text,
  race text,
  ethnicity text,

  -- Admission Details
  length_of_stay_days integer,
  type_of_admission text,
  patient_disposition text,
  discharge_year integer,
  emergency_department_indicator text,

  -- Diagnosis
  ccsr_diagnosis_code text,
  ccsr_diagnosis_description text,

  -- Procedure (often NULL)
  ccsr_procedure_code text,
  ccsr_procedure_description text,

  -- APR-DRG (Severity & Case Mix)
  apr_drg_code text,
  apr_drg_description text,
  apr_mdc_code text,
  apr_mdc_description text,
  apr_severity_of_illness_code integer,
  apr_severity_of_illness_description text,
  apr_risk_of_mortality text,
  apr_medical_surgical_description text,

  -- Payment
  payment_typology_1 text,
  payment_typology_2 text,
  payment_typology_3 text,

  -- Costs & Measures
  birth_weight_g integer,
  total_charges numeric(16,2),
  total_costs numeric(16,2)
);

-- Add comment for documentation
COMMENT ON TABLE demo.discharges IS 'Hospital inpatient discharges from SPARCS 2021 dataset (2.1M rows)';

COMMIT;

-- Create indexes AFTER the table is populated (faster)
-- These are created by the import script after data load
-- See: sql/02_demo_indexes.sql
