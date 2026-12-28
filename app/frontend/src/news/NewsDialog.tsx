// Fenêtre native : le focus y reste, Échap la ferme, puis le focus revient où il était.

import { useEffect, useId, useRef } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { readDesign, switchDesign } from "../next/design";
import { Glyph } from "../next/icons";
import "./news.css";
import { ReleaseText } from "./ReleaseText";
import type { NewsRelease } from "./releases";

export default function NewsDialog({ releases, onClose, onAll }: { releases: NewsRelease[]; onClose: () => void; onAll: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const shown = dialog.current;
    if (!shown || shown.open) return;
    const opener = document.activeElement;
    if (typeof shown.showModal === "function") shown.showModal();
    else shown.setAttribute("open", "");
    heading.current?.focus(); // la lecture commence au titre, pas au bouton de fermeture
    return () => {
      if (typeof shown.close === "function") shown.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  const [latest, ...skipped] = releases;
  const text = `news.releases.${latest.key}`;
  return (
    <dialog
      ref={dialog}
      className="news-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) onClose(); // autour de la fenêtre
      }}
    >
      <div className="news-window">
        <button type="button" className="news-close" aria-label={t("news.close")} onClick={onClose}>
          <Glyph name="close" size={20} />
        </button>
        <div className="news-body">
          <header>
            <img src="favicon.svg" alt="" width={48} height={48} />
            <h2 id={id} ref={heading} tabIndex={-1}>
              {t("news.discover", { version: latest.version })}
            </h2>
          </header>
          <ReleaseText release={latest} />
          {skipped.map((release) => (
            <section key={release.key}>
              <h3>{t("news.version", { version: release.version })}</h3>
              <ReleaseText release={release} />
            </section>
          ))}
        </div>
        <footer>
          <button
            type="button"
            className="news-primary"
            onClick={() => {
              onClose();
              if (latest.design && readDesign("") !== latest.design) switchDesign(latest.design);
            }}
          >
            {t(latest.action ? `${text}.${latest.action}` : "news.continue")}
          </button>
          <button type="button" className="news-link" onClick={onAll}>
            {t("news.all")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
