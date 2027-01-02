// Réglages › Assistant : qui répond dans le volet, et si ce moteur est joignable. Le choix est
// gardé dans ce navigateur, comme les conversations.

import { useI18n } from "../../i18n/I18nProvider";
import { Glyph } from "../icons";
import { Btn } from "../ui";
import type { Voice } from "./chats";
import { unavailable } from "./recorder";
import { FROM, useAssistant } from "./useAssistant";

/** Le nom d'une langue (« fr-FR ») dans celle de l'interface, ou son code s'il n'en a pas. */
function languageName(code: string, language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: "language" }).of(code.replace("_", "-").split("-")[0]) ?? code;
  } catch {
    return code;
  }
}

/** La dictée : possible ici, ou ce qui manque. Le navigateur d'abord, le moteur vocal ensuite. */
function DictationState() {
  const { language, t } = useI18n();
  const { dictation, voice, chooseVoice, voices } = useAssistant();
  const { data, loading } = dictation;
  const here = unavailable();
  const state = here === null ? (data?.state ?? (loading ? "loading" : "unavailable")) : here === "insecure" ? "insecure" : "unsupported";
  const webUi = voice === "open_webui";
  // Réglé, mais jamais essayé : rien ne dit qu'Open WebUI sait transcrire.
  const sure = state === "ready" && !webUi;
  const key = state === "ready" && webUi ? "web_ready" : state === "no_engine" && voices ? "no_engine_choice" : state;
  return (
    <>
      <h3>{t("next.ask.dictate.title")}</h3>
      {(voices || webUi) && (
        <label>
          <span>{t("next.ask.dictate.by")}</span>
          <select value={voice} onChange={(event) => chooseVoice(event.target.value as Voice)}>
            <option value="home_assistant">Home Assistant</option>
            <option value="open_webui">Open WebUI</option>
          </select>
        </label>
      )}
      <p className="nx-ask-engine-state" data-state={sure ? "ready" : state === "loading" ? "loading" : "absent"} role="status">
        <Glyph name={sure ? "check" : state === "loading" ? "refresh" : "info"} size={18} />
        <span>{t(`next.ask.dictate.state.${key}.title`)}</span>
      </p>
      <p className="nx-note">{t(`next.ask.dictate.state.${key}.text`, { engine: data?.engine ?? "", language: languageName(data?.language ?? "", language) })}</p>
    </>
  );
}

export default function EngineSettings() {
  const { t } = useI18n();
  const { engines, engine, chosen, choose, trouble, setOpen, reload } = useAssistant();
  const lost = chosen !== "" && !engines.some((item) => item.id === chosen);
  return (
    <section className="nx-ask-engine">
      <h3>{t("next.ask.engine")}</h3>
      <label>
        <span>{t("assistant.chat.agent")}</span>
        <select value={chosen} onChange={(event) => choose(event.target.value)}>
          <option value="">{t("next.ask.engine_auto")}</option>
          {lost && <option value={chosen}>{chosen.replace("open_webui:", "")}</option>}
          {(["Home Assistant", "Open WebUI"] as const).map((from) => {
            const own = engines.filter((item) => item.from === from);
            return (
              own.length > 0 && (
                <optgroup key={from} label={FROM[from]}>
                  {own.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </optgroup>
              )
            );
          })}
        </select>
      </label>
      <p className="nx-ask-engine-state" data-state={trouble === null ? "ready" : trouble === "loading" ? "loading" : "off"} role="status">
        <Glyph name={trouble === null ? "check" : trouble === "loading" ? "refresh" : "alert"} size={18} />
        <span>{trouble === null && engine ? t("next.ask.engine_ready", { name: engine.name, from: FROM[engine.from] }) : trouble === "loading" ? t("next.ask.state.loading") : t(`next.ask.trouble.${trouble ?? "none"}`)}</span>
      </p>
      <p className="nx-note">{t(engine?.from === "Open WebUI" ? "next.ask.engine_webui" : "next.ask.engine_ha")}</p>
      <div className="nx-ask-engine-actions">
        <Btn primary onClick={() => setOpen(true)}>
          {t("next.ask.open")}
        </Btn>
        <Btn onClick={reload}>{t("next.ask.check")}</Btn>
      </div>
      <DictationState />
    </section>
  );
}
