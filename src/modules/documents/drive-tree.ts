/**
 * Google Drive project mirror (093): pure helpers shared by the server and the browser.
 * No network here — the browser lists folders with the user's own Google token
 * (drive-browser.ts) and these helpers shape, sort and match the results.
 */

export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
export const DRIVE_SHORTCUT_MIME = "application/vnd.google-apps.shortcut";

const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;

export function isDriveFolderId(value: string | null | undefined): value is string {
  return typeof value === "string" && DRIVE_ID_RE.test(value);
}

/**
 * Folder id from a pasted Drive folder link (any /folders/<id> form, ?id=<id>) or a bare id.
 * Returns null for anything else (files, other hosts, junk).
 */
export function parseDriveFolderRef(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (isDriveFolderId(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (url.hostname.toLowerCase() !== "drive.google.com") return null;
  const fromPath = url.pathname.match(/\/folders\/([^/?#]+)/)?.[1];
  if (fromPath) {
    const id = decodeURIComponent(fromPath);
    return isDriveFolderId(id) ? id : null;
  }
  const qid = url.searchParams.get("id");
  if (qid && (url.pathname === "/open" || url.pathname.startsWith("/drive")) && isDriveFolderId(qid)) return qid;
  return null;
}

export function driveFolderUrl(id: string): string {
  return `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;
}

export function drivePreviewUrl(id: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;
}

/** Raw Drive v3 file resource (only the fields the app asks for). */
export type DriveApiFile = {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  iconLink?: string;
  thumbnailLink?: string;
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
};

export type DriveFileKind =
  | "folder"
  | "pdf"
  | "image"
  | "cad"
  | "sheet"
  | "doc"
  | "slides"
  | "video"
  | "archive"
  | "other";

export type DriveItem = {
  /** Id to open / list (a shortcut resolves to its target). */
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  kind: DriveFileKind;
  size: number | null;
  modifiedTime: string | null;
  webViewLink: string | null;
  thumbnailLink: string | null;
  isShortcut: boolean;
};

export const DRIVE_LIST_FIELDS =
  "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,iconLink,thumbnailLink,shortcutDetails)";

/** Drive `q` for the direct children of one folder (ids are validated, so no quoting issues). */
export function driveChildrenQuery(parentId: string, foldersOnly = false): string {
  if (!isDriveFolderId(parentId)) throw new Error("invalid_folder_id");
  const base = `'${parentId}' in parents and trashed = false`;
  return foldersOnly
    ? `${base} and (mimeType = '${DRIVE_FOLDER_MIME}' or (mimeType = '${DRIVE_SHORTCUT_MIME}'))`
    : base;
}

const EXT_KIND: Array<[RegExp, DriveFileKind]> = [
  [/\.(dwg|dxf|dwf|rvt|rfa|ifc|skp|nwd|nwc|3dm|max|step|stp)$/i, "cad"],
  [/\.pdf$/i, "pdf"],
  [/\.(png|jpe?g|gif|webp|heic|bmp|tiff?|svg)$/i, "image"],
  [/\.(xlsx?|xlsm|csv|ods)$/i, "sheet"],
  [/\.(docx?|odt|rtf|txt)$/i, "doc"],
  [/\.(pptx?|odp|key)$/i, "slides"],
  [/\.(mp4|mov|avi|mkv|webm)$/i, "video"],
  [/\.(zip|rar|7z|tar|gz)$/i, "archive"],
];

export function driveFileKind(mimeType: string, name: string): DriveFileKind {
  if (mimeType === DRIVE_FOLDER_MIME) return "folder";
  for (const [re, kind] of EXT_KIND) if (re.test(name)) return kind;
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType === "application/vnd.google-apps.spreadsheet") return "sheet";
  if (mimeType === "application/vnd.google-apps.document") return "doc";
  if (mimeType === "application/vnd.google-apps.presentation") return "slides";
  if (/zip|compressed|x-rar|x-7z/.test(mimeType)) return "archive";
  return "other";
}

export function normalizeDriveFile(raw: DriveApiFile | null | undefined): DriveItem | null {
  if (!raw?.id || !raw.name || !raw.mimeType) return null;
  const isShortcut = raw.mimeType === DRIVE_SHORTCUT_MIME;
  const targetId = raw.shortcutDetails?.targetId;
  const mimeType = isShortcut ? raw.shortcutDetails?.targetMimeType ?? "" : raw.mimeType;
  const id = isShortcut ? targetId ?? "" : raw.id;
  if (!id || !mimeType || !isDriveFolderId(id)) return null;
  const isFolder = mimeType === DRIVE_FOLDER_MIME;
  const size = raw.size != null && /^\d+$/.test(raw.size) ? Number(raw.size) : null;
  return {
    id,
    name: raw.name.slice(0, 300),
    mimeType,
    isFolder,
    kind: driveFileKind(mimeType, raw.name),
    size,
    modifiedTime: raw.modifiedTime ?? null,
    webViewLink: isFolder ? driveFolderUrl(id) : raw.webViewLink ?? null,
    thumbnailLink: raw.thumbnailLink ?? null,
    isShortcut,
  };
}

const collator = new Intl.Collator(["ar", "en"], { numeric: true, sensitivity: "base" });

/** Folders first, then natural name order ("2" before "10"), Arabic and Latin together. */
export function sortDriveItems<T extends Pick<DriveItem, "isFolder" | "name">>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
    return collator.compare(a.name, b.name);
  });
}

export function formatDriveBytes(bytes: number | null, locale: string): string {
  if (bytes == null) return "—";
  const units = locale === "ar" ? ["بايت", "ك.ب", "م.ب", "ج.ب"] : ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const n = new Intl.NumberFormat(locale === "ar" ? "ar-SA-u-nu-latn" : "en-US", {
    maximumFractionDigits: value >= 10 || unit === 0 ? 0 : 1,
  }).format(value);
  return `${n} ${units[unit]}`;
}

/* ---------------------------------------------------------------- sections */

/** Project tabs that show a Drive sub-folder; must match set_project_drive_section_folder (093). */
export const DRIVE_SECTIONS = [
  "engineering",
  "shop",
  "submittals",
  "rfis",
  "inspections",
  "ncr",
  "reports",
  "correspondence",
  "commercial",
] as const;

export type DriveSection = (typeof DRIVE_SECTIONS)[number];

export function isDriveSection(value: string | null | undefined): value is DriveSection {
  return typeof value === "string" && (DRIVE_SECTIONS as readonly string[]).includes(value);
}

/** Folder-name keywords per section, strongest first. Matched on normalized names. */
const SECTION_KEYWORDS: Record<DriveSection, string[]> = {
  shop: ["مخططات تنفيذيه", "شوب", "shop drawing", "shop", "مخططات ورشه", "مخطط", "drawing", "dwg"],
  engineering: ["مخطط", "drawing", "تصميم", "design", "هندس", "engineering", "dwg", "cad"],
  submittals: ["اعتماد", "submittal", "مواد", "material", "عينات", "sample"],
  rfis: ["استفسار", "rfi"],
  inspections: ["فحص", "تفتيش", "استلام", "inspection", "ir"],
  ncr: ["عدم مطابقه", "مطابقه", "ncr", "non conformance"],
  reports: ["تقرير", "report", "يومي", "اسبوعي", "شهري"],
  correspondence: ["مراسل", "خطاب", "letter", "correspondence", "مكاتب"],
  commercial: ["عقد", "عقود", "contract", "مستخلص", "فاتور", "invoice", "كميات", "boq", "مالي", "commercial", "تجاري"],
};

/** Lowercase, strip Arabic diacritics/tatweel, unify alef/ta-marbuta/ya, drop numbering and punctuation. */
export function normalizeFolderName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/^[\s\d٠-٩._\-)(]+/, "")
    .replace(/[_\-.()[\]]+/g, " ")
    .replace(/(^|\s)ال(?=\S)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Best sub-folder for a section by name, or null. Earlier keywords win, then shorter names. */
export function matchSectionFolder<T extends { name: string }>(section: DriveSection, folders: T[]): T | null {
  const keywords = SECTION_KEYWORDS[section].map(normalizeFolderName);
  let best: { folder: T; rank: number; len: number } | null = null;
  for (const folder of folders) {
    const name = normalizeFolderName(folder.name);
    const padded = ` ${name} `;
    const rank = keywords.findIndex((k) => (k.length <= 3 ? padded.includes(` ${k} `) : name.includes(k)));
    if (rank < 0) continue;
    if (!best || rank < best.rank || (rank === best.rank && name.length < best.len)) {
      best = { folder, rank, len: name.length };
    }
  }
  return best?.folder ?? null;
}

export type DriveSectionFolderMap = Partial<Record<DriveSection, { id: string; name: string }>>;

/** Read projects.drive_section_folders defensively. */
export function readDriveSectionFolders(value: unknown): DriveSectionFolderMap {
  const out: DriveSectionFolderMap = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isDriveSection(key) || !entry || typeof entry !== "object") continue;
    const { id, name } = entry as { id?: unknown; name?: unknown };
    if (isDriveFolderId(typeof id === "string" ? id : null)) {
      out[key] = { id: id as string, name: typeof name === "string" ? name : "" };
    }
  }
  return out;
}
