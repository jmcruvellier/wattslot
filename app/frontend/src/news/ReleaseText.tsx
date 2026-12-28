import { useI18n } from "../i18n/I18nProvider";
import { Glyph } from "../next/icons";
import type { NewsRelease } from "./releases";

/** Nouveautés d'une version, dans la fenêtre et dans la page. */
export function ReleaseText({ release }: { release: NewsRelease }) {
  const { t } = useI18n();
  const text = `news.releases.${release.key}`;
  if (release.items.length === 0) return <p className="news-summary">{t(`${text}.summary`)}</p>;
  return (
    <>
      <ul className="news-items">
        {release.items.map((item) => (
          <li key={item.key}>
            <Glyph name={item.icon} size={26} />
            <div>
              <b>{t(`${text}.${item.key}.title`)}</b>
              <p>{t(`${text}.${item.key}.text`)}</p>
            </div>
          </li>
        ))}
      </ul>
      {release.notes.length > 0 && (
        <div className="news-notes">
          {release.notes.map((note) => (
            <p key={note}>{t(`${text}.${note}`)}</p>
          ))}
        </div>
      )}
    </>
  );
}
