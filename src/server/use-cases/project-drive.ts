"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { ValidationError } from "@/lib/errors";
import { isPostgresUuid } from "@/lib/postgres-uuid";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { isDriveFolderId, isDriveSection, parseDriveFolderRef } from "@/modules/documents/drive-tree";
import { getAuthContext } from "@/server/context";
import { throwDriveRpcError } from "@/server/project-drive-errors";
import { runFormAction, type FormActionState } from "@/server/forms/form-state";
import { authorize, requireUser } from "@/server/policies/authorize";

/** Settings: the Drive folder that holds one folder per project. Empty link clears it. */
export async function saveDriveProjectsRootAction(
  _prev: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  return runFormAction("تعذر حفظ مجلد المشاريع. حاول مرة أخرى.", async () => {
    const ctx = authorize(await getAuthContext(), "settings.manage");
    const clear = formData.get("clear") === "1";
    const raw = String(formData.get("drive_root") ?? "").trim();
    const name = String(formData.get("drive_root_name") ?? "").trim().slice(0, 240);
    const id = clear ? null : parseDriveFolderRef(raw);
    if (!clear && !id) {
      throw new ValidationError(
        "الصق رابط مجلد من درايف (يحتوي على /folders/).",
        "Paste a Drive folder link (it contains /folders/).",
      );
    }
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase.rpc("set_organization_drive_root", {
      p_organization_id: ctx.organization.id,
      p_folder_id: id,
      p_folder_name: name || null,
    });
    if (error) throwDriveRpcError(error);
    revalidatePath("/settings");
    revalidatePath("/projects/new");
  });
}

/** Link (or unlink with an empty id) an existing project to its Drive folder. */
export async function linkProjectDriveFolderAction(
  _prev: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  return runFormAction("تعذر ربط المشروع بدرايف. حاول مرة أخرى.", async () => {
    requireUser(await getAuthContext());
    const projectId = String(formData.get("projectId") ?? "");
    const unlink = formData.get("unlink") === "1";
    const folderId = String(formData.get("drive_folder_id") ?? "").trim();
    const folderName = String(formData.get("drive_folder_name") ?? "").trim().slice(0, 240);
    if (!isPostgresUuid(projectId)) throw new ValidationError("مشروع غير صالح.", "Invalid project.");
    if (!unlink && !isDriveFolderId(folderId)) {
      throw new ValidationError("اختر مجلد المشروع من درايف.", "Choose the project's Drive folder.");
    }
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase.rpc("link_project_drive_folder", {
      p_project_id: projectId,
      p_folder_id: unlink ? null : folderId,
      p_folder_name: unlink ? null : folderName || null,
    });
    if (error) throwDriveRpcError(error);
    revalidatePath(`/projects/${projectId}`);
    revalidatePath("/projects");
  });
}

/** Point a project section (drawings, submittals, ...) at one of its Drive sub-folders. */
export async function setProjectDriveSectionFolderAction(
  _prev: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  return runFormAction("تعذر حفظ مجلد القسم. حاول مرة أخرى.", async () => {
    requireUser(await getAuthContext());
    const projectId = String(formData.get("projectId") ?? "");
    const section = String(formData.get("section") ?? "");
    const folderId = String(formData.get("drive_folder_id") ?? "").trim();
    const folderName = String(formData.get("drive_folder_name") ?? "").trim().slice(0, 240);
    if (!isPostgresUuid(projectId) || !isDriveSection(section)) {
      throw new ValidationError("بيانات غير صالحة.", "Invalid data.");
    }
    if (folderId && !isDriveFolderId(folderId)) {
      throw new ValidationError("مجلد غير صالح.", "Invalid folder.");
    }
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase.rpc("set_project_drive_section_folder", {
      p_project_id: projectId,
      p_section: section,
      p_folder_id: folderId || null,
      p_folder_name: folderName || null,
    });
    if (error) throwDriveRpcError(error);
    revalidatePath(`/projects/${projectId}`);
  });
}
