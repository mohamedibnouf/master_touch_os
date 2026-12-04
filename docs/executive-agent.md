# AI executive director (migration 094)

`/executive-agent` — general manager only (`executive_agent.use`, seeded to `general_manager` and
`super_admin`, non-delegable).

- **Voice**: Gemini Live API. The server issues a single-use token (`auth_tokens`, locked to the
  Live model); the browser opens the WebSocket, streams 16 kHz PCM from the microphone, plays the
  24 kHz reply, shows live transcripts and relays tool calls. The API key never reaches the browser.
- **Text**: `generateContent` with function calling; the server runs the tool loop.
- **Tools** (`src/modules/executive-agent/tool-defs.ts`): company overview, projects, project detail,
  team, tasks, finance, find people (read); `send_team_message`, `create_task` (act, logged in
  `executive_agent_actions`); `drive_search`, `drive_list_folder` (run in the browser with the
  manager's own Google Drive sign-in).
- **Daily brief**: `/api/internal/executive-brief/run` (Vercel Cron 04:00 UTC = 07:00 Riyadh,
  `Authorization: Bearer CRON_SECRET`), stored in `executive_agent_briefs`, notified as
  `MANAGEMENT_DIGEST`. Can also be generated from the page.

## Environment (Vercel)

| Variable | Required | Default |
|---|---|---|
| `GEMINI_API_KEY` | yes (Google AI Studio key) | — |
| `GEMINI_AGENT_MODEL` | no | `gemini-3.5-flash-lite` (fallbacks: `GEMINI_AGENT_FALLBACK_MODELS`) |
| `GEMINI_LIVE_MODEL` | no | `gemini-3.8-live` |
| `GEMINI_LIVE_VOICE` | no | model default |
| `EXECUTIVE_AGENT_ENABLED` | no (`false` turns it off) | on when the key is set |

A Gemini app / Workspace subscription does not include API access; the key is billed (or free tier)
separately in Google AI Studio.
