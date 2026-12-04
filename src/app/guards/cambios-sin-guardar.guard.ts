import { CanDeactivateFn } from '@angular/router';

/** Pantalla que puede tener trabajo sin guardar (p. ej. la edición de una cotización). */
export interface ConCambiosSinGuardar {
  /** Resuelve true si se puede salir (no hay cambios o la usuaria confirmó). */
  puedeSalir(): boolean | Promise<boolean>;
}

export const cambiosSinGuardarGuard: CanDeactivateFn<ConCambiosSinGuardar> =
  (componente) => componente?.puedeSalir ? componente.puedeSalir() : true;
