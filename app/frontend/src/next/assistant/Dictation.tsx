// La zone de saisie pendant une dictée, et ce qui l'empêche, sous la saisie.

import { useEffect, useId, useLayoutEffect, useRef } from "react";

import { useI18n } from "../../i18n/I18nProvider";
import { Glyph } from "../icons";
import { Plain } from "../ui";
import { LONGEST_S } from "./recorder";
import { useFresh, type Trouble, type useDictation } from "./useDictation";

const clock = (seconds: number) => `0:${String(seconds).padStart(2, "0")}`;

/** ``tall`` : hauteur de la saisie remplacée. À chaque étape, la zone la garde, et ✕ et ✓ sont à la
 * place du micro et de l'envoi : seul ce qui est dit change. */
export function DictationField({ dictation, draft, tall }: { dictation: ReturnType<typeof useDictation>; draft: string; tall: number }) {
  const { t } = useI18n();
  const { slow, webUi, engine, levels, seconds, begin, finish, cancel } = dictation;
  // Appui sur « Commencer » : l'avertissement reste le temps, bref, d'ouvrir le micro.
  const phase = dictation.opening ? "first" : dictation.phase;
  const notice = useId();
  const field = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const abandons = useFresh(phase === "first" ? "first" : "live", true);
  const confirms = useFresh(phase, true);
  // Le bouton touché vient de disparaître : le clavier passe à celui qui confirme, ou à la zone ;
  // jamais à « Annuler », qu'une seconde pression activerait.
  useEffect(() => {
    const now = document.activeElement;
    if (now && now !== document.body && !field.current?.contains(now)) return;
    (main.current ?? field.current)?.focus({ preventScroll: true });
  }, [phase]);
  // Un message plus long a agrandi la zone : elle ne se resserre pas à l'étape suivante.
  useLayoutEffect(() => {
    const zone = field.current;
    if (zone && phase !== "first") zone.style.minHeight = `${Math.max(tall, zone.offsetHeight)}px`;
  }, [phase, slow, tall]);
  const held = {
    tabIndex: -1,
    style: { minHeight: tall },
    // Le second appui d'un double clic surlignerait le texte et ôterait le clavier au bouton.
    onMouseDown: (event: React.MouseEvent) => event.detail > 1 && event.preventDefault(),
    onKeyDown: (event: React.KeyboardEvent) => event.repeat && event.key === "Enter" && event.preventDefault(),
  };
  if (phase === "first") {
    return (
      <div ref={field} className="nx-ask-field nx-ask-notice" {...held}>
        <p id={notice}>{t(webUi ? "next.ask.dictate.first_web" : "next.ask.dictate.first", { engine })}</p>
        <div>
          <Plain onClick={(event) => abandons(event, cancel)}>{t("next.cancel")}</Plain>
          <Plain ref={main} className="nx-ask-go" aria-describedby={notice} onClick={(event) => confirms(event, begin)}>
            {t("next.ask.dictate.begin")}
          </Plain>
        </div>
      </div>
    );
  }
  return (
    <div ref={field} className="nx-ask-field nx-ask-live" {...held}>
      <div>
        {draft.trim() && <p>{draft}</p>}
        {phase === "listening" ? (
          <div>
            <span className="nx-ask-levels" aria-hidden="true">
              {levels.map((level, index) => (
                <i key={index} style={{ height: `${Math.round(4 + level ** 2 * 16)}px` }} />
              ))}
            </span>
            <time data-short={seconds >= LONGEST_S - 5 || undefined}>
              {clock(seconds)} / {clock(LONGEST_S)}
            </time>
          </div>
        ) : (
          <span>{t(`next.ask.dictate.${phase === "transcribing" ? (slow ? "slow" : phase) : "asking"}`)}</span>
        )}
      </div>
      <Plain className="nx-ask-mic" aria-label={t("next.cancel")} title={t("next.cancel")} onClick={(event) => abandons(event, cancel)}>
        <Glyph name="close" size={20} />
      </Plain>
      {phase === "listening" ? (
        <Plain ref={main} className="nx-ask-send" aria-label={t("next.ask.dictate.end")} title={t("next.ask.dictate.end")} onClick={(event) => confirms(event, finish)}>
          <Glyph name="check" size={20} />
        </Plain>
      ) : (
        <span className="nx-ask-wait" aria-hidden="true" />
      )}
    </div>
  );
}

export function DictationTrouble({ trouble }: { trouble: Trouble }) {
  const { t } = useI18n();
  return (
    <p className="nx-ask-dictation-trouble">
      <Glyph name="alert" size={18} />
      <span>{t(`next.ask.dictate.trouble.${trouble}`)}</span>
    </p>
  );
}
