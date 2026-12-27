// Réglages › Assistant : qui répond dans le volet, et si ce moteur est joignable. Le choix est
// gardé dans ce navigateur, comme les conversations.

import { useI18n } from "../../i18n/I18nProvider";
import { Glyph } from "../icons";
import { Btn } from "../ui";
import { FROM, useAssistant } from "./useAssistant";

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
    </section>
  );
}
