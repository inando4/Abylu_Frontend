import { rescatarFoco } from './foco';
import {
  AfterViewInit,
  Directive,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnDestroy,
  Output,
  PLATFORM_ID,
  inject,
} from '@angular/core';
import { Location, isPlatformBrowser } from '@angular/common';
import { Router } from '@angular/router';
import { muelle, rubber } from './springs';

/** Sheets abiertos, del más antiguo al más reciente: Escape y Tab solo afectan al de arriba. */
const pila: SheetDirective[] = [];

/**
 * Se recargó la página con un sheet abierto: su entrada de historial sigue ahí, con su marca, pero
 * el sheet ya no (QA 40). Las marcas nuevas siguen desde ella (si volvían a empezar en 1, el sheet
 * siguiente compartía marca con la huérfana y el primer Atrás no lo cerraba).
 */
const huerfana = typeof history !== 'undefined' ? Number(history.state?.abyluSheet) || 0 : 0;
/** Marca de la entrada de historial de cada sheet (crece siempre: la de arriba es la mayor). */
let ultimaEntrada = huerfana;
/** Marca de la entrada en la que está ahora el historial (0 = ninguna de sheet). */
let marcaVista = huerfana;
/** Atrás que da la propia app (rebote de Adelante): no cuenta como el Atrás de la persona. */
let atrasPropio = false;

// Atrás desde la entrada huérfana llega a la misma pantalla sin sheet: no cambiaba nada y había que
// pulsar dos veces. Se da el Atrás que se pidió.
if (huerfana && typeof window !== 'undefined') {
  const url = location.href;
  let enHuerfana = true;
  window.addEventListener('popstate', () => {
    const marca = Number(history.state?.abyluSheet) || 0;
    const propio = atrasPropio;
    atrasPropio = false;
    const salio = enHuerfana && marca < huerfana && location.href === url && pila.length === 0;
    enHuerfana = marca === huerfana && location.href === url;
    if (salio && !propio) history.back();
  });
}

const FOCUSABLES = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Comportamiento de bottom sheet para una capa `.sheet-layer`. Solo presentación:
 * NO decide si el sheet se cierra; eso lo siguen decidiendo el `@if` y las guardas
 * del componente (p. ej. no cerrar mientras se guarda).
 *
 * Estructura esperada:
 *   <div class="sheet-layer" appSheet (sheetDismiss)="cerrar()">
 *     <div class="sheet-scrim" (click)="cerrar()"></div>
 *     <section class="sheet" data-sheet-panel tabindex="-1">
 *       <div class="sheet-head" data-sheet-handle>…</div> …
 *
 * - Entrada: sube con un muelle críticamente amortiguado en móvil; en ≥640px
 *   aparece centrado con un leve scale.
 * - Arrastre (móvil): desde `[data-sheet-handle]` sigue al dedo 1:1, con rubber-band
 *   hacia arriba. Al soltar, si se lanzó o se bajó lo suficiente, termina de bajar
 *   heredando la velocidad del dedo y emite `sheetDismiss`; si no, vuelve con un
 *   muelle (apenas rebota, porque el gesto traía inercia).
 * - Teclado: Escape emite `sheetDismiss`; Tab queda atrapado dentro del sheet;
 *   al cerrar, el foco vuelve al control que lo abrió.
 * - Atrás del sistema (Android, gesto, botón del navegador): al abrirse añade una
 *   entrada al historial con la misma URL; Atrás la consume y emite `sheetDismiss`
 *   en lugar de salir de la pantalla. Si se cierra desde la app, retira esa entrada
 *   (salvo que se esté navegando a otra pantalla).
 * - Salida: cuando el `@if` del componente lo quita, anima una copia inerte del
 *   sheet ("fantasma") para que salga en vez de desaparecer de golpe.
 */
@Directive({
  selector: '[appSheet]',
  standalone: true,
})
export class SheetDirective implements AfterViewInit, OnDestroy {

