import { Router } from 'express';
import sql from 'mssql';
import { getPool } from './db.js';
import { enqueueCollection, COLLECT_ON_STAGE } from './graphJobs.js';
import { provisionCompanyFolder } from './sharepoint.js';

// Read a company's current stage (null if it doesn't exist yet).
async function currentStage(pool: sql.ConnectionPool, id: string): Promise<string | null> {
  try {
    const r = await pool.request().input('id', sql.NVarChar(50), id).query('SELECT stage FROM companies WHERE id=@id');
    return r.recordset[0]?.stage ?? null;
  } catch { return null; }
}

// Auto-trigger collection when a company first enters the COLLECT_ON_STAGE deal
// stage (transition only — not on every save while already in it).
async function triggerOnStageEntry(pool: sql.ConnectionPool, id: string, prevStage: string | null, newStage: unknown): Promise<void> {
  if (newStage === COLLECT_ON_STAGE && prevStage !== COLLECT_ON_STAGE) {
    try { await enqueueCollection(pool, id); } catch (e) { console.error('[stage-trigger] enqueue failed:', e instanceof Error ? e.message : e); }
  }
}

// Store the provisioned SharePoint folder URL on the company row. Tolerant of the
// company_folder column not existing yet (run the migration in schema.sql) — a
// missing column never breaks the company save or the provisioning run.
async function setCompanyFolder(pool: sql.ConnectionPool, id: string, url: string): Promise<void> {
  try {
    await pool.request()
      .input('id', sql.NVarChar(50), id)
      .input('folder', sql.NVarChar(1000), url)
      .query('UPDATE companies SET company_folder=@folder WHERE id=@id');
  } catch (e) {
    console.error('[provision] could not store company_folder (run the schema.sql migration?):', e instanceof Error ? e.message : e);
  }
}

// Scaffold the canonical SharePoint folder tree the first time a company appears
// in the dealflow log, and write its URL back to the record. Fire-and-forget: it
// never blocks or fails the company save (SharePoint is best-effort), and it is
// idempotent, so a false "new" signal just re-ensures the existing tree.
function triggerOnCreate(pool: sql.ConnectionPool, id: unknown, name: unknown, prevExisted: boolean): void {
  if (prevExisted || typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim()) return;
  void (async () => {
    try {
      const url = await provisionCompanyFolder(name);
      if (url) await setCompanyFolder(pool, id, url);
    } catch (e) {
      console.error('[provision] folder provisioning failed:', e instanceof Error ? e.message : e);
    }
  })();
}

// ── Row ⇄ Company mapping ──────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToCompany(row: Record<string, any>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    stage: row.stage,
    website: row.website ?? undefined,
    sector: row.sector ?? undefined,
    location: row.location ?? undefined,
    therapeuticArea: row.therapeutic_area ?? undefined,
    developmentStage: row.development_stage ?? undefined,
    nextMilestone: row.next_milestone ?? undefined,
    fundingStage: row.funding_stage ?? undefined,
    askAmount: row.ask_amount ?? undefined,
    valuation: row.valuation ?? undefined,
    strategy: row.strategy ?? undefined,
    owner: row.owner ?? undefined,
    backburnerReminder: row.backburner_reminder ?? undefined,
    leadContact: row.lead_contact ?? undefined,
    email: row.email ?? undefined,
    phone: row.phone ?? undefined,
    noteEntries: JSON.parse(row.note_entries || '[]'),
    attachments: JSON.parse(row.attachments || '[]'),
    history: JSON.parse(row.history || '[]'),
    ddAssessment: row.dd_assessment ? JSON.parse(row.dd_assessment) : undefined,
    companyFolder: row.company_folder ?? undefined,
    // Present only on the lightweight list (attachments column not selected there).
    ...(row.has_attachments != null ? { hasAttachments: !!row.has_attachments } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rejectedReason: row.rejected_reason ?? undefined,
    rejectedAt: row.rejected_at ?? undefined,
  };
}

// Load a full company record by id (throws 'Company not found' if missing).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getCompanyById(id: string): Promise<any> {
  const pool = await getPool();
  const result = await pool.request().input('id', sql.NVarChar(50), id).query('SELECT * FROM companies WHERE id = @id');
  if (result.recordset.length === 0) throw new Error('Company not found');
  return rowToCompany(result.recordset[0]);
}

