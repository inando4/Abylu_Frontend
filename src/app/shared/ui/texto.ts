/** Nombres de categoría tal como se leen (el backend las guarda sin tildes). */
const CATEGORIAS: Record<string, string> = {
  ilimitado: 'Ilimitado',
  snack: 'Snack',
  estacion: 'Estación',
  bebida: 'Bebida',
  cafe: 'Café',
  postre: 'Postre',
};

export function formatCategoria(categoria: string | null | undefined): string {
  const c = (categoria ?? '').trim();
  if (!c) return '';
  return CATEGORIAS[c.toLowerCase()] ?? c.charAt(0).toUpperCase() + c.slice(1);
}

/** «1 evento», «3 eventos». */
export function plural(n: number, singular: string, pluralForma = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForma}`;
}

/**
 * Para buscar sin que importen tildes, mayúsculas ni espacios de más: «Algodón» encuentra
 * «algodon» y «mini  pizzas» (doble espacio) encuentra «Mini Pizzas».
 */
export function paraBuscar(texto: string | null | undefined): string {
  return (texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Segunda mitad de un mensaje de carga fallida: sin red (status 0) se pide revisar la conexión;
 * con un error del servidor (500…), «revisa tu conexión» mandaría a buscar donde no está el fallo.
 */
export function siguePaso(e: unknown): string {
  return (e as { status?: number } | null)?.status === 0
    ? 'Revisa tu conexión e inténtalo de nuevo.'
    : 'El servidor no respondió bien: inténtalo de nuevo en un momento.';
}
