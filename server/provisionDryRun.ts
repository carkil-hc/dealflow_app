// Dry-run for company-folder provisioning: prints the folder tree and the
// _README.txt body it would create for a company, WITHOUT touching SharePoint.
// Useful to sanity-check the taxonomy wiring and README text offline.
//
//   npx tsx server/provisionDryRun.ts "Acme Bio"
//
// A real (live) provision happens automatically when a company is first added to
// the dealflow log (server/companies.ts → provisionCompanyFolder), using the
// app's existing Microsoft Graph credentials.

import { COMPANY_FOLDER_TAXONOMY } from './folderTaxonomy.js';

const name = process.argv.slice(2).join(' ').trim() || 'Example Company';

console.log(`Would provision under <app's configured SharePoint folder>/\n`);
console.log(`${name}/`);
for (const folder of COMPANY_FOLDER_TAXONOMY) {
  console.log(`  ${folder.key}/`);
  console.log(`    _README.txt  ->  "Put here: ${folder.purpose}"`);
}
console.log(`\n${COMPANY_FOLDER_TAXONOMY.length} sub-folders + one _README.txt each.`);
console.log('Idempotent: existing folders/READMEs are left untouched on re-run.');
