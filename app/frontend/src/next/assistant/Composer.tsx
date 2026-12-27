// La zone de saisie : Entrée envoie, Maj+Entrée passe à la ligne, Tab accepte la fin proposée,
// Échap la masque. La fin proposée n'est qu'affichée : seul le texte écrit ou accepté part.

import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import { useI18n } from "../../i18n/I18nProvider";
import { useHouse } from "../home";
import { Glyph } from "../icons";
import { Plain } from "../ui";
import { completion, phrases } from "./suggest";
import { useAssistant } from "./useAssistant";

const TALLEST = 160;
/** Sur un téléphone, le clavier de l'écran n'a ni Tab ni Maj+Entrée : Entrée y passe à la ligne.
 * Un écran tactile seul ne suffit pas : un ordinateur tactile a un vrai clavier. Il faut aussi une
 * page de téléphone, tenu droit ou couché (mêmes bornes dans next.css, « .nx-ask-accept kbd »). */
const PHONE = "(pointer: coarse) and (max-width: 899px), (pointer: coarse) and (max-height: 499px)";
const onPhone = () => window.matchMedia?.(PHONE).matches ?? false;

export function Composer({ inputRef, onSend }: { inputRef: RefObject<HTMLTextAreaElement | null>; onSend: (text: string) => void }) {
  const { t } = useI18n();
  const house = useHouse();
  const { chat, draft, setDraft, writing, stop, trouble, shown, joined } = useAssistant();
  const [hidden, setHidden] = useState(false); // masquée par Échap, jusqu'à la prochaine question
  const [composing, setComposing] = useState(false); // accent ou idéogramme en cours de frappe
  const [atEnd, setAtEnd] = useState(true);
  const ghost = useRef<HTMLDivElement>(null);
  const about = chat?.lines.filter((line) => line.from === "assistant").at(-1)?.about;
  const known = useMemo(() => phrases(house, joined ? shown : null, about, t), [house, joined, shown, about, t]);
  const rest = hidden || composing || !atEnd ? "" : completion(draft, known);

  useLayoutEffect(() => {
    const area = inputRef.current;
    if (!area) return;
    area.style.height = "auto";
    const needed = Math.max(area.scrollHeight, rest ? (ghost.current?.scrollHeight ?? 0) : 0);
    area.style.height = `${Math.min(needed + 2, TALLEST)}px`;
  }, [draft, rest, inputRef]);

  const accept = () => {
    setDraft(draft + rest);
    inputRef.current?.focus();
  };
  return (
    <>
      <div className="nx-ask-field">
        <div className="nx-ask-input">
          {rest && (
            <div className="nx-ask-ghost" ref={ghost} aria-hidden="true">
              <span>{draft}</span>
              {rest}
            </div>
          )}
          <textarea
            ref={inputRef}
            rows={1}
            maxLength={4000}
            value={draft}
            enterKeyHint={onPhone() ? "enter" : "send"}
            aria-label={t("assistant.chat.input")}
            aria-describedby={rest ? "nx-ask-rest" : undefined}
            placeholder={t("next.ask.placeholder")}
            onChange={(event) => {
              setDraft(event.target.value);
              if (!event.target.value) setHidden(false);
            }}
            onSelect={(event) => {
              const { selectionStart, selectionEnd, value } = event.currentTarget;
              setAtEnd(selectionStart === selectionEnd && selectionEnd === value.length);
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => {
              // 229 : Safari dit « Entrée » avant « fin de composition ».
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              const bare = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
              if (event.key === "Tab" && bare && rest) {
                event.preventDefault();
                accept();
              } else if (event.key === "Escape" && rest) {
                event.preventDefault();
                event.stopPropagation(); // le volet reste ouvert
                setHidden(true);
              } else if (event.key === "Enter" && bare && !onPhone()) {
                event.preventDefault();
                if (event.repeat || writing || trouble || !draft.trim()) return;
                setHidden(false);
                onSend(draft);
              }
            }}
          />
        </div>
        {writing ? (
          <Plain className="nx-ask-send" aria-label={t("next.ask.stop")} title={t("next.ask.stop")} onClick={stop}>
            <Glyph name="stop" size={20} />
          </Plain>
        ) : (
          <Plain type="submit" className="nx-ask-send" aria-label={t("assistant.chat.send")} title={t("assistant.chat.send")} disabled={!draft.trim() || trouble !== null}>
            <Glyph name="send" size={20} />
          </Plain>
        )}
      </div>
      {rest && (
        <div className="nx-ask-accept">
          <span id="nx-ask-rest" className="nx-sr">
            {t("next.ask.suggested", { text: draft + rest })}
          </span>
          {/* Le doigt n'a pas Tab ; à la souris, le bouton rappelle la touche. */}
          <Plain tabIndex={-1} onPointerDown={(event) => event.preventDefault()} onClick={accept}>
            <kbd>Tab</kbd>
            {t("next.ask.accept")}
          </Plain>
        </div>
      )}
    </>
  );
}
