import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DRIVE_SECTIONS } from "./drive-tree";

const sql = readFileSync("supabase/migrations/093_project_google_drive.sql", "utf8");

describe("093 project Google Drive migration", () => {
  it("adds the org root and project link columns, one project per folder", () => {
    expect(sql).toMatch(/add column if not exists drive_projects_root_id text/);
    expect(sql).toMatch(/add column if not exists drive_folder_id text/);
    expect(sql).toMatch(/projects_org_drive_folder_uidx[\s\S]*where drive_folder_id is not null/);
  });

  it("guards every write behind permissions and never turns a NULL check into allowed", () => {
    expect(sql).toMatch(/has_permission\('settings\.manage', p_organization_id\)/);
    expect(sql).toMatch(/select coalesce\(auth\.uid\(\) is not null and \(/);
    expect(sql.match(/if not coalesce\(public\.can_manage_project_drive\(v_project\), false\) then/g)?.length).toBe(2);
    expect(sql).toMatch(/DRIVE_FOLDER_ALREADY_LINKED/);
  });

  it("accepts exactly the app's section keys", () => {
    const block = sql.match(/if v_section not in \(([\s\S]*?)\) then/)?.[1] ?? "";
    const keys = [...block.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort();
    expect(keys).toEqual([...DRIVE_SECTIONS].sort());
  });

  it("does not store files or tokens", () => {
    expect(sql).not.toMatch(/access_token|refresh_token/i);
  });
});