  /** El usuario pidió cerrar (gesto o Escape). El componente decide si cierra. */
  @Output() readonly sheetDismiss = new EventEmitter<void>();
  /** false: no agrega entrada al historial (Atrás no lo cierra; lo maneja quien lo abrió). */
  @Input() sheetHistorial = true;
  /** Destinos del foco al cerrar si el control que abrió la hoja ya no lo acepta (p. ej. quedó
   *  deshabilitado: «Agregar del catálogo» al llegar al tope). Sin ellos, el título de la pantalla. */
  @Input() sheetFocoAlternativo: string[] = [];

  private readonly el: HTMLElement = inject(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly router = inject(Router);
  private readonly ubicacion = inject(Location);

  /** Marca de su entrada en el historial; 0 si no tiene (o ya se consumió con Atrás). */
  private entrada = 0;
  /** URL cuando se ocupó la entrada (el router puede borrar la marca del estado). */
  private urlEntrada = '';

  private panel: HTMLElement | null = null;
  private scrim: HTMLElement | null = null;
  private host: Node | null = null;
  private disparador: HTMLElement | null = null;
  private quitar: (() => void)[] = [];

  private offset = 0;
  private arrastrando = false;
  private pointerId = -1;
  private inicioY = 0;
  private inicioOffset = 0;
  private muestras: { y: number; t: number }[] = [];

  /** Ya animó su propia salida (gesto) o se cerró por teclado: sin fantasma. */
  private sinFantasma = false;

  ngAfterViewInit(): void {
    if (!this.browser) return;

    this.panel = this.el.querySelector<HTMLElement>('[data-sheet-panel]');
    this.scrim = this.el.querySelector<HTMLElement>('.sheet-scrim');
    this.host = this.el.parentNode;

    SheetDirective.instalarRebote(this.router, this.ubicacion);
    pila.push(this);
    document.documentElement.classList.add('sheet-open');

    const activo = document.activeElement as HTMLElement | null;
    this.disparador = activo && activo !== document.body && !this.el.contains(activo) ? activo : null;
    // Foco inicial: el control marcado (el buscador del catálogo con ratón y teclado; en táctil
    // abriría el teclado en pantalla) o, si no, el panel.
    const auto = this.panel?.querySelector<HTMLElement>('[data-sheet-autofocus]');
    const usarAuto = !!auto && (auto.dataset['sheetAutofocus'] === 'siempre'
      || window.matchMedia('(hover: hover) and (pointer: fine)').matches);
    (usarAuto ? auto : this.panel)?.focus({ preventScroll: true });

    this.zone.runOutsideAngular(() => {
      this.entrar();
      this.el.querySelectorAll<HTMLElement>('[data-sheet-handle]').forEach(h => {
        this.on(h, 'pointerdown', this.alPresionar);
        this.on(h, 'pointermove', this.alMover);
        this.on(h, 'pointerup', this.alSoltar);
        this.on(h, 'pointercancel', this.alSoltar);
      });
      this.on(document, 'keydown', this.alTeclado);
      this.on(document, 'focusin', this.alEnfocar);
      this.on(window, 'popstate', this.alVolver);
    });
    if (this.sheetHistorial) this.ocuparEntrada();
  }

  ngOnDestroy(): void {
    this.quitar.forEach(fn => fn());
    if (!this.browser) return;
    this.liberarEntrada();

    const i = pila.indexOf(this);
    if (i >= 0) pila.splice(i, 1);
    if (pila.length === 0) document.documentElement.classList.remove('sheet-open');

    // Devuelve el foco al control que abrió el sheet si el foco quedó huérfano o dentro de él.
    const activo = document.activeElement;
    const huerfano = !activo || activo === document.body || !activo.isConnected || this.el.contains(activo);
    if (huerfano && this.disparador?.isConnected && (this.disparador as HTMLButtonElement).disabled) {
      // El foco caía a <body> sin anillo visible y el siguiente Tab salía de la página (QA 22).
      rescatarFoco(...this.sheetFocoAlternativo, '#contenido h1', 'main h1');
    }
    if (huerfano && this.disparador?.isConnected && !(this.disparador as HTMLButtonElement).disabled) {
      this.disparador.focus({ preventScroll: true });
      // Con teclado el foco nunca queda escondido: si el disparador quedó fuera de la vista
      // (p. ej. productos agregados encima del botón), se lleva a la vista. Con el dedo la
      // página no se mueve: no hay anillo de foco que seguir y saltar desorienta.
      if (this.disparador.matches(':focus-visible')) {
        const r = this.disparador.getBoundingClientRect();
        const barras = 120; // tab bar / barra del total
        if (r.top < 56 || r.bottom > window.innerHeight - barras) {
          this.disparador.scrollIntoView({ block: 'center' });
        }
      }
    }

    if (!this.sinFantasma && this.host?.isConnected) {
      this.animarFantasma();
    }
  }

  private get esElDeArriba(): boolean {
    return pila[pila.length - 1] === this;
  }

  // ══════════ Atrás del sistema ══════════

  private static reboteInstalado = false;
  /**
   * Un sheet cerrado desde la app deja su entrada por delante (el navegador no deja borrarla).
   * Si Adelante llega a ella sin cambiar de pantalla, no hay nada que mostrar: se vuelve atrás
   * en el acto, así Adelante «no hace nada» y el siguiente Atrás no se gasta en vacío.
   */
  private static instalarRebote(router: Router, ubicacion: Location): void {
    if (SheetDirective.reboteInstalado) return;
    SheetDirective.reboteInstalado = true;
    window.addEventListener('popstate', () => {
      const marca = Number(history.state?.abyluSheet) || 0;
      // Solo hacia adelante: los Atrás que da la propia app al cerrar sheets bajan de marca.
      const adelante = marca > marcaVista;
      marcaVista = marca;
      if (!adelante || pila.some(s => s.entrada === marca)) return;
      // Solo en la misma pantalla: volver Atrás a otra pantalla nunca rebota.
      // Sin la ruta base (en GitHub Pages la app vive bajo /Abylu_Frontend/).
      if (ubicacion.path(true) !== router.url) return;
      atrasPropio = true;
      history.back();
    });
  }

  private ocuparEntrada(): void {
    try {
      const marca = ++ultimaEntrada;
      history.pushState({ ...(history.state ?? {}), abyluSheet: marca }, '');
      marcaVista = marca;
      this.entrada = marca;
      this.urlEntrada = location.href;
    } catch { /* sin History API: Atrás se comporta como siempre */ }
  }

  /** Atrás sacó su entrada del historial: se pide cerrar como con Escape. */
  private alVolver = (): void => {
    if (!this.entrada) return;
    const actual = Number(history.state?.abyluSheet) || 0;
    if (actual >= this.entrada) return;
    this.entrada = 0;
    this.zone.run(() => this.sheetDismiss.emit());
    // El componente no lo cerró (p. ej. guardando, o pidió confirmar con otro sheet encima):
    // si sigue arriba recupera su entrada; si no, la recupera cuando se cierre el de encima.
    setTimeout(() => { if (this.el.isConnected && !this.entrada && this.esElDeArriba) this.ocuparEntrada(); });
  };

  /**
   * Cerrado desde la app: quita su entrada para que Atrás no quede «en vacío». Después,
   * el sheet que queda arriba (si lo hay y perdió la suya) vuelve a tener una.
   */
  private liberarEntrada(): void {
    const marca = this.entrada;
    this.entrada = 0;
    const reocupar = () => {
      const arriba = pila[pila.length - 1];
      if (arriba && !arriba.entrada && arriba.sheetHistorial && arriba.el.isConnected) arriba.ocuparEntrada();
    };
    if (!marca) { setTimeout(reocupar); return; }
    setTimeout(() => {
      // Si ya se navegó a otra pantalla, la entrada quedó debajo: no se toca. El router puede
      // haber reescrito el estado de la entrada (al cancelar una navegación, p. ej. con Esc en
      // «¿Salir sin guardar?»): si la URL es la misma, la entrada sigue siendo la del sheet.
      const nuestra = history.state?.abyluSheet === marca || location.href === this.urlEntrada;
      if (nuestra && !this.router.getCurrentNavigation()) {
        window.addEventListener('popstate', () => setTimeout(reocupar), { once: true });
        history.back();
      } else {
        reocupar();
      }
    });
  }

  // ══════════ Entrada ══════════

  private entrar(): void {
    const panel = this.panel;
    if (!panel) return;
    const reducido = this.movimientoReducido();

    this.scrim?.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: reducido ? 160 : 340, easing: 'ease-out' });

