// Liste déroulante des longues listes (entités, pays, services). Le nouveau design y ajoute une
// recherche dès que la liste ne se parcourt plus d'un coup d'œil ; ailleurs, c'est la liste du
// navigateur. S'emploie comme `<select>`, options comprises.

import { Children, Fragment, isValidElement, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "../i18n/I18nProvider";
import { useCards } from "./cards";
import Icon from "./Icon";

export interface Item {
  value: string;
  label: string; // texte complet, celui de l'option
  name: string;
  id: string; // identifiant de Home Assistant, écrit dessous
  group?: string; // titre de sa partie de la liste
  mark?: ReactNode; // icône devant son nom
  fallback?: boolean; // « aucun de ceux-là » : la liste s'ouvre en haut, pas sur lui
  words?: string[]; // autres mots qui le désignent, sans accents
}

interface SelectProps {
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  children: ReactNode; // des <option>
  id?: string;
  title?: string;
  disabled?: boolean;
  "aria-label"?: string;
}

/** Textes d'une liste qui a les siens ; ``title`` : en tête, sur un téléphone. */
interface Texts {
  title: string;
  search: string;
  none: string;
}

/** Au-delà, une recherche vaut mieux qu'un défilement. */
const SEARCH_FROM = 12;
/** Options montrées à la fois : une maison peut avoir des milliers d'entités. */
const SHOWN = 100;

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

const textOf = (node: ReactNode): string =>
  Children.toArray(node)
    .map((child) => (typeof child === "string" || typeof child === "number" ? String(child) : ""))
    .join("");

function itemsOf(children: ReactNode): Item[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode }>(child)) return [];
    const label = textOf(child.props.children);
    const found = /^(.+) \(([a-z_]+\.[a-z0-9_]+)\)$/.exec(label);
    return [{ value: String(child.props.value ?? label), label, name: found?.[1] ?? label, id: found?.[2] ?? "" }];
  });
}

export default function Select({ children, ...props }: SelectProps) {
  const cards = useCards();
  const items = useMemo(() => itemsOf(children), [children]);
  if (cards && items.length > SEARCH_FROM) return <SearchSelect {...props} items={items} />;
  return <select {...props}>{children}</select>;
}

const finds = (item: Item, word: string) =>
  plain(item.label).includes(word) || (item.words?.some((one) => ` ${one}`.includes(` ${word}`)) ?? false);

export function SearchSelect({
  items,
  value,
  onChange,
  id,
  title,
  disabled,
  texts,
  face,
  "aria-label": label,
}: Omit<SelectProps, "children"> & {
  items: Item[];
  texts?: Texts;
  face?: ReactNode; // à la place du champ : une ligne qui ouvre la liste
}) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null); // le champ, liste ouverte
  const current = items.find((item) => item.value === value);
  const close = (back: boolean) => {
    setAnchor(null);
    if (back) anchor?.focus();
  };
  return (
    <>
      <button
        type="button"
        id={id}
        className={face ? "select-face" : "search-select"}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={anchor !== null}
        aria-label={label}
        title={face ? undefined : (title ?? current?.label)}
        disabled={disabled}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setAnchor(event.currentTarget);
          }
        }}
      >
        {face ?? (
          <>
            {current?.mark}
            <span>{current?.name ?? value}</span>
          </>
        )}
      </button>
      {anchor &&
        createPortal(
          <Picker
            anchor={anchor}
            items={items}
            value={value}
            label={label ?? texts?.title ?? t("next.select.search")}
            texts={texts}
            onClose={close}
            onPick={(next) => {
              close(true);
              if (next !== value) onChange({ target: { value: next } });
            }}
          />,
          anchor.closest<HTMLElement>(".nx") ?? document.body,
        )}
    </>
  );
}

/** À côté du champ, dans l'écran : dessous, ou dessus s'il y a plus de place. */
function placeOf(anchor: HTMLElement, most = 440): CSSProperties {
  const box = anchor.getBoundingClientRect();
  const [width, height] = [window.innerWidth, window.innerHeight];
  if (width < 600) return { inset: 0 };
  const [below, above] = [height - box.bottom - 12, box.top - 12];
  const wide = Math.min(Math.max(box.width, 340), width - 24);
  const under = below >= 280 || below >= above;
  return {
    left: Math.max(12, Math.min(box.left, width - wide - 12)),
    width: wide,
    maxHeight: Math.min(most, under ? below : above),
    ...(under ? { top: box.bottom + 4 } : { bottom: height - box.top + 4 }),
  };
}

