import type { SupportedLanguage } from '../i18n';
import type { GlossaryTerm } from '../components/markdown/smartMarkdown';

type ColumnGlossaryMap = Record<string, Partial<Record<SupportedLanguage, string>>>;

// Frontend-owned, localized definitions for stable dataset fields.
// Source of truth: sql/dataset/README.md (plus a bit of UX-focused phrasing).
const COLUMN_DEFINITIONS: ColumnGlossaryMap = {
  // Location & facility
  hospital_service_area: {
    en: 'Health Service Area (HSA) where the hospital is located (may be blank for enhanced de-identification).',
    fr: 'Health Service Area (HSA) où se situe l’hôpital (peut être vide en cas de désidentification renforcée).',
    de: 'Health Service Area (HSA), in der sich das Krankenhaus befindet (kann bei erweiterter De-Identifikation leer sein).',
    es: 'Área de Servicio de Salud (HSA) donde se ubica el hospital (puede estar vacío por desidentificación reforzada).',
    it: 'Health Service Area (HSA) in cui si trova l’ospedale (può essere vuoto per de-identificazione avanzata).',
  },
  hospital_county: {
    en: 'County where the hospital is located (may be blank for enhanced de-identification).',
    fr: 'Comté où se situe l’hôpital (peut être vide en cas de désidentification renforcée).',
    de: 'County, in dem sich das Krankenhaus befindet (kann bei erweiterter De-Identifikation leer sein).',
    es: 'Condado donde se ubica el hospital (puede estar vacío por desidentificación reforzada).',
    it: 'Contea in cui si trova l’ospedale (può essere vuoto per de-identificazione avanzata).',
  },
  operating_certificate_number: {
    en: 'State-assigned facility operating certificate number (may be blank for enhanced de-identification).',
    fr: 'Numéro de certificat d’exploitation de l’établissement (peut être vide en cas de désidentification renforcée).',
    de: 'Staatlich vergebene Betriebszertifikatsnummer der Einrichtung (kann bei erweiterter De-Identifikation leer sein).',
    es: 'Número de certificado operativo del establecimiento (puede estar vacío por desidentificación reforzada).',
    it: 'Numero di certificato operativo della struttura (può essere vuoto per de-identificazione avanzata).',
  },
  permanent_facility_id: {
    en: 'Permanent facility identifier (may be blank for enhanced de-identification).',
    fr: 'Identifiant permanent de l’établissement (peut être vide en cas de désidentification renforcée).',
    de: 'Permanente Einrichtungs-ID (kann bei erweiterter De-Identifikation leer sein).',
    es: 'Identificador permanente del establecimiento (puede estar vacío por desidentificación reforzada).',
    it: 'Identificatore permanente della struttura (può essere vuoto per de-identificazione avanzata).',
  },
  facility_name: {
    en: 'Hospital/facility name (may be “Redacted for Confidentiality” in enhanced de-identification records).',
    fr: 'Nom de l’établissement (peut être “Redacted for Confidentiality” en désidentification renforcée).',
    de: 'Name der Einrichtung (kann bei erweiterter De-Identifikation “Redacted for Confidentiality” sein).',
    es: 'Nombre del establecimiento (puede ser “Redacted for Confidentiality” con desidentificación reforzada).',
    it: 'Nome della struttura (può essere “Redacted for Confidentiality” con de-identificazione avanzata).',
  },

  // Patient demographics
  age_group: {
    en: 'Patient age group at discharge (e.g., 0–17, 18–29, 30–49, 50–69, 70+).',
    fr: 'Tranche d’âge du patient à la sortie (ex. 0–17, 18–29, 30–49, 50–69, 70+).',
    de: 'Altersgruppe des Patienten bei Entlassung (z. B. 0–17, 18–29, 30–49, 50–69, 70+).',
    es: 'Grupo de edad del paciente al alta (p. ej., 0–17, 18–29, 30–49, 50–69, 70+).',
    it: 'Fascia d’età del paziente alla dimissione (es. 0–17, 18–29, 30–49, 50–69, 70+).',
  },
  zip_code_3_digits: {
    en: 'First 3 digits of patient ZIP code (may be blank; “OOS” means out-of-state).',
    fr: '3 premiers chiffres du code postal (peut être vide ; “OOS” = hors État).',
    de: 'Erste 3 Ziffern der Postleitzahl (kann leer sein; “OOS” = außerhalb des Bundesstaats).',
    es: 'Primeros 3 dígitos del ZIP (puede estar vacío; “OOS” = fuera del estado).',
    it: 'Prime 3 cifre del CAP/ZIP (può essere vuoto; “OOS” = fuori dallo stato).',
  },
  gender: {
    en: 'Patient gender.',
    fr: 'Genre du patient.',
    de: 'Geschlecht des Patienten.',
    es: 'Género del paciente.',
    it: 'Genere del paziente.',
  },
  race: {
    en: 'Patient race.',
    fr: 'Race du patient.',
    de: 'Ethnie (race) des Patienten.',
    es: 'Raza del paciente.',
    it: 'Razza/etnia del paziente.',
  },
  ethnicity: {
    en: 'Patient ethnicity.',
    fr: 'Ethnicité du patient.',
    de: 'Ethnizität des Patienten.',
    es: 'Etnicidad del paciente.',
    it: 'Etnia del paziente.',
  },

  // Admission details
  type_of_admission: {
    en: 'How the patient was admitted (e.g., Emergency, Urgent, Elective).',
    fr: 'Mode d’admission (ex. Urgence, Urgent, Programmé/Électif).',
    de: 'Art der Aufnahme (z. B. Notfall, Dringend, Elektiv/Geplant).',
    es: 'Tipo de admisión (p. ej., Emergencia, Urgente, Electiva/Programada).',
    it: 'Tipo di ammissione (es. Emergenza, Urgente, Elettiva/Programmato).',
  },
  patient_disposition: {
    en: 'Discharge destination/status (e.g., Home, Skilled Nursing Facility, Expired).',
    fr: 'Destination/statut à la sortie (ex. Domicile, établissement de soins, Décès).',
    de: 'Entlassziel/-status (z. B. nach Hause, Pflegeeinrichtung, verstorben).',
    es: 'Destino/estado al alta (p. ej., Hogar, centro de cuidados, Fallecido).',
    it: 'Destinazione/stato alla dimissione (es. Casa, struttura di assistenza, Deceduto).',
  },
  length_of_stay_days: {
    en: 'Length of stay in days.',
    fr: 'Durée de séjour en jours.',
    de: 'Verweildauer in Tagen.',
    es: 'Duración de la estancia (días).',
    it: 'Durata della degenza (giorni).',
  },
  discharge_year: {
    en: 'Year of discharge (for this dataset: 2021).',
    fr: 'Année de sortie (pour ce dataset : 2021).',
    de: 'Entlassungsjahr (für diesen Datensatz: 2021).',
    es: 'Año de alta (para este dataset: 2021).',
    it: 'Anno di dimissione (per questo dataset: 2021).',
  },
  emergency_department_indicator: {
    en: '“Y” if the record indicates an Emergency Department (ED) visit; otherwise “N”.',
    fr: '“Y” si le séjour passe par les urgences (ED), sinon “N”.',
    de: '“Y”, wenn der Fall einen Besuch in der Notaufnahme (ED) enthält; sonst “N”.',
    es: '“Y” si el registro indica paso por urgencias (ED); si no, “N”.',
    it: '“Y” se il record indica un passaggio in Pronto Soccorso (ED); altrimenti “N”.',
  },

  // Diagnosis & procedure
  ccsr_diagnosis_code: {
    en: 'CCSR diagnosis category code (AHRQ).',
    fr: 'Code de catégorie de diagnostic CCSR (AHRQ).',
    de: 'CCSR-Diagnosekategorie-Code (AHRQ).',
    es: 'Código de categoría de diagnóstico CCSR (AHRQ).',
    it: 'Codice categoria diagnosi CCSR (AHRQ).',
  },
  ccsr_diagnosis_description: {
    en: 'CCSR diagnosis category description (plain language).',
    fr: 'Description de la catégorie de diagnostic CCSR (en langage clair).',
    de: 'Beschreibung der CCSR-Diagnosekategorie (in einfacher Sprache).',
    es: 'Descripción de la categoría de diagnóstico CCSR (lenguaje claro).',
    it: 'Descrizione della categoria diagnosi CCSR (linguaggio semplice).',
  },
  ccsr_procedure_code: {
    en: 'CCSR procedure category code (often NULL / empty).',
    fr: 'Code de catégorie de procédure CCSR (souvent NULL / vide).',
    de: 'CCSR-Prozedurkategorie-Code (oft NULL/leer).',
    es: 'Código de categoría de procedimiento CCSR (a menudo NULL/vacío).',
    it: 'Codice categoria procedura CCSR (spesso NULL/vuoto).',
  },
  ccsr_procedure_description: {
    en: 'CCSR procedure category description (often NULL / empty).',
    fr: 'Description de la catégorie de procédure CCSR (souvent NULL / vide).',
    de: 'Beschreibung der CCSR-Prozedurkategorie (oft NULL/leer).',
    es: 'Descripción de la categoría de procedimiento CCSR (a menudo NULL/vacío).',
    it: 'Descrizione della categoria procedura CCSR (spesso NULL/vuoto).',
  },

  // APR-DRG (severity & case mix)
  apr_drg_code: {
    en: 'APR-DRG code (All Patient Refined Diagnosis Related Group).',
    fr: 'Code APR-DRG (All Patient Refined Diagnosis Related Group).',
    de: 'APR-DRG-Code (All Patient Refined DRG).',
    es: 'Código APR-DRG (All Patient Refined DRG).',
    it: 'Codice APR-DRG (All Patient Refined DRG).',
  },
  apr_drg_description: {
    en: 'APR-DRG description.',
    fr: 'Description APR-DRG.',
    de: 'APR-DRG-Beschreibung.',
    es: 'Descripción APR-DRG.',
    it: 'Descrizione APR-DRG.',
  },
  apr_mdc_code: {
    en: 'APR Major Diagnostic Category (MDC) code.',
    fr: 'Code APR de la catégorie diagnostique majeure (MDC).',
    de: 'APR Major Diagnostic Category (MDC)-Code.',
    es: 'Código APR de categoría diagnóstica mayor (MDC).',
    it: 'Codice APR della Major Diagnostic Category (MDC).',
  },
  apr_mdc_description: {
    en: 'APR Major Diagnostic Category (MDC) description.',
    fr: 'Description APR de la catégorie diagnostique majeure (MDC).',
    de: 'Beschreibung der APR Major Diagnostic Category (MDC).',
    es: 'Descripción de la APR Major Diagnostic Category (MDC).',
    it: 'Descrizione della APR Major Diagnostic Category (MDC).',
  },
  apr_severity_of_illness_code: {
    en: 'APR Severity of Illness code (1=Minor, 2=Moderate, 3=Major, 4=Extreme).',
    fr: 'Code de sévérité APR (1=Mineur, 2=Modéré, 3=Majeur, 4=Extrême).',
    de: 'APR-Schweregrad-Code (1=Gering, 2=Mittel, 3=Hoch, 4=Extrem).',
    es: 'Código APR de severidad (1=Leve, 2=Moderada, 3=Grave, 4=Extrema).',
    it: 'Codice APR di severità (1=Lieve, 2=Moderata, 3=Grave, 4=Estrema).',
  },
  apr_severity_of_illness_description: {
    en: 'APR Severity of Illness category in words (Minor/Moderate/Major/Extreme).',
    fr: 'Sévérité APR (en toutes lettres) : Mineur/Modéré/Majeur/Extrême.',
    de: 'APR-Schweregrad (in Worten): Gering/Mittel/Hoch/Extrem.',
    es: 'Severidad APR (en texto): Leve/Moderada/Grave/Extrema.',
    it: 'Severità APR (testo): Lieve/Moderata/Grave/Estrema.',
  },
  apr_risk_of_mortality: {
    en: 'APR Risk of Mortality category (Minor/Moderate/Major/Extreme): a clinical risk grouping, not a probability.',
    fr: 'Catégorie APR du risque de mortalité (Mineur/Modéré/Majeur/Extrême) : un classement clinique, pas une probabilité.',
    de: 'APR-Mortalitätsrisiko (Gering/Mittel/Hoch/Extrem): eine klinische Kategorie, keine Wahrscheinlichkeit.',
    es: 'Riesgo APR de mortalidad (Leve/Moderado/Alto/Extremo): categoría clínica, no probabilidad.',
    it: 'Rischio APR di mortalità (Lieve/Moderato/Alto/Estremo): categoria clinica, non una probabilità.',
  },
  apr_medical_surgical_description: {
    en: 'APR classification indicating Medical vs Surgical vs Not Applicable.',
    fr: 'Classification APR : Médical vs Chirurgical vs Non applicable.',
    de: 'APR-Klassifikation: Medizinisch vs Chirurgisch vs Nicht zutreffend.',
    es: 'Clasificación APR: Médico vs Quirúrgico vs No aplica.',
    it: 'Classificazione APR: Medico vs Chirurgico vs Non applicabile.',
  },

  // Payment
  payment_typology_1: {
    en: 'Primary payer type for the stay (e.g., Medicare, Medicaid, Private insurance, Self-pay).',
    fr: 'Type de payeur principal du séjour (ex. Medicare, Medicaid, assurance privée, paiement direct).',
    de: 'Primärer Kostenträger (z. B. Medicare, Medicaid, Privatversicherung, Selbstzahler).',
    es: 'Pagador principal (p. ej., Medicare, Medicaid, seguro privado, pago directo).',
    it: 'Pagatore principale (es. Medicare, Medicaid, assicurazione privata, pagamento diretto).',
  },
  payment_typology_2: {
    en: 'Secondary payer type (if present).',
    fr: 'Type de payeur secondaire (si présent).',
    de: 'Sekundärer Kostenträger (falls vorhanden).',
    es: 'Pagador secundario (si existe).',
    it: 'Pagatore secondario (se presente).',
  },
  payment_typology_3: {
    en: 'Tertiary payer type (if present).',
    fr: 'Type de payeur tertiaire (si présent).',
    de: 'Tertiärer Kostenträger (falls vorhanden).',
    es: 'Pagador terciario (si existe).',
    it: 'Pagatore terziario (se presente).',
  },

  // Costs & measures
  total_charges: {
    en: 'Total billed charges for the discharge (amount billed; not the same as costs or payments).',
    fr: 'Charges totales facturées (montant facturé ; différent des coûts et des paiements).',
    de: 'Gesamte abgerechnete Charges (Rechnungsbetrag; nicht gleich Kosten oder Zahlungen).',
    es: 'Cargos totales facturados (monto facturado; no es lo mismo que costos o pagos).',
    it: 'Addebiti totali fatturati (importo fatturato; diverso da costi o pagamenti).',
  },
  total_costs: {
    en: 'Total estimated costs for the discharge (estimated cost of care; different from charges).',
    fr: 'Coûts totaux estimés (estimation du coût des soins ; différent des charges).',
    de: 'Gesamte geschätzte Kosten (geschätzte Versorgungskosten; anders als Charges).',
    es: 'Costos totales estimados (costo estimado de atención; distinto de cargos).',
    it: 'Costi totali stimati (stima del costo di cura; diverso dagli addebiti).',
  },
  birth_weight_g: {
    en: 'Birth weight in grams (newborns only; often empty otherwise).',
    fr: 'Poids de naissance en grammes (nouveau-nés uniquement ; souvent vide sinon).',
    de: 'Geburtsgewicht in Gramm (nur Neugeborene; sonst oft leer).',
    es: 'Peso al nacer en gramos (solo recién nacidos; a menudo vacío).',
    it: 'Peso alla nascita in grammi (solo neonati; spesso vuoto altrimenti).',
  },
};

function pickLocalized(defs: Partial<Record<SupportedLanguage, string>>, lang: SupportedLanguage): string | undefined {
  return defs[lang] || defs.en;
}

export function getColumnGlossaryTerms(lang: SupportedLanguage): GlossaryTerm[] {
  return Object.entries(COLUMN_DEFINITIONS)
    .map(([term, defs]) => {
      const definition = pickLocalized(defs, lang);
      return definition ? ({ term, definition }) : null;
    })
    .filter((v): v is GlossaryTerm => Boolean(v));
}

export function getColumnDefinition(term: string, lang: SupportedLanguage): string | undefined {
  const t = (term || '').trim();
  if (!t) return undefined;
  const defs = COLUMN_DEFINITIONS[t];
  if (!defs) return undefined;
  return pickLocalized(defs, lang);
}

export function isKnownColumnTerm(term: string): boolean {
  const t = (term || '').trim();
  if (!t) return false;
  return Object.prototype.hasOwnProperty.call(COLUMN_DEFINITIONS, t);
}

