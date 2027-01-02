// Le volet Assistant : par-dessus l'écran sur ordinateur, sans le déplacer ; tout l'écran sur
// téléphone. Il ne commande rien : il lit WattSlot et répond.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import Help from "../../common/Help";
import { useI18n } from "../../i18n/I18nProvider";
import { zoned } from "../../i18n/homeTime";
import { useHouse } from "../home";
import { Glyph } from "../icons";
import { usePanel } from "../panel";
import { Btn, Plain } from "../ui";
import { forgotten, type Chat, type Line } from "./chats";
import { questionsOf } from "./context";
import { Composer } from "./Composer";
import Markdown from "./Markdown";
import { followUps } from "./suggest";
import { FROM, useAssistant } from "./useAssistant";

// Écran où se lit ce que le modèle a consulté.
const SCREENS: Record<string, { hash: string; label: string }> = {
  get_day_plan: { hash: "#/planning", label: "next.tabs.day" },
  explain_device: { hash: "#/planning", label: "next.tabs.day" },
  get_week: { hash: "#/week", label: "next.tabs.week" },
  get_forecast: { hash: "#/week", label: "next.tabs.week" },
  get_current_status: { hash: "#/today", label: "next.tabs.now" },
  get_energy: { hash: "#/report/day", label: "next.nav.report" },
  get_statistics: { hash: "#/report/month", label: "next.nav.report" },
  get_home: { hash: "#/home", label: "next.nav.devices" },
  get_tariff: { hash: "#/settings/tariff", label: "next.set.pages.tariff" },
  get_problems: { hash: "#/settings/status", label: "next.set.pages.status" },
};

/** Copie, aussi sur une adresse du réseau local : hors HTTPS, le presse-papiers n'est pas offert. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // refusé : l'autre moyen
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const done = document.execCommand("copy");
  area.remove();
  return done;
}

function Copy({ text }: { text: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <Plain onClick={() => void copyText(text).then((done) => setState(done ? "done" : "failed"))}>
      <Glyph name={state === "done" ? "check" : "copy"} size={16} />
      <span aria-live="polite">{t(state === "done" ? "assistant.copied" : state === "failed" ? "next.ask.copy_failed" : "assistant.copy")}</span>
    </Plain>
  );
}

function Said({ line, onLink, last, onRetry }: { line: Line; onLink: (hash: string) => void; last: boolean; onRetry: (() => void) | null }) {
  const { t } = useI18n();
  const links = [...new Map((line.tools ?? []).filter((name) => name in SCREENS).map((name) => [SCREENS[name].hash, SCREENS[name]])).values()];
  if (line.from === "me") {
    return (
      <li className="nx-ask-line" data-from="me">
        <span className="nx-sr">{t("assistant.chat.you")} : </span>
        <p>{line.text.replace(/ ([?!:;»])/g, "\u00a0$1")}</p>
        {line.context && <small>{line.context}</small>}
      </li>
    );
  }
  return (
    <li className="nx-ask-line" data-from="assistant" data-error={line.error || undefined}>
      <span className="nx-sr">{t("assistant.chat.assistant")} : </span>
      {line.error ? (
        <p>
          <Glyph name="alert" size={18} /> <span>{line.text}</span>
        </p>
      ) : (
        <div className="nx-ask-text">
          <Markdown text={line.text} onLink={onLink} />
        </div>
      )}
      {line.by && <small>{line.by}</small>}
      {line.stopped && <small>{t("next.ask.stopped")}</small>}
      <div className="nx-ask-tools">
        {!line.error && line.text && <Copy text={line.text} />}
        {last && onRetry && (
          <Plain onClick={onRetry}>
            <Glyph name="refresh" size={16} />
            {t("next.ask.retry")}
          </Plain>
        )}
        {links.map((link) => (
          <a
            key={link.hash}
            href={link.hash}
            onClick={(event) => {
              event.preventDefault();
              onLink(link.hash);
            }}
          >
            {t(link.label)} <Glyph name="chevron-right" size={16} />
          </a>
        ))}
      </div>
    </li>
  );
}

function History({ onDone }: { onDone: () => void }) {
  const { language, t } = useI18n();
  const { chats, chat, select, forget } = useAssistant();
  const [asking, setAsking] = useState<string | null>(null); // à confirmer ; « all » : tout
  const when = (item: Chat) => new Date(item.at).toLocaleDateString(language, zoned({ day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }));
  const confirm = (id: string | null) => (
    <span className="nx-ask-confirm" role="group" aria-label={t("next.ask.delete_sure")}>
      <small>{t(id === null ? "next.ask.delete_all_sure" : "next.ask.delete_sure")}</small>
      <Btn autoFocus onClick={() => setAsking(null)}>
        {t("next.cancel")}
      </Btn>
      <Btn
        className="nx-btn-danger"
        onClick={() => {
          forget(id);
          setAsking(null);
        }}
      >
        {t("next.ask.delete")}
      </Btn>
    </span>
  );
  return (
    <div className="nx-ask-history">
      <h3>
        {t("next.ask.history")}{"\u00a0"}<Help text={t("next.ask.kept_here")} about={t("next.ask.history")} />
      </h3>
      {chats.length === 0 ? (
        <p className="nx-note">{t("next.ask.history_empty")}</p>
      ) : (
        <ul>
          {chats.map((item) => (
            <li key={item.id}>
              {asking === item.id ? (
                confirm(item.id)
              ) : (
                <>
                  <Plain
                    aria-current={item.id === chat?.id || undefined}
                    onClick={() => {
                      select(item.id);
                      onDone();
                    }}
                  >
                    <b>{item.lines.find((line) => line.from === "me")?.text ?? "—"}</b>
                    <small>{when(item)}</small>
                  </Plain>
                  <Plain className="nx-ask-icon" aria-label={t("next.ask.delete_one", { title: item.lines[0]?.text ?? "" })} onClick={() => setAsking(item.id)}>
                    <Glyph name="trash" size={18} />
                  </Plain>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {chats.length > 1 && (asking === "all" ? confirm(null) : <Btn onClick={() => setAsking("all")}>{t("next.ask.delete_all")}</Btn>)}
    </div>
  );
}

/** Le clavier d'un téléphone recouvre le bas de la page sans la réduire : le volet suit la partie
 * vraiment visible. */
