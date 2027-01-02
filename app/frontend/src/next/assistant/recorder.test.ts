import { afterEach, describe, expect, it, vi } from "vitest";

import { joined, levelOf, record, unavailable, wav } from "./recorder";

const bytesOf = (blob: Blob) =>
  new Promise<ArrayBuffer>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(blob);
  });

afterEach(() => vi.unstubAllGlobals());

describe("le son dicté", () => {
  it("est un WAV 16 kHz, mono, 16 bits", async () => {
    const blob = wav(new Float32Array([0, 1, -1, 2]));
    const view = new DataView(await bytesOf(blob));
    expect(blob.type).toBe("audio/wav");
    expect(view.byteLength).toBe(44 + 8);
    expect([view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)]).toEqual([1, 16_000, 16]);
    // Une valeur hors bornes est ramenée, sans faire le tour.
    expect([44, 46, 48, 50].map((at) => view.getInt16(at, true))).toEqual([0, 32767, -32767, 32767]);
  });

  it("garde l'ordre des morceaux", () => {
    expect([...joined([new Float32Array([1, 2]), new Float32Array([3])])]).toEqual([1, 2, 3]);
  });

  it("mesure la voix de 0 à 1", () => {
    expect(levelOf(new Float32Array(128))).toBe(0);
    expect(levelOf(new Float32Array(128).fill(1))).toBe(1);
    expect(levelOf(new Float32Array(128).fill(0.03))).toBeGreaterThan(0.4);
  });

  it("ferme le micro dès l'abandon, même si l'ouverture n'avance plus", async () => {
    const track = { stop: vi.fn(), addEventListener: vi.fn() };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("AudioWorkletNode", class {});
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() });
    const stuck = { addModule: () => new Promise(() => undefined) };
    vi.stubGlobal("AudioContext", class { audioWorklet = stuck; resume = async () => undefined; close = async () => undefined; });
    const control = new AbortController();
    void record(vi.fn(), vi.fn(), control.signal).catch(() => undefined);
    await vi.waitFor(() => expect(track.stop).not.toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    control.abort();
    expect(track.stop).toHaveBeenCalled();
  });

  it("dit pourquoi le micro manque hors HTTPS, sans le demander", async () => {
    vi.stubGlobal("isSecureContext", false);
    expect(unavailable()).toBe("insecure");
    await expect(record(vi.fn(), vi.fn())).rejects.toMatchObject({ reason: "insecure" });
  });
});
