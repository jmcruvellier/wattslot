// Choix unique parmi quelques options : une liste déroulante dans l'ancien design, des cartes
// avec leur explication dans le nouveau. L'option choisie y est marquée.

import { useId, type ReactNode } from "react";

import { useCards } from "./cards";

export interface ChoiceOption<K extends string> {
  value: K;
  label: string;
  hint?: string;
}

export default function Choices<K extends string>({
  label,
  value,
  options,
  onChange,
  children,
}: {
  label: string;
  value: K;
  options: ChoiceOption<K>[];
  onChange: (value: K) => void;
  children?: ReactNode; // explication du choix fait, sous la liste ; les cartes ont la leur
}) {
  const name = useId();
  const cards = useCards();
  if (!cards) {
    return (
      <>
        <label>
          {label}{" "}
          <select value={value} onChange={(event) => onChange(event.target.value as K)}>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {children}
      </>
    );
  }
  return (
    <fieldset className="choice-cards">
      <legend>{label}</legend>
      {options.map((option) => (
        <label key={option.value} className="choice-card">
          <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)} />
          <span>
            <b>{option.label}</b>
            {option.hint && <small>{option.hint}</small>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
