import {
  AfterViewInit,
  Directive,
  ElementRef,
  Input,
  NgZone,
  OnDestroy,
  PLATFORM_ID,
  inject,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { movimientoReducido, muelle, proyectar, rubber } from './springs';

/** Solo una fila abierta a la vez, como en Mail. */
let filaAbierta: SwipeRowDirective | null = null;

/**
 * Fila con acciones al deslizar hacia la izquierda (estilo iOS). Solo presentación:
 * las acciones son botones normales del componente; esto solo las revela.
 *
 * Estructura:
 *   <div class="swipe-row" appSwipeRow #sw="swipeRow">
 *     <div class="swipe-actions" data-swipe-actions> …botones… </div>
 *     <div class="swipe-fg" data-swipe-fg> …contenido + botón «⋯» (sw.toggle())… </div>
 *   </div>
 *
 * - Táctil: tras ~10 px se decide el eje; si es horizontal la fila sigue al dedo
 *   1:1 (con rubber-band en los bordes) y al soltar proyecta la inercia para decidir
 *   si queda abierta o vuelve, heredando la velocidad del dedo.
 * - Ratón y teclado: el botón «⋯» llama a `toggle()`; al abrir, el foco pasa a la
 *   primera acción y Escape cierra devolviendo el foco.
 * - Abierta: tocar fuera, arrastrar en vertical, la rueda o Escape la cierran.
 * - Cerrada, las acciones quedan `inert` y ocultas: no se enfocan ni se anuncian.
 */
@Directive({
  selector: '[appSwipeRow]',
  exportAs: 'swipeRow',
  standalone: true,
})
export class SwipeRowDirective implements AfterViewInit, OnDestroy {

  /** Desactiva el gesto (p. ej. en desktop, donde hay vista previa). */
  @Input() swipeDisabled = false;

  private readonly el: HTMLElement = inject(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));

  private fg: HTMLElement | null = null;
  private acciones: HTMLElement | null = null;
  private quitar: (() => void)[] = [];
  private quitarAbierta: (() => void)[] = [];

  private x = 0;
  private fase: 'nada' | 'pendiente' | 'arrastre' = 'nada';
  private pointerId = -1;
  private inicio = { x: 0, y: 0 };
  private base = 0;
  private muestras: { x: number; t: number }[] = [];
  private suprimirClick = false;
  private disparador: HTMLElement | null = null;

  abierta = false;

  ngAfterViewInit(): void {
    if (!this.browser) return;
    this.fg = this.el.querySelector<HTMLElement>('[data-swipe-fg]');
    this.acciones = this.el.querySelector<HTMLElement>('[data-swipe-actions]');
    this.setActiva(false);
    if (!this.fg) return;

    this.zone.runOutsideAngular(() => {
      const fg = this.fg!;
      this.on(fg, 'pointerdown', this.alPresionar);
      this.on(fg, 'pointermove', this.alMover);
      this.on(fg, 'pointerup', this.alSoltar);
      this.on(fg, 'pointercancel', this.alSoltar);
      // Fase de captura: un arrastre o el toque que cierra no deben navegar.
      this.on(fg, 'click', this.alClick, true);
      if (this.acciones) this.on(this.acciones, 'keydown', this.alTabEnAcciones);
    });
  }

  /**
   * Las acciones van antes que la fila en el DOM: sin esto, Tab desde la última acción
   * volvería a la misma fila. Shift+Tab desde la primera regresa al «⋯»; Tab desde la
   * última sigue con lo que viene después de la fila.
   */
  private alTabEnAcciones = (e: Event): void => {
    const ev = e as KeyboardEvent;
    if (ev.key !== 'Tab' || !this.acciones) return;
    const botones = Array.from(this.acciones.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]'));
    const i = botones.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    if (ev.shiftKey && i === 0) {
      ev.preventDefault();
      this.zone.run(() => this.cerrar(true));
    } else if (!ev.shiftKey && i === botones.length - 1) {
      ev.preventDefault();
      const siguiente = this.siguienteEnfocable();
      this.zone.run(() => this.cerrar(!siguiente));
      siguiente?.focus();
    }
  };

  private siguienteEnfocable(): HTMLElement | null {
    const todos = Array.from(document.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
    return todos.find(n => !this.el.contains(n)
      && (this.el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)
      && !n.closest('[inert]') && n.getClientRects().length > 0) ?? null;
  }

  ngOnDestroy(): void {
    this.quitar.forEach(fn => fn());
    this.quitarAbierta.forEach(fn => fn());
    if (filaAbierta === this) filaAbierta = null;
  }

  // ══════════ API (botón «⋯», acciones) ══════════

  toggle(evento?: Event): void {
    const boton = (evento?.currentTarget as HTMLElement | undefined) ?? null;
    if (this.abierta) {
      this.cerrar();
    } else {
      this.disparador = boton;
      this.abrir(true);
    }
  }

  abrir(enfocar = false): void {
    if (!this.fg || !this.acciones) return;
    if (filaAbierta && filaAbierta !== this) filaAbierta.cerrar();
    filaAbierta = this;
    this.abierta = true;
    this.setActiva(true);
    this.animarA(-this.ancho, 0);
    this.escucharFuera();
    if (enfocar) {
      const primera = this.acciones.querySelector<HTMLElement>('button:not([disabled])');
      primera?.focus({ preventScroll: true });
    }
  }

  cerrar(devolverFoco = false): void {
    if (!this.fg) return;
    const habiaFoco = this.acciones?.contains(document.activeElement) ?? false;
    this.abierta = false;
    if (filaAbierta === this) filaAbierta = null;
    this.quitarAbierta.forEach(fn => fn());
    this.quitarAbierta = [];
    // Inerte ya, no al terminar la animación: en ese rato Shift+Tab entraba en «Desactivar» y,
    // al quedar inerte, el foco caía a <body> (QA 29). Sigue visible mientras se pliega.
    if (this.acciones) { this.acciones.inert = true; this.acciones.setAttribute('aria-hidden', 'true'); }
    this.animarA(0, 0, () => { if (!this.abierta) this.setActiva(false); });
    // El foco estaba en una acción (ya inerte): vuelve a «⋯» o, si se abrió con el dedo, a la fila.
    const destino = this.disparador?.isConnected ? this.disparador
      : habiaFoco ? this.fg.querySelector<HTMLElement>('button:not([disabled]), a[href]') : null;
    if ((devolverFoco || habiaFoco) && destino) destino.focus({ preventScroll: true });
  }

  // ══════════ Gesto ══════════

  private alPresionar = (e: Event): void => {
    const ev = e as PointerEvent;
    // Cada pulsación empieza limpia: un arrastre anterior sin `click` no debe tragarse este toque.
    this.suprimirClick = false;
    if (this.swipeDisabled || ev.pointerType === 'mouse' || this.fase !== 'nada' || !this.fg) return;
    // Arranca desde donde está la fila AHORA (puede estar animándose).
    const actual = this.offsetEnPantalla();
    this.fg.getAnimations().forEach(a => a.cancel());
    this.aplicar(actual);
    this.base = actual;
    this.fase = 'pendiente';
    this.pointerId = ev.pointerId;
    this.inicio = { x: ev.clientX, y: ev.clientY };
    this.muestras = [{ x: ev.clientX, t: ev.timeStamp }];
  };

  private alMover = (e: Event): void => {
    const ev = e as PointerEvent;
    if (ev.pointerId !== this.pointerId || !this.fg) return;
    const dx = ev.clientX - this.inicio.x;
    const dy = ev.clientY - this.inicio.y;

    if (this.fase === 'pendiente') {
      if (Math.hypot(dx, dy) < 10) return;
      // Histéresis: solo se toma el gesto si es claramente horizontal.
      if (Math.abs(dx) > Math.abs(dy) * 1.2 && (dx < 0 || this.base < 0)) {
        this.fase = 'arrastre';
        this.fg.setPointerCapture(ev.pointerId);
        this.setActiva(true);
        if (filaAbierta && filaAbierta !== this) filaAbierta.cerrar();
        this.inicio = { x: ev.clientX, y: ev.clientY };
      } else {
        // Gesto vertical: es scroll. Si la fila estaba abierta, se cierra (como en Mail).
        this.fase = 'nada';
        if (this.abierta) this.cerrar();
        return;
      }
    }
    if (this.fase !== 'arrastre') return;

    const ancho = this.ancho;
    let x = this.base + (ev.clientX - this.inicio.x);
    if (x > 0) x = rubber(x, this.el.offsetWidth);
    else if (x < -ancho) x = -ancho - rubber(-ancho - x, this.el.offsetWidth);
    this.aplicar(x);

    this.muestras.push({ x: ev.clientX, t: ev.timeStamp });
    if (this.muestras.length > 6) this.muestras.shift();
  };

  private alSoltar = (e: Event): void => {
    const ev = e as PointerEvent;
    if (ev.pointerId !== this.pointerId) return;
    const fase = this.fase;
    this.fase = 'nada';
    this.pointerId = -1;

    if (fase === 'arrastre') {
      this.suprimirClick = true;
      const v = ev.type === 'pointercancel' ? 0 : this.velocidad(ev.timeStamp);
      const destino = this.x + proyectar(v);
      if (destino < -this.ancho / 2) {
        if (filaAbierta && filaAbierta !== this) filaAbierta.cerrar();
        filaAbierta = this;
        this.abierta = true;
        this.escucharFuera();
        this.animarA(-this.ancho, v);
      } else {
        this.abierta = false;
        if (filaAbierta === this) filaAbierta = null;
        this.quitarAbierta.forEach(fn => fn());
        this.quitarAbierta = [];
        this.animarA(0, v, () => { if (!this.abierta) this.setActiva(false); });
      }
    } else if (fase === 'pendiente' && this.abierta) {
      // Tocar la fila abierta solo la cierra (no navega).
      this.suprimirClick = true;
      this.cerrar();
    }
  };

  private alClick = (e: Event): void => {
    if (this.suprimirClick) {
      e.preventDefault();
      e.stopPropagation();
      this.suprimirClick = false;
    }
  };

  /** Mientras está abierta: tocar fuera, la rueda o Escape la cierran. */
  private escucharFuera(): void {
    if (this.quitarAbierta.length) return;
    this.zone.runOutsideAngular(() => {
      const fuera = (e: Event) => {
        if (!this.el.contains(e.target as Node)) this.cerrar();
      };
      const tecla = (e: Event) => {
        if ((e as KeyboardEvent).key === 'Escape') this.cerrar(true);
      };
      // Desplazarse con la rueda la cierra; con el dedo ya la cerró el pointerdown de fuera
      // (o el arrastre vertical sobre la propia fila). Un scroll programático no la cierra.
      const rueda = () => this.cerrar();
      document.addEventListener('pointerdown', fuera, true);
      document.addEventListener('keydown', tecla);
      window.addEventListener('wheel', rueda, { passive: true });
      this.quitarAbierta.push(
        () => document.removeEventListener('pointerdown', fuera, true),
        () => document.removeEventListener('keydown', tecla),
        () => window.removeEventListener('wheel', rueda),
      );
    });
  }

  // ══════════ Animación ══════════

  private animarA(destino: number, v: number, alTerminar?: () => void): void {
    const fg = this.fg;
    if (!fg) return;
    const desde = this.offsetEnPantalla();
    fg.getAnimations().forEach(a => a.cancel());
    this.aplicar(destino);
    // «Reducir movimiento»: la fila salta a su sitio, sin deslizarse.
    if (Math.abs(destino - desde) < 0.5 || movimientoReducido()) {
      alTerminar?.();
      return;
    }
    let opciones: KeyframeAnimationOptions;
    {
      // Velocidad del dedo normalizada por lo que falta: sin costura gesto → animación.
      const v0 = (v * 1000) / (destino - desde);
      // Al abrir tras un lanzamiento, un leve rebote (había inercia); al cerrar, sin rebote.
      const m = destino !== 0 && Math.abs(v) > 0.3
        ? muelle(0.86, 0.34, Math.max(-12, Math.min(12, v0)))
        : muelle(1, 0.32, Math.max(-12, Math.min(12, v0)));
      opciones = { duration: m.duration, easing: m.easing };
    }
    const anim = fg.animate(
      [{ transform: `translateX(${desde}px)` }, { transform: `translateX(${destino}px)` }], opciones);
    anim.finished.then(() => alTerminar?.()).catch(() => { /* interrumpida por otro gesto */ });
  }

  private aplicar(x: number): void {
    this.x = x;
    if (this.fg) this.fg.style.transform = x === 0 ? '' : `translateX(${x}px)`;
  }

  private setActiva(activa: boolean): void {
    this.el.classList.toggle('is-open', activa);
    if (this.acciones) {
      this.acciones.inert = !activa;
      if (activa) this.acciones.removeAttribute('aria-hidden');
      else this.acciones.setAttribute('aria-hidden', 'true');
    }
  }

  private get ancho(): number {
    return this.acciones?.offsetWidth ?? 0;
  }

  /** px/ms con las muestras de los últimos ~100 ms (negativo = hacia la izquierda). */
  private velocidad(ahora: number): number {
    const recientes = this.muestras.filter(m => ahora - m.t < 100);
    const lista = recientes.length >= 2 ? recientes : this.muestras.slice(-2);
    if (lista.length < 2) return 0;
    const a = lista[0];
    const b = lista[lista.length - 1];
    const dt = b.t - a.t;
    return dt > 0 ? (b.x - a.x) / dt : 0;
  }

  private offsetEnPantalla(): number {
    if (!this.fg) return 0;
    const t = getComputedStyle(this.fg).transform;
    return t && t !== 'none' ? new DOMMatrixReadOnly(t).m41 : 0;
  }

  private on(target: EventTarget, tipo: string, fn: EventListener, captura = false): void {
    target.addEventListener(tipo, fn, captura);
    this.quitar.push(() => target.removeEventListener(tipo, fn, captura));
  }
}
