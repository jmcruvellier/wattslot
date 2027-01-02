// La zone de saisie pendant une dictée, et ce qui l'empêche, sous la saisie.

import { useEffect, useId, useRef, type MouseEvent } from "react";

import { useI18n } from "../../i18n/I18nProvider";
import { Glyph } from "../icons";
import { Plain } from "../ui";
import { LONGEST_S } from "./recorder";
import type { Trouble, useDictation } from "./useDictation";

const clock = (seconds: number) => `0:${String(seconds).padStart(2, "0")}`;

export function DictationField({ dictation, draft, onClickCapture }: { dictation: ReturnType<typeof useDictation>; draft: string; onClickCapture: (event: MouseEvent) => void }) {
  const { t } = useI18n();
  const { phase, slow, webUi, engine, levels, seconds, begin, finish, cancel } = dictation;
  const notice = useId();
  const main = useRef<HTMLButtonElement>(null);
  const abandon = useRef<HTMLButtonElement>(null);
  // Le bouton touché vient de disparaître : le clavier passe à celui qui le remplace.
  useEffect(() => (main.current ?? abandon.current)?.focus({ preventScroll: true }), [phase]);
  return (
    // Le second appui d'un double clic surlignerait le texte et ôterait le clavier au bouton.
    <div className="nx-ask-field nx-ask-dictation" onClickCapture={onClickCapture} onMouseDown={(event) => event.detail > 1 && event.preventDefault()}>
      {(phase === "first" || draft.trim()) && <p id={notice}>{phase === "first" ? t(webUi ? "next.ask.dictate.first_web" : "next.ask.dictate.first", { engine }) : draft}</p>}
      <div>
        <div>
          {phase === "listening" && (
            <>
              <span className="nx-ask-levels" aria-hidden="true">
                {levels.map((level, index) => (
                  <i key={index} style={{ height: `${Math.round(4 + level ** 2 * 20)}px` }} />
                ))}
              </span>
              <time data-short={seconds >= LONGEST_S - 5 || undefined}>
                {clock(seconds)} / {clock(LONGEST_S)}
              </time>
            </>
          )}
          {(phase === "asking" || phase === "transcribing") && (
            <>
              <i className="nx-ask-dot" aria-hidden="true" />
              <span>{t(`next.ask.dictate.${phase === "transcribing" && slow ? "slow" : phase}`)}</span>
            </>
          )}
        </div>
        <Plain ref={abandon} onClick={cancel}>
          {t("next.cancel")}
        </Plain>
        {(phase === "first" || phase === "listening") && (
          <Plain ref={main} className="nx-ask-go" aria-describedby={phase === "first" ? notice : undefined} onClick={phase === "first" ? begin : finish}>
            {t(phase === "first" ? "next.ask.dictate.begin" : "next.ask.dictate.end")}
          </Plain>
        )}
      </div>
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
