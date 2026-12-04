import { Injectable, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';

export type TipoToast = 'ok' | 'error' | 'info';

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
 * Como mucho dos a la vez. Al cambiar de pantalla se retiran los que ya se leyeron;
 * se queda el que nació justo antes de navegar (p. ej. «borrador guardado» → detalle).
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly toasts = signal<Toast[]>([]);
  private siguiente = 1;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor() {
    inject(Router).events.pipe(filter(e => e instanceof NavigationEnd)).subscribe(() => {
      const limite = Date.now() - 1500;
      this.toasts().filter(t => t.creado < limite && !t.enCurso).forEach(t => this.cerrar(t.id));
    });
  }

  mostrar(texto: string, tipo: TipoToast = 'ok', ms = 2600, accion?: AccionToast): number {
    const id = this.siguiente++;
    this.toasts.update(l => [...l.slice(-1), { id, texto, tipo, accion, creado: Date.now() }]);
    this.programar(id, accion ? Math.max(ms, 6000) : ms);
    return id;
  }

  /** Aviso persistente con spinner; se cierra con `actualizar` o `cerrar`. */
  enCurso(texto: string): number {
    const id = this.siguiente++;
    this.toasts.update(l => [...l.slice(-1), { id, texto, tipo: 'info', enCurso: true, creado: Date.now() }]);
    return id;
  }

  actualizar(id: number, texto: string, tipo: TipoToast = 'ok', ms = 2400, accion?: AccionToast): void {
    this.toasts.update(l => l.map(t => t.id === id ? { id, texto, tipo, accion, creado: Date.now() } : t));
    this.programar(id, accion ? Math.max(ms, 6000) : ms);
  }

  /** Toca el botón del aviso: lo cierra y ejecuta la acción. */
  ejecutar(t: Toast): void {
    this.cerrar(t.id);
    t.accion?.ejecutar();
  }

  cerrar(id: number): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.toasts.update(l => l.filter(t => t.id !== id));
  }

  private programar(id: number, ms: number): void {
    clearTimeout(this.timers.get(id));
    this.timers.set(id, setTimeout(() => this.cerrar(id), ms));
  }
}
