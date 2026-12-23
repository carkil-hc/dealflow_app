import { DefaultAzureCredential } from '@azure/identity';
import { COMPANY_FOLDER_TAXONOMY } from './folderTaxonomy.js';

// Reuse the App Service managed identity (same one used for SQL) to get a
// Microsoft Graph app-only token. Requires the identity to have the Graph
// Sites.Selected permission and write access granted to the target site.
const credential = new DefaultAzureCredential();
let token = '';
let tokenExpiresAt = 0;

async function graphToken(): Promise<string> {
  const now = Date.now();
  if (token && now < tokenExpiresAt - 5 * 60 * 1000) return token;
  const t = await credential.getToken('https://graph.microsoft.com/.default');
  token = t.token;
  tokenExpiresAt = t.expiresOnTimestamp ?? now + 55 * 60 * 1000;
  return token;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function graph(path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${await graphToken()}`, ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Graph ${init.method ?? 'GET'} ${path} → ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.status === 204 ? null : res.json();
}

// Graph "encode sharing URL" scheme (u! + base64url, no padding).
function encodeShareUrl(url: string): string {
  const b64 = Buffer.from(url).toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-');
  return `u!${b64}`;
}

// SharePoint/OneDrive disallow these characters in item names.
function safeName(name: string): string {
  return name.replace(/["*:<>?/\\|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Untitled';
}

// Resolve the target folder to its drive + driveItem id.
//
// Preferred path (least-privilege): the app is granted item-scoped access
// (ListItems.SelectedOperations.Selected) to one folder, identified by
// site/list/item ids. We map that list item to its driveItem so uploads use the
// drive API. Falls back to a sharing URL when the ids aren't configured.
async function resolveParentFolder(): Promise<{ driveId: string; itemId: string }> {
  const siteId = process.env.SHAREPOINT_SITE_ID;
  const listId = process.env.SHAREPOINT_LIST_ID;
  const itemId = process.env.SHAREPOINT_ITEM_ID;
  if (siteId && listId && itemId) {
    const li = await graph(`/sites/${siteId}/lists/${listId}/items/${itemId}?$expand=driveItem`);
    const di = li?.driveItem;
    const driveId = di?.parentReference?.driveId;
    if (!driveId || !di?.id) throw new Error('Could not map the granted list item to a driveItem');
    return { driveId, itemId: di.id };
  }
  const shareUrl = process.env.SHAREPOINT_PROPOSALS_FOLDER_URL;
  if (!shareUrl) throw new Error('SharePoint not configured (set SHAREPOINT_SITE_ID/LIST_ID/ITEM_ID)');
  const item = await graph(`/shares/${encodeShareUrl(shareUrl)}/driveItem?$select=id,parentReference`);
  const driveId = item?.parentReference?.driveId;
  if (!driveId || !item?.id) throw new Error('Could not resolve the SharePoint folder from the configured share URL');
  return { driveId, itemId: item.id };
}

// Find or create a subfolder by name under a parent folder.
async function ensureSubfolder(driveId: string, parentId: string, name: string): Promise<string> {
  const kids = await graph(`/drives/${driveId}/items/${parentId}/children?$select=id,name,folder&$top=999`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existing = (kids?.value ?? []).find((c: any) => c.folder && c.name === name);
  if (existing) return existing.id;
  const created = await graph(`/drives/${driveId}/items/${parentId}/children`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
  });
  return created.id;
}

// Upload (or replace) a file into a folder; returns its SharePoint web URL.
async function uploadFile(driveId: string, folderId: string, fileName: string, bytes: Buffer, contentType: string): Promise<string> {
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/content`,
    { method: 'PUT', headers: { Authorization: `Bearer ${await graphToken()}`, 'Content-Type': contentType }, body: new Uint8Array(bytes) },
  );
  if (!res.ok) throw new Error(`Graph upload → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const item = await res.json();
  return item.webUrl as string;
}

export function sharePointConfigured(): boolean {
  const { SHAREPOINT_SITE_ID, SHAREPOINT_LIST_ID, SHAREPOINT_ITEM_ID, SHAREPOINT_PROPOSALS_FOLDER_URL } = process.env;
  return !!((SHAREPOINT_SITE_ID && SHAREPOINT_LIST_ID && SHAREPOINT_ITEM_ID) || SHAREPOINT_PROPOSALS_FOLDER_URL);
}

// Fetch the most recent "… Investment Proposal.docx" for a company from its
// SharePoint subfolder. Returns null if none is found.
export async function getProposalFromSharePoint(
  companyName: string,
  kind: 'proposal' | 'recommendation' = 'proposal',
): Promise<{ name: string; base64: string } | null> {
  if (!sharePointConfigured()) throw new Error('SharePoint not configured');
  const pattern = kind === 'recommendation' ? /Investment Recommendation.*\.docx$/i : /Investment Proposal.*\.docx$/i;
  const { driveId, itemId } = await resolveParentFolder();
  const kids = await graph(`/drives/${driveId}/items/${itemId}/children?$select=id,name,folder&$top=999`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const folder = (kids?.value ?? []).find((c: any) => c.folder && c.name === safeName(companyName));
  if (!folder) return null;
  const files = await graph(`/drives/${driveId}/items/${folder.id}/children?$select=id,name,file,lastModifiedDateTime&$top=999`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const proposals = (files?.value ?? []).filter((f: any) => f.file && pattern.test(f.name));
  if (proposals.length === 0) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  proposals.sort((a: any, b: any) => String(b.lastModifiedDateTime).localeCompare(String(a.lastModifiedDateTime)));
  const item = proposals[0];
  const res = await fetch(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${item.id}/content`, {
    headers: { Authorization: `Bearer ${await graphToken()}` },
  });
  if (!res.ok) throw new Error(`Graph download → ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { name: item.name, base64: buf.toString('base64') };
}

// Resolve a company's subfolder (driveId + folderId), or null if it doesn't exist.
async function resolveCompanyFolder(companyName: string): Promise<{ driveId: string; folderId: string } | null> {
  const { driveId, itemId } = await resolveParentFolder();
  const kids = await graph(`/drives/${driveId}/items/${itemId}/children?$select=id,name,folder&$top=999`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const folder = (kids?.value ?? []).find((c: any) => c.folder && c.name === safeName(companyName));
  return folder ? { driveId, folderId: folder.id } : null;
}

// List the files in a company's SharePoint subfolder (names + web URLs, no content).
export async function listCompanyFiles(companyName: string): Promise<{ name: string; webUrl: string }[]> {
  if (!sharePointConfigured()) return [];
  const f = await resolveCompanyFolder(companyName);
  if (!f) return [];
  const files = await graph(`/drives/${f.driveId}/items/${f.folderId}/children?$select=id,name,file,webUrl&$top=999`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (files?.value ?? []).filter((x: any) => x.file).map((x: any) => ({ name: x.name, webUrl: x.webUrl as string }));
}

// Download every file in a company's subfolder whose name matches `pattern`.
export async function getDocsByPattern(companyName: string, pattern: RegExp): Promise<{ name: string; base64: string }[]> {
  if (!sharePointConfigured()) return [];
  const f = await resolveCompanyFolder(companyName);
  if (!f) return [];
  const files = await graph(`/drives/${f.driveId}/items/${f.folderId}/children?$select=id,name,file&$top=999`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const matches = (files?.value ?? []).filter((x: any) => x.file && pattern.test(x.name));
  const out: { name: string; base64: string }[] = [];
  for (const m of matches) {
    const res = await fetch(`https://graph.microsoft.com/v1.0/drives/${f.driveId}/items/${m.id}/content`, {
      headers: { Authorization: `Bearer ${await graphToken()}` },
    });
    if (res.ok) out.push({ name: m.name, base64: Buffer.from(await res.arrayBuffer()).toString('base64') });
  }
  return out;
}

