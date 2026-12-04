import "client-only";

import { loadGoogleIdentityScript } from "./google-script-loader";
import { mapGisTokenClientError, mapGisTokenResponseError, type GooglePickerUiError } from "./google-picker-errors";
import {
  DRIVE_LIST_FIELDS,
  driveChildrenQuery,
  isDriveFolderId,
  normalizeDriveFile,
  sortDriveItems,
  type DriveApiFile,
  type DriveItem,
} from "./drive-tree";

/**
 * Read-only Drive browsing for the project mirror (093). Each user signs in with their own
 * Google account, so Drive sharing decides what they see. The access token lives only in
 * memory for this tab (never in cookies, storage or forms) and is shared by every explorer
 * on the page through a tiny external store.
 */

export const GOOGLE_DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

const API = "https://www.googleapis.com/drive/v3/files";

export type DriveSessionState = {
  status: "idle" | "connecting" | "connected" | "error";
  error: GooglePickerUiError | "forbidden" | "not_found" | null;
};

type Token = { value: string; expiresAt: number };

let token: Token | null = null;
let state: DriveSessionState = { status: "idle", error: null };
const listeners = new Set<() => void>();

function setState(next: DriveSessionState) {
  state = next;
  for (const l of listeners) l();
}

export function subscribeDriveSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDriveSessionState(): DriveSessionState {
  if (state.status === "connected" && !validToken()) {
    state = { status: "idle", error: null };
  }
  return state;
}

const SERVER_STATE: DriveSessionState = { status: "idle", error: null };
export function getDriveSessionServerState(): DriveSessionState {
  return SERVER_STATE;
}

function validToken(now = Date.now()): boolean {
  return Boolean(token && token.expiresAt - 60_000 > now);
}

/**
 * Ask Google for a read-only Drive token. Must run from a click (Google opens a small
 * window; after the first consent it closes by itself).
 */
export async function connectDrive(clientId: string, options?: { switchAccount?: boolean }): Promise<boolean> {
  if (!options?.switchAccount && validToken()) {
    setState({ status: "connected", error: null });
    return true;
  }
  setState({ status: "connecting", error: null });
  try {
    await loadGoogleIdentityScript();
    const oauth = window.google?.accounts?.oauth2;
    if (!oauth) throw Object.assign(new Error("script_failed"), { code: "script_failed" as const });
    const value = await new Promise<Token>((resolve, reject) => {
      const client = oauth.initTokenClient({
        client_id: clientId,
        scope: GOOGLE_DRIVE_READONLY_SCOPE,
        callback: (response) => {
          if (response.error || !response.access_token) {
            reject(Object.assign(new Error("token_error"), { code: mapGisTokenResponseError(response.error) }));
            return;
          }
          const ttl = Math.max(60, Number(response.expires_in ?? 3600)) * 1000;
          resolve({ value: response.access_token, expiresAt: Date.now() + ttl });
        },
        error_callback: (error) => {
          reject(Object.assign(new Error("token_error"), { code: mapGisTokenClientError(error) }));
        },
      });
      client.requestAccessToken({ prompt: options?.switchAccount ? "select_account" : "" });
    });
    token = value;
    setState({ status: "connected", error: null });
    return true;
  } catch (error) {
    token = null;
    const code = (error as { code?: GooglePickerUiError })?.code ?? "token_error";
    setState({ status: "error", error: code });
    return false;
  }
}

export function disconnectDrive(): void {
  token = null;
  setState({ status: "idle", error: null });
}

export class DriveRequestError extends Error {
  constructor(public code: "forbidden" | "not_found" | "token_expired" | "network") {
    super(code);
  }
}

async function driveGet(path: string, params: Record<string, string>): Promise<unknown> {
  if (!validToken() || !token) {
    setState({ status: "idle", error: null });
    throw new DriveRequestError("token_expired");
  }
  const url = new URL(path ? `${API}/${path}` : API);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("supportsAllDrives", "true");
  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token.value}` }, cache: "no-store" });
  } catch {
    throw new DriveRequestError("network");
  }
  if (res.status === 401) {
    token = null;
    setState({ status: "idle", error: "token_expired" });
    throw new DriveRequestError("token_expired");
  }
  if (res.status === 403) throw new DriveRequestError("forbidden");
  if (res.status === 404) throw new DriveRequestError("not_found");
  if (!res.ok) throw new DriveRequestError("network");
  return res.json();
}

const cache = new Map<string, { at: number; items: DriveItem[] }>();
const CACHE_MS = 60_000;

/** Direct children of a folder, folders first, natural order. Cached for a minute per tab. */
export async function listDriveChildren(
  folderId: string,
  options?: { foldersOnly?: boolean; refresh?: boolean },
): Promise<DriveItem[]> {
  if (!isDriveFolderId(folderId)) throw new DriveRequestError("not_found");
  const key = `${folderId}|${options?.foldersOnly ? "f" : "a"}`;
  const hit = cache.get(key);
  if (!options?.refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.items;

  const items: DriveItem[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    const data = (await driveGet("", {
      q: driveChildrenQuery(folderId, options?.foldersOnly),
      fields: DRIVE_LIST_FIELDS,
      pageSize: "1000",
      orderBy: "folder,name_natural",
      includeItemsFromAllDrives: "true",
      corpora: "allDrives",
      ...(pageToken ? { pageToken } : {}),
    })) as { files?: DriveApiFile[]; nextPageToken?: string };
    for (const raw of data.files ?? []) {
      const item = normalizeDriveFile(raw);
      if (item && (!options?.foldersOnly || item.isFolder)) items.push(item);
    }
    pageToken = data.nextPageToken;
    pages += 1;
  } while (pageToken && pages < 10);

  const sorted = sortDriveItems(items);
  cache.set(key, { at: Date.now(), items: sorted });
  return sorted;
}

/** Name of one folder (to label a root the app only knows by id). */
export async function getDriveFolderName(folderId: string): Promise<string | null> {
  if (!isDriveFolderId(folderId)) return null;
  const data = (await driveGet(encodeURIComponent(folderId), { fields: "id,name,mimeType" })) as DriveApiFile;
  return typeof data.name === "string" ? data.name : null;
}

/** Name search across the user's Drive (all drives), newest first. Used by the executive agent. */
export async function searchDriveByName(query: string, limit = 25): Promise<DriveItem[]> {
  const words = query
    .replace(/['\\]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0)
    .slice(0, 5);
  if (words.length === 0) return [];
  const q = [...words.map((w) => `name contains '${w}'`), "trashed = false"].join(" and ");
  const data = (await driveGet("", {
    q,
    fields: DRIVE_LIST_FIELDS,
    pageSize: String(Math.min(Math.max(limit, 1), 50)),
    orderBy: "modifiedTime desc",
    includeItemsFromAllDrives: "true",
    corpora: "allDrives",
  })) as { files?: DriveApiFile[] };
  return (data.files ?? []).map(normalizeDriveFile).filter((i): i is DriveItem => i !== null);
}
