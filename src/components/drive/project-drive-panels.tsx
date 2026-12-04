"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, FolderSymlink, HardDrive } from "lucide-react";
import { Button, Card, Select } from "@/components/ui/primitives";
import { ServerActionForm } from "@/components/forms/server-action-form";
import { useI18n } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/config";
import { listDriveChildren } from "@/modules/documents/drive-browser";
import { driveFolderUrl, matchSectionFolder, type DriveItem, type DriveSection } from "@/modules/documents/drive-tree";
import { linkProjectDriveFolderAction, setProjectDriveSectionFolderAction } from "@/server/use-cases/project-drive";
import { DriveExplorer } from "./drive-explorer";
import { DriveFolderSelect, type DriveFolderChoice } from "./drive-folder-select";
import { useDriveSession } from "./drive-session";

type Folder = { id: string; name: string };

/** Overview: which Drive folder backs the project; link / change / unlink. */
export function ProjectDriveLinkCard({
  projectId,
  rootId,
  folder,
  linkedIds,
  canManage,
}: {
  projectId: string;
  rootId: string | null;
  folder: Folder | null;
  linkedIds: string[];
  canManage: boolean;
}) {
  const { t } = useI18n();
  const tl = t.drive.projectLink;
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState<DriveFolderChoice | null>(folder);
  const closeEditor = useCallback(() => setEditing(false), []);

  return (
    <Card data-testid="project-drive-link">
      <div className="flex flex-wrap items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-[var(--radius-control)] bg-primary-soft text-primary">
          <HardDrive className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-ink">{tl.title}</h2>
          {folder ? (
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-text-secondary">
              {tl.linked}
              <a
                href={driveFolderUrl(folder.id)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                dir="auto"
              >
                {folder.name || folder.id}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">{rootId ? tl.notLinked : t.drive.rootMissing}</p>
          )}
        </div>
        {canManage && rootId && !editing ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(true)}>
              <FolderSymlink className="size-4" aria-hidden />
              {folder ? tl.change : tl.link}
            </Button>
            {folder ? (
              <ServerActionForm action={linkProjectDriveFolderAction}>
                <input type="hidden" name="projectId" value={projectId} />
                <input type="hidden" name="unlink" value="1" />
                <Button type="submit" variant="ghost">
                  {tl.unlink}
                </Button>
              </ServerActionForm>
            ) : null}
          </div>
        ) : null}
      </div>

      {editing && rootId ? (
        <ServerActionForm action={linkProjectDriveFolderAction} className="mt-4 grid gap-3" onSuccess={closeEditor}>
          <input type="hidden" name="projectId" value={projectId} />
          <DriveFolderSelect rootId={rootId} value={choice} onChange={setChoice} linkedIds={linkedIds} allowId={folder?.id ?? null} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!choice}>
              {tl.link}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              {tl.cancel}
            </Button>
          </div>
        </ServerActionForm>
      ) : null}
    </Card>
  );
}

/** Documents tab: the whole project folder, with its top-level folders as quick links. */
export function ProjectDriveDocuments({ folder }: { folder: Folder }) {
  const { t } = useI18n();
  return (
    <section className="space-y-2" data-testid="project-drive-documents">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <HardDrive className="size-4 text-primary" aria-hidden />
        {t.drive.documents.title}
      </h2>
      <DriveExplorer rootId={folder.id} rootName={folder.name} quickFolders bodyClassName="min-h-[22rem]" />
    </section>
  );
}

/**
 * A project section (drawings, submittals, contracts, ...) shows its own Drive sub-folder:
 * the one saved for the section, otherwise the sub-folder whose name matches the section.
 */
export function ProjectDriveSection({
  projectId,
  section,
  sectionLabel,
  folder,
  saved,
  canManage,
}: {
  projectId: string;
  section: DriveSection;
  sectionLabel: string;
  folder: Folder | null;
  saved: Folder | null;
  canManage: boolean;
}) {
  const { t } = useI18n();
  const ts = t.drive.section;
  const session = useDriveSession();
  const connected = session.status === "connected";
  const [subfolders, setSubfolders] = useState<DriveItem[] | null>(null);
  const [selectValue, setSelectValue] = useState("");
  const resetChoice = useCallback(() => setSelectValue(""), []);

  useEffect(() => {
    if (!connected || !folder || saved) return;
    let alive = true;
    const id = window.setTimeout(() => {
      listDriveChildren(folder.id, { foldersOnly: true })
        .then((list) => {
          if (alive) setSubfolders(list);
        })
        .catch(() => {
          if (alive) setSubfolders([]);
        });
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [connected, folder, saved]);

  const auto = useMemo(() => (subfolders ? matchSectionFolder(section, subfolders) : null), [subfolders, section]);
  const target: Folder | null = saved ?? (auto ? { id: auto.id, name: auto.name } : null);

  // Lazily load sub-folders for the "change" list when a saved folder is shown.
  const [showChange, setShowChange] = useState(false);
  useEffect(() => {
    if (!showChange || !connected || !folder || subfolders) return;
    let alive = true;
    const id = window.setTimeout(() => {
      listDriveChildren(folder.id, { foldersOnly: true })
        .then((list) => alive && setSubfolders(list))
        .catch(() => alive && setSubfolders([]));
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [showChange, connected, folder, subfolders]);

  if (!folder) {
    return (
      <Card className="text-sm text-muted" data-testid="project-drive-section">
        {ts.notLinked}
      </Card>
    );
  }

  const chooser =
    canManage && subfolders && subfolders.length > 0 ? (
      <ServerActionForm action={setProjectDriveSectionFolderAction} className="flex flex-wrap items-center gap-2" onSuccess={resetChoice}>
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="section" value={section} />
        <input type="hidden" name="drive_folder_name" value={subfolders.find((f) => f.id === selectValue)?.name ?? ""} />
        <Select
          name="drive_folder_id"
          value={selectValue || target?.id || ""}
          onChange={(e) => setSelectValue(e.target.value)}
          className="min-w-[12rem] max-w-full sm:w-64"
          aria-label={ts.folder}
        >
          <option value="">{ts.choose}</option>
          {subfolders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary" disabled={!selectValue || selectValue === target?.id}>
          {ts.save}
        </Button>
      </ServerActionForm>
    ) : null;

  return (
    <section className="space-y-2" data-testid="project-drive-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
            <HardDrive className="size-4 text-primary" aria-hidden />
            {format(ts.title, { section: sectionLabel })}
          </h2>
          {connected && target && !saved ? <p className="mt-0.5 text-xs text-muted">{ts.auto}</p> : null}
        </div>
        {connected && canManage ? (
          subfolders ? (
            chooser
          ) : saved ? (
            <Button type="button" variant="ghost" onClick={() => setShowChange(true)}>
              {t.drive.projectLink.change}
            </Button>
          ) : null
        ) : null}
      </div>

      {!connected ? (
        <DriveExplorer rootId={folder.id} rootName={folder.name} />
      ) : target ? (
        <DriveExplorer rootId={target.id} rootName={target.name || sectionLabel} bodyClassName="min-h-[14rem]" />
      ) : subfolders === null ? (
        <div className="h-24 animate-pulse rounded-[var(--radius-surface)] bg-surface-strong" />
      ) : (
        <Card className="text-sm text-muted">{ts.none}</Card>
      )}
    </section>
  );
}
