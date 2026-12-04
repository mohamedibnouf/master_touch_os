import "server-only";

import { DatabaseError, ForbiddenError, ValidationError } from "@/lib/errors";

/** Map 093 RPC errors to messages the user can act on. */
export function throwDriveRpcError(error: { message?: string; code?: string }): never {
  const msg = error.message ?? "";
  if (/DRIVE_FOLDER_ALREADY_LINKED|projects_org_drive_folder_uidx/.test(msg) || error.code === "23505") {
    throw new ValidationError(
      "هذا المجلد في درايف مرتبط بمشروع آخر في النظام.",
      "This Drive folder is already linked to another project.",
    );
  }
  if (/DRIVE_FOLDER_INVALID/.test(msg)) {
    throw new ValidationError("رابط أو معرّف مجلد درايف غير صالح.", "Invalid Drive folder link or id.");
  }
  if (/DRIVE_PROJECT_NOT_LINKED/.test(msg)) {
    throw new ValidationError("اربط المشروع بمجلده في درايف أولاً.", "Link the project to its Drive folder first.");
  }
  if (/\bFORBIDDEN\b/.test(msg)) throw new ForbiddenError({ source: "project_drive_rpc" });
  throw new DatabaseError(error);
}
