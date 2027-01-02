// La zone de saisie : Entrée envoie, Maj+Entrée passe à la ligne, Tab accepte la fin proposée,
// Échap la masque. La fin proposée n'est qu'affichée : seul le texte écrit ou accepté part.

import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import { useI18n } from "../../i18n/I18nProvider";
import { useHouse } from "../home";
import { Glyph } from "../icons";
import { Plain } from "../ui";
import { DictationField, DictationTrouble } from "./Dictation";
import { completion, phrases } from "./suggest";
import { useAssistant } from "./useAssistant";
import { useDictation, useFresh } from "./useDictation";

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
  const dictation = useDictation();
  const { phase, slow, done, pressed, trouble: unheard } = dictation;
  const dictating = phase !== "off" && !pressed;
  const field = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(0); // la dictée garde la hauteur de la saisie
  const fresh = useFresh(dictating ? "dictation" : "input");
  const mic = useRef<HTMLButtonElement>(null);
  const before = useRef(phase);
  const ghost = useRef<HTMLDivElement>(null);
  const about = chat?.lines.filter((line) => line.from === "assistant").at(-1)?.about;
  const known = useMemo(() => phrases(house, joined ? shown : null, about, t), [house, joined, shown, about, t]);
  const rest = phase !== "off" || hidden || composing || !atEnd ? "" : completion(draft, known);

  useLayoutEffect(() => {
    const area = inputRef.current;
    if (!area) return;
    area.style.height = "auto";
    const needed = Math.max(area.scrollHeight, rest ? (ghost.current?.scrollHeight ?? 0) : 0);
    area.style.height = `${Math.min(needed + 2, TALLEST)}px`;
  }, [draft, rest, dictating, inputRef]);

  // Fin de la dictée : le texte se relit dans la saisie. Sur téléphone, le clavier ne s'ouvre pas
  // de lui-même par-dessus ; après un échec ou un abandon, le micro est prêt à resservir.
  useLayoutEffect(() => {
    const ended = before.current !== "off" && phase === "off";
    before.current = phase;
    // Passé à une autre commande pendant la transcription, l'utilisateur y reste : Entrée y
    // enverrait sinon un texte pas encore relu.
    if (!ended || (document.activeElement && document.activeElement !== document.body)) return;
    const area = inputRef.current;
    if (!done || onPhone()) return mic.current?.focus({ preventScroll: true });
    area?.focus({ preventScroll: true });
    area?.setSelectionRange(area.value.length, area.value.length);
  }, [phase, done, inputRef]);

  const listen = () => {
    setTall(field.current?.offsetHeight ?? 0);
    dictation.press();
  };
  const accept = () => {
    setDraft(draft + rest);
    inputRef.current?.focus();
  };
  const said = dictating && !dictation.opening && phase !== "first" ? `next.ask.dictate.${phase === "transcribing" && slow ? "slow" : phase}` : done ? "next.ask.dictate.added" : unheard ? `next.ask.dictate.trouble.${unheard}` : null;
  const input = (
    <div className="nx-ask-field" ref={field}>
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
          readOnly={pressed}
          enterKeyHint={onPhone() ? "enter" : "send"}
          aria-label={t("assistant.chat.input")}
          aria-describedby={rest ? "nx-ask-rest" : undefined}
          placeholder={t("next.ask.placeholder")}
          onChange={(event) => {
            setDraft(event.target.value);
            dictation.quiet();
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
              if (event.repeat || pressed || writing || trouble || !draft.trim()) return;
              setHidden(false);
              onSend(draft);
            }
          }}
        />
      </div>
      {dictation.ready && (
        <Plain ref={mic} className="nx-ask-mic" data-pressed={pressed || undefined} aria-label={t("next.ask.dictate.start")} title={t("next.ask.dictate.start")} onClick={(event) => fresh(event, listen)}>
          <Glyph name="mic" size={20} />
        </Plain>
      )}
      {writing ? (
        <Plain className="nx-ask-send" aria-label={t("next.ask.stop")} title={t("next.ask.stop")} onClick={stop}>
          <Glyph name="stop" size={20} />
        </Plain>
      ) : (
        <Plain type="submit" className="nx-ask-send" aria-label={t("assistant.chat.send")} title={t("assistant.chat.send")} disabled={!draft.trim() || trouble !== null} aria-disabled={pressed || undefined} onClick={(event) => (pressed ? event.preventDefault() : fresh(event))}>
          <Glyph name="send" size={20} />
        </Plain>
      )}
    </div>
  );
  return (
    <>
      {dictating ? <DictationField dictation={dictation} draft={draft} tall={tall} /> : input}
      {unheard && <DictationTrouble trouble={unheard} />}
      <span className="nx-sr" role="status">
        {said && t(said)}
      </span>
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
