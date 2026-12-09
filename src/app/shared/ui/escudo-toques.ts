/**
 * Toques fantasma entre capas (QA 36). En el móvil las hojas ponen sus botones justo donde estaban
 * los de la barra fija: un doble toque rápido en «Generar PDF» confirmaba el diálogo sin verlo, en
 * «Listo» abría «Generar PDF», en «Cancelar» guardaba un borrador y en «Agregar del catálogo»
 * agregaba un producto que nadie eligió.
 *
 * Regla: un toque que cae casi en el mismo sitio que el anterior (< 40 px, < 700 ms) pero en otra
 * capa (fuera de las hojas ↔ dentro de una, o de una hoja a otra) es el mismo dedo repitiendo, no
 * una decisión: se descarta. Solo con el dedo (o un doble clic): un clic de ratón tras otro es
 * siempre deliberado. Los toques dentro de una misma capa (−/+ seguidos, elegir varios productos
 * del catálogo) y el teclado (detail 0) no se tocan.
 */
const DISTANCIA = 40;
const VENTANA_MS = 700;

let instalado = false;

export function instalarEscudoToques(): void {
  if (instalado || typeof document === 'undefined') return;
  instalado = true;
  let ultimo: { x: number; y: number; t: number; capa: Element | null } | null = null;
  let tipo = '';
  document.addEventListener('pointerdown', (e: PointerEvent) => { tipo = e.pointerType; }, true);

  document.addEventListener('click', (e: MouseEvent) => {
    if (!e.isTrusted || e.detail === 0) return;
    const ahora = performance.now();
    const capa = e.target instanceof Element ? e.target.closest('.sheet-layer') : null;
    const previo = ultimo;
    const dedo = tipo === 'touch' || tipo === 'pen' || e.detail > 1;
    if (dedo && previo && ahora - previo.t < VENTANA_MS && capa !== previo.capa
      && Math.hypot(e.clientX - previo.x, e.clientY - previo.y) < DISTANCIA) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    ultimo = { x: e.clientX, y: e.clientY, t: ahora, capa };
  }, true);
}