function useVisibleHeight(): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({});
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const read = () => setStyle({ "--ask-height": `${view.height}px`, "--ask-top": `${view.offsetTop}px` } as CSSProperties);
    read();
    view.addEventListener("resize", read);
    view.addEventListener("scroll", read);
    return () => {
      view.removeEventListener("resize", read);
      view.removeEventListener("scroll", read);
    };
  }, []);
  return style;
}

const isPhone = () => window.matchMedia?.("(max-width: 899px)").matches ?? false;

/** Fournisseur et modèle sur une ligne. Un nom trop long finit par « … » : le survol, le clavier et
 * le toucher le montrent entier. */
function Engine({ state, children }: { state: "ready" | "loading" | "off"; children: string }) {
  const line = useRef<HTMLElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const node = line.current;
    if (!node) return;
    const read = () => setCut(node.scrollWidth > node.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [children]);
  return (
    <small className="nx-ask-engine-name" data-state={state} data-cut={cut || undefined} tabIndex={cut ? 0 : undefined}>
      <span ref={line}>{children}</span>
      {cut && (
        <span className="nx-ask-engine-full" aria-hidden="true">
          {children}
        </span>
      )}
    </small>
  );
}

export default function AssistantPanel() {
  const { t } = useI18n();
  const assistant = useAssistant();
  const { navigate, go } = usePanel();
  const { chat, writing, engine, trouble, shown, joined, large, draft, setDraft, setOpen } = assistant;
  const [history, setHistory] = useState(false);
  const [now] = useState(() => Date.now());
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const follow = useRef(true); // suit la réponse, tant que l'utilisateur n'est pas remonté
  const visible = useVisibleHeight();
  const mine = writing !== null && writing.chat === chat?.id;
  const lines = chat?.lines ?? [];

  // Le bouton « Retour » d'un téléphone ferme le volet, au lieu de quitter l'écran dessous.
  useEffect(() => {
    if (!isPhone()) return;
    window.history.pushState({ ask: true }, "");
    const back = () => setOpen(false);
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      if ((window.history.state as { ask?: boolean } | null)?.ask) window.history.back();
    };
  }, [setOpen]);

  // La page dessous ne défile plus (feuille de style) et se retrouve où on l'a laissée, sauf si l'on
  // est parti sur un autre écran depuis le volet.
  useEffect(() => {
    const { scrollY } = window;
    const { hash } = window.location;
    return () => {
      if (window.location.hash === hash && window.scrollY !== scrollY) window.scrollTo({ top: scrollY, behavior: "instant" });
    };
  }, []);

  // Au clavier : l'ouverture mène à la question, la fermeture rend la main au bouton d'avant. Sur
  // téléphone, le clavier ne s'ouvre pas de lui-même par-dessus les questions proposées.
  useEffect(() => {
    const before = document.activeElement;
    if (isPhone()) title.current?.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    const box = log.current;
    if (box && follow.current && !history) box.scrollTop = lines.length === 0 ? 0 : box.scrollHeight;
  }, [lines.length, writing?.text, chat?.id, history]);

  const link = (hash: string) => {
    if (isPhone()) {
      window.history.replaceState(null, ""); // l'étape du volet devient celle de l'écran visé
      setOpen(false);
    }
    navigate(hash);
  };
  const submit = (text: string) => {
    follow.current = true;
    assistant.send(text);
  };
  // Une suite proposée se relit et se modifie : elle remplit la saisie, sans partir.
  const fill = (question: string) => {
    setDraft(question);
    const area = input.current;
    area?.focus();
    requestAnimationFrame(() => area?.setSelectionRange(question.length, question.length));
  };
  const house = useHouse();
  const next = writing || trouble ? [] : followUps(lines, shown, house, t);
  const lost = chat !== null && forgotten(chat, now) && lines.length > 0 && !mine;
  const last = lines.at(-1);
  const again = last !== undefined && !writing && !trouble && (last.from === "me" || last.error || last.stopped || engine?.from === "Open WebUI");
  const state = trouble === null && engine ? t("next.ask.by", { from: FROM[engine.from], name: engine.name }) : t(`next.ask.trouble.${trouble ?? "none"}`);

  return (
    <aside
      ref={root}
      className="nx-ask"
      data-large={large || undefined}
      data-empty={(!history && lines.length === 0) || undefined}
      aria-label={t("next.ask.title")}
      style={visible}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        if (history) setHistory(false);
        else setOpen(false);
      }}
    >
      <header className="nx-ask-head">
        <Plain className="nx-ask-icon nx-ask-back" aria-label={t("next.back")} onClick={() => (history ? setHistory(false) : setOpen(false))}>
          <Glyph name="chevron-left" size={22} />
        </Plain>
        <div>
          <h2 ref={title} tabIndex={-1}>
            {t("next.ask.title")}
          </h2>
          <Engine state={trouble === null ? "ready" : trouble === "loading" ? "loading" : "off"}>
            {trouble === null ? state : t(trouble === "loading" ? "next.ask.state.loading" : "next.ask.state.off")}
          </Engine>
        </div>
        <Plain className="nx-ask-icon" aria-label={t("next.ask.history")} title={t("next.ask.history")} aria-pressed={history} onClick={() => setHistory(!history)}>
          <Glyph name="history" size={20} />
        </Plain>
        <Plain
          className="nx-ask-icon"
          aria-label={t("next.ask.new")}
          title={t("next.ask.new")}
          disabled={chat === null && !history}
          onClick={() => {
            assistant.fresh();
            setHistory(false);
          }}
        >
          <Glyph name="compose" size={20} />
        </Plain>
        <Plain className="nx-ask-icon nx-ask-wide" aria-label={t(large ? "next.ask.reduce" : "next.ask.enlarge")} title={t(large ? "next.ask.reduce" : "next.ask.enlarge")} onClick={() => assistant.setLarge(!large)}>
          <Glyph name={large ? "reduce" : "enlarge"} size={20} />
        </Plain>
        <Plain className="nx-ask-icon nx-ask-wide" aria-label={t("next.ask.close")} title={t("next.ask.close")} onClick={() => setOpen(false)}>
          <Glyph name="close" size={20} />
        </Plain>
      </header>

      {history ? (
        <History onDone={() => setHistory(false)} />
      ) : (
        <>
          <div
            className="nx-ask-log"
            ref={log}
            onScroll={(event) => {
              const box = event.currentTarget;
              follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
            }}
          >
            {trouble !== null && trouble !== "loading" && (
              <div className="nx-ask-trouble" role="status">
                <p>{t(`next.ask.trouble.${trouble}`)}</p>
                <div>
                  <Btn onClick={() => { if (isPhone()) { window.history.replaceState(null, ""); setOpen(false); } go({ view: "settings", page: trouble === "disconnected" ? "connection" : "assistant" }); }}>{t(trouble === "disconnected" ? "next.set.pages.connection" : "next.ask.configure")}</Btn>
                  <Btn onClick={assistant.reload}>{t("next.retry")}</Btn>
                </div>
              </div>
            )}
            {lines.length === 0 && trouble === null && (
              <div className="nx-ask-welcome">
                <h3>
                  {t("next.ask.welcome")}{"\u00a0"}<Help text={t("next.ask.read_only")} about={t("next.ask.title")} />
                </h3>
                <ul>
                  {questionsOf(shown, t).map((question) => (
                    <li key={question}>
                      <Plain disabled={writing !== null} onClick={() => submit(question)}>
                        {question}
                        <Glyph name="chevron-right" size={16} />
                      </Plain>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ol role="log" aria-live="polite" aria-busy={mine} aria-label={t("next.ask.title")}>
              {lines.map((line, index) => (
                <Said key={`${line.at}-${index}`} line={line} onLink={link} last={index === lines.length - 1} onRetry={again ? assistant.retry : null} />
              ))}
            </ol>
            {mine && (
              <div className="nx-ask-line" data-from="assistant" data-writing="true">
                {writing.text && (
                  <div className="nx-ask-text" aria-hidden="true">
                    <Markdown text={writing.text} onLink={link} />
                  </div>
                )}
                {(writing.reading || !writing.text) && (
                  <span className="nx-ask-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </div>
            )}
            <span className="nx-sr" role="status">
              {mine && t(writing.reading ? "next.ask.reading" : writing.text ? "next.ask.writing" : "assistant.chat.thinking")}
            </span>
            {next.length > 0 && (
              <div className="nx-ask-next" role="group" aria-label={t("next.ask.next_label")}>
                {next.map((question) => (
                  <Plain key={question} onClick={() => fill(question)}>
                    {question}
                  </Plain>
                ))}
              </div>
            )}
            {lost && <p className="nx-note">{t("next.ask.forgotten")}</p>}
          </div>

          <form
            className="nx-ask-form"
            onSubmit={(event) => {
              event.preventDefault();
              submit(draft);
            }}
          >
            <div className="nx-ask-context">
              {joined ? (
                <span>
                  {t("next.ask.context", { what: shown.label })}
                  <Plain aria-label={t("next.ask.context_remove")} title={t("next.ask.context_remove")} onClick={() => assistant.join(false)}>
                    <Glyph name="close" size={14} />
                  </Plain>
                </span>
              ) : (
                <Plain className="nx-link" onClick={() => assistant.join(true)}>
                  {t("next.ask.context_add", { what: shown.label })}
                </Plain>
              )}
            </div>
            <Composer inputRef={input} onSend={submit} />
          </form>
        </>
      )}
    </aside>
  );
}
