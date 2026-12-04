import { EstadoCotizacion } from '../models';
import { ConfirmService } from './confirm.service';
import { fechaCorta, telefonoLegible } from './fechas';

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
  ENVIADA: 'Marcar enviada',
  ACEPTADA: 'Aceptó',
  RECHAZADA: 'Rechazó',
};

/** Solo BORRADOR y ENVIADA se pueden editar (el PUT del backend rechaza el resto). */
export function esEditable(estado: EstadoCotizacion | null | undefined): boolean {
  return estado === 'BORRADOR' || estado === 'ENVIADA';
}

/** Datos mínimos de una cotización para confirmar la respuesta del cliente. */
interface ResumenParaConfirmar {
  numeroCotizacion: string;
  clienteTelefono: string;
  fechaEvento: string;
  total: number;
}

/**
 * Aceptó / Rechazó son definitivos (el backend no permite volver atrás):
 * se confirma mostrando qué cotización se marca.
 */
export function confirmarRespuesta(
  confirm: ConfirmService,
  c: ResumenParaConfirmar,
  estado: 'ACEPTADA' | 'RECHAZADA',
): Promise<boolean> {
  const acepta = estado === 'ACEPTADA';
  const total = (c.total ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return confirm.pedir({
    titulo: acepta ? '¿El cliente aceptó?' : '¿El cliente la rechazó?',
    texto: acepta
      ? 'Quedará como aceptada y contará en tus ventas. Es definitivo: después ya no se puede editar ni cambiar.'
      : 'Quedará como rechazada. Es definitivo: después ya no se puede editar ni cambiar.',
    confirmar: acepta ? 'Sí, aceptó' : 'Sí, la rechazó',
    tono: acepta ? 'ok' : 'peligro',
    detalle: [
      { etiqueta: 'Cotización', valor: c.numeroCotizacion },
      { etiqueta: 'Cliente', valor: `+51 ${telefonoLegible(c.clienteTelefono)}` },
      { etiqueta: 'Evento', valor: fechaCorta(c.fechaEvento) },
      { etiqueta: 'Total', valor: `S/ ${total}` },
    ],
  });
}
