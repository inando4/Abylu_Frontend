import {
  AfterViewInit,
  Directive,
  ElementRef,
  EventEmitter,
  NgZone,
  OnDestroy,
  Output,
  PLATFORM_ID,
  inject,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';

/** Curva de drawer de iOS (Ionic/Vaul): arranca rápido y se posa suave. */
const EASE_SHEET = 'cubic-bezier(0.32, 0.72, 0, 1)';
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
/** Ease-out cuya pendiente inicial (~3.5× la media) permite heredar la velocidad del dedo. */
const EASE_LANZAMIENTO = 'cubic-bezier(0.2, 0.7, 0.3, 1)';

/** Cuántos sheets hay abiertos: el scroll de la página se bloquea mientras haya alguno. */
let abiertos = 0;

/** Resistencia progresiva al pasarse del límite (rubber-band de iOS). */
function rubber(exceso: number, dimension: number, c = 0.55): number {
  return (exceso * dimension * c) / (dimension + c * exceso);
}

/**
 * Comportamiento de bottom sheet para una capa `.sheet-layer`. Solo presentación:
 * NO decide si el sheet se cierra — eso lo siguen decidiendo el `@if` y las guardas
 * del componente (p. ej. no cerrar mientras se guarda).
 *
 * Estructura esperada:
 *   <div class="sheet-layer" appSheet (sheetDismiss)="cerrar()">
 *     <div class="sheet-scrim" (click)="cerrar()"></div>
 *     <section class="sheet" data-sheet-panel tabindex="-1">
 *       <div class="sheet-head" data-sheet-handle>…</div> …
 *
 * - Entrada: sube desde abajo en móvil; en ≥640px aparece centrado con un leve scale.
 * - Arrastre (móvil): desde `[data-sheet-handle]` sigue al dedo 1:1, con rubber-band
 *   hacia arriba. Al soltar, si se lanzó o se bajó lo suficiente, termina de bajar
 *   con la velocidad del dedo y emite `sheetDismiss`; si no, vuelve a su sitio.
 * - Escape emite `sheetDismiss` (sin animación: es una acción de teclado).
 * - Salida: cuando el `@if` del componente lo quita, anima una copia inerte del
 *   sheet ("fantasma") para que baje en vez de desaparecer de golpe.
 */
@Directive({
  selector: '[appSheet]',
  standalone: true,
})
export class SheetDirective implements AfterViewInit, OnDestroy {

  /** El usuario pidió cerrar (gesto o Escape). El componente decide si cierra. */
  @Output() readonly sheetDismiss = new EventEmitter<void>();

  private readonly el: HTMLElement = inject(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));

  private panel: HTMLElement | null = null;
  private scrim: HTMLElement | null = null;
  private host: Node | null = null;
  private focoPrevio: HTMLElement | null = null;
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

    abiertos++;
    document.documentElement.classList.add('sheet-open');

    this.focoPrevio = document.activeElement as HTMLElement | null;
    this.panel?.focus({ preventScroll: true });

    this.zone.runOutsideAngular(() => {
      this.entrar();
      this.el.querySelectorAll<HTMLElement>('[data-sheet-handle]').forEach(h => {
        this.on(h, 'pointerdown', this.alPresionar);
        this.on(h, 'pointermove', this.alMover);
        this.on(h, 'pointerup', this.alSoltar);
        this.on(h, 'pointercancel', this.alSoltar);
      });
      this.on(document, 'keydown', this.alTeclado);
    });
  }

  ngOnDestroy(): void {
    this.quitar.forEach(fn => fn());
    if (!this.browser) return;

    abiertos = Math.max(0, abiertos - 1);
    if (abiertos === 0) document.documentElement.classList.remove('sheet-open');

    // Devuelve el foco a quien abrió el sheet (si el foco quedó huérfano).
    const activo = document.activeElement;
    if (this.focoPrevio?.isConnected && (!activo || activo === document.body || !activo.isConnected)) {
      this.focoPrevio.focus({ preventScroll: true });
    }

    if (!this.sinFantasma && this.host?.isConnected) {
      this.animarFantasma();
    }
  }

  // ══════════ Entrada ══════════

  private entrar(): void {
    const panel = this.panel;
    if (!panel) return;
    const reducido = this.movimientoReducido();

    this.scrim?.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: reducido ? 160 : 320, easing: 'ease-out' });

    if (reducido) {
      panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    } else if (this.esMovil()) {
      panel.animate([{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }],
        { duration: 440, easing: EASE_SHEET });
    } else {
      panel.animate(
        [{ opacity: 0, transform: 'translateY(10px) scale(0.97)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, easing: EASE_OUT });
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
      this.volver();
    }
  };

  private alTeclado = (e: Event): void => {
    if ((e as KeyboardEvent).key !== 'Escape') return;
    this.sinFantasma = true;
    this.zone.run(() => this.sheetDismiss.emit());
    // Si el componente no lo cerró (guardando…), las salidas siguientes sí se animan.
    setTimeout(() => { if (this.el.isConnected) this.sinFantasma = false; });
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
    const alto = panel.offsetHeight;
    const desde = this.offset;
    const resto = Math.max(alto - desde, 1);
    // Duración tal que la pendiente inicial de la curva iguale la velocidad del dedo.
    const duracion = Math.min(340, Math.max(180, (3.5 * resto) / Math.max(v, 0.9)));
    const opacidad = this.scrim ? Number(this.scrim.style.opacity || 1) : 1;

    const anim = panel.animate(
      [{ transform: `translateY(${desde}px)` }, { transform: 'translateY(100%)' }],
      { duration: duracion, easing: EASE_LANZAMIENTO, fill: 'forwards' });
    const animScrim = this.scrim?.animate([{ opacity: opacidad }, { opacity: 0 }],
      { duration: duracion, easing: 'ease-out', fill: 'forwards' });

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

  private volver(): void {
    const panel = this.panel!;
    const desde = this.offset;
    const opacidad = this.scrim ? Number(this.scrim.style.opacity || 1) : 1;
    panel.style.transform = '';
    this.offset = 0;
    panel.animate([{ transform: `translateY(${desde}px)` }, { transform: 'translateY(0)' }],
      { duration: 380, easing: EASE_SHEET });
    if (this.scrim) {
      this.scrim.style.opacity = '';
      this.scrim.animate([{ opacity: opacidad }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
    }
  }

  // ══════════ Salida ══════════

  /**
   * El `@if` ya quitó el sheet del DOM: se inserta una copia inerte (sin ids,
   * test ids ni eventos) y se anima su salida. Así cualquier cierre — Cancelar,
   * el scrim, elegir un producto, guardar — se ve igual de continuo.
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
    const duracion = reducido ? 140 : movil ? 300 : 170;

    let anim: Animation | undefined;
    if (panel) {
      const frames: Keyframe[] = reducido
        ? [{ opacity: 1 }, { opacity: 0 }]
        : movil
          ? [{ transform: `translateY(${Math.max(0, this.offset)}px)` }, { transform: 'translateY(100%)' }]
          : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.98)' }];
      anim = panel.animate(frames, {
        duration: duracion,
        easing: movil && !reducido ? EASE_SHEET : 'ease-out',
        fill: 'forwards',
      });
    }
    scrim?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duracion, easing: 'ease-out', fill: 'forwards' });

    const retirar = () => fantasma.remove();
    if (anim) anim.finished.then(retirar, retirar);
    setTimeout(retirar, duracion + 250);
  }

  // ══════════ Utilidades ══════════

  private offsetEnPantalla(): number {
    if (!this.panel) return 0;
    const t = getComputedStyle(this.panel).transform;
    return t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0;
  }

  private esMovil(): boolean {
    return !window.matchMedia('(min-width: 640px)').matches;
  }

  private movimientoReducido(): boolean {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private on(target: EventTarget, tipo: string, fn: EventListener): void {
    target.addEventListener(tipo, fn);
    this.quitar.push(() => target.removeEventListener(tipo, fn));
  }
}