function Picker({
  anchor,
  items,
  value,
  label,
  texts,
  onClose,
  onPick,
}: {
  anchor: HTMLElement;
  items: Item[];
  value: string;
  label: string;
  texts?: Texts;
  onClose: (back: boolean) => void;
  onPick: (value: string) => void;
}) {
  const { t } = useI18n();
  const list = useId();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const most = texts ? 640 : 440;
  const [place, setPlace] = useState(() => placeOf(anchor, most));
  const words = plain(query).split(/\s+/).filter(Boolean);
  const matching = items.filter((item) => words.every((word) => finds(item, word)));
  // La valeur en cours reste en vue, même loin dans une très longue liste.
  const from = words.length > 0 ? 0 : Math.max(0, items.findIndex((item) => item.value === value) - SHOWN / 2);
  const shown = matching.slice(from, from + SHOWN);
  const [active, setActive] = useState(() => Math.max(0, shown.findIndex((item) => item.value === value && !item.fallback)));
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });

  // Une courte liste par familles se parcourt d'abord : sur un téléphone, le clavier la cacherait.
  const browsed = texts !== undefined && window.innerWidth < 600;
  useEffect(() => (browsed ? box : input).current?.focus({ preventScroll: true }), [browsed]);
  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !anchor.contains(event.target)) latest.current(false);
    };
    // La page défile sous la liste ouverte : elle se referme, sauf plein écran (téléphone).
    const scrolled = (event: Event) => window.innerWidth >= 600 && outside(event);
    const move = () => setPlace(placeOf(anchor, most));
    document.addEventListener("pointerdown", outside);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", move);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", move);
    };
  }, [anchor, most]);
  useEffect(() => {
    box.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const onKey = (event: KeyboardEvent) => {
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
    if (event.key in moves) {
      event.preventDefault();
      setActive(Math.max(0, Math.min(shown.length - 1, active + moves[event.key])));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown[active]) onPick(shown[active].value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    } else if (event.key === "Tab") {
      event.preventDefault();
      if (browsed) {
        // Plein écran : de la recherche à la croix, et retour.
        const close = box.current?.querySelector("button");
        (document.activeElement === input.current ? close : input.current)?.focus();
        return;
      }
      onClose(true);
    }
  };
  return (
    <div ref={box} className="select-picker" data-titled={texts !== undefined || undefined} style={place} tabIndex={-1} onKeyDown={onKey}>
      <div className="select-search">
        {texts && <h2>{texts.title}</h2>}
        {texts && <Icon name="search" size={20} />}
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-label={texts?.search ?? t("next.select.search")}
          aria-expanded="true"
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={shown[active] ? `${list}-${active}` : undefined}
          placeholder={texts?.search ?? t("next.select.search")}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
        />
        <button type="button" aria-label={t("ui.close")} onClick={() => onClose(true)}>
          <Icon name="close" size={20} />
        </button>
      </div>
      <ul id={list} role="listbox" aria-label={label}>
        {shown.map((item, index) => (
          <Fragment key={item.value}>
          {item.group !== undefined && item.group !== shown[index - 1]?.group && <li role="presentation">{item.group}</li>}
          <li
            id={`${list}-${index}`}
            role="option"
            aria-selected={item.value === value}
            data-active={index === active}
            onPointerMove={() => index !== active && setActive(index)}
            onClick={() => onPick(item.value)}
          >
            {item.mark}
            <span>{item.name}</span>
            {item.id && <small>{item.id}</small>}
            {item.mark && item.value === value && <Icon name="check" size={20} />}
          </li>
          </Fragment>
        ))}
      </ul>
      {matching.length === 0 && <p role="status">{texts?.none ?? t("next.select.none")}</p>}
      {matching.length > shown.length && <p role="status">{t("next.select.more", { count: matching.length })}</p>}
    </div>
  );
}
