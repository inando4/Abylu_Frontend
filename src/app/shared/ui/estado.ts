import { Observable, catchError, firstValueFrom, of, timeout } from 'rxjs';
import { CotizacionResponse, EstadoCotizacion } from '../models';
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
  /** Se editó después de enviarla y aún no se descargó el PDF nuevo (QA 44). */
  pdfViejo?: boolean;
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
  aviso = '',
): Promise<boolean> {
  const acepta = estado === 'ACEPTADA';
  const total = (c.total ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return confirm.pedir({
    titulo: acepta ? '¿El cliente aceptó?' : '¿El cliente la rechazó?',
    texto: (aviso ? aviso + ' ' : '')
      + (acepta && c.pdfViejo ? 'Ojo: la editaste después de enviarla y aún no descargaste el PDF nuevo, así que tu cliente tiene la versión anterior. ' : '')
      + (acepta
      ? 'Quedará como aceptada y contará en tus ventas. Es definitivo: después ya no se puede editar ni cambiar.'
      : 'Quedará como rechazada. Es definitivo: después ya no se puede editar ni cambiar.'),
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

/**
 * Aceptó / Rechazó sobre la versión que hay en el servidor. Mientras se lee el diálogo se vuelve a
 * pedir la cotización (sin retrasarlo): si otra pestaña o dispositivo la editó, el total que se
 * confirmó ya no es el que queda aceptado, así que se pregunta otra vez con los datos de ahora
 * (QA 34). `actual` trae la versión nueva para que la pantalla la muestre, se confirme o no.
 */
export async function confirmarRespuestaVigente(
  confirm: ConfirmService,
  c: ResumenParaConfirmar & { estado: EstadoCotizacion },
  estado: 'ACEPTADA' | 'RECHAZADA',
  vigente: Observable<CotizacionResponse>,
  /** Ya confirmó y se espera al servidor: la pantalla se marca ocupada (con red lenta se podía
   *  lanzar otro cambio mientras tanto y salían dos, QA 39). Si al final no sigue, la desmarca. */
  alConfirmar?: () => void,
): Promise<{ ok: boolean; actual: CotizacionResponse | null }> {
  const pedido = firstValueFrom(vigente.pipe(timeout(5000), catchError(() => of(null))), { defaultValue: null });
  if (!(await confirmarRespuesta(confirm, c, estado))) return { ok: false, actual: null };
  alConfirmar?.();
  const actual = await pedido;
  // Si cambió el estado, el servidor rechaza el cambio y eso ya se explica al fallar.
  if (!actual || actual.estado !== c.estado) return { ok: true, actual: null };
  const dia = (f: string | null | undefined) => (f ?? '').slice(0, 10);
  if (actual.total === c.total && dia(actual.fechaEvento) === dia(c.fechaEvento) && actual.clienteTelefono === c.clienteTelefono) {
    return { ok: true, actual: null };
  }
  const soles = (n: number | null | undefined) => (n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const aviso = actual.total !== c.total
    ? `Se editó en otra pestaña o dispositivo: el total ahora es S/ ${soles(actual.total)} (antes S/ ${soles(c.total)}).`
    : 'Se editó en otra pestaña o dispositivo mientras la mirabas: revisa los datos.';
  return { ok: await confirmarRespuesta(confirm, { ...actual, pdfViejo: c.pdfViejo }, estado, aviso), actual };
}
