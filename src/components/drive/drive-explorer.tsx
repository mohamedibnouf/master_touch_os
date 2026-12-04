"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  ExternalLink,
  File,
  Archive,
  FileImage,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  FolderOpen,
  Presentation,
  RefreshCw,
  Ruler,
  Search,
  X,
} from "lucide-react";
import { Button, Input } from "@/components/ui/primitives";
import { useI18n } from "@/lib/i18n/client";
import { format, intlLocale } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";
import { DriveRequestError, listDriveChildren } from "@/modules/documents/drive-browser";
import {
  driveFolderUrl,
  drivePreviewUrl,
  formatDriveBytes,
  type DriveFileKind,
  type DriveItem,
} from "@/modules/documents/drive-tree";
import { DriveConnectPanel, useDriveErrorMessage, useDriveSession } from "./drive-session";

type Crumb = { id: string; name: string };

const KIND_ICON: Record<DriveFileKind, typeof File> = {
  folder: Folder,
  pdf: FileText,
  image: FileImage,
  cad: Ruler,
  sheet: FileSpreadsheet,
  doc: FileText,
  slides: Presentation,
  video: Film,
  archive: Archive,
  other: File,
};

const KIND_TONE: Record<DriveFileKind, string> = {
  folder: "bg-warning-soft text-warning",
  pdf: "bg-danger-soft text-danger",
  image: "bg-info-soft text-info",
  cad: "bg-primary-soft text-primary",
  sheet: "bg-success-soft text-success",
  doc: "bg-info-soft text-info",
  slides: "bg-warning-soft text-warning",
  video: "bg-surface-strong text-ink",
  archive: "bg-surface-strong text-text-secondary",
  other: "bg-surface-strong text-text-secondary",
};

export function DriveKindIcon({ kind, open, className }: { kind: DriveFileKind; open?: boolean; className?: string }) {
  const Icon = kind === "folder" && open ? FolderOpen : KIND_ICON[kind];
  return (
    <span className={cn("grid size-9 shrink-0 place-items-center rounded-[var(--radius-control)]", KIND_TONE[kind], className)}>
      <Icon className="size-[1.125rem]" aria-hidden />
    </span>
  );
}

/**
 * A Drive folder shown as a clean, navigable mirror: breadcrumbs, folders first, natural
 * order, preview inside the app, open in Drive. `mode="pick"` lets the user choose a file.
 */
