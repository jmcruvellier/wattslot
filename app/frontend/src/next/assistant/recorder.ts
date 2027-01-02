// Enregistre la voix pour la dictée, et la rend en WAV 16 kHz, mono, 16 bits : le seul format que
// tous les moteurs vocaux de Home Assistant acceptent. `MediaRecorder` ne convient pas, chaque
// navigateur y choisit son format (WebM, MP4) ; on lit donc les échantillons eux-mêmes.
// Le micro n'est offert par le navigateur que sur une page en HTTPS (ou sur localhost).

export const RATE = 16_000;
export const LONGEST_S = 30;

export type Refusal = "insecure" | "unsupported" | "denied" | "no_microphone" | "busy" | "failed";

export class RecorderError extends Error {
  constructor(
    readonly reason: Refusal,
    readonly cause?: unknown,
  ) {
    super(reason);
  }
}

export interface Recording {
  /** Rend le son en WAV, et ferme le micro. */
  finish(): Promise<Blob>;
  /** Ferme le micro, sans rien garder. */
  cancel(): void;
  /** Fréquence du micro, avant conversion. */
  readonly rate: number;
}

export function unavailable(): Refusal | null {
  if (!window.isSecureContext) return "insecure";
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") return "unsupported";
  return null;
}

// Le module d'un AudioWorklet se charge par une adresse : un Blob évite un fichier à part.
const TAP = `registerProcessor("wattslot-tap", class extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel.slice());
    return true;
  }
});`;

function refusal(error: unknown): RecorderError {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return new RecorderError("denied", error);
  if (name === "NotFoundError" || name === "OverconstrainedError") return new RecorderError("no_microphone", error);
  if (name === "NotReadableError" || name === "AbortError") return new RecorderError("busy", error);
  return new RecorderError("failed", error);
}

/** Ouvre le micro ; à appeler dans le geste de l'utilisateur, sans attente avant (iPhone).
 * `onLevel` : force de la voix, de 0 à 1. `onLost` : le système a repris le micro (appel…).
 * `signal` : annulé pendant la demande d'autorisation, le micro est refermé dès qu'il s'ouvre. */
export async function record(onLevel: (level: number) => void, onLost: () => void, signal?: AbortSignal): Promise<Recording> {
  const why = unavailable();
  if (why) throw new RecorderError(why);
  const context = new AudioContext();
  const chunks: Float32Array[] = [];
  let stream: MediaStream | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    stream?.getTracks().forEach((track) => track.stop());
    void context.close().catch(() => undefined);
  };
  // Abandon à tout moment de l'ouverture : le micro se ferme sans attendre l'étape en cours.
  signal?.addEventListener("abort", close);
  try {
    void context.resume().catch(() => undefined);
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (signal?.aborted) stream.getTracks().forEach((track) => track.stop()); // autorisé trop tard
    signal?.throwIfAborted();
    const url = URL.createObjectURL(new Blob([TAP], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(url);
      signal?.throwIfAborted();
    } finally {
      URL.revokeObjectURL(url);
    }
    await context.resume();
    signal?.throwIfAborted();
    const tap = new AudioWorkletNode(context, "wattslot-tap", { channelCount: 1, channelCountMode: "explicit", numberOfOutputs: 1 });
    tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (closed) return;
      chunks.push(event.data);
      onLevel(levelOf(event.data));
    };
    context.createMediaStreamSource(stream).connect(tap);
    tap.connect(context.destination); // muet : sans sortie reliée, certains navigateurs ne lisent rien
    stream.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (!closed) onLost();
    });
  } catch (error) {
    close();
    if (signal?.aborted) throw signal.reason;
    throw refusal(error);
  }
  const rate = context.sampleRate;
  return {
    rate,
    cancel: close,
    async finish() {
      close();
      return wav(await resample(joined(chunks), rate));
    },
  };
}

/** Force de la voix, sur une échelle proche de l'oreille : −60 dB donne 0, −10 dB donne 1. */
export function levelOf(samples: Float32Array): number {
  let sum = 0;
  for (const value of samples) sum += value * value;
  const decibels = 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-12);
  return Math.min(1, Math.max(0, (decibels + 60) / 50));
}

export function joined(chunks: Float32Array[]): Float32Array<ArrayBuffer> {
  const all = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

/** Le navigateur convertit lui-même : il filtre les aigus que 16 kHz ne peut pas porter. */
async function resample(samples: Float32Array<ArrayBuffer>, rate: number): Promise<Float32Array> {
  if (samples.length === 0 || rate === RATE) return samples;
  const offline = new OfflineAudioContext(1, Math.ceil((samples.length * RATE) / rate), RATE);
  const buffer = offline.createBuffer(1, samples.length, rate);
  buffer.copyToChannel(samples, 0);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

export function wav(samples: Float32Array): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, value: string) => [...value].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, index) => {
    const bounded = Math.max(-1, Math.min(1, value));
    view.setInt16(44 + index * 2, Math.round(bounded * 32767), true);
  });
  return new Blob([view.buffer], { type: "audio/wav" });
}
