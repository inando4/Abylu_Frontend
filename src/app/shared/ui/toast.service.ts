import { Injectable, inject, signal } from '@angular/core';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { filter } from 'rxjs/operators';

export type TipoToast = 'ok' | 'error' | 'info';

/**
 * Nombre acortado para un aviso: con uno de 120 caracteres, el recorte a 3 líneas se comía justo
 * lo que pasó («…pasó a Desactivados», QA 34). Corta en un espacio si lo hay cerca.
 */
export function recortar(texto: string, max = 48): string {
  const t = (texto ?? '').trim();
  if (t.length <= max) return t;
  const corte = t.lastIndexOf(' ', max - 1);
  return (corte > max * 0.6 ? t.slice(0, corte) : t.slice(0, max - 1)).replace(/[\s,.;:–-]+$/, '') + '…';
}

/** Botón dentro del aviso («Deshacer», «Marcar como enviada»). */
export interface AccionToast {
  etiqueta: string;
  ejecutar: () => void;
}

export interface Toast {
  id: number;
  texto: string;
  tipo: TipoToast;
  /** true mientras dura una operación (spinner). */
  enCurso?: boolean;
  accion?: AccionToast;
  /** Momento en que apareció (para retirarlo al cambiar de pantalla). */
  creado: number;
}

/**
 * Avisos breves tras una acción rápida (swipe, PDF, cambio de estado). Solo
 * presentación: confirma que la app escuchó sin sacar a la usuaria de donde está.
 * Con `accion`, el aviso ofrece el siguiente paso o deshacer y dura más.
 *
 * Uno a la vez: el nuevo reemplaza al anterior (solo convive con el de una operación
 * en curso, que se cierra o se actualiza aparte). Así no se apilan tapando la pantalla.
 * Quien guarda y navega muestra el aviso en `navigate().then(...)`, para que llegue con la
 * pantalla nueva; en el siguiente cambio de pantalla se retira.
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly toasts = signal<Toast[]>([]);
  private siguiente = 1;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  /** Cuándo se cierra cada aviso (para pausarlo y reanudarlo con el tiempo que le quedaba). */
  private fin = new Map<number, number>();
  private pausados = new Map<number, number>();

  constructor() {
    // Al cambiar de pantalla se retira todo aviso que ya existía cuando empezó la navegación:
    // habla de la pantalla que se deja. Los que nacen durante el cambio (p. ej. «Tu cotización
    // a medias quedó guardada», o los que se muestran en `navigate().then`) sí se quedan.
    let inicio = 0;
    inject(Router).events.pipe(filter(e => e instanceof NavigationStart || e instanceof NavigationEnd)).subscribe(e => {
      if (e instanceof NavigationStart) { inicio = Date.now(); return; }
      this.toasts().filter(t => !t.enCurso && t.creado < inicio).forEach(t => this.cerrar(t.id));
    });
  }

  mostrar(texto: string, tipo: TipoToast = 'ok', ms = 2600, accion?: AccionToast): number {
    const id = this.siguiente++;
    this.reemplazar({ id, texto, tipo, accion, creado: Date.now() });
    this.programar(id, accion ? Math.max(ms, 6000) : ms);
    return id;
  }

  /** Aviso persistente con spinner; se cierra con `actualizar` o `cerrar`. */
  enCurso(texto: string): number {
    const id = this.siguiente++;
    this.reemplazar({ id, texto, tipo: 'info', enCurso: true, creado: Date.now() });
    return id;
  }

  actualizar(id: number, texto: string, tipo: TipoToast = 'ok', ms = 2400, accion?: AccionToast): void {
    this.toasts.update(l => l.map(t => t.id === id ? { id, texto, tipo, accion, creado: Date.now() } : t));
    this.programar(id, accion ? Math.max(ms, 6000) : ms);
  }

  /** Avisos cuya acción ya se ejecutó. */
  private ejecutados = new WeakSet<Toast>();

  /**
   * Toca el botón del aviso: lo cierra y ejecuta la acción, una sola vez. Mientras el aviso se
   * va, un segundo clic inmediato volvía a ejecutarla: «Deshacer» devolvía la línea dos veces
   * (QA 32).
   */
  ejecutar(t: Toast): void {
    if (this.ejecutados.has(t)) return;
    this.ejecutados.add(t);
    this.cerrar(t.id);
    t.accion?.ejecutar();
  }

  /**
   * Con el foco o el puntero encima, el aviso no se va: quien va a pulsar «Deshacer» con el
   * teclado (o lo está leyendo) no lo pierde a mitad de camino.
   */
  pausar(id: number): void {
    if (!this.timers.has(id) || this.pausados.has(id)) return;
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.pausados.set(id, Math.max(0, (this.fin.get(id) ?? Date.now()) - Date.now()));
  }

  reanudar(id: number): void {
    const resto = this.pausados.get(id);
    if (resto === undefined) return;
    this.pausados.delete(id);
    if (this.toasts().some(t => t.id === id)) this.programar(id, Math.max(resto, 3000));
  }

  cerrar(id: number): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.fin.delete(id);
    this.pausados.delete(id);
    this.toasts.update(l => l.filter(t => t.id !== id));
  }

  private reemplazar(nuevo: Toast): void {
    const enCurso = this.toasts().filter(t => t.enCurso).slice(-1);
    for (const t of this.toasts()) {
      if (!t.enCurso) {
        clearTimeout(this.timers.get(t.id));
        this.timers.delete(t.id); this.fin.delete(t.id); this.pausados.delete(t.id);
      }
    }
    this.toasts.set([...enCurso, nuevo]);
  }

  private programar(id: number, ms: number): void {
    clearTimeout(this.timers.get(id));
    this.pausados.delete(id);
    this.fin.set(id, Date.now() + ms);
    this.timers.set(id, setTimeout(() => this.cerrar(id), ms));
  }
}
