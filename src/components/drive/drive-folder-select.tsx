"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, ExternalLink, Folder, RefreshCw, Search } from "lucide-react";
import { Button, Input } from "@/components/ui/primitives";
import { useI18n } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";
import { DriveRequestError, listDriveChildren } from "@/modules/documents/drive-browser";
import { driveFolderUrl, type DriveItem } from "@/modules/documents/drive-tree";
import { DriveConnectPanel, useDriveErrorMessage, useDriveSession } from "./drive-session";

export type DriveFolderChoice = { id: string; name: string };

/**
 * Pick one project folder among the sub-folders of the organization's Drive projects folder.
 * Folders already linked to another project are shown but cannot be chosen.
 * Writes hidden inputs `drive_folder_id` / `drive_folder_name` for the surrounding form.
 */
export function DriveFolderSelect({
  rootId,
  value,
  onChange,
  linkedIds = [],
  allowId,
}: {
  rootId: string;
  value: DriveFolderChoice | null;
  onChange: (folder: DriveFolderChoice | null) => void;
  /** Folder ids already linked to projects. */
  linkedIds?: string[];
  /** A linked id that is still selectable (the current project's own folder). */
  allowId?: string | null;
}) {
  const { t } = useI18n();
  const tf = t.drive.folderSelect;
  const session = useDriveSession();
  const [folders, setFolders] = useState<DriveItem[] | null>(null);
  const [error, setError] = useState<DriveRequestError["code"] | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const errorText = useDriveErrorMessage(error);
  const connected = session.status === "connected";
  const linked = useMemo(() => new Set(linkedIds), [linkedIds]);

  async function load(refresh = false) {
    setLoading(true);
    setError(null);
    try {
      setFolders(await listDriveChildren(rootId, { foldersOnly: true, refresh }));
    } catch (err) {
      setFolders([]);
      setError(err instanceof DriveRequestError ? err.code : "network");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!connected) return;
    const id = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the session or root changes
  }, [connected, rootId]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = folders ?? [];
    return q ? list.filter((f) => f.name.toLowerCase().includes(q)) : list;
  }, [folders, query]);

  return (
    <div className="grid gap-2" data-testid="drive-folder-select">
      <input type="hidden" name="drive_folder_id" value={value?.id ?? ""} />
      <input type="hidden" name="drive_folder_name" value={value?.name ?? ""} />

      {!connected ? (
        <DriveConnectPanel compact />
      ) : (
        <div className="overflow-hidden rounded-[var(--radius-control)] border border-line bg-surface">
          <div className="flex items-center gap-2 border-b border-line bg-surface-muted p-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-4 text-text-muted" aria-hidden />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tf.search}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                className="ps-8"
                aria-label={tf.search}
              />
            </div>
            <Button type="button" variant="icon" onClick={() => void load(true)} aria-label={t.drive.explorer.refresh} title={t.drive.explorer.refresh}>
              <RefreshCw className={cn("size-4", loading && "animate-spin")} aria-hidden />
            </Button>
          </div>
          {error ? (
            <p className="p-4 text-sm text-danger">{errorText ?? t.drive.errors.generic}</p>
          ) : folders === null || (loading && folders.length === 0) ? (
            <div className="space-y-2 p-3" aria-busy="true">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-10 animate-pulse rounded-[var(--radius-control)] bg-surface-strong" />
              ))}
            </div>
          ) : folders.length === 0 ? (
            <p className="p-4 text-sm text-muted">{tf.noFolders}</p>
          ) : (
            <>
              <ul role="listbox" aria-label={tf.label} className="max-h-72 overflow-y-auto p-1.5">
                {visible.map((folder) => {
                  const taken = linked.has(folder.id) && folder.id !== allowId;
                  const selected = value?.id === folder.id;
                  return (
                    <li key={folder.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={taken}
                        onClick={() => onChange(selected ? null : { id: folder.id, name: folder.name })}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-[var(--radius-control)] px-2.5 py-2 text-start text-sm",
                          selected ? "bg-nav-active ring-1 ring-primary/40" : "hover:bg-surface-muted",
                          taken && "cursor-not-allowed opacity-55 hover:bg-transparent",
                        )}
                        data-testid="drive-folder-option"
                      >
                        <span className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-control)] bg-warning-soft text-warning">
                          <Folder className="size-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium text-ink" dir="auto">
                          {folder.name}
                        </span>
                        {taken ? (
                          <span className="shrink-0 rounded-full bg-surface-strong px-2 py-0.5 text-[11px] text-text-secondary">{tf.linked}</span>
                        ) : selected ? (
                          <Check className="size-4 shrink-0 text-primary" aria-hidden />
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <p className="border-t border-line px-3 py-1.5 text-[11px] text-text-muted">
                {format(tf.count, { n: folders.length })}
              </p>
            </>
          )}
        </div>
      )}

      {value ? (
        <p className="flex items-center gap-2 text-xs text-text-secondary">
          <span className="font-medium text-ink">{tf.chosen}:</span>
          <span className="truncate" dir="auto">
            {value.name}
          </span>
          <a href={driveFolderUrl(value.id)} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline" aria-label={t.drive.explorer.openInDrive}>
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
        </p>
      ) : null}
    </div>
  );
}
