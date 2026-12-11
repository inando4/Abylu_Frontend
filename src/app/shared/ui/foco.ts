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
        // Un título sin tabindex no acepta el foco: se le da uno solo programático.
        // Igual un aviso (p. ej. «Llegaste al máximo de 8»): se lee al recibir el foco.
        if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
        el.focus();
        if (document.activeElement === el) return;
        break;
      }
    }
    if (quedan > 0) intentar(quedan - 1);
  }, quedan === 5 ? 60 : 120);
  intentar(5);
}

/**
 * Un botón como «Reintentar» desaparece cuando llega la respuesta, que puede tardar más de lo
 * que espera `rescatarFoco`. Se vigila un rato: si el botón ya no está y el foco cayó a <body>,
 * pasa al primer destino (por defecto, el título de la pantalla). Si el foco se fue a otro
 * sitio, no se toca.
 */
export function vigilarFoco(boton: EventTarget | null, ...selectores: string[]): void {
  if (typeof document === 'undefined' || !(boton instanceof HTMLElement)) return;
  const destinos = selectores.length ? selectores : ['#contenido h1', 'main h1', 'h1'];
  const inicio = Date.now();
  const revisar = () => {
    const a = document.activeElement as HTMLElement | null;
    const perdido = !a || a === document.body || !a.isConnected;
    if (perdido && !boton.isConnected) { rescatarFoco(...destinos); return; }
    if (!perdido && a !== boton) return;
    if (Date.now() - inicio < 20000) setTimeout(revisar, 150);
  };
  setTimeout(revisar, 50);
}

/**
 * Tras una acción que falló (p. ej. «Aceptó» sin red): el foco vuelve al control que la lanzó,
 * para reintentar desde ahí. Si ya no está (la cotización cambió) o no se puede usar, va al
 * primer destino alternativo. Mientras el fondo sigue inerte (la confirmación termina de
 * cerrarse) se espera un poco.
 */
export function devolverFoco(origen: Element | null, ...alternativas: string[]): void {
  if (typeof document === 'undefined') return;
  const original = origen instanceof HTMLElement && origen !== document.body ? origen : null;
  // Mientras la acción está en curso el botón suele volver a crearse (spinner): si el original
  // ya no está, se busca el que lo sustituye (misma etiqueta, aria-label, testid o texto).
  const firma = original && {
    tag: original.tagName, label: original.getAttribute('aria-label'),
    testid: original.getAttribute('data-testid'), texto: original.textContent?.trim() ?? '',
  };
  const sustituto = (): HTMLElement | null => {
    if (!firma) return null;
    return [...document.querySelectorAll<HTMLElement>(firma.tag)].find(c =>
      c.getAttribute('aria-label') === firma.label && c.getAttribute('data-testid') === firma.testid
      && (firma.label || firma.testid || (firma.texto && c.textContent?.trim() === firma.texto))) ?? null;
  };
  const intentar = (quedan: number) => setTimeout(() => {
    const el = original?.isConnected ? original : sustituto();
    const usable = !!el && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0;
    if (usable && !el!.closest('[inert]')) {
      el!.focus();
      if (document.activeElement === el) {
        // La respuesta puede cambiar la pantalla en el siguiente pintado (p. ej. la cotización ya
        // había cambiado en otra pestaña) y quitar el botón recién enfocado: el foco caía a <body>
        // (QA 29). Se comprueba después y, si se perdió, se busca sustituto o alternativa.
        setTimeout(() => {
          const a = document.activeElement;
          if (!el!.isConnected && (!a || a === document.body)) intentar(Math.min(quedan, 6));
        }, 150);
        return;
      }
    }
    if ((usable || (firma && quedan > 6)) && quedan > 0) { intentar(quedan - 1); return; }
    rescatarFoco(...alternativas);
  }, quedan === 8 ? 0 : 100);
  intentar(8);
}
