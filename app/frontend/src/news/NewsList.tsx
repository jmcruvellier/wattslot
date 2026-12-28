// Page Nouveautés (Réglages › Aide et soutien) : la version en cours, puis les précédentes. Le
// détail technique est celui de GitHub, au bout d'un lien.

import { useI18n } from "../i18n/I18nProvider";
import { releaseNotesUrl } from "../nav/updates";
import "./news.css";
import { ReleaseText } from "./ReleaseText";
import { published } from "./releases";

export default function NewsList({ version }: { version: string | null }) {
  const { language, t } = useI18n();
  const releases = published(version);
  const day = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "long", year: "numeric" });
  return (
    <div className="news-list">
      {releases.map((release) => (
        <section key={release.key}>
          <h2>
            {t("news.version", { version: release.version })}
            {release.version === version && <small> {t("news.current")}</small>}
          </h2>
          {release.date && <time dateTime={release.date}>{day(release.date)}</time>}
          <ReleaseText release={release} />
          {/* Pas encore publiée : ses notes n'existent pas. */}
          {release.date && (
            <a href={releaseNotesUrl(release.version)} target="_blank" rel="noreferrer">
              {t("news.details")}
            </a>
          )}
        </section>
      ))}
    </div>
  );
}
