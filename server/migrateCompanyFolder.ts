// One-off, idempotent migration: add the companies.company_folder column used by
// the SharePoint folder-provisioning feature. Safe to run repeatedly.
//   npx tsx server/migrateCompanyFolder.ts
import { getPool } from './db.js';

const pool = await getPool();
await pool.request().query(`
  IF NOT EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID('dbo.companies') AND name = 'company_folder'
  )
  ALTER TABLE companies ADD company_folder NVARCHAR(1000) NULL;
`);
const check = await pool.request().query(`
  SELECT name, system_type_id, max_length
  FROM sys.columns
  WHERE object_id = OBJECT_ID('dbo.companies') AND name = 'company_folder'
`);
console.log(check.recordset.length
  ? `OK: companies.company_folder exists (max_length ${check.recordset[0].max_length})`
  : 'ERROR: company_folder still missing');
await pool.close();
