import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { SUPPORTED_LANGUAGES } from "../i18n/translate";
import type { Health } from "../nav/about";
import { DESIGN_STORAGE_KEY } from "../next/design";
import News from "./News";
import NewsList from "./NewsList";
import { markSeen, NEWS, NEWS_STORAGE_KEY, published, unseen, type NewsRelease } from "./releases";

const catalogs = import.meta.glob<{ default: Record<string, never> }>("../i18n/catalogs/*.json", { eager: true });

function health(version: string, first?: string | null): Health {
  return { version, first_version: first, mode: "standalone", connections: { home_assistant: { state: "connected", version: null, error: null, error_code: null } } };
}

function open(version: string, first: string | null | undefined = null, ready = true) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ready, steps: [] })));
  const onAll = vi.fn();
  const view = render(
    <I18nProvider>
      <News health={health(version, first)} onAll={onAll} />
    </I18nProvider>,
  );
  return { ...view, onAll };
}

const settled = () => waitFor(() => expect(fetch).toHaveBeenCalled()).then(() => new Promise((done) => setTimeout(done, 50)));

const line = (version: string, announce = true): NewsRelease => ({ version, key: version, date: null, announce, items: [], notes: [] });

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("versions à annoncer", () => {
  const all = [line("1.3.0"), line("1.2.1", false), line("1.2.0"), line("1.1.0"), line("1.0.4", false)];
  const versions = (current: string, seen: string | null, first?: string | null) => unseen(current, seen, first, all).map((item) => item.version);

  it("mise à jour, versions sautées, correction mineure, retour en arrière", () => {
    expect(versions("1.1.0", null, null)).toEqual(["1.1.0"]);
    expect(versions("1.1.0", "1.1.0")).toEqual([]);
    expect(versions("1.3.0", "1.1.0")).toEqual(["1.3.0", "1.2.0"]);
    expect(versions("1.2.1", "1.2.0")).toEqual([]);
    expect(versions("1.2.0", "1.3.0")).toEqual([]);
  });

  it("installation neuve : rien de ce qui la précède, puis les suivantes", () => {
    expect(versions("1.1.0", null, "1.1.0")).toEqual([]);
    expect(versions("1.2.0", null, "1.1.0")).toEqual(["1.2.0"]);
  });

  it("jamais une version plus récente que celle qui tourne", () => {
    expect(published("1.1.0", all).map((item) => item.version)).toEqual(["1.1.0", "1.0.4"]);
    expect(published(null, all)).toEqual([]);
  });
});

describe("fenêtre Quoi de neuf", () => {
  it("s'ouvre une seule fois après la mise à jour", async () => {
    const { unmount } = open("1.1.0");
    const dialog = await screen.findByRole("dialog", { name: "Découvrez WattSlot 1.1.0" });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByRole("heading", { name: "Découvrez WattSlot 1.1.0" })).toHaveFocus();
    expect(window.localStorage.getItem(NEWS_STORAGE_KEY)).toBe("1.1.0");
    unmount(); // page relue sans avoir rien fermé
    open("1.1.0");
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("se ferme par la croix, et mène à toutes les nouveautés", async () => {
    const { onAll, unmount } = open("1.1.0");
    await userEvent.click(await screen.findByRole("button", { name: "Fermer" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onAll).not.toHaveBeenCalled();
    unmount();
    window.localStorage.clear();
    const again = open("1.1.0");
    await userEvent.click(await screen.findByRole("button", { name: "Voir toutes les nouveautés" }));
    expect(again.onAll).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("le bouton principal garde la nouvelle interface, ou y ramène", async () => {
    window.localStorage.setItem(DESIGN_STORAGE_KEY, "classic");
    open("1.1.0");
    await userEvent.click(await screen.findByRole("button", { name: "Découvrir le nouveau WattSlot" }));
    expect(window.localStorage.getItem(DESIGN_STORAGE_KEY)).toBe("next");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("pendant la première configuration : ni montrée, ni notée", async () => {
    open("1.1.0", null, false);
    await settled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(NEWS_STORAGE_KEY)).toBeNull();
  });

  it("installation neuve : rien", async () => {
    open("1.1.0", "1.1.0");
    await new Promise((done) => setTimeout(done, 50));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("navigateur qui ne garde rien : pas de fenêtre à chaque page", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("refusé");
    });
    expect(markSeen("1.1.0")).toBe(false);
    open("1.1.0");
    await settled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("page Nouveautés", () => {
  it("la version en cours en tête, les précédentes avec leurs notes", async () => {
    render(
      <I18nProvider>
        <NewsList version={NEWS[0].version} />
      </I18nProvider>,
    );
    const titles = await screen.findAllByRole("heading", { level: 2 });
    expect(titles.map((item) => item.textContent)).toEqual([`Version ${NEWS[0].version} (la vôtre)`, ...NEWS.slice(1).map((item) => `Version ${item.version}`)]);
    // Une version sans date n'est pas publiée : ses notes n'existent pas encore.
    const tags = screen.getAllByRole("link").map((link) => link.getAttribute("href")?.split("/releases/tag/")[1]);
    expect(tags).toEqual(NEWS.filter((item) => item.date).map((item) => `v${item.version}`));
  });

  it("chaque texte existe dans chaque langue", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const texts = (catalogs[`../i18n/catalogs/${language}.json`].default as unknown as { news: { releases: Record<string, Record<string, unknown>> } }).news.releases;
      for (const release of NEWS) {
        const own = texts[release.key];
        for (const item of release.items) expect(own[item.key], `${language} ${release.key} ${item.key}`).toMatchObject({ title: expect.any(String), text: expect.any(String) });
        for (const key of [...release.notes, ...(release.action ? [release.action] : []), ...(release.items.length ? [] : ["summary"])]) expect(own[key], `${language} ${release.key} ${key}`).toEqual(expect.any(String));
      }
    }
  });
});
