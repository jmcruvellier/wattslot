// Modifications non enregistrées : chaque formulaire modifié se déclare ici, le temps qu'il
// l'est. Le nouveau design les consulte avant de quitter la page (next/leave.tsx) ; l'ancien ne
// demande rien, comme avant.

/** Enregistre le formulaire ; faux s'il a été refusé ou s'il attend encore une réponse. */
export type SaveForm = () => Promise<boolean>;

export interface Form {
  readonly save: SaveForm | null;
}

const forms = new Set<Form>();

/** Déclare un formulaire modifié ; rend de quoi le retirer. */
export function register(form: Form): () => void {
  forms.add(form);
  return () => {
    forms.delete(form);
  };
}

export const hasUnsaved = (): boolean => forms.size > 0;

export const canSave = (): boolean => [...forms].every((form) => form.save !== null);

/** Enregistre les formulaires l'un après l'autre ; s'arrête au premier refus. Un enregistrement
 * peut en modifier un autre (appareil ajouté à la première maison) : il est pris à son tour. */
export async function saveUnsaved(): Promise<boolean> {
  const done = new Set<Form>();
  for (;;) {
    const form = [...forms].find((item) => !done.has(item));
    if (!form) return true;
    done.add(form);
    if (!form.save || !(await form.save())) return false;
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  }
}
