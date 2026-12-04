import "client-only";

import type { LiveCallbacks, LiveFunctionCall } from "./live-client";

/**
 * Browser side of the voice session with the OpenAI Realtime API over WebRTC.
 * The server mints a short-lived client secret with the persona and tools already fixed;
 * audio travels on media tracks, events on the "oai-events" data channel.
 * Same callbacks and controls as the Gemini LiveSession so the console can use either.
 */
const CALLS_URL = "https://api.openai.com/v1/realtime/calls";

type RealtimeEvent = {
  type?: string;
  delta?: string;
  transcript?: string;
  item_id?: string;
  error?: { message?: string; code?: string };
  response?: {
    status?: string;
    output?: Array<{ type?: string; call_id?: string; name?: string; arguments?: string }>;
  };
};

export class RealtimeVoiceSession {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private audio: HTMLAudioElement | null = null;
  private agentText = "";
  private userText = "";
  private closedByUser = false;
  private ready = false;
  private _muted = false;

  constructor(private readonly cb: LiveCallbacks) {}

  get muted(): boolean {
    return this._muted;
  }

  set muted(value: boolean) {
    this._muted = value;
    this.mic?.getAudioTracks().forEach((t) => {
      t.enabled = !value;
    });
  }

  /** Must be called from a click (microphone permission and audio playback). */
  async start(token: string): Promise<void> {
    this.cb.onStatus("connecting");
    const pc = new RTCPeerConnection();
    this.pc = pc;

    const audio = document.createElement("audio");
    audio.autoplay = true;
    this.audio = audio;
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0];
    };

    this.mic = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    for (const track of this.mic.getAudioTracks()) pc.addTrack(track, this.mic);

    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    dc.onopen = () => {
      this.ready = true;
      this.cb.onStatus("listening");
    };
    dc.onmessage = (e) => void this.onEvent(e.data);
    dc.onclose = () => {
      if (this.closedByUser) return;
      this.cleanup();
      this.cb.onStatus(this.ready ? "closed" : "error", "channel_closed");
    };
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc || this.closedByUser) return;
      if (pc.connectionState === "failed") {
        this.cleanup();
        this.cb.onStatus("error", "connection_failed");
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    let res: Response;
    try {
      res = await fetch(CALLS_URL, {
        method: "POST",
        body: offer.sdp,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/sdp" },
      });
    } catch {
      this.cleanup();
      this.cb.onStatus("error", "connect_failed");
      return;
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 160);
      this.cleanup();
      this.cb.onStatus("error", `${res.status} ${detail}`.trim());
      return;
    }
    const answer = await res.text();
    await pc.setRemoteDescription({ type: "answer", sdp: answer });
  }

  private send(event: Record<string, unknown>): void {
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify(event));
  }

  private flushUser(): void {
    if (this.userText) this.cb.onTranscript("user", this.userText, true);
    this.userText = "";
  }

  private async onEvent(raw: unknown): Promise<void> {
    if (typeof raw !== "string") return;
    let ev: RealtimeEvent;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        this.cb.onStatus("listening");
        return;
      case "conversation.item.input_audio_transcription.delta":
        if (ev.delta) {
          this.userText += ev.delta;
          this.cb.onTranscript("user", this.userText, false);
        }
        return;
      case "conversation.item.input_audio_transcription.completed":
        if (ev.transcript) this.userText = ev.transcript;
        this.flushUser();
        return;
      case "response.output_audio_transcript.delta":
      case "response.audio_transcript.delta":
        if (ev.delta) {
          this.agentText += ev.delta;
          this.cb.onTranscript("agent", this.agentText, false);
        }
        return;
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done":
        if (ev.transcript) this.agentText = ev.transcript;
        if (this.agentText) this.cb.onTranscript("agent", this.agentText, true);
        this.agentText = "";
        return;
      case "output_audio_buffer.started":
        this.cb.onStatus("speaking");
        return;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        if (this.ready) this.cb.onStatus("listening");
        return;
      case "response.done":
        await this.handleToolCalls(ev);
        return;
      case "session.closed":
        if (!this.closedByUser) {
          this.cleanup();
          this.cb.onStatus("closed", "session_time_limit");
        }
        return;
      case "error":
        // Most realtime errors are not fatal (e.g. a cancelled response); keep going.
        console.warn("[executive-agent] realtime error", ev.error?.code, ev.error?.message);
        return;
      default:
        return;
    }
  }

  private async handleToolCalls(ev: RealtimeEvent): Promise<void> {
    const calls = (ev.response?.output ?? []).filter((o) => o.type === "function_call" && o.name && o.call_id);
    if (calls.length === 0) return;
    const parsed: LiveFunctionCall[] = calls.map((c) => {
      let args: Record<string, unknown> = {};
      try {
        const v = JSON.parse(c.arguments || "{}");
        if (v && typeof v === "object" && !Array.isArray(v)) args = v;
      } catch {
        /* malformed: no arguments */
      }
      return { id: c.call_id, name: c.name!, args };
    });
    const results = await this.cb.onToolCalls(parsed);
    for (const r of results) {
      this.send({
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: r.id, output: JSON.stringify(r.result ?? null) },
      });
    }
    this.send({ type: "response.create" });
  }

  /** Send typed text into the same voice conversation. */
  sendText(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    this.send({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text: clean }] },
    });
    this.send({ type: "response.create" });
  }

  stop(): void {
    this.closedByUser = true;
    this.cleanup();
    this.cb.onStatus("closed");
  }

  private cleanup(): void {
    if (this.dc) {
      this.dc.onclose = null;
      this.dc.onmessage = null;
    }
    if (this.pc) this.pc.onconnectionstatechange = null;
    try {
      this.dc?.close();
    } catch {
      /* ignore */
    }
    try {
      this.pc?.close();
    } catch {
      /* ignore */
    }
    this.mic?.getTracks().forEach((t) => t.stop());
    if (this.audio) this.audio.srcObject = null;
    this.mic = null;
    this.dc = null;
    this.pc = null;
    this.audio = null;
    this.ready = false;
  }
}
