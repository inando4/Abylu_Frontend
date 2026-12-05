/**
 * Tras una acción que espera al servidor, el botón pulsado puede quedar deshabilitado o
 * desaparecer y el foco cae a <body> (el teclado y el lector de pantalla pierden el sitio).
 * Si eso pasó, se lleva el foco al primer destino que exista, en orden.
 */
export function rescatarFoco(...selectores: string[]): void {
  if (typeof document === 'undefined') return;
  setTimeout(() => {
    const a = document.activeElement as HTMLElement | null;
    const perdido = !a || a === document.body || !a.isConnected
      || (a as HTMLButtonElement).disabled === true;
    if (!perdido) return;
    for (const s of selectores) {
      const el = document.querySelector<HTMLElement>(s);
      if (el && el.isConnected && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0) {
        el.focus();
        return;
      }
    }
  }, 60);
}
