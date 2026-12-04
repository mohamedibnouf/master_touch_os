"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Bot, CheckCircle2, Loader2, Mic, MicOff, PhoneOff, RotateCcw, Send, Sparkles, Wrench, XCircle } from "lucide-react";
import { Button, Card, Textarea } from "@/components/ui/primitives";
import { DriveConnectPanel, useDriveSession } from "@/components/drive/drive-session";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { DriveRequestError, listDriveChildren, searchDriveByName } from "@/modules/documents/drive-browser";
import { isDriveFolderId, type DriveItem } from "@/modules/documents/drive-tree";
import { isClientTool } from "@/modules/executive-agent/tool-defs";
import { LiveSession, type LiveCallbacks, type LiveFunctionCall, type LiveStatus } from "@/modules/executive-agent/live-client";
import { RealtimeVoiceSession } from "@/modules/executive-agent/realtime-client";
import {
  executiveAgentChat,
  generateExecutiveBriefNow,
  runExecutiveVoiceTool,
  startExecutiveVoiceSession,
  type AgentErrorCode,
} from "@/server/use-cases/executive-agent";
import type { GeminiContent, GeminiPart } from "@/server/executive-agent/gemini";

type Msg = { id: string; role: "user" | "agent" | "tool" | "error"; text: string; ok?: boolean };

export type BriefRow = { brief_date: string; content: string };
export type ActionRow = { id: string; tool: string; status: string; created_at: string; args: Record<string, unknown> };

let seq = 0;
const nextId = () => `m${Date.now().toString(36)}${(seq += 1)}`;

function compactDrive(items: DriveItem[]) {
  return items.slice(0, 40).map((i) => ({
    id: i.isFolder ? i.id : undefined,
    name: i.name,
    type: i.isFolder ? "folder" : i.kind,
    modified: i.modifiedTime?.slice(0, 10) ?? null,
    link: i.webViewLink,
  }));
}

/** Drive tools run here with the manager's own Google sign-in. */
async function runClientTool(name: string, args: Record<string, unknown>, driveConnected: boolean): Promise<unknown> {
  if (!driveConnected) {
    return { ok: false, error: "drive_not_connected", note: "Ask the manager to press 'Connect Google Drive' on this page." };
  }
  try {
    if (name === "drive_search") {
      const items = await searchDriveByName(String(args.query ?? ""));
      return { ok: true, results: compactDrive(items) };
    }
    if (name === "drive_list_folder") {
      const id = String(args.folder_id ?? "");
      if (!isDriveFolderId(id)) return { ok: false, error: "invalid_folder_id" };
      return { ok: true, items: compactDrive(await listDriveChildren(id)) };
    }
  } catch (error) {
    return { ok: false, error: error instanceof DriveRequestError ? error.code : "drive_failed" };
  }
  return { ok: false, error: "unknown_tool" };
}

