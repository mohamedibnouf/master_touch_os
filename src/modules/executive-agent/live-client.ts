import "client-only";

/**
 * Browser side of the voice session (094): Gemini Live API over WebSocket with a
 * single-use token from the server. Captures the microphone (16 kHz PCM16), plays the
 * model's voice (24 kHz PCM16), streams transcripts, and relays tool calls.
 */

export type LiveStatus = "idle" | "connecting" | "listening" | "speaking" | "closed" | "error";

export type LiveFunctionCall = { id?: string; name: string; args?: Record<string, unknown> };

export type LiveCallbacks = {
  onStatus: (status: LiveStatus, detail?: string) => void;
  onTranscript: (role: "user" | "agent", text: string, final: boolean) => void;
  onToolCalls: (calls: LiveFunctionCall[]) => Promise<Array<{ id?: string; name: string; result: unknown }>>;
};

const WS_BASE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage";
const INPUT_RATE = 16_000;
const OUTPUT_RATE = 24_000;

const WORKLET = `
class MtCapture extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("mt-capture", MtCapture);
`;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function fromBase64(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Linear-resample Float32 to 16 kHz and convert to little-endian PCM16. */
export function floatTo16kPcm(input: Float32Array, inputRate: number): Uint8Array {
  const ratio = inputRate / INPUT_RATE;
  const length = Math.max(0, Math.floor(input.length / ratio));
  const view = new DataView(new ArrayBuffer(length * 2));
  for (let i = 0; i < length; i += 1) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    const sample = Math.max(-1, Math.min(1, input[i0] * (1 - frac) + input[i1] * frac));
    view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Uint8Array(view.buffer);
}

export class LiveSession {
  private ws: WebSocket | null = null;
  private micStream: MediaStream | null = null;
  private inCtx: AudioContext | null = null;
  private outCtx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private pending: Float32Array[] = [];
  private pendingLength = 0;
  private nextPlayTime = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private agentText = "";
  private userText = "";
  private closedByUser = false;
  private ready = false;
  muted = false;

  constructor(private readonly cb: LiveCallbacks) {}

  /** Must be called from a click (microphone permission and audio playback). */
  async start(token: string, setup: Record<string, unknown>): Promise<void> {
    this.cb.onStatus("connecting");
    this.outCtx = new AudioContext({ sampleRate: OUTPUT_RATE });
    await this.outCtx.resume();
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });

    const urls = [
      `${WS_BASE}.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`,
      `${WS_BASE}.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`,
    ];
    let opened = false;
    for (const url of urls) {
      opened = await this.open(url, setup);
      if (opened) break;
    }
    if (!opened) {
      this.cleanup();
      this.cb.onStatus("error", "connect_failed");
    }
  }

  private open(url: string, setup: Record<string, unknown>): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      let wasOpen = false;
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.onopen = () => {
        wasOpen = true;
        settled = true;
        resolve(true);
        ws.send(JSON.stringify({ setup }));
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };
      ws.onclose = (event) => {
        // A handshake that never opened: let start() try the next endpoint.
        if (!wasOpen) {
          if (!settled) {
            settled = true;
            resolve(false);
          }
          return;
        }
        if (ws !== this.ws) return;
        this.cleanup();
        if (this.closedByUser) this.cb.onStatus("closed");
        else this.cb.onStatus(this.ready ? "closed" : "error", event.reason || `code_${event.code}`);
      };
      ws.onmessage = (event) => void this.onMessage(event.data);
    });
  }

  private async startMic(): Promise<void> {
    if (!this.micStream) return;
    this.inCtx = new AudioContext();
    await this.inCtx.resume();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    try {
      await this.inCtx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const source = this.inCtx.createMediaStreamSource(this.micStream);
    this.workletNode = new AudioWorkletNode(this.inCtx, "mt-capture");
    const rate = this.inCtx.sampleRate;
    const chunk = Math.round(rate * 0.04); // ~40 ms per message
    this.workletNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (this.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      this.pending.push(e.data);
      this.pendingLength += e.data.length;
      if (this.pendingLength < chunk) return;
      const merged = new Float32Array(this.pendingLength);
      let offset = 0;
      for (const part of this.pending) {
        merged.set(part, offset);
        offset += part.length;
      }
      this.pending = [];
      this.pendingLength = 0;
      const pcm = floatTo16kPcm(merged, rate);
      this.ws.send(
        JSON.stringify({ realtimeInput: { audio: { data: toBase64(pcm), mimeType: `audio/pcm;rate=${INPUT_RATE}` } } }),
      );
    };
    source.connect(this.workletNode);
  }

  private play(base64: string): void {
    if (!this.outCtx) return;
    const bytes = fromBase64(base64);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const samples = Math.floor(bytes.byteLength / 2);
    if (samples === 0) return;
    const buffer = this.outCtx.createBuffer(1, samples, OUTPUT_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples; i += 1) channel[i] = view.getInt16(i * 2, true) / 0x8000;
    const src = this.outCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.outCtx.destination);
    const startAt = Math.max(this.outCtx.currentTime + 0.02, this.nextPlayTime);
    src.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      if (this.sources.size === 0 && this.ready) this.cb.onStatus("listening");
    };
    this.cb.onStatus("speaking");
  }

  private stopPlayback(): void {
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear();
    this.nextPlayTime = 0;
  }

  private async onMessage(raw: unknown): Promise<void> {
    const text = typeof raw === "string" ? raw : raw instanceof Blob ? await raw.text() : "";
    if (!text) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (msg.setupComplete) {
      this.ready = true;
      await this.startMic();
      this.cb.onStatus("listening");
      return;
    }

    const sc = msg.serverContent as
      | {
          modelTurn?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string }; text?: string }> };
          turnComplete?: boolean;
          interrupted?: boolean;
          inputTranscription?: { text?: string };
          outputTranscription?: { text?: string };
        }
      | undefined;
    if (sc) {
      if (sc.interrupted) this.stopPlayback();
      if (sc.inputTranscription?.text) {
        this.userText += sc.inputTranscription.text;
        this.cb.onTranscript("user", this.userText, false);
      }
      if (sc.outputTranscription?.text) {
        if (this.userText) {
          this.cb.onTranscript("user", this.userText, true);
          this.userText = "";
        }
        this.agentText += sc.outputTranscription.text;
        this.cb.onTranscript("agent", this.agentText, false);
      }
      for (const part of sc.modelTurn?.parts ?? []) {
        if (part.inlineData?.data && (part.inlineData.mimeType ?? "").startsWith("audio/")) this.play(part.inlineData.data);
      }
      if (sc.turnComplete) {
        if (this.userText) this.cb.onTranscript("user", this.userText, true);
        if (this.agentText) this.cb.onTranscript("agent", this.agentText, true);
        this.userText = "";
        this.agentText = "";
      }
    }

    const toolCall = msg.toolCall as { functionCalls?: LiveFunctionCall[] } | undefined;
    if (toolCall?.functionCalls?.length) {
      const responses = await this.cb.onToolCalls(toolCall.functionCalls);
      this.ws?.send(
        JSON.stringify({
          toolResponse: {
            functionResponses: responses.map((r) => ({ id: r.id, name: r.name, response: { result: r.result } })),
          },
        }),
      );
    }

    if (msg.goAway) this.cb.onStatus("closed", "session_time_limit");
  }

  /** Send typed text into the same voice conversation. */
  sendText(text: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !text.trim()) return;
    this.ws.send(JSON.stringify({ realtimeInput: { text: text.trim() } }));
  }

  stop(): void {
    this.closedByUser = true;
    try {
      this.ws?.close(1000, "user");
    } catch {
      /* ignore */
    }
    this.cleanup();
    this.cb.onStatus("closed");
  }

  private cleanup(): void {
    this.stopPlayback();
    this.workletNode?.disconnect();
    this.workletNode = null;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    void this.inCtx?.close().catch(() => undefined);
    void this.outCtx?.close().catch(() => undefined);
    this.inCtx = null;
    this.outCtx = null;
    this.ws = null;
    this.ready = false;
  }
}
