import { Injectable, signal } from '@angular/core';

export type TipoToast = 'ok' | 'error' | 'info';

export interface Toast {
  id: number;
  texto: string;
  tipo: TipoToast;
  /** true mientras dura una operación (spinner). */
  enCurso?: boolean;
}

/**
 * Avisos breves tras una acción rápida (swipe, PDF, cambio de estado). Solo
 * presentación: confirma que la app escuchó sin sacar a la usuaria de donde está.
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly toasts = signal<Toast[]>([]);
  private siguiente = 1;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  mostrar(texto: string, tipo: TipoToast = 'ok', ms = 2600): number {
    const id = this.siguiente++;
    this.toasts.update(l => [...l.slice(-2), { id, texto, tipo }]);
    this.programar(id, ms);
    return id;
  }

  /** Aviso persistente con spinner; se cierra con `actualizar` o `cerrar`. */
  enCurso(texto: string): number {
    const id = this.siguiente++;
    this.toasts.update(l => [...l.slice(-2), { id, texto, tipo: 'info', enCurso: true }]);
    return id;
  }

  actualizar(id: number, texto: string, tipo: TipoToast = 'ok', ms = 2400): void {
    this.toasts.update(l => l.map(t => t.id === id ? { id, texto, tipo } : t));
    this.programar(id, ms);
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
