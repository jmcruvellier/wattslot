// Essai du micro (note 55) : page provisoire, à retirer avant la PR.

import { LONGEST_S, record, RecorderError, unavailable, type Recording } from "./next/assistant/recorder";

const by = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const talk = by<HTMLButtonElement>("talk");
const text = by("text");
const bar = by("level").firstElementChild as HTMLElement;
const sound = by<HTMLAudioElement>("sound");
const lines: string[] = [];
const note = (line: string) => {
  lines.push(line);
  by("report").textContent = lines.join("\n");
};
const check = (good: boolean, label: string) => {
  const item = document.createElement("li");
  item.textContent = `${good ? "✓" : "✗"} ${label}`;
  by("checks").append(item);
  note(item.textContent);
};

const WHY: Record<string, string> = {
  insecure: "La page n'est pas en https : le navigateur n'offre pas le micro.",
  unsupported: "Ce navigateur ne sait pas enregistrer de cette façon.",
  denied: "Accès au micro refusé.",
  no_microphone: "Aucun micro trouvé.",
  busy: "Le micro est pris par une autre application.",
  failed: "L'enregistrement n'a pas démarré.",
  engine_failed: "Le moteur vocal n'a pas réussi la transcription.",
  no_engine: "L'assistant préféré de Home Assistant n'a pas de moteur de transcription.",
  token_refused: "Home Assistant a refusé l'accès de WattSlot.",
  unsupported_engine: "Le moteur vocal refuse ce son ou cette langue.",
  timeout: "Le moteur vocal n'a pas répondu en une minute.",
  unreachable: "Home Assistant ne répond pas.",
};
const STATES: Record<string, string> = {
  disconnected: "Home Assistant n'est pas connecté",
  no_engine: "Aucun moteur de transcription dans l'assistant préféré",
  unavailable: "La liste des assistants n'a pas pu être lue",
};

let current: Recording | null = null;
let started = 0;
let timer = 0;
let loudest = 0;

async function finish() {
  const recording = current;
  if (!recording) return;
  current = null;
  window.clearInterval(timer);
  talk.disabled = true;
  talk.textContent = "Transcription…";
  bar.style.width = "0";
  try {
    const spoken = (performance.now() - started) / 1000;
    const blob = await recording.finish();
    const kept = (blob.size - 44) / 32_000;
    note(`— Dictée : ${spoken.toFixed(1)} s parlées, ${kept.toFixed(1)} s reçues, ${Math.round(blob.size / 1024)} ko, micro à ${recording.rate} Hz, force ${Math.round(loudest * 100)} %`);
    sound.src = URL.createObjectURL(blob);
    sound.hidden = false;
    const before = performance.now();
    const response = await fetch("api/assistant/dictation", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: blob });
    const body = (await response.json().catch(() => null)) as { text?: string; detail?: unknown } | null;
    const took = ((performance.now() - before) / 1000).toFixed(1);
    if (!response.ok) {
      const code = String(body?.detail ?? "");
      text.textContent = WHY[code === "unsupported" ? "unsupported_engine" : code] ?? `Échec (${response.status})`;
      note(`Échec ${response.status} ${code} après ${took} s`);
    } else {
      text.textContent = body?.text || "Aucune parole reconnue.";
      note(`Texte en ${took} s : ${body?.text || "(vide)"}`);
    }
  } catch (error) {
    text.textContent = "Échec de l'envoi.";
    note(`Échec : ${String(error)}`);
  }
  talk.disabled = false;
  talk.textContent = "Parler";
}

talk.onclick = async () => {
  if (current) return finish();
  talk.disabled = true;
  text.textContent = "Autorisez le micro si le téléphone le demande.";
  loudest = 0;
  try {
    current = await record(
      (level) => {
        loudest = Math.max(loudest, level);
        bar.style.width = `${level * 100}%`;
      },
      () => {
        note("Micro repris par le système");
        void finish();
      },
    );
  } catch (error) {
    const reason = error instanceof RecorderError ? error.reason : "failed";
    text.textContent = WHY[reason];
    note(`Micro : ${reason} (${String(error instanceof RecorderError ? error.cause : error)})`);
    talk.disabled = false;
    return;
  }
  started = performance.now();
  text.textContent = "Je vous écoute…";
  talk.disabled = false;
  const tick = () => {
    const seconds = Math.floor((performance.now() - started) / 1000);
    talk.textContent = `Terminer (0:${String(Math.min(seconds, LONGEST_S)).padStart(2, "0")} / 0:${LONGEST_S})`;
    if (seconds >= LONGEST_S) void finish();
  };
  tick();
  timer = window.setInterval(tick, 200);
};

by("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    by("copy").textContent = "Rapport copié";
  } catch {
    by("copy").textContent = "Copie refusée : faites une capture d'écran";
  }
};

document.addEventListener("visibilitychange", () => {
  if (document.hidden && current) note("Page passée en arrière-plan pendant l'écoute");
});

async function start() {
  const why = unavailable();
  check(window.isSecureContext, "Adresse acceptée pour le micro (https)");
  check(why === null || why === "insecure", "Navigateur compatible");
  const engine = await fetch("api/assistant/dictation")
    .then((response) => response.json() as Promise<{ state: string; engine: string | null; language: string | null }>)
    .catch(() => ({ state: "unavailable", engine: null, language: null }));
  check(engine.state === "ready", engine.state === "ready" ? `Moteur vocal : ${engine.engine} (${engine.language})` : STATES[engine.state]);
  note(navigator.userAgent);
  talk.disabled = why !== null || engine.state !== "ready";
  if (why) text.textContent = WHY[why];
}

void start();