// Insert or update one company (MERGE on id).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function upsertOne(pool: sql.ConnectionPool, c: any) {
  // Safeguard: if incoming attachments were sent without their base64 `data`
  // (e.g. from the lightweight list), restore each blob from the stored row so
  // a save never wipes uploaded files.
  let attachments = c.attachments ?? [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (attachments.some((a: any) => a && a.id && a.data == null)) {
    const existing = await pool.request()
      .input('id', sql.NVarChar(50), c.id)
      .query('SELECT attachments FROM companies WHERE id = @id');
    if (existing.recordset.length) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prev = new Map<string, any>(JSON.parse(existing.recordset[0].attachments || '[]').map((a: any) => [a.id, a]));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      attachments = attachments.map((a: any) =>
        a && a.data == null && prev.get(a.id)?.data != null ? { ...a, data: prev.get(a.id).data } : a);
    }
  }
  c = { ...c, attachments };
  await pool.request()
    .input('id', sql.NVarChar(50), c.id)
    .input('name', sql.NVarChar(200), c.name)
    .input('description', sql.NVarChar(sql.MAX), c.description ?? '')
    .input('stage', sql.NVarChar(50), c.stage)
    .input('website', sql.NVarChar(500), c.website ?? null)
    .input('sector', sql.NVarChar(100), c.sector ?? null)
    .input('location', sql.NVarChar(100), c.location ?? null)
    .input('therapeutic_area', sql.NVarChar(100), c.therapeuticArea ?? null)
    .input('development_stage', sql.NVarChar(100), c.developmentStage ?? null)
    .input('next_milestone', sql.NVarChar(200), c.nextMilestone ?? null)
    .input('funding_stage', sql.NVarChar(100), c.fundingStage ?? null)
    .input('ask_amount', sql.NVarChar(100), c.askAmount ?? null)
    .input('valuation', sql.NVarChar(100), c.valuation ?? null)
    .input('strategy', sql.NVarChar(50), c.strategy ?? null)
    .input('owner', sql.NVarChar(200), c.owner ?? null)
    .input('backburner_reminder', sql.NVarChar(20), c.backburnerReminder ?? null)
    .input('lead_contact', sql.NVarChar(200), c.leadContact ?? null)
    .input('email', sql.NVarChar(200), c.email ?? null)
    .input('phone', sql.NVarChar(50), c.phone ?? null)
    .input('note_entries', sql.NVarChar(sql.MAX), JSON.stringify(c.noteEntries ?? []))
    .input('attachments', sql.NVarChar(sql.MAX), JSON.stringify(c.attachments ?? []))
    .input('history', sql.NVarChar(sql.MAX), JSON.stringify(c.history ?? []))
    .input('dd_assessment', sql.NVarChar(sql.MAX), c.ddAssessment ? JSON.stringify(c.ddAssessment) : null)
    .input('created_at', sql.NVarChar(30), c.createdAt)
    .input('updated_at', sql.NVarChar(30), c.updatedAt)
    .input('rejected_reason', sql.NVarChar(500), c.rejectedReason ?? null)
    .input('rejected_at', sql.NVarChar(30), c.rejectedAt ?? null)
    .query(`
      MERGE companies AS target
      USING (SELECT @id AS id) AS source ON target.id = source.id
      WHEN MATCHED THEN UPDATE SET
        name=@name, description=@description, stage=@stage,
        website=@website, sector=@sector, location=@location,
        therapeutic_area=@therapeutic_area, development_stage=@development_stage,
        next_milestone=@next_milestone, funding_stage=@funding_stage,
        ask_amount=@ask_amount, valuation=@valuation, strategy=@strategy, owner=@owner,
        backburner_reminder=@backburner_reminder, lead_contact=@lead_contact,
        email=@email, phone=@phone, note_entries=@note_entries,
        attachments=@attachments, history=@history, dd_assessment=@dd_assessment,
        created_at=@created_at, updated_at=@updated_at,
        rejected_reason=@rejected_reason, rejected_at=@rejected_at
      WHEN NOT MATCHED THEN INSERT (
        id,name,description,stage,website,sector,location,
        therapeutic_area,development_stage,next_milestone,funding_stage,
        ask_amount,valuation,strategy,owner,backburner_reminder,lead_contact,
        email,phone,note_entries,attachments,history,dd_assessment,
        created_at,updated_at,rejected_reason,rejected_at
      ) VALUES (
        @id,@name,@description,@stage,@website,@sector,@location,
        @therapeutic_area,@development_stage,@next_milestone,@funding_stage,
        @ask_amount,@valuation,@strategy,@owner,@backburner_reminder,@lead_contact,
        @email,@phone,@note_entries,@attachments,@history,@dd_assessment,
        @created_at,@updated_at,@rejected_reason,@rejected_at
      );
    `);
}