// Save a generated document to `<configured folder>/<company>/<fileName>` in
// SharePoint. Returns the web URL. Throws on any Graph/permission error.
export async function saveToSharePoint(companyName: string, fileName: string, base64: string, contentType: string): Promise<string> {
  if (!sharePointConfigured()) throw new Error('SharePoint not configured (SHAREPOINT_SITE_ID/LIST_ID/ITEM_ID unset)');
  const { driveId, itemId } = await resolveParentFolder();
  const companyFolderId = await ensureSubfolder(driveId, itemId, safeName(companyName));
  return uploadFile(driveId, companyFolderId, fileName, Buffer.from(base64, 'base64'), contentType);
}

// Get a driveItem's SharePoint web URL.
async function itemWebUrl(driveId: string, itemId: string): Promise<string> {
  const it = await graph(`/drives/${driveId}/items/${itemId}?$select=webUrl`);
  return it?.webUrl as string;
}

// Ensure a `_README.txt` with the given body exists in a folder. Idempotent:
// only written when absent, so re-provisioning never churns the file.
async function ensureReadme(driveId: string, folderId: string, body: string): Promise<void> {
  const kids = await graph(`/drives/${driveId}/items/${folderId}/children?$select=id,name,file&$top=999`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const has = (kids?.value ?? []).some((c: any) => c.file && c.name === '_README.txt');
  if (has) return;
  await uploadFile(driveId, folderId, '_README.txt', Buffer.from(body, 'utf8'), 'text/plain; charset=utf-8');
}

// Provision a company's canonical DD folder tree under the app's configured
// SharePoint parent: `<configured folder>/<company>/{01_DataRoom,…,06_HealthCap_Work}`,
// each seeded with a `_README.txt` describing what belongs there (built from the
// shared taxonomy). The base location is wherever the app's SharePoint grant
// points (SHAREPOINT_* env) — to place new companies under ".../4. Screening",
// point that grant at the Screening area.
//
// Fully idempotent (reuses ensureSubfolder's conflict-safe create and only writes
// missing READMEs), so it is safe to call again for an existing company. Returns
// the company folder's web URL, or null when SharePoint is not configured.
export async function provisionCompanyFolder(companyName: string): Promise<string | null> {
  if (!sharePointConfigured()) return null;
  const { driveId, itemId } = await resolveParentFolder();
  const companyFolderId = await ensureSubfolder(driveId, itemId, safeName(companyName));
  for (const folder of COMPANY_FOLDER_TAXONOMY) {
    const subId = await ensureSubfolder(driveId, companyFolderId, folder.key);
    await ensureReadme(driveId, subId, `Put here: ${folder.purpose}\n`);
  }
  return itemWebUrl(driveId, companyFolderId);
}