    if (reducido) {
      panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    } else if (this.esMovil()) {
      const m = muelle(1, 0.42);
      panel.animate(
        [{ transform: `translateY(${this.distanciaFuera(panel)}px)` }, { transform: 'translateY(0)' }],
        { duration: m.duration, easing: m.easing });
    } else {
      const m = muelle(1, 0.32);
      panel.animate(
        [{ transform: 'translateY(8px) scale(0.96)' }, { transform: 'none' }],
        { duration: m.duration, easing: m.easing });
      panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
    }
  }

  // ══════════ Arrastre ══════════

  private alPresionar = (e: Event): void => {
    const ev = e as PointerEvent;
    // Un solo dedo: si ya hay arrastre, se ignoran los demás puntos de contacto.
    if (this.arrastrando || !this.panel || !this.esMovil()) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    if ((ev.target as Element).closest('input, textarea, select, button, a')) return;

    // Arranca desde donde está AHORA (puede que la entrada no haya terminado).
    const actual = this.offsetEnPantalla();
    this.panel.getAnimations().forEach(a => a.cancel());
    this.scrim?.getAnimations().forEach(a => a.cancel());
    this.aplicar(actual);

    this.arrastrando = true;
    this.pointerId = ev.pointerId;
    this.inicioY = ev.clientY;
    this.inicioOffset = actual;
    this.muestras = [{ y: ev.clientY, t: ev.timeStamp }];
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
  };

  private alMover = (e: Event): void => {
    const ev = e as PointerEvent;
    if (!this.arrastrando || ev.pointerId !== this.pointerId || !this.panel) return;

    let y = this.inicioOffset + (ev.clientY - this.inicioY);
    if (y < 0) y = -rubber(-y, this.panel.offsetHeight);
    this.aplicar(y);

    this.muestras.push({ y: ev.clientY, t: ev.timeStamp });
    if (this.muestras.length > 6) this.muestras.shift();
  };

  private alSoltar = (e: Event): void => {
    const ev = e as PointerEvent;
    if (!this.arrastrando || ev.pointerId !== this.pointerId || !this.panel) return;
    this.arrastrando = false;

    const v = ev.type === 'pointercancel' ? 0 : this.velocidad(ev.timeStamp);
    const alto = this.panel.offsetHeight;
    // Un lanzamiento rápido basta aunque la distancia sea corta.
    if (this.offset > alto * 0.28 || (v > 0.5 && this.offset > 8)) {
      this.cerrarConGesto(v);
    } else {
      this.volver(v);
    }
  };

  private alTeclado = (e: Event): void => {
    const ev = e as KeyboardEvent;
    if (!this.esElDeArriba) return;

    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.sinFantasma = true;
      this.zone.run(() => this.sheetDismiss.emit());
      // Si el componente no lo cerró (guardando…), las salidas siguientes sí se animan.
      setTimeout(() => { if (this.el.isConnected) this.sinFantasma = false; });
      return;
    }

    if (ev.key === 'Tab') this.atraparTab(ev);
  };

  /** Mantiene el foco dentro del sheet: del último vuelve al primero y viceversa. */
  private atraparTab(ev: KeyboardEvent): void {
    const panel = this.panel;
    if (!panel) return;
    const lista = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLES))
      .filter(n => n.getClientRects().length > 0 && !n.closest('[inert]'));
    if (lista.length === 0) {
      ev.preventDefault();
      panel.focus({ preventScroll: true });
      return;
    }
    const primero = lista[0];
    const ultimo = lista[lista.length - 1];
    const activo = document.activeElement as HTMLElement | null;
    const fuera = !activo || !panel.contains(activo) || activo === panel;

    if (ev.shiftKey && (fuera || activo === primero)) {
      ev.preventDefault();
      ultimo.focus();
    } else if (!ev.shiftKey && (fuera || activo === ultimo)) {
      ev.preventDefault();
      primero.focus();
    }
  }

  /** Si el foco escapa del sheet de arriba (clic fuera, lector de pantalla), vuelve a él. */
  private alEnfocar = (e: Event): void => {
    if (!this.esElDeArriba || !this.panel) return;
    const destino = e.target as Node | null;
    if (destino && destino !== document.body && !this.el.contains(destino)) {
      this.panel.focus({ preventScroll: true });
    }
  };

  private aplicar(y: number): void {
    if (!this.panel) return;
    this.offset = y;
    this.panel.style.transform = `translateY(${y}px)`;
    if (this.scrim) {
      const alto = this.panel.offsetHeight || 1;
      this.scrim.style.opacity = String(Math.max(0, 1 - Math.max(0, y) / alto));
    }
  }

  /** px/ms (positivo hacia abajo), con las muestras de los últimos ~100 ms. */
  private velocidad(ahora: number): number {
    const recientes = this.muestras.filter(m => ahora - m.t < 100);
    const lista = recientes.length >= 2 ? recientes : this.muestras.slice(-2);
    if (lista.length < 2) return 0;
    const a = lista[0];
    const b = lista[lista.length - 1];
    const dt = b.t - a.t;
    return dt > 0 ? (b.y - a.y) / dt : 0;
  }

  private cerrarConGesto(v: number): void {
    const panel = this.panel!;
    const desde = this.offset;
    const hasta = this.distanciaFuera(panel, desde);
    const resto = Math.max(hasta - desde, 1);
    // Velocidad del dedo normalizada por lo que falta: sin costura entre gesto y animación.
    const m = muelle(1, 0.36, (Math.max(v, 0) * 1000) / resto, 0.03);
    const opacidad = this.scrim ? Number(this.scrim.style.opacity || 1) : 1;

    const anim = panel.animate(
      [{ transform: `translateY(${desde}px)` }, { transform: `translateY(${hasta}px)` }],
      { duration: m.duration, easing: m.easing, fill: 'forwards' });
    const animScrim = this.scrim?.animate([{ opacity: opacidad }, { opacity: 0 }],
      { duration: m.duration, easing: 'ease-out', fill: 'forwards' });

    anim.finished.then(() => {
      this.sinFantasma = true;
      this.zone.run(() => this.sheetDismiss.emit());
      // El componente pudo negarse a cerrar (p. ej. mientras guarda): vuelve a entrar.
      setTimeout(() => {
        if (!this.el.isConnected) return;
        this.sinFantasma = false;
        anim.cancel();
        animScrim?.cancel();
        panel.style.transform = '';
        if (this.scrim) this.scrim.style.opacity = '';
        this.offset = 0;
        this.entrar();
      });
    }).catch(() => { /* cancelada: un nuevo gesto tomó el control */ });
  }

  /** Vuelve a su sitio. El gesto traía inercia, así que el muelle rebota apenas (ζ 0.82). */
  private volver(v: number): void {
    const panel = this.panel!;
    const desde = this.offset;
    const opacidad = this.scrim ? Number(this.scrim.style.opacity || 1) : 1;
    panel.style.transform = '';
    this.offset = 0;
    const v0 = Math.abs(desde) > 1 ? (-v * 1000) / desde : 0;
    const m = muelle(0.82, 0.38, Math.max(-8, Math.min(8, v0)));
    panel.animate([{ transform: `translateY(${desde}px)` }, { transform: 'translateY(0)' }],
      { duration: m.duration, easing: m.easing });
    if (this.scrim) {
      this.scrim.style.opacity = '';
      this.scrim.animate([{ opacity: opacidad }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
    }
  }

  // ══════════ Salida ══════════

  /**
   * El `@if` ya quitó el sheet del DOM: se inserta una copia inerte (sin ids,
   * test ids ni eventos) y se anima su salida. Así cualquier cierre (Cancelar,
   * el scrim, elegir un producto, guardar) se ve igual de continuo.
   */
  private animarFantasma(): void {
    const host = this.host!;
    const fantasma = this.el.cloneNode(true) as HTMLElement;
    fantasma.setAttribute('aria-hidden', 'true');
    fantasma.setAttribute('inert', '');
    fantasma.style.pointerEvents = 'none';
    fantasma.querySelectorAll('[id], [for], [data-testid], [name]').forEach(n => {
      n.removeAttribute('id');
      n.removeAttribute('for');
      n.removeAttribute('data-testid');
      n.removeAttribute('name');
    });

    // cloneNode copia atributos, no el valor actual de los campos.
    const origen = this.el.querySelectorAll<HTMLInputElement>('input, textarea, select');
    const destino = fantasma.querySelectorAll<HTMLInputElement>('input, textarea, select');
    origen.forEach((campo, i) => { if (destino[i]) destino[i].value = campo.value; });

    host.appendChild(fantasma);

    const panel = fantasma.querySelector<HTMLElement>('[data-sheet-panel]');
    const scrim = fantasma.querySelector<HTMLElement>('.sheet-scrim');
    const reducido = this.movimientoReducido();
    const movil = this.esMovil();

    let anim: Animation | undefined;
    let duracion = reducido ? 140 : 170;
    if (panel) {
      if (reducido) {
        anim = panel.animate([{ opacity: 1 }, { opacity: 0 }],
          { duration: duracion, easing: 'ease-out', fill: 'forwards' });
      } else if (movil) {
        const desde = Math.max(0, this.offset);
        const hasta = this.distanciaFuera(panel, desde);
        const m = muelle(1, 0.34, 0, 0.03);
        duracion = m.duration;
        anim = panel.animate(
          [{ transform: `translateY(${desde}px)` }, { transform: `translateY(${hasta}px)` }],
          { duration: m.duration, easing: m.easing, fill: 'forwards' });
      } else {
        // Las salidas son más rápidas que las entradas: el sistema responde, no decide.
        anim = panel.animate(
          [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }],
          { duration: duracion, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' });
      }
    }
    scrim?.animate([{ opacity: 1 }, { opacity: 0 }],
      { duration: Math.min(duracion, 280), easing: 'ease-out', fill: 'forwards' });

    const retirar = () => fantasma.remove();
    if (anim) anim.finished.then(retirar, retirar);
    setTimeout(retirar, duracion + 250);
  }

  // ══════════ Utilidades ══════════

  /** Cuánto hay que bajar el panel (desde su reposo) para que salga entero de la pantalla. */
  private distanciaFuera(panel: HTMLElement, offsetActual = 0): number {
    const topReposo = panel.getBoundingClientRect().top - offsetActual;
    return Math.max(window.innerHeight - topReposo, panel.offsetHeight) + 24;
  }

  private offsetEnPantalla(): number {
    if (!this.panel) return 0;
    const t = getComputedStyle(this.panel).transform;
    return t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0;
  }

  private esMovil(): boolean {
    return !window.matchMedia('(min-width: 40em)').matches;
  }

  private movimientoReducido(): boolean {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private on(target: EventTarget, tipo: string, fn: EventListener): void {
    target.addEventListener(tipo, fn);
    this.quitar.push(() => target.removeEventListener(tipo, fn));
  }
}
