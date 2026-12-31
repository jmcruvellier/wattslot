// Une forme du dessin qui se touche comme un bouton, au doigt, à la souris ou au clavier.

import type { KeyboardEvent } from "react";

export const press = (run: () => void) => ({
  role: "button",
  tabIndex: 0,
  onClick: run,
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    run();
  },
});
