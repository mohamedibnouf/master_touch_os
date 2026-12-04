# Projects ↔ Google Drive (migration 093)

The system mirrors the company Drive instead of copying files.

- **Settings → Google Drive — projects folder**: an admin (`settings.manage`) pastes the link of the
  Drive folder that holds one folder per project.
- **New project**: the user picks one of those folders; the Arabic project name is the folder name
  and the project stays linked to it (one project per folder).
- **Existing projects**: link / change / unlink from the project's Overview tab.
- **Documents tab**: the whole project folder (folders first, natural order, preview inside the app,
  open in Drive). The "add document" form chooses files from the project folder only.
- **Section tabs** (engineering, shop drawings, submittals, RFIs, inspections, NCR, reports,
  correspondence, commercial): each shows the matching sub-folder, found by name
  (`matchSectionFolder` in `src/modules/documents/drive-tree.ts`) or chosen and saved per project.

## Access model

Every user connects their own Google account in the browser (Google Identity Services token,
scope `drive.readonly`, kept in memory only). Drive sharing decides what each user sees; the
database stores folder ids and names only — never files or tokens.

## Google Cloud setup

Uses the existing `NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID` and `NEXT_PUBLIC_GOOGLE_PICKER_ENABLED=true`.
Enable the **Google Drive API** for the project and add the scope
`https://www.googleapis.com/auth/drive.readonly` to the OAuth consent screen. With an **Internal**
(Workspace) consent screen it works right away; an External app needs Google verification for this
restricted scope (until then users see an "unverified app" notice).