/** Minimal formatting for model text: headings, bullets, bold markers removed. */
function RichText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1.5 text-sm leading-7">
      {lines.map((raw, i) => {
        const line = raw.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`/g, "");
        if (!line.trim()) return <div key={i} className="h-1" />;
        const heading = line.match(/^#{1,4}\s+(.*)$/);
        if (heading) return <p key={i} className="pt-1 font-semibold text-ink">{heading[1]}</p>;
        const bullet = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
        if (bullet) {
          return (
            <p key={i} className="flex gap-2 ps-1">
              <span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
              <span>{bullet[1]}</span>
            </p>
          );
        }
        return <p key={i}>{line}</p>;
      })}
    </div>
  );
}

export function ExecutiveAgentConsole({
  enabled,
  briefs,
  actions,
}: {
  enabled: boolean;
  briefs: BriefRow[];
  actions: ActionRow[];
}) {
  const { t, locale } = useI18n();
  const ta = t.executiveAgent;
  const router = useRouter();
  const drive = useDriveSession();
  const driveConnected = drive.status === "connected";

  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<LiveStatus>("idle");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [briefBusy, setBriefBusy] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const chatContents = useRef<GeminiContent[]>([]);
  const session = useRef<LiveSession | RealtimeVoiceSession | null>(null);
  const partial = useRef<{ user: string | null; agent: string | null }>({ user: null, agent: null });
  const scroller = useRef<HTMLDivElement>(null);
  const driveRef = useRef(driveConnected);
  useEffect(() => {
    driveRef.current = driveConnected;
  }, [driveConnected]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  useEffect(() => () => session.current?.stop(), []);

  const push = useCallback((m: Omit<Msg, "id">) => setMessages((prev) => [...prev, { ...m, id: nextId() }]), []);

  const errorText = (code: AgentErrorCode, detail?: string) =>
    `${ta.errors[code] ?? ta.errors.unavailable}${detail ? ` — ${detail}` : ""}`;

  const toolLabel = (name: string) => (ta.tools as Record<string, string>)[name] ?? name;

  /* ------------------------------------------------------------ text chat */

  async function send(text: string) {
    const clean = text.trim();
    if (!clean || busy) return;
    setInput("");
    if (session.current && (voiceStatus === "listening" || voiceStatus === "speaking")) {
      push({ role: "user", text: clean });
      session.current.sendText(clean);
      return;
    }
    push({ role: "user", text: clean });
    setBusy(true);
    let contents: GeminiContent[] = [...chatContents.current, { role: "user", parts: [{ text: clean }] }];
    try {
      for (let round = 0; round < 5; round += 1) {
        const res = await executiveAgentChat(contents);
        if (!res.ok) {
          push({ role: "error", text: errorText(res.error, res.detail) });
          return;
        }
        contents = res.contents;
        for (const a of res.actions) push({ role: "tool", text: toolLabel(a.tool), ok: a.ok });
        if (res.pendingClientCalls.length > 0) {
          const parts: GeminiPart[] = [...res.serverResponses];
          for (const call of res.pendingClientCalls) {
            push({ role: "tool", text: toolLabel(call.name), ok: true });
            const result = await runClientTool(call.name, call.args, driveRef.current);
            parts.push({ functionResponse: { id: call.id, name: call.name, response: { result } } });
          }
          contents = [...contents, { role: "user", parts }];
          continue;
        }
        if (res.reply) push({ role: "agent", text: res.reply });
        break;
      }
      chatContents.current = contents;
      if (contents.some((c) => c.parts.some((p) => p.functionCall && (p.functionCall.name === "send_team_message" || p.functionCall.name === "create_task")))) {
        router.refresh();
      }
    } catch (error) {
      // The server action itself failed (e.g. the request timed out).
      push({ role: "error", text: errorText("unavailable", error instanceof Error ? error.message.slice(0, 160) : undefined) });
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(input);
  }

  function newConversation() {
    chatContents.current = [];
    setMessages([]);
  }

  /* ---------------------------------------------------------------- voice */

  const onTranscript = useCallback((role: "user" | "agent", text: string, final: boolean) => {
    setMessages((prev) => {
      const currentId = partial.current[role];
      if (currentId && prev.some((m) => m.id === currentId)) {
        const next = prev.map((m) => (m.id === currentId ? { ...m, text } : m));
        if (final) partial.current[role] = null;
        return next;
      }
      const id = nextId();
      partial.current[role] = final ? null : id;
      return [...prev, { id, role, text }];
    });
  }, []);

  async function startVoice() {
    setVoiceError(null);
    setVoiceStatus("connecting");
    const res = await startExecutiveVoiceSession();
    if (!res.ok) {
      setVoiceStatus("error");
      setVoiceError(errorText(res.error, res.detail));
      return;
    }
    const callbacks: LiveCallbacks = {
      onStatus: (status, detail) => {
        setVoiceStatus(status);
        if (status === "error") setVoiceError(detail === "connect_failed" ? ta.voice.error : `${ta.voice.error} (${detail ?? ""})`);
        if (status === "closed" || status === "error") {
          session.current = null;
          router.refresh();
        }
      },
      onTranscript,
      onToolCalls: async (calls: LiveFunctionCall[]) => {
        const out: Array<{ id?: string; name: string; result: unknown }> = [];
        for (const call of calls) {
          const args = call.args ?? {};
          if (isClientTool(call.name)) {
            push({ role: "tool", text: toolLabel(call.name), ok: true });
            out.push({ id: call.id, name: call.name, result: await runClientTool(call.name, args, driveRef.current) });
          } else {
            const r = await runExecutiveVoiceTool(call.name, args);
            const ok = Boolean((r.result as { ok?: boolean } | null)?.ok ?? r.ok);
            push({ role: "tool", text: toolLabel(call.name), ok });
            out.push({ id: call.id, name: call.name, result: r.result });
          }
        }
        return out;
      },
    };
    const live = res.provider === "openai" ? new RealtimeVoiceSession(callbacks) : new LiveSession(callbacks);
    session.current = live;
    try {
      if (live instanceof RealtimeVoiceSession) await live.start(res.token);
      else if (res.provider === "gemini") await live.start(res.token, res.setup);
    } catch (error) {
      session.current = null;
      setVoiceStatus("error");
      const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      setVoiceError(denied ? ta.voice.micDenied : ta.voice.error);
      live.stop();
    }
  }

  function stopVoice() {
    session.current?.stop();
    session.current = null;
    setMuted(false);
  }

  function toggleMute() {
    if (!session.current) return;
    session.current.muted = !session.current.muted;
    setMuted(session.current.muted);
  }

  async function generateBrief() {
    setBriefBusy(true);
    setBriefError(null);
    const res = await generateExecutiveBriefNow();
    setBriefBusy(false);
    if (!res.ok) setBriefError(errorText(res.error ?? "unavailable", res.detail));
    else router.refresh();
  }

  const live = voiceStatus === "listening" || voiceStatus === "speaking" || voiceStatus === "connecting";
  const statusText =
    voiceStatus === "connecting"
      ? ta.voice.connecting
      : voiceStatus === "listening"
        ? ta.voice.listening
        : voiceStatus === "speaking"
          ? ta.voice.speaking
          : voiceStatus === "closed"
            ? ta.voice.closed
            : ta.voice.idle;
  const latest = briefs[0] ?? null;
  const dateFmt = new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  });

  if (!enabled) {
    return (
      <Card className="flex items-start gap-3 text-sm text-text-secondary">
        <Bot className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
        {ta.notConfigured}
      </Card>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-4">
        {/* Voice */}
        <Card className="relative overflow-hidden" data-testid="executive-voice">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,color-mix(in_srgb,var(--brand)_10%,transparent),transparent_70%)]" />
          <div className="relative flex flex-col items-center gap-4 py-4 text-center">
            <button
              type="button"
              onClick={() => (live ? stopVoice() : void startVoice())}
              className={cn(
                "relative grid size-28 place-items-center rounded-full text-white shadow-[var(--shadow-2)] transition-transform active:scale-95",
                live ? "bg-danger" : "bg-gradient-to-br from-brand to-primary",
              )}
              aria-label={live ? ta.voice.stop : ta.voice.start}
              data-testid="executive-voice-button"
            >
              {voiceStatus === "listening" || voiceStatus === "speaking" ? (
                <>
                  <span className="absolute inset-0 animate-ping rounded-full bg-current opacity-20" aria-hidden />
                  <span
                    className={cn(
                      "absolute -inset-3 rounded-full border-2",
                      voiceStatus === "speaking" ? "animate-pulse border-primary" : "border-danger/40",
                    )}
                    aria-hidden
                  />
                </>
              ) : null}
              {voiceStatus === "connecting" ? (
                <Loader2 className="size-10 animate-spin" aria-hidden />
              ) : live ? (
                <PhoneOff className="size-10" aria-hidden />
              ) : (
                <Mic className="size-10" aria-hidden />
              )}
            </button>
            <div>
              <p className="text-base font-semibold text-ink" aria-live="polite">
                {statusText}
              </p>
              <p className="mt-1 text-xs text-muted">{voiceError ?? ta.voice.hint}</p>
            </div>
            {voiceStatus === "listening" || voiceStatus === "speaking" ? (
              <Button type="button" variant="secondary" onClick={toggleMute}>
                {muted ? <MicOff className="size-4" aria-hidden /> : <Mic className="size-4" aria-hidden />}
                {muted ? ta.voice.unmute : ta.voice.mute}
              </Button>
            ) : null}
          </div>
        </Card>

        {/* Conversation */}
        <Card className="p-0 md:p-0">
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Sparkles className="size-4 text-primary" aria-hidden />
              {ta.chat.agent}
            </h2>
            {messages.length > 0 ? (
              <Button type="button" variant="ghost" onClick={newConversation} disabled={busy}>
                <RotateCcw className="size-4" aria-hidden />
                {ta.chat.clear}
              </Button>
            ) : null}
          </div>

          <div ref={scroller} className="max-h-[55vh] min-h-[14rem] space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
            {messages.length === 0 ? (
              <div className="space-y-3 py-6 text-center">
                <p className="text-sm text-muted">{ta.chat.empty}</p>
                <div className="flex flex-wrap justify-center gap-2">
                  {ta.chat.suggestions.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void send(s)}
                      className="rounded-full border border-line bg-surface-muted px-3 py-1.5 text-xs text-text-secondary hover:border-primary/40 hover:text-ink"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) =>
                m.role === "tool" ? (
                  <p key={m.id} className="flex items-center justify-center gap-1.5 text-[11px] text-text-muted">
                    <Wrench className="size-3" aria-hidden />
                    {m.text}
                    {m.ok === false ? <XCircle className="size-3 text-danger" aria-hidden /> : null}
                  </p>
                ) : m.role === "error" ? (
                  <p key={m.id} className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm text-danger">
                    {m.text}
                  </p>
                ) : (
                  <div key={m.id} className={cn("flex", m.role === "user" ? "justify-start" : "justify-end")}>
                    <div
                      className={cn(
                        "max-w-[88%] rounded-2xl px-4 py-2.5",
                        m.role === "user"
                          ? "rounded-ss-sm bg-surface-strong text-ink"
                          : "rounded-se-sm border border-primary/20 bg-primary-soft/60 text-ink",
                      )}
                    >
                      <p className="mb-0.5 text-[11px] font-medium text-text-muted">
                        {m.role === "user" ? ta.chat.you : ta.chat.agent}
                      </p>
                      {m.role === "agent" ? <RichText text={m.text} /> : <p className="text-sm leading-7">{m.text}</p>}
                    </div>
                  </div>
                ),
              )
            )}
            {busy ? (
              <p className="flex items-center justify-end gap-2 text-xs text-muted">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {ta.chat.thinking}
              </p>
            ) : null}
          </div>

          <form onSubmit={onSubmit} className="flex items-end gap-2 border-t border-line p-3">
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              placeholder={ta.chat.placeholder}
              rows={2}
              className="min-h-[2.75rem] flex-1 resize-none"
              aria-label={ta.chat.placeholder}
            />
            <Button type="submit" disabled={busy || !input.trim()} aria-label={ta.chat.send}>
              <Send className="size-4 rtl:-scale-x-100" aria-hidden />
            </Button>
          </form>
        </Card>

        {!driveConnected ? (
          <Card>
            <p className="mb-2 text-xs text-muted">{ta.driveNeeded}</p>
            <DriveConnectPanel compact />
          </Card>
        ) : null}
      </div>

      {/* Side: brief + action log */}
      <div className="min-w-0 space-y-4">
        <Card data-testid="executive-brief">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink">{ta.brief.title}</h2>
            {latest ? <span className="text-[11px] text-text-muted">{latest.brief_date}</span> : null}
          </div>
          {latest ? <RichText text={latest.content} /> : <p className="text-sm text-muted">{ta.brief.none}</p>}
          {briefError ? <p className="mt-2 text-xs text-danger">{briefError}</p> : null}
          <Button type="button" variant="secondary" className="mt-3 w-full" onClick={() => void generateBrief()} disabled={briefBusy}>
            {briefBusy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
            {briefBusy ? ta.brief.generating : ta.brief.generate}
          </Button>
          {briefs.length > 1 ? (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-xs text-text-secondary">{ta.brief.previous}</summary>
              <div className="mt-2 space-y-3">
                {briefs.slice(1).map((b) => (
                  <div key={b.brief_date} className="rounded-[var(--radius-control)] border border-line p-3">
                    <p className="mb-1 text-[11px] text-text-muted">{b.brief_date}</p>
                    <RichText text={b.content} />
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </Card>

        <Card data-testid="executive-actions">
          <h2 className="mb-3 text-sm font-semibold text-ink">{ta.log.title}</h2>
          {actions.length === 0 ? (
            <p className="text-sm text-muted">{ta.log.none}</p>
          ) : (
            <ul className="space-y-2.5">
              {actions.map((a) => {
                const title = typeof a.args.title === "string" ? a.args.title : null;
                return (
                  <li key={a.id} className="flex gap-2 text-sm">
                    {a.status === "done" ? (
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                    ) : (
                      <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
                    )}
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{toolLabel(a.tool)}</p>
                      {title ? <p className="truncate text-xs text-text-secondary">{title}</p> : null}
                      <p className="text-[11px] text-text-muted">{dateFmt.format(new Date(a.created_at))}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
