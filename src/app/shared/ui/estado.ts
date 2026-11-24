import { EstadoCotizacion } from '../models';

/**
 * Transiciones de estado que permite la UI — las mismas que validan el detalle
 * y el backend (validarTransicion): BORRADOR → ENVIADA → (ACEPTADA | RECHAZADA).
 */
export const SIGUIENTES: Record<EstadoCotizacion, EstadoCotizacion[]> = {
  BORRADOR: ['ENVIADA'],
  ENVIADA: ['ACEPTADA', 'RECHAZADA'],
  ACEPTADA: [],
  RECHAZADA: [],
};

export const ETIQUETA_ESTADO: Record<EstadoCotizacion, string> = {
  BORRADOR: 'Borrador',
  ENVIADA: 'Enviada',
  ACEPTADA: 'Aceptada',
  RECHAZADA: 'Rechazada',
};

/** Verbo de la acción que lleva a ese estado (botones y swipe). */
export const ACCION_ESTADO: Record<EstadoCotizacion, string> = {
  BORRADOR: 'Borrador',
  ENVIADA: 'Enviada',
  ACEPTADA: 'Aceptó',
  RECHAZADA: 'Rechazó',
};

/** Solo BORRADOR y ENVIADA se pueden editar (el PUT del backend rechaza el resto). */
export function esEditable(estado: EstadoCotizacion | null | undefined): boolean {
  return estado === 'BORRADOR' || estado === 'ENVIADA';
}