// ── Routes ─────────────────────────────────────────────────────────────────

export const companiesRouter = Router();

// GET all companies — lightweight. The heavy base64 attachment blobs are
// stripped IN SQL (via OPENJSON) so they never even leave the database; only
// attachment metadata (id/name/type/size/uploadedAt) is returned. The full
// record with blobs is fetched per company on demand.
// The attachments column holds base64 file blobs (tens of MB). Parsing it with
// OPENJSON just to list metadata dominates the query time (~5.5s). The list
// only needs to know whether a company HAS files, which DATALENGTH answers
// without reading/parsing the blob (~0.1s). Actual attachments load per company.
const LIST_QUERY = `
  SELECT
    id, name, description, stage, website, sector, location, therapeutic_area,
    development_stage, next_milestone, funding_stage, ask_amount, valuation,
    strategy, owner, backburner_reminder, lead_contact, email, phone,
    note_entries, history, dd_assessment, created_at, updated_at,
    rejected_reason, rejected_at,
    CAST(CASE WHEN DATALENGTH(attachments) > 4 THEN 1 ELSE 0 END AS BIT) AS has_attachments
  FROM companies
  ORDER BY created_at DESC`;

companiesRouter.get('/api/companies', async (_req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(LIST_QUERY);
    res.json(result.recordset.map(rowToCompany));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch companies' });
  }
});

// GET one company — full record including attachment file blobs.
companiesRouter.get('/api/companies/:id', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.NVarChar(50), req.params.id)
      .query('SELECT * FROM companies WHERE id = @id');
    if (result.recordset.length === 0) { res.status(404).json({ error: 'Company not found' }); return; }
    res.json(rowToCompany(result.recordset[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch company' });
  }
});

// POST — create/update a single company (used by Power Automate)
// Requires X-API-Key header matching the INGEST_API_KEY env var
companiesRouter.post('/api/companies', async (req, res) => {
  const apiKey = process.env.INGEST_API_KEY;
  if (apiKey && req.headers['x-api-key'] !== apiKey) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  try {
    const pool = await getPool();
    const prev = await currentStage(pool, req.body?.id);
    await upsertOne(pool, req.body);
    await triggerOnStageEntry(pool, req.body?.id, prev, req.body?.stage);
    triggerOnCreate(pool, req.body?.id, req.body?.name, prev !== null);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save company' });
  }
});

// POST /bulk — insert/update many companies in one request (used by CSV import).
// Upserts sequentially against the small connection pool so a large import
// persists reliably instead of flooding the pool with concurrent requests.
companiesRouter.post('/api/companies/bulk', async (req, res) => {
  const list = Array.isArray(req.body) ? req.body : [];
  try {
    const pool = await getPool();
    let count = 0;
    for (const c of list) {
      await upsertOne(pool, c);
      count++;
    }
    res.json({ ok: true, count });
  } catch (err) {
    console.error('[bulk import]', err);
    res.status(500).json({ error: 'Bulk import failed', detail: err instanceof Error ? err.message : String(err) });
  }
});

// PUT /:id — update a single company (used by the app)
companiesRouter.put('/api/companies/:id', async (req, res) => {
  try {
    const pool = await getPool();
    const prev = await currentStage(pool, req.params.id);
    await upsertOne(pool, { ...req.body, id: req.params.id });
    await triggerOnStageEntry(pool, req.params.id, prev, req.body?.stage);
    triggerOnCreate(pool, req.params.id, req.body?.name, prev !== null);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update company' });
  }
});

// DELETE /:id
companiesRouter.delete('/api/companies/:id', async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.NVarChar(50), req.params.id)
      .query('DELETE FROM companies WHERE id = @id');
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete company' });
  }
});
