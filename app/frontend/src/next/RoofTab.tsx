// « Sur le toit » : la place, sur la maison de « Maintenant », du groupe de panneaux d'une
// installation. L'aperçu suit chaque choix ; rien n'est gardé avant l'enregistrement. Un choix qui
// ne tient pas avec les autres groupes reste visible, indisponible.

import { useState, type ReactNode } from "react";

import { ApiError, putJson } from "../api";
import type { Configuration, ConfigurationIssue } from "../home/configuration";
import { ConfigurationIssues } from "../home/SettingsSheet";
import type { HomeDevice } from "../home/types";
import { useI18n } from "../i18n/I18nProvider";
import Unsaved from "../ui/UnsavedForm";
import { Saved } from "./editors";
import { useHouse } from "./home";
import { Glyph } from "./icons";
import { usePanel } from "./panel";
import { arrange, countedOf, disposed, drawn, fitting, layout, missing, raised, ranked, reversed, slid, withRoof, type Group } from "./roof";
import { RoofPreview } from "./RoofedHouse";
import { Btn, Message, Plain } from "./ui";

export function RoofTab({ device }: { device: HomeDevice }) {
  const { t } = useI18n();
  const house = useHouse();
  const { navigate } = usePanel();
  const [version, setVersion] = useState(0);
  const { configuration } = house;
  if (!configuration) return <Message title={t("next.loading")} />;
  const suns = countedOf(house);
  const groups = suns && fitting(suns);
  const edit = (label: string) => (
    <Plain className="nx-link" onClick={() => navigate(`home#device-${device.key}`)}>
      {label} <Glyph name="chevron-right" size={16} />
    </Plain>
  );
  if (!suns) return <p>{edit(t("roof.describe"))}</p>;
  if (!groups) {
    const placed = arrange(suns);
    return (
      <div className="nx-roof-tab">
        <RoofPreview groups={drawn(placed, house)} shown={placed.findIndex((group) => group.suns.some((sun) => sun.key === device.key))} ringed={device.key} label={t("roof.title")} />
        <p>{t("roof.limit", { count: missing(configuration) })}</p>
        <p>{edit(t("roof.edit"))}</p>
      </div>
    );
  }
  return (
    <>
      <Saved shown={version > 0} />
      <Placement
        key={`${version} ${JSON.stringify(groups)}`}
        device={device}
        saved={groups}
        configuration={configuration}
        edit={edit(t("roof.edit"))}
        onSaved={() => {
          setVersion((count) => count + 1);
          house.reload();
        }}
      />
    </>
  );
}

interface Choice {
  label: string;
  chosen?: boolean;
  next: Group[] | null; // null : ne tient pas sur le toit
}

