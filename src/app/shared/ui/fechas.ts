/**
 * Fechas del evento como fechas LOCALES.
 *
 * `fechaEvento` llega como 'YYYY-MM-DD'. `new Date('YYYY-MM-DD')` lo interpreta
 * como medianoche UTC y en Lima (UTC−5) se muestra el día anterior. Aquí siempre
 * se parte año, mes y día y se construye la fecha en la zona del navegador.
 */

const DIAS_CORTOS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DIAS_LARGOS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
export const DIAS_INICIAL = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
export const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** 'YYYY-MM-DD' (o 'YYYY-MM-DDTHH:mm…') → Date local a medianoche. */
export function parseFecha(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setFullYear(Number(m[1])); // Date(99, …) sería 1999: el año 0099 se queda en 0099
  return d;
}

/** Date → 'YYYY-MM-DD' sin pasar por UTC (toISOString restaría un día por la noche). */
export function isoLocal(d: Date): string {
  const mes = String(d.getMonth() + 1).padStart(2, '0');
  const dia = String(d.getDate()).padStart(2, '0');
  return `${String(d.getFullYear()).padStart(4, '0')}-${mes}-${dia}`;
}

export function hoy(): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function sumarDias(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Días enteros de `a` a `b` (positivo si b es posterior). */
export function diasEntre(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/** Lunes de la semana de `d`. */
export function inicioSemana(d: Date): Date {
  const dia = (d.getDay() + 6) % 7; // lunes = 0
  return sumarDias(d, -dia);
}

/** 'sáb 28 nov' (+ año si no es el actual). */
export function fechaCorta(iso: string | null | undefined, conDia = true): string {
  const d = parseFecha(iso);
  if (!d) return '';
  const anio = d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : '';
  const dia = conDia ? `${DIAS_CORTOS[d.getDay()]} ` : '';
  return `${dia}${d.getDate()} ${MESES_CORTOS[d.getMonth()]}${anio}`;
}

/**
 * 'sábado 28 de noviembre de 2026'. Con `conAnio = 'auto'` el año solo aparece
 * si no es el actual.
 */
export function fechaLarga(iso: string | null | undefined, conAnio: boolean | 'auto' = true): string {
  const d = parseFecha(iso);
  if (!d) return '';
  const ponerAnio = conAnio === 'auto' ? d.getFullYear() !== new Date().getFullYear() : conAnio;
  const anio = ponerAnio ? ` de ${d.getFullYear()}` : '';
  return `${DIAS_LARGOS[d.getDay()]} ${d.getDate()} de ${MESES_LARGOS[d.getMonth()]}${anio}`;
}

/** Cabecera de un día en la agenda: «Hoy», «Mañana», «Ayer» o «sáb 28 nov». */
export function etiquetaDia(iso: string): string {
  const d = parseFecha(iso);
  if (!d) return 'Sin fecha';
  const n = diasEntre(hoy(), d);
  if (n === 0) return 'Hoy';
  if (n === 1) return 'Mañana';
  if (n === -1) return 'Ayer';
  return fechaCorta(iso);
}

/** Distancia al evento en palabras: «hoy», «mañana», «en 5 días», «hace 3 meses». */
export function relativo(iso: string | null | undefined): string {
  const d = parseFecha(iso);
  if (!d) return '';
  const n = diasEntre(hoy(), d);
  if (n === 0) return 'hoy';
  if (n === 1) return 'mañana';
  if (n === -1) return 'ayer';
  const abs = Math.abs(n);
  let txt: string;
  if (abs < 14) txt = `${abs} días`;
  else if (abs < 60) txt = `${Math.round(abs / 7)} semanas`;
  else if (abs < 730) {
    // A un año justo, «en 12 meses» se leía raro (QA 31).
    const meses = Math.round(abs / 30.4);
    txt = meses === 12 ? '1 año' : `${meses} meses`;
  }
  else txt = `${Math.round(abs / 365)} años`;
  return n > 0 ? `en ${txt}` : `hace ${txt}`;
}

/**
 * Cuándo es el evento. Si la cotización se rechazó, el evento no va a ocurrir: «en 2 semanas» lo
 * hacía parecer próximo (QA 30). Lo usan el detalle y la vista previa de la Agenda (QA 31).
 */
export function cuandoEvento(iso: string | null | undefined, estado?: string | null): string {
  if (estado !== 'RECHAZADA') return relativo(iso);
  const d = parseFecha(iso);
  return d && diasEntre(hoy(), d) < 0 ? 'no se hizo' : 'no se hará';
}

/** Día corto para atajos de fecha: «Sáb 28». */
export function atajoDia(d: Date): string {
  const nombre = DIAS_CORTOS[d.getDay()];
  return `${nombre.charAt(0).toUpperCase()}${nombre.slice(1)} ${d.getDate()}`;
}

export function nombreDiaCorto(d: Date): string {
  return DIAS_CORTOS[d.getDay()];
}

/**
 * Solo los dígitos del número, sin el prefijo de Perú: «+51 987-654-321» → «987654321».
 * Sirve también para búsquedas parciales («+51 98» → «98»).
 */
export function normalizarTelefono(tel: string | null | undefined): string {
  const t = (tel ?? '').trim();
  let digitos = (t.startsWith('+') ? t.replace(/^\+\s*51/, '') : t).replace(/\D/g, '');
  if (digitos.length === 11 && digitos.startsWith('51')) digitos = digitos.slice(2);
  return digitos;
}

/** Celular peruano: 9 dígitos que empiezan con 9 (admite espacios, guiones y +51). */
export function esCelularValido(tel: string | null | undefined): boolean {
  return /^9\d{8}$/.test(normalizarTelefono(tel));
}

/** Teléfono peruano legible: 987654321 o +51987654321 → «987 654 321». Otros formatos quedan tal cual. */
export function telefonoLegible(tel: string | null | undefined): string {
  const t = (tel ?? '').trim();
  const digitos = normalizarTelefono(t);
  if (digitos.length === 9) {
    return `${digitos.slice(0, 3)} ${digitos.slice(3, 6)} ${digitos.slice(6)}`;
  }
  return t;
}

/** Enlace de WhatsApp al cliente (Perú, +51) o null si el número no es válido. */
export function enlaceWhatsapp(tel: string | null | undefined): string | null {
  const digitos = (tel ?? '').replace(/\D/g, '');
  if (digitos.length === 9) return `https://wa.me/51${digitos}`;
  if (digitos.length === 11 && digitos.startsWith('51')) return `https://wa.me/${digitos}`;
  return null;
}
