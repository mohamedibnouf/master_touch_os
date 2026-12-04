"use client";

import { useState } from "react";
import { Field, Input } from "@/components/ui/primitives";
import { useI18n } from "@/lib/i18n/client";
import { DriveFolderSelect, type DriveFolderChoice } from "./drive-folder-select";

/**
 * Project name fields of the "new project" form. With a Drive projects folder configured
 * the user picks the project among its sub-folders (the Arabic name is the folder name);
 * otherwise the plain name inputs are shown as before.
 */
export function NewProjectDriveFields({
  driveRootId,
  linkedFolderIds,
  labels,
}: {
  driveRootId: string | null;
  linkedFolderIds: string[];
  labels: { nameAr: string; nameEn: string };
}) {
  const { t } = useI18n();
  const [folder, setFolder] = useState<DriveFolderChoice | null>(null);
  const [nameEn, setNameEn] = useState("");
  const [nameEnTouched, setNameEnTouched] = useState(false);

  if (!driveRootId) {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={labels.nameAr} required>
          <Input name="name_ar" required dir="rtl" lang="ar" />
        </Field>
        <Field label={labels.nameEn} required>
          <Input name="name_en" required dir="ltr" lang="en" />
        </Field>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      {/* Not a <Field>: a <label> around a list of buttons would forward stray clicks. */}
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-ink">
          {t.drive.folderSelect.label}
          <span className="ms-1 text-danger" aria-hidden>
            *
          </span>
        </p>
        <p className="text-xs text-muted">{t.drive.folderSelect.hint}</p>
        <DriveFolderSelect
          rootId={driveRootId}
          value={folder}
          linkedIds={linkedFolderIds}
          onChange={(next) => {
            setFolder(next);
            if (!nameEnTouched) setNameEn(next?.name ?? "");
          }}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={labels.nameAr} required>
          {/* Comes from the Drive folder; the server uses the folder name. */}
          <Input name="name_ar" value={folder?.name ?? ""} readOnly required dir="rtl" lang="ar" placeholder="—" />
        </Field>
        <Field label={labels.nameEn} required>
          <Input
            name="name_en"
            required
            dir="ltr"
            lang="en"
            value={nameEn}
            onChange={(e) => {
              setNameEn(e.target.value);
              setNameEnTouched(true);
            }}
          />
        </Field>
      </div>
    </div>
  );
}
