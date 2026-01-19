# SPARCS Hospital Discharge Dataset

This folder is where you place the demo CSV file for import.

## About the Data

**Dataset**: Hospital Inpatient Discharges (SPARCS De-Identified): 2021
**Source**: New York State Department of Health
**Records**: 2,135,260 rows (✓ Verified: ~2.13 million)
**Columns**: 33 (✓ Verified)

Each row represents one hospital inpatient discharge (de-identified for privacy).

### Download Link

[NY SPARCS Open Data Portal](https://health.data.ny.gov/Health/Hospital-Inpatient-Discharges-SPARCS-De-Identified/tg3i-cinn/about_data)

Click **Export → CSV** to download. Save the file in this folder (`sql/dataset/`).

### Verification Report (Dec 28, 2025)

The hypotheses in this README have been **verified against the actual CSV file**:

- ✅ **Records**: 2,135,260 rows (header + 2,135,259 data rows) — matches ~2.13 million claim
- ✅ **Columns**: 33 columns — exact match
- ✅ **Discharge Year**: All records are 2021 — verified in sample
- ✅ **Procedure codes often NULL**: CCSR Procedure Code confirmed empty in many rows
- ✅ **Charges/Costs format**: Stored as "$1,234.56" strings in CSV (not numbers yet)
- ✅ **Birth Weight often empty**: Confirmed empty except for neonatal cases
- ✅ **Age groups**: Verified "70 or Older" and "50 to 69" formats
- ✅ **All 33 columns present**: Full column list below

---

## Original CSV Column Reference

This is the official column list from the **NY SPARCS Open Data Portal** (as of April 1, 2025):

| # | Column Name (CSV) | API Field Name (DB) | Data Type | Description |
|---|---|---|---|---|
| 1 | Hospital Service Area | hospital_service_area | Text | A description of the Health Service Area (HSA) in which the hospital is located. Blank for enhanced de-identification records. |
| 2 | Hospital County | hospital_county | Text | A description of the county in which the hospital is located. Blank for records with enhanced de-identification. |
| 3 | Operating Certificate Number | operating_certificate_number | Text | The facility Operating Certificate Number as assigned by NYS Department of Health. Blank for records with enhanced de-identification. |
| 4 | Permanent Facility Id | permanent_facility_id | Text | Permanent Facility Identifier. Blank for records with enhanced de-identification. |
| 5 | Facility Name | facility_name | Text | The name of the facility where services were performed. For enhanced de-identification, 'Redacted for Confidentiality' appears. |
| 6 | Age Group | age_group | Text | Age in years at time of discharge. Grouped: 0-17, 18-29, 30-49, 50-69, 70+ |
| 7 | Zip Code - 3 digits | zip_code_3_digits | Text | The first three digits of the patient's zip code. Blank if population < 20,000 or cell size < 10. |
| 8 | Gender | gender | Text | Patient gender. |
| 9 | Race | race | Text | Patient race. |
| 10 | Ethnicity | ethnicity | Text | Patient ethnicity. |
| 11 | Length of Stay | length_of_stay | Text | The total number of patient days at acute and/or other than acute care level (excluding leave of absence days). |
| 12 | Type of Admission | type_of_admission | Text | A description of the manner in which the patient was admitted (e.g., Emergency, Urgent, Elective). |
| 13 | Patient Disposition | patient_disposition | Text | The patient's destination or status upon discharge (e.g., Home, SNF, Expired). |
| 14 | Discharge Year | discharge_year | Text | The year (CCYY) of discharge. ✓ Verified: 2021 |
| 15 | CCSR Diagnosis Code | ccsr_diagnosis_code | Text | AHRQ Clinical Classification Software Refined (CCSR) Diagnosis Category Code. |
| 16 | CCSR Diagnosis Description | ccsr_diagnosis_description | Text | AHRQ CCSR Diagnosis Category Description in plain English. |
| 17 | CCSR Procedure Code | ccsr_procedure_code | Text | AHRQ CCSR ICD-10 Procedure Category Code. ✓ Often NULL/empty. |
| 18 | CCSR Procedure Description | ccsr_procedure_description | Text | AHRQ CCSR ICD-10 Procedure Category Description. ✓ Often NULL/empty. |
| 19 | APR DRG Code | apr_drg_code | Text | All Patients Refined Diagnosis Related Groups (APR-DRG) Classification Code. |
| 20 | APR DRG Description | apr_drg_description | Text | The APR-DRG Classification Code Description (Version 38 for 2021). |
| 21 | APR MDC Code | apr_mdc_code | Text | All Patient Refined Major Diagnostic Category (APR MDC) Code. |
| 22 | APR MDC Description | apr_mdc_description | Text | All Patient Refined Major Diagnostic Category (APR MDC) Description. |
| 23 | APR Severity of Illness Code | apr_severity_of_illness_code | Text | The APR-DRG Severity of Illness Code: 0, 1, 2, 3, or 4. ✓ Verified: values range 1-4 |
| 24 | APR Severity of Illness Description | apr_severity_of_illness | Text | All Patient Refined Severity of Illness (APR SOI) Description (Minor, Moderate, Major, Extreme). |
| 25 | APR Risk of Mortality | apr_risk_of_mortality | Text | All Patient Refined Risk of Mortality (APR ROM) Description. |
| 26 | APR Medical Surgical Description | apr_medical_surgical | Text | The APR-DRG specific classification of Medical, Surgical or Not Applicable. |
| 27 | Payment Typology 1 | payment_typology_1 | Text | A description of the type of payment for this occurrence (primary payer). |
| 28 | Payment Typology 2 | payment_typology_2 | Text | A description of the type of payment for this occurrence (secondary payer). |
| 29 | Payment Typology 3 | payment_typology_3 | Text | A description of the type of payment for this occurrence (tertiary payer). |
| 30 | Birth Weight | birth_weight | Text | The neonate birth weight in grams; rounded to nearest 100g. ✓ Often empty (non-neonates). |
| 31 | Emergency Department Indicator | emergency_department_indicator | Text | Set to "Y" if record contained ED revenue code 045X, otherwise "N". |
| 32 | Total Charges | total_charges | Number | Total charges for the discharge. ✓ Verified: stored as "$1,234.56" format in CSV. |
| 33 | Total Costs | total_costs | Number | Total estimated cost for the discharge. ✓ Verified: stored as "$1,234.56" format in CSV. |

---

## Column Reference

After import, the data lives in `demo.discharges` with these columns:

### Location & Facility
| Column | Type | Description |
|--------|------|-------------|
| `hospital_service_area` | text | Geographic service area |
| `hospital_county` | text | County where hospital is located |
| `operating_certificate_number` | text | State-assigned facility ID |
| `permanent_facility_id` | text | Permanent facility identifier |
| `facility_name` | text | Hospital name |

### Patient Demographics
| Column | Type | Description |
|--------|------|-------------|
| `age_group` | text | Age bracket (0-17, 18-29, 30-49, 50-69, 70+) |
| `zip_code_3_digits` | text | First 3 digits of patient ZIP (OOS = out of state) |
| `gender` | text | Patient gender |
| `race` | text | Patient race |
| `ethnicity` | text | Patient ethnicity |

### Admission Details
| Column | Type | Description |
|--------|------|-------------|
| `type_of_admission` | text | Emergency, Urgent, Elective, etc. |
| `patient_disposition` | text | Discharge destination (Home, SNF, etc.) |
| `length_of_stay_days` | integer | Days in hospital |
| `discharge_year` | integer | Year of discharge (2021) |
| `emergency_department_indicator` | text | Y/N - came through ED |

### Diagnosis & Procedure
| Column | Type | Description |
|--------|------|-------------|
| `ccsr_diagnosis_code` | text | Clinical classification code |
| `ccsr_diagnosis_description` | text | Diagnosis in plain English |
| `ccsr_procedure_code` | text | Procedure code (often NULL) |
| `ccsr_procedure_description` | text | Procedure in plain English |

### APR-DRG (Severity & Case Mix)
| Column | Type | Description |
|--------|------|-------------|
| `apr_drg_code` | text | All Patient Refined DRG code |
| `apr_drg_description` | text | DRG description |
| `apr_mdc_code` | text | Major Diagnostic Category code |
| `apr_mdc_description` | text | MDC description |
| `apr_severity_of_illness_code` | integer | 1=Minor, 2=Moderate, 3=Major, 4=Extreme |
| `apr_severity_of_illness_description` | text | Severity in words |
| `apr_risk_of_mortality` | text | Minor/Moderate/Major/Extreme |
| `apr_medical_surgical_description` | text | Medical or Surgical case |

### Payment
| Column | Type | Description |
|--------|------|-------------|
| `payment_typology_1` | text | Primary payer (Medicare, Medicaid, etc.) |
| `payment_typology_2` | text | Secondary payer |
| `payment_typology_3` | text | Tertiary payer |

### Costs & Measures
| Column | Type | Description |
|--------|------|-------------|
| `total_charges` | numeric | Billed charges ($$) |
| `total_costs` | numeric | Estimated costs ($$) |
| `birth_weight_g` | integer | Birth weight in grams (newborns only) |

---

## Data Quirks

Things to know when analyzing:

1. **Procedure codes are often NULL** — Not every discharge involves a procedure
2. **ZIP can be blank or "OOS"** — Out-of-state patients show as OOS
3. **Some facilities are redacted** — Enhanced de-identification
4. **Costs vs Charges** — Charges are what's billed; costs are estimated actual cost

---

## Example Queries (via MCP)

Once imported, you can ask the chat interface:

- "What are the most common diagnoses?"
- "Compare costs by severity level"
- "What's the average length of stay for emergency admissions?"
- "Which hospitals have the highest total charges?"

The MCP will use `scope` and `pivot` tools to answer these without loading all 2M rows.

---

## Technical Notes

### CSV Format
- Header row: Yes
- Delimiter: Comma
- Quoting: Double quotes
- Currency fields: Stored as `"$1,234.56"` strings (cleaned during import)

### After Import
The data is stored in `demo.discharges` with:
- Proper types (integers, numerics, text)
- Indexes on commonly-queried columns
- NULL handling for empty fields
