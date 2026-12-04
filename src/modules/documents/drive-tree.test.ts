import { describe, expect, it } from "vitest";
import {
  DRIVE_FOLDER_MIME,
  DRIVE_SHORTCUT_MIME,
  driveChildrenQuery,
  driveFileKind,
  formatDriveBytes,
  matchSectionFolder,
  normalizeDriveFile,
  normalizeFolderName,
  parseDriveFolderRef,
  readDriveSectionFolders,
  sortDriveItems,
} from "./drive-tree";

const ID = "1AbCdEfGhIjKlMnOpQrStUv";

describe("parseDriveFolderRef", () => {
  it("accepts folder links and bare ids", () => {
    expect(parseDriveFolderRef(`https://drive.google.com/drive/folders/${ID}`)).toBe(ID);
    expect(parseDriveFolderRef(`https://drive.google.com/drive/u/1/folders/${ID}?usp=sharing`)).toBe(ID);
    expect(parseDriveFolderRef(`https://drive.google.com/open?id=${ID}`)).toBe(ID);
    expect(parseDriveFolderRef(`  ${ID}  `)).toBe(ID);
  });
  it("rejects other hosts, files and junk", () => {
    expect(parseDriveFolderRef(`https://evil.com/drive/folders/${ID}`)).toBeNull();
    expect(parseDriveFolderRef(`http://drive.google.com/drive/folders/${ID}`)).toBeNull();
    expect(parseDriveFolderRef(`https://drive.google.com/file/d/${ID}/view`)).toBeNull();
    expect(parseDriveFolderRef("not a link")).toBeNull();
    expect(parseDriveFolderRef("")).toBeNull();
  });
});

describe("driveChildrenQuery", () => {
  it("builds a children query and refuses unsafe ids", () => {
    expect(driveChildrenQuery(ID)).toBe(`'${ID}' in parents and trashed = false`);
    expect(driveChildrenQuery(ID, true)).toContain(DRIVE_FOLDER_MIME);
    expect(() => driveChildrenQuery("x' or '1'='1")).toThrow();
  });
});

describe("normalizeDriveFile", () => {
  it("maps files and resolves folder shortcuts to their target", () => {
    const file = normalizeDriveFile({ id: ID, name: "A-101 Plan.dwg", mimeType: "application/octet-stream", size: "2048" });
    expect(file).toMatchObject({ id: ID, isFolder: false, kind: "cad", size: 2048 });
    const shortcut = normalizeDriveFile({
      id: "shortcutId00000000",
      name: "المخططات",
      mimeType: DRIVE_SHORTCUT_MIME,
      shortcutDetails: { targetId: ID, targetMimeType: DRIVE_FOLDER_MIME },
    });
    expect(shortcut).toMatchObject({ id: ID, isFolder: true, isShortcut: true });
    expect(normalizeDriveFile({ id: ID })).toBeNull();
  });
});

describe("driveFileKind", () => {
  it("prefers extensions, then mime types", () => {
    expect(driveFileKind("application/pdf", "x.pdf")).toBe("pdf");
    expect(driveFileKind("application/octet-stream", "x.DWG")).toBe("cad");
    expect(driveFileKind("image/jpeg", "site photo")).toBe("image");
    expect(driveFileKind("application/vnd.google-apps.spreadsheet", "BOQ")).toBe("sheet");
    expect(driveFileKind(DRIVE_FOLDER_MIME, "x.pdf")).toBe("folder");
  });
});

describe("sortDriveItems", () => {
  it("puts folders first and sorts names naturally", () => {
    const sorted = sortDriveItems([
      { isFolder: false, name: "b.pdf" },
      { isFolder: true, name: "10 عقود" },
      { isFolder: true, name: "2 مخططات" },
      { isFolder: false, name: "a.pdf" },
    ]);
    expect(sorted.map((i) => i.name)).toEqual(["2 مخططات", "10 عقود", "a.pdf", "b.pdf"]);
  });
});

describe("formatDriveBytes", () => {
  it("formats sizes", () => {
    expect(formatDriveBytes(null, "en")).toBe("—");
    expect(formatDriveBytes(512, "en")).toBe("512 B");
    expect(formatDriveBytes(1536, "en")).toBe("1.5 KB");
    expect(formatDriveBytes(5 * 1024 * 1024, "ar")).toBe("5 م.ب");
  });
});

describe("matchSectionFolder", () => {
  const folders = [
    { name: "01- المخططات التنفيذية" },
    { name: "02- اعتماد المواد" },
    { name: "03- العقود والمستخلصات" },
    { name: "04- طلبات الاستفسار RFI" },
    { name: "05- التقارير اليومية" },
    { name: "06- المراسلات" },
    { name: "07- طلبات الفحص IR" },
    { name: "Photos" },
  ];
  it("finds the folder of each section by name", () => {
    expect(matchSectionFolder("shop", folders)?.name).toBe("01- المخططات التنفيذية");
    expect(matchSectionFolder("engineering", folders)?.name).toBe("01- المخططات التنفيذية");
    expect(matchSectionFolder("submittals", folders)?.name).toBe("02- اعتماد المواد");
    expect(matchSectionFolder("commercial", folders)?.name).toBe("03- العقود والمستخلصات");
    expect(matchSectionFolder("rfis", folders)?.name).toBe("04- طلبات الاستفسار RFI");
    expect(matchSectionFolder("reports", folders)?.name).toBe("05- التقارير اليومية");
    expect(matchSectionFolder("correspondence", folders)?.name).toBe("06- المراسلات");
    expect(matchSectionFolder("inspections", folders)?.name).toBe("07- طلبات الفحص IR");
    expect(matchSectionFolder("ncr", folders)).toBeNull();
  });
  it("matches English folder names and short codes only as whole words", () => {
    expect(matchSectionFolder("shop", [{ name: "Shop Drawings" }])?.name).toBe("Shop Drawings");
    expect(matchSectionFolder("inspections", [{ name: "Irrigation" }])).toBeNull();
  });
  it("normalizes Arabic spelling variants", () => {
    expect(normalizeFolderName("٠٣ - الإستلامات")).toBe("استلامات");
  });
});

describe("readDriveSectionFolders", () => {
  it("keeps only known sections with valid ids", () => {
    expect(
      readDriveSectionFolders({ shop: { id: ID, name: "x" }, evil: { id: ID }, rfis: { id: "bad id" } }),
    ).toEqual({ shop: { id: ID, name: "x" } });
    expect(readDriveSectionFolders(null)).toEqual({});
  });
});