export function DriveExplorer({
  rootId,
  rootName,
  mode = "browse",
  onPick,
  quickFolders = false,
  className,
  bodyClassName,
  toolbarExtra,
}: {
  rootId: string;
  rootName: string;
  mode?: "browse" | "pick";
  onPick?: (item: DriveItem) => void;
  /** Show the root's sub-folders as a side list (large screens). */
  quickFolders?: boolean;
  className?: string;
  bodyClassName?: string;
  toolbarExtra?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const te = t.drive.explorer;
  const session = useDriveSession();
  const [path, setPath] = useState<Crumb[]>([{ id: rootId, name: rootName }]);
  const [items, setItems] = useState<DriveItem[] | null>(null);
  const [rootFolders, setRootFolders] = useState<DriveItem[]>([]);
  const [error, setError] = useState<DriveRequestError["code"] | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [preview, setPreview] = useState<DriveItem | null>(null);
  const current = path[path.length - 1];
  const connected = session.status === "connected";
  const errorText = useDriveErrorMessage(error);

  // A different root (another project / section) restarts at its top.
  const [rootKey, setRootKey] = useState(rootId);
  if (rootKey !== rootId) {
    setRootKey(rootId);
    setPath([{ id: rootId, name: rootName }]);
    setItems(null);
  }

  const load = useCallback(
    async (folderId: string, refresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const list = await listDriveChildren(folderId, { refresh });
        setItems(list);
        if (folderId === rootId) setRootFolders(list.filter((i) => i.isFolder));
      } catch (err) {
        setItems([]);
        setError(err instanceof DriveRequestError ? err.code : "network");
      } finally {
        setLoading(false);
      }
    },
    [rootId],
  );

  useEffect(() => {
    if (!connected) return;
    let alive = true;
    // Deferred so the effect never sets state synchronously (same pattern as the task timer).
    const id = window.setTimeout(() => {
      void (async () => {
        if (!alive) return;
        await load(current.id);
        if (alive && quickFolders && current.id !== rootId) {
          try {
            const top = await listDriveChildren(rootId, { foldersOnly: true });
            if (alive) setRootFolders(top);
          } catch {
            /* side list is optional */
          }
        }
      })();
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [connected, current.id, load, quickFolders, rootId]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!items) return [];
    return q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
  }, [items, filter]);

  const counts = useMemo(() => {
    const folders = (items ?? []).filter((i) => i.isFolder).length;
    return { folders, files: (items ?? []).length - folders };
  }, [items]);

  const dateFmt = useMemo(
    () => new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeZone: "Asia/Riyadh" }),
    [locale],
  );

  function openFolder(item: DriveItem) {
    setFilter("");
    setPath((p) => [...p, { id: item.id, name: item.name }]);
  }

  function goTo(index: number) {
    setFilter("");
    setPath((p) => p.slice(0, index + 1));
  }

  function jumpToTop(item: DriveItem) {
    setFilter("");
    setPath([{ id: rootId, name: rootName }, { id: item.id, name: item.name }]);
  }

  function activate(item: DriveItem) {
    if (item.isFolder) openFolder(item);
    else if (mode === "pick") onPick?.(item);
    else setPreview(item);
  }

  if (!connected) return <DriveConnectPanel />;

  const Back = locale === "ar" ? ChevronRight : ChevronLeft;
  const Sep = locale === "ar" ? ChevronLeft : ChevronRight;
  const activeTop = path[1]?.id ?? null;

  return (
    <div className={cn("overflow-hidden rounded-[var(--radius-surface)] border border-line bg-surface", className)} data-testid="drive-explorer">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-muted px-3 py-2">
        {path.length > 1 ? (
          <Button type="button" variant="icon" aria-label={te.back} title={te.back} onClick={() => goTo(path.length - 2)}>
            <Back className="size-4" aria-hidden />
          </Button>
        ) : null}
        <nav aria-label={t.drive.brand} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm">
          {path.map((crumb, i) => (
            <span key={`${crumb.id}-${i}`} className="flex shrink-0 items-center gap-1">
              {i > 0 ? <Sep className="size-3.5 text-text-muted" aria-hidden /> : null}
              {i === path.length - 1 ? (
                <span className="max-w-[16rem] truncate font-semibold text-ink" dir="auto">
                  {crumb.name}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => goTo(i)}
                  className="max-w-[12rem] truncate rounded px-1 text-text-secondary hover:bg-surface-strong hover:text-ink"
                  dir="auto"
                >
                  {crumb.name}
                </button>
              )}
            </span>
          ))}
        </nav>
        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-4 text-text-muted" aria-hidden />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={te.filter}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
            className="ps-8"
            aria-label={te.filter}
          />
        </div>
        <Button type="button" variant="icon" aria-label={te.refresh} title={te.refresh} onClick={() => void load(current.id, true)}>
          <RefreshCw className={cn("size-4", loading && "animate-spin")} aria-hidden />
        </Button>
        <a
          href={driveFolderUrl(current.id)}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-icon-btn"
          aria-label={te.openInDrive}
          title={te.openInDrive}
        >
          <ExternalLink className="size-4" aria-hidden />
        </a>
        {toolbarExtra}
      </div>

      <div className={cn("flex", bodyClassName)}>
        {quickFolders && rootFolders.length > 0 ? (
          <aside className="hidden w-60 shrink-0 border-e border-line bg-surface-muted/60 p-2 lg:block">
            <p className="px-2 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-wide text-text-muted">{te.quickFolders}</p>
            <button
              type="button"
              onClick={() => goTo(0)}
              className={cn(
                "flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-start text-sm",
                path.length === 1 ? "bg-nav-active font-medium text-ink" : "text-text-secondary hover:bg-surface-strong",
              )}
            >
              <FolderOpen className="size-4 shrink-0 text-warning" aria-hidden />
              <span className="truncate">{te.root}</span>
            </button>
            {rootFolders.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => jumpToTop(f)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-start text-sm",
                  activeTop === f.id ? "bg-nav-active font-medium text-ink" : "text-text-secondary hover:bg-surface-strong",
                )}
                dir="auto"
              >
                <Folder className="size-4 shrink-0 text-warning" aria-hidden />
                <span className="truncate">{f.name}</span>
              </button>
            ))}
          </aside>
        ) : null}

        <div className="min-w-0 flex-1">
          {items && !loading && !error ? (
            <p className="border-b border-line px-4 py-2 text-xs text-text-muted">
              {format(te.folders, { n: counts.folders })} · {format(te.files, { n: counts.files })}
            </p>
          ) : null}

          {error ? (
            <p className="px-4 py-8 text-center text-sm text-danger">{errorText ?? t.drive.errors.generic}</p>
          ) : items === null || (loading && items.length === 0) ? (
            <ul className="divide-y divide-line" aria-busy="true" aria-label={te.loading}>
              {Array.from({ length: 5 }).map((_, i) => (
                <li key={i} className="flex items-center gap-3 px-4 py-3">
                  <span className="size-9 animate-pulse rounded-[var(--radius-control)] bg-surface-strong" />
                  <span className="h-3 w-1/2 animate-pulse rounded bg-surface-strong" />
                </li>
              ))}
            </ul>
          ) : visible.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted">{filter ? te.noMatches : te.empty}</p>
          ) : (
            <ul className="divide-y divide-line" role="list">
              {visible.map((item) => (
                <li key={item.id} className="group flex items-center gap-3 px-3 py-2.5 hover:bg-surface-muted sm:px-4">
                  <button
                    type="button"
                    onClick={() => activate(item)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-start"
                    data-testid={item.isFolder ? "drive-folder" : "drive-file"}
                  >
                    <DriveKindIcon kind={item.kind} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-ink" dir="auto">
                        {item.name}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-text-muted">
                        {t.drive.kinds[item.kind]}
                        {item.modifiedTime ? ` · ${dateFmt.format(new Date(item.modifiedTime))}` : ""}
                        {!item.isFolder && item.size != null ? ` · ${formatDriveBytes(item.size, locale)}` : ""}
                      </span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    {item.isFolder ? (
                      <Sep className="size-4 text-text-muted" aria-hidden />
                    ) : (
                      <>
                        {mode === "pick" ? (
                          <Button type="button" variant="secondary" onClick={() => onPick?.(item)} className="min-h-8 px-3">
                            {te.pick}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="icon"
                          aria-label={te.preview}
                          title={te.preview}
                          onClick={() => setPreview(item)}
                        >
                          <Eye className="size-4" aria-hidden />
                        </Button>
                        {item.webViewLink ? (
                          <a
                            href={item.webViewLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="grid size-9 place-items-center rounded-[var(--radius-control)] text-ink hover:bg-surface-strong"
                            aria-label={te.openInDrive}
                            title={te.openInDrive}
                          >
                            <ExternalLink className="size-4" aria-hidden />
                          </a>
                        ) : null}
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {preview ? <DrivePreviewDialog item={preview} onClose={() => setPreview(null)} onPick={mode === "pick" ? onPick : undefined} /> : null}
    </div>
  );
}

function DrivePreviewDialog({
  item,
  onClose,
  onPick,
}: {
  item: DriveItem;
  onClose: () => void;
  onPick?: (item: DriveItem) => void;
}) {
  const { t } = useI18n();
  const te = t.drive.explorer;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-overlay p-2 sm:p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={item.name}
        className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-[var(--radius-surface)] bg-surface shadow-[var(--shadow-2)]"
        style={{ maxHeight: "88vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <DriveKindIcon kind={item.kind} />
          <p className="min-w-0 flex-1 truncate text-sm font-semibold text-ink" dir="auto">
            {item.name}
          </p>
          {onPick ? (
            <Button type="button" onClick={() => onPick(item)}>
              {te.pick}
            </Button>
          ) : null}
          {item.webViewLink ? (
            <a href={item.webViewLink} target="_blank" rel="noopener noreferrer" className="mt-icon-btn" aria-label={te.openInDrive} title={te.openInDrive}>
              <ExternalLink className="size-4" aria-hidden />
            </a>
          ) : null}
          <Button type="button" variant="icon" onClick={onClose} aria-label={te.close} title={te.close}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
        <iframe
          src={drivePreviewUrl(item.id)}
          title={item.name}
          className="min-h-0 w-full flex-1 bg-surface-muted"
          allow="autoplay; fullscreen"
          referrerPolicy="no-referrer"
        />
      </div>
    </div>
  );
}
