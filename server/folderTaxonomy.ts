// Canonical HealthCap company-folder taxonomy.
//
// MIRROR of the single source of truth in the DD suite repo:
//   healthcap-dd-suite/reference/folder-taxonomy.json
// Keep the keys and purposes in sync — the DD suite routes each due-diligence
// dimension to these same folder keys, and the folder-provisioning step below
// scaffolds exactly these folders (each with a _README.txt built from `purpose`).

export interface TaxonomyFolder {
  key: string;
  purpose: string;
}

export const COMPANY_FOLDER_TAXONOMY: TaxonomyFolder[] = [
  {
    key: '01_DataRoom',
    purpose:
      "Company-provided virtual data room, kept in the company's own sub-structure. The fallback source for every DD dimension.",
  },
  {
    key: '02_Science_Clinical',
    purpose:
      'Preclinical pharmacology, mechanism, toxicology; clinical protocols, CSRs, Investigator\u2019s Brochure; scientific publications.',
  },
  {
    key: '03_Regulatory_IP',
    purpose:
      'Agency interactions, scientific advice, IND/CTA correspondence; patent portfolio reports, FTO, IP counsel memos.',
  },
  {
    key: '04_Market_KOL',
    purpose:
      'Consultant market reports, epidemiology, pricing, competitive analyses; KOL call notes/transcripts, advisory boards, expert interviews. (Note whether each KOL/consultant source was company-provided or sourced independently by HealthCap.)',
  },
  {
    key: '05_Financial',
    purpose: 'Cap table, financial statements, company financial model, term sheet, deal documents.',
  },
  {
    key: '06_HealthCap_Work',
    purpose: "HealthCap's own analysis, prior DD notes, IC memos. Cross-cutting; HealthCap-authored, never a company claim.",
  },
];
