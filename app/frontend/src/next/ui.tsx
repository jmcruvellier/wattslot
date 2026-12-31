// Pièces communes des écrans du nouveau design : boutons, onglets, périodes, faits, deux volets.

import { Suspense, useContext, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { SheetSlotContext } from "../ui/sheetSlot";
import { Glyph } from "./icons";
import { PanelContext } from "./panel";
import PanelView from "./PanelView";

export function Btn({
  primary = false,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={["nx-b", "nx-btn", primary ? "nx-btn-primary" : "", className ?? ""].filter(Boolean).join(" ")}
    />
  );
}

/** Bouton sans décor : une ligne, une carte, un lien dans le texte. */
export function Plain({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={className ? `nx-b ${className}` : "nx-b"} />;
}

/** Pastille d'un nombre, comme celle de Réglages ; rien à zéro. */
export function Count({ value, title }: { value: number; title: string }) {
  return value > 0 ? (
    <b className="nx-count" title={title}>
      {value}
    </b>
  ) : null;
}

export function Tabs<K extends string>({
  label,
  tabs,
  value,
  onChange,
  compact = false,
}: {
  label: string;
  // `mark` : quelque chose à y regarder (`quiet` : sans rien d'anormal) ; `count` : la pastille, et ce qu'elle compte.
  tabs: { key: K; label: string; mark?: string | null; quiet?: boolean; count?: { value: number; title: string } }[];
  value: K;
  onChange: (key: K) => void;
  compact?: boolean; // choix secondaire, à la largeur de ses noms
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    const index = tabs.findIndex((tab) => tab.key === value);
    const move = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (move === 0) return;
    event.preventDefault();
    const next = (index + move + tabs.length) % tabs.length;
    onChange(tabs[next].key);
    list.current?.querySelectorAll("button")[next]?.focus();
  };
  return (
    <div ref={list} className={compact ? "nx-switch" : "nx-tabs"} role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          className="nx-b"
          aria-selected={tab.key === value}
          tabIndex={tab.key === value ? 0 : -1}
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
          {tab.count && <> <Count {...tab.count} /></>}
          {tab.mark && (
            <i className="nx-tab-mark" data-quiet={tab.quiet} title={tab.mark}>
              <span className="nx-sr">{tab.mark}</span>
            </i>
          )}
        </button>
      ))}
    </div>
  );
}

export interface Fact {
  label: string;
  value: ReactNode;
  help?: ReactNode;
}

export function Facts({ items }: { items: (Fact | null | false)[] }) {
  return (
    <dl className="nx-facts">
      {items.filter((item): item is Fact => Boolean(item)).map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>
            {item.value}
            {item.help && <small>{item.help}</small>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Période affichée entre deux chevrons ; le nom ouvre le choix d'une date (calendrier du
 * navigateur) ou d'une période de la liste. */
export function PeriodNav({
  label,
  previous,
  next,
  date,
  options,
}: {
  label: string;
  previous: (() => void) | null;
  next: (() => void) | null;
  date?: { value: string; min?: string; max?: string; onChange: (day: string) => void };
  options?: { value: string; items: { value: string; label: string }[]; onChange: (value: string) => void };
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const pick = () => {
    try {
      input.current?.showPicker();
    } catch {
      input.current?.focus(); // navigateur sans showPicker : la date se saisit
    }
  };
  return (
    <div className="nx-period">
      <Plain className="nx-chevron" aria-label={t("next.previous")} disabled={!previous} onClick={() => previous?.()}>
        <Glyph name="chevron-left" />
      </Plain>
      {date && (
        <span className="nx-period-name">
          <Plain onClick={pick} aria-label={t("next.choose_date", { date: label })}>
            {label} <Glyph name="down" size={16} />
          </Plain>
          <input
            ref={input}
            type="date"
            tabIndex={-1}
            aria-hidden="true"
            value={date.value}
            min={date.min}
            max={date.max}
            onChange={(event) => event.target.value && date.onChange(event.target.value)}
          />
        </span>
      )}
      {options && (
        <select
          className="nx-period-select"
          aria-label={t("next.choose_period")}
          value={options.value}
          onChange={(event) => options.onChange(event.target.value)}
        >
          {options.items.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      )}
      <Plain className="nx-chevron" aria-label={t("next.next")} disabled={!next} onClick={() => next?.()}>
        <Glyph name="chevron-right" />
      </Plain>
    </div>
  );
}

export function Message({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="nx-message" role="status">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** Éditeur de l'ancien design, ouvert à cette place au lieu d'une fenêtre. */
export function Inline({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setSlot} className="nx-former" />
      {/* L'attente d'un éditeur chargé à la demande reste sous l'emplacement : au-dessus, elle le
          détacherait, et il se recréerait sans fin. */}
      {slot && (
        <SheetSlotContext.Provider value={slot}>
          <Suspense fallback={null}>{children}</Suspense>
        </SheetSlotContext.Provider>
      )}
    </>
  );
}

/** Une fiche : dessin, nom et état, puis ses onglets sur toute la largeur. La même pour un
 * appareil, une installation ou une mesure de la maison, où qu'elle s'ouvre. */
export function FileFrame<K extends string>({
  icon,
  title,
  state,
  up,
  tabs,
  value,
  onChange,
  children,
}: {
  icon: ReactNode;
  title: string;
  state?: ReactNode;
  up?: { label: string; onClick: () => void }; // l'ensemble dont la fiche fait partie, ou la fiche de sa seule installation
  tabs: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
  children: ReactNode;
}) {
  return (
    <div className="nx-file">
      <header className="nx-file-head">
        {icon}
        <div>
          <h2>{title}</h2>
          {state && <small>{state}</small>}
        </div>
        {up && (
          <Plain className="nx-link" onClick={up.onClick}>
            {up.label} <Glyph name="chevron-right" size={16} />
          </Plain>
        )}
      </header>
      <Tabs label={title} value={value} tabs={tabs} onChange={onChange} />
      <div className="nx-tab-body">{children}</div>
    </div>
  );
}

/** Les deux volets d'un écran. `detail` : le volet de droite est le sujet (fiche choisie) ; sur
 * téléphone, c'est lui qu'on voit, avec « Retour ». Un panneau ouvert prend sa place. */
export function Split({
  left,
  right,
  detail = false,
  onBack,
  name,
  within = false,
}: {
  left: ReactNode;
  right: ReactNode;
  detail?: boolean;
  onBack?: () => void;
  name: string;
  within?: boolean; // le panneau ouvert se lit dans ``right``
}) {
  const { t } = useI18n();
  const { panel, open } = useContext(PanelContext);
  const shown = panel !== null && !within;
  return (
    <div className="nx-split" data-detail={detail || shown} data-view={name}>
      <section className="nx-pane nx-left">{left}</section>
      <section className="nx-pane nx-right" aria-label={t("next.detail")}>
        {(shown || detail) && (
          <Plain className={shown ? "nx-back" : "nx-back nx-back-phone"} onClick={() => (shown ? open(null) : onBack?.())}>
            <Glyph name="chevron-left" size={18} /> {t("next.back")}
          </Plain>
        )}
        {shown ? <PanelView panel={panel} /> : right}
      </section>
    </div>
  );
}