function Placement({ device, saved, configuration, edit, onSaved }: { device: HomeDevice; saved: Group[]; configuration: Configuration; edit: ReactNode; onSaved: () => void }) {
  const { t } = useI18n();
  const house = useHouse();
  const [groups, setGroups] = useState(saved);
  const [chosen, setChosen] = useState(device); // l'installation à déplacer dans son groupe
  const [state, setState] = useState<"idle" | "saving" | "failed" | ConfigurationIssue[]>("idle");
  const at = groups.findIndex((group) => group.suns.some((sun) => sun.key === device.key));
  const group = groups[at];
  const nameOf = (item: Group) => item.location || (item.suns.length === 1 ? item.suns[0].name : t("roof.title"));
  const place = nameOf(group);
  const placed = layout(groups)!;
  const change = (next: Group[] | null) => {
    if (!next) return;
    setState("idle");
    setGroups(next);
  };
  const save = async () => {
    setState("saving");
    try {
      await putJson<Configuration>("api/configuration", withRoof(configuration, groups));
      onSaved();
      return true;
    } catch (error) {
      setState(error instanceof ApiError && error.status === 422 && Array.isArray(error.detail) ? (error.detail as ConfigurationIssue[]) : "failed");
      return false;
    }
  };

  const { count, rows, row } = group;
  const wide = Math.ceil(count / 2);
  const shapes = [
    ...(count >= 2 && count <= 5 ? [{ rows: 1 as const, label: t("roof.line"), help: `${count} × 1`, cells: [count, 0] }] : []),
    ...(count >= 2 ? [{ rows: 2 as const, label: t(count === 2 ? "roof.column" : "roof.two_rows"), help: count % 2 ? `${wide} + ${count - wide}` : `${wide} × 2`, cells: [wide, count - wide] }] : []),
  ];
  // Deux groupes : de quel côté de l'autre. Davantage : un pas à la fois.
  const [left, right] = [slid(groups, at, -1), slid(groups, at, 1)];
  const beside = groups.length === 2 ? 1 - at : null;
  const over = beside !== null && placed[beside].column < placed[at].column + placed[at].columns && placed[at].column < placed[beside].column + placed[beside].columns;
  const side = (name: "left" | "right") => (over || beside === null ? t(`roof.${name}`) : t(`roof.${name}_of`, { place: nameOf(groups[beside]) }));
  const sides: Choice[] =
    beside === null
      ? [
          { label: t("roof.left"), next: left },
          { label: t("roof.right"), next: right },
        ]
      : [
          { label: side("left"), chosen: at === 0, next: at === 0 ? groups : left },
          { label: side("right"), chosen: at === 1, next: at === 1 ? groups : right },
        ];
  const heights: Choice[] = (["top", "bottom"] as const).map((item) => ({ label: t(`roof.${item}`), chosen: row === item, next: raised(groups, at, item) }));
  const said = [
    t(count === 1 ? "roof.moves_one" : group.suns.length === 1 ? "roof.moves_all" : "roof.moves_group", { count, place }),
    group.suns.length > 1 && t("roof.ringed", { device: chosen.name }),
  ].filter(Boolean);

  return (
    <div className="nx-roof-tab">
      <header>
        <h3>{place}</h3>
        <p>{said.join(" ")}</p>
      </header>
      <RoofPreview groups={drawn(arrangeAll(groups), house)} shown={at} ringed={chosen.key} label={t("roof.title")} />
      {shapes.length > 1 && (
        <section role="group" aria-label={t("roof.shape")}>
          <h3>{t("roof.shape")}</h3>
          <div className="nx-roof-shapes">
            {shapes.map((shape) => {
              const next = disposed(groups, at, shape.rows);
              return (
                <Plain key={shape.rows} aria-pressed={rows === shape.rows} disabled={!next} onClick={() => rows !== shape.rows && change(next)}>
                  <Cells cells={shape.cells} />
                  <b>{shape.label}</b>
                  <small>{shape.help}</small>
                </Plain>
              );
            })}
          </div>
        </section>
      )}
      {/* L'ordre ne se choisit que s'il change le dessin. */}
      {(left || right) && <Choices label={t(beside === null ? "roof.move" : "roof.side")} choices={sides} onChange={change} />}
      {rows === 1 && <Choices label={t("roof.height")} choices={heights} onChange={change} />}
      {group.suns.length > 1 && (
        <section role="group" aria-label={t("roof.order")}>
          <div className="nx-roof-choice">
            <h3>{t("roof.order")}</h3>
            <Plain className="nx-link" onClick={() => change(reversed(groups, at))}>
              {t("roof.reverse")}
            </Plain>
          </div>
          {rows === 2 && <p className="nx-note">{t("roof.order_rows")}</p>}
          <ol className="nx-roof-order">
            {group.suns.map((sun) => (
              <li key={sun.key}>
                <Plain aria-pressed={sun.key === chosen.key} onClick={() => setChosen(house.devices.find((item) => item.key === sun.key) ?? device)}>
                  {sun.name}
                </Plain>
              </li>
            ))}
          </ol>
          <Choices
            label={t("roof.move_one", { device: chosen.name })}
            choices={([-1, 1] as const).map((step) => ({ label: t(step < 0 ? "roof.left" : "roof.right"), next: ranked(groups, at, chosen.key, step) }))}
            onChange={change}
          />
        </section>
      )}
      <div className="nx-roof-actions">
        {state === "failed" && <p role="alert">{t("configuration.save_failed")}</p>}
        {Array.isArray(state) && <ConfigurationIssues issues={state} names={new Map(house.devices.map((item) => [item.key, item.name]))} />}
        {edit}
        <span>
          <Unsaved dirty={JSON.stringify(groups) !== JSON.stringify(saved)} save={save} />
          <Btn primary disabled={state === "saving"} onClick={() => void save()}>
            {t("roof.save")}
          </Btn>
        </span>
      </div>
    </div>
  );
}

const arrangeAll = (groups: Group[]) => layout(groups)!.map((group) => ({ ...group, counts: group.suns.map((sun) => sun.count) }));

function Choices({ label, choices, onChange }: { label: string; choices: Choice[]; onChange: (next: Group[] | null) => void }) {
  return (
    <div className="nx-roof-choice" role="group" aria-label={label}>
      <b>{label}</b>
      <span className="nx-switch">
        {choices.map((choice) => (
          <button key={choice.label} type="button" className="nx-b" aria-pressed={choice.chosen} disabled={!choice.next} onClick={() => !choice.chosen && onChange(choice.next)}>
            {choice.label}
          </button>
        ))}
      </span>
    </div>
  );
}

/** Dessin d'une disposition : une case par panneau. */
function Cells({ cells: [top, bottom] }: { cells: number[] }) {
  const [width, height] = [top * 15, bottom ? 22 : 11];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
      {[top, bottom].flatMap((count, line) => Array.from({ length: count }, (_, index) => <rect key={`${line} ${index}`} x={index * 15 + 1} y={line * 11 + 1} width={13} height={9} rx={1.5} />))}
    </svg>
  );
}
