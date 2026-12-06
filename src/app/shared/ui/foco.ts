/**
 * Tras una acción que espera al servidor, el botón pulsado puede quedar deshabilitado o
 * desaparecer y el foco cae a <body> (el teclado y el lector de pantalla pierden el sitio).
 * Si eso pasó, se lleva el foco al primer destino que exista, en orden.
 *
 * Si el destino aún no acepta el foco (p. ej. el fondo sigue inerte mientras una hoja termina
 * de cerrarse) se reintenta unas veces, en vez de dejarlo en <body>.
 */
export function rescatarFoco(...selectores: string[]): void {
  if (typeof document === 'undefined') return;
  const intentar = (quedan: number) => setTimeout(() => {
    const a = document.activeElement as HTMLElement | null;
    const perdido = !a || a === document.body || !a.isConnected
      || (a as HTMLButtonElement).disabled === true || !!a.closest('[inert]');
    if (!perdido) {
      // Foco aún dentro de una hoja: puede estar cerrándose (su animación de salida lo retiene
      // un instante). Se espera sin tocar nada; si sigue abierta, el foco es legítimo.
      if (a?.closest('.sheet-layer') && quedan > 0) intentar(quedan - 1);
      return;
    }
    for (const s of selectores) {
      const el = document.querySelector<HTMLElement>(s);
      if (el && el.isConnected && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0
          && !el.closest('[inert]')) {
        el.focus();
        if (document.activeElement === el) return;
        break;
      }
    }
    if (quedan > 0) intentar(quedan - 1);
  }, quedan === 5 ? 60 : 120);
  intentar(5);
}
