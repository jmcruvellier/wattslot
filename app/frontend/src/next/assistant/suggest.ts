// Questions proposées : les suites d'une réponse, et la fin de celle qu'on écrit. Tout est ici, dans
// un catalogue traduit et complété avec les appareils de la maison : rien ne part à un modèle tant
// que la question n'est pas envoyée.

import { settingsOf, type House } from "../home";
import { questionsOf, type Shown } from "./context";
import type { About } from "./ask";
import type { Line } from "./chats";

type T = (key: string, params?: Record<string, string | number>) => string;

const INSTALLATION = ["SolarInstallation", "GridConnection", "Battery"];
const SHORTEST = 3; // en dessous, trop de fins possibles
const MOST = 3;

/** Un caractère sans accent ni majuscule, l'apostrophe des téléphones comprise ; un pour un, pour
 * que la suite se coupe au bon endroit. */
const plain = (char: string) => (char === "’" ? "'" : char === "\u00a0" || char === "\u202f" ? " " : (char.normalize("NFD")[0] ?? char).toLowerCase());
const fold = (text: string) => Array.from(text, plain).join("");
const same = (a: string, b: string) => fold(a).replace(/[\s?¿!.]+/g, " ").trim() === fold(b).replace(/[\s?¿!.]+/g, " ").trim();

/** « du chauffe-eau » s'il n'y en a qu'un ; sinon son nom. */
function ofDevice(house: House, key: string, t: T): string {
  const device = house.devices.find((item) => item.key === key);
  if (!device) return "";
  const alone = device.kind !== "OtherLoad" && house.devices.filter((item) => item.kind === device.kind).length === 1;
  return alone ? t(`next.ask.of.${device.kind}`) : t("next.ask.of.named", { name: device.name });
}

/** Questions entières que la saisie peut rejoindre, de la plus proche du contexte à la plus
 * générale. */
export function phrases(house: House, shown: Shown | null, about: About | null | undefined, t: T): string[] {
  const loads = house.devices.filter((item) => !INSTALLATION.includes(item.kind));
  const cyclic = (key: string) => settingsOf(house, key)?.behavior === "CycleBehavior";
  const near = [shown?.context.device, ...(about?.devices ?? [])];
  const rank = (key: string) => (near.includes(key) ? near.indexOf(key) : near.length);
  const devices = [...loads].sort((a, b) => rank(a.key) - rank(b.key) || Number(cyclic(b.key)) - Number(cyclic(a.key)));
  const periods = ["this_month", "last_month", "yesterday", "this_week"].map((item) => t(`next.ask.when.${item}`));
  const fill = (key: string, more: Record<string, string>) => t(`next.ask.complete.${key}`, more);
  return [
    ...(shown ? questionsOf(shown, t) : []),
    ...devices.flatMap(({ key }) =>
      periods.flatMap((period) => {
        const params = { of: ofDevice(house, key, t), period };
        return [...(cyclic(key) ? [fill("cycles", params), fill("duration", params)] : []), fill("energy", params), fill("cost", params)];
      }),
    ),
    ...periods.flatMap((period) => [
      fill("house_energy", { period }),
      fill("house_cost", { period }),
      fill("bought", { period }),
      ...(house.solar ? [fill("solar", { period })] : []),
      fill("which", { period }),
    ]),
    fill("now", {}),
    ...(house.battery ? [fill("battery", {})] : []),
    fill("tomorrow", {}),
    fill("weather", {}),
  ];
}

/** Ce qui manque à ``typed`` pour rejoindre une question connue ; vide : rien à proposer. */
export function completion(typed: string, known: string[]): string {
  if (typed.trim().length < SHORTEST || typed.includes("\n")) return "";
  const start = fold(typed);
  const found = known.find((item) => item.length > typed.length && fold(item).startsWith(start));
  return found ? Array.from(found).slice(Array.from(typed).length).join("") : "";
}

/** Suites de la dernière réponse, au plus trois. Avec ``about``, celles que WattSlot sait
 * chiffrer ; sinon les questions de l'écran qui n'ont pas encore été posées. */
export function followUps(lines: Line[], shown: Shown, house: House, t: T): string[] {
  const last = lines.at(-1);
  if (last?.from !== "assistant" || last.error || last.stopped || !last.text) return [];
  const next = (key: string) => t(`next.ask.next.${key}`);
  const { about } = last;
  let found: string[];
  if (!about) found = questionsOf(shown, t);
  else if (about.now) found = [...(house.battery ? [next("battery")] : []), next("today_cost"), next("plan")];
  else {
    const other = about.topics.length > 0 && (about.current ? about.earlier && next("last_month") : next("this_month")); // WattSlot demande quel chiffre
    const one = about.devices.length > 0;
    const asked = (topic: string) => about.topics.includes(topic);
    found = [
      one && about.cycles && !asked("duration") && next("duration"),
      one && about.cycles && !asked("cycles") && next("cycles"),
      other,
      about.priced && !asked("cost") && next(one && asked("cycles") ? "cycles_cost" : one ? "device_cost" : "house_cost"),
      !asked("energy") && next(one ? "device_energy" : "house_energy"),
      !one && next("which"),
    ].filter((item): item is string => typeof item === "string");
  }
  const said = lines.filter((line) => line.from === "me").map((line) => line.text);
  const recent = about ? said.slice(-1) : said; // « Et le mois dernier ? » resservira pour un autre appareil
  return found.filter((item) => !recent.some((text) => same(text, item))).slice(0, MOST);
}
