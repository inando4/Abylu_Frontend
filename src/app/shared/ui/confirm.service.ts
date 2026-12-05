import { Injectable, signal } from '@angular/core';

export interface OpcionesConfirmacion {
  titulo: string;
  texto?: string;
  /** Texto del botón principal («Sí, aceptó»). */
  confirmar: string;
  cancelar?: string;
  /** Color del botón principal y del icono. */
  tono?: 'ok' | 'peligro' | 'aviso';
  /** Filas de contexto (cotización, total…) para confirmar sabiendo qué se toca. */
  detalle?: { etiqueta: string; valor: string }[];
  /**
   * false: el diálogo no ocupa una entrada del historial. Para confirmar una navegación que
   * pidió la app (un enlace): si se acepta, el router agrega la suya y no debe quedar debajo
   * una entrada huérfana que haga falta «gastar» con Atrás.
   */
  historial?: boolean;
}

interface Pendiente extends OpcionesConfirmacion {
  resolver: (respuesta: boolean) => void;
}

/**
 * Diálogo de confirmación de la app (sheet en móvil, centrado en desktop) para
 * acciones definitivas o que pierden trabajo. Devuelve una promesa: true si se
 * confirma; false si se cancela, se cierra con Escape, Atrás o el gesto.
 */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly actual = signal<Pendiente | null>(null);

  pedir(opciones: OpcionesConfirmacion): Promise<boolean> {
    this.actual()?.resolver(false);
    return new Promise(resolver => this.actual.set({ ...opciones, resolver }));
  }

  responder(respuesta: boolean): void {
    const pendiente = this.actual();
    if (!pendiente) return;
    this.actual.set(null);
    pendiente.resolver(respuesta);
  }
}
