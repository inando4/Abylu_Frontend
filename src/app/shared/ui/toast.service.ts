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
  /** Ya acompañó a la usuaria a la pantalla siguiente: en el próximo cambio se retira. */
  viajo?: boolean;
}

/**
 * Avisos breves tras una acción rápida (swipe, PDF, cambio de estado). Solo
 * presentación: confirma que la app escuchó sin sacar a la usuaria de donde está.
 * Con `accion`, el aviso ofrece el siguiente paso o deshacer y dura más.
 *
 * Uno a la vez: el nuevo reemplaza al anterior (solo convive con el de una operación
 * en curso, que se cierra o se actualiza aparte). Así no se apilan tapando la pantalla. Al cambiar de pantalla se retiran los que ya se leyeron;
 * el que nació justo antes de navegar (p. ej. «borrador guardado» → detalle) acompaña
 * solo a esa pantalla: en el siguiente cambio (p. ej. «Editar») también se retira.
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
    inject(Router).events.pipe(filter(e => e instanceof NavigationEnd)).subscribe(() => {
      const limite = Date.now() - 1500;
      // Un aviso con botón («Marcar enviada», «Deshacer», «Reintentar») habla de la pantalla que
      // se deja: nunca viaja a la siguiente, donde taparía otros controles sin contexto.
      const fuera = this.toasts().filter(t => !t.enCurso && (t.viajo || t.accion || t.creado < limite));
      fuera.forEach(t => this.cerrar(t.id));
      this.toasts.update(l => l.map(t => t.enCurso ? t : { ...t, viajo: true }));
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

  /** Toca el botón del aviso: lo cierra y ejecuta la acción. */
  ejecutar(t: Toast): void {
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
