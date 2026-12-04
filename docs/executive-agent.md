# AI executive director (migration 094)

`/executive-agent` — general manager only (`executive_agent.use`, seeded to `general_manager` and
`super_admin`, non-delegable).

- **Provider**: OpenAI when `OPENAI_API_KEY` is set (default), otherwise Gemini (`GEMINI_API_KEY`).
  `AGENT_PROVIDER=openai|gemini` forces one. Google Cloud billing from a Saudi address goes through
  CNTXT only, so OpenAI is the default for this deployment.
- **Voice (OpenAI)**: Realtime API over WebRTC. The server mints a 10-minute client secret
  (`/v1/realtime/client_secrets`) with model, voice, persona, tools and Arabic transcription fixed;
  the browser posts its SDP to `/v1/realtime/calls`, events on the `oai-events` data channel,
  tool calls relayed on `response.done`.
- **Voice (Gemini)**: Live API, single-use token, WebSocket, PCM 16/24 kHz.
- **Text**: Chat Completions (OpenAI) or `generateContent` (Gemini) with function calling; the
  server runs the tool loop. The browser keeps one provider-neutral conversation shape
  (`src/modules/executive-agent/openai-format.ts` converts it for OpenAI).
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
| `OPENAI_API_KEY` | yes (platform.openai.com key) | — |
| `OPENAI_AGENT_MODEL` | no | `gpt-5.4-mini` (fallbacks: `OPENAI_AGENT_FALLBACK_MODELS`, default `gpt-5-mini,gpt-4.1-mini`) |
| `OPENAI_REALTIME_MODEL` | no | `gpt-realtime-2.1-mini` (use `gpt-realtime-2.1` for higher voice quality) |
| `OPENAI_REALTIME_VOICE` | no | `marin` |
| `AGENT_PROVIDER` | no | `openai` if its key is set, else `gemini` |
| `GEMINI_API_KEY` | yes (Google AI Studio key) | — |
| `GEMINI_AGENT_MODEL` | no | `gemini-3.5-flash-lite` (fallbacks: `GEMINI_AGENT_FALLBACK_MODELS`) |
| `GEMINI_LIVE_MODEL` | no | `gemini-3.8-live` |
| `GEMINI_LIVE_VOICE` | no | model default |
| `EXECUTIVE_AGENT_ENABLED` | no (`false` turns it off) | on when the key is set |

A Gemini app / Workspace subscription does not include API access; the key is billed (or free tier)
separately in Google AI Studio.
