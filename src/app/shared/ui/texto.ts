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

/** Como paraBuscar, pero la «ñ» sigue siendo «ñ». */
function paraBuscarConEnie(texto: string | null | undefined): string {
  return paraBuscar((texto ?? '').normalize('NFC').replace(/ñ/gi, '\u0001')).replace(/\u0001/g, 'ñ');
}

/**
 * ¿El nombre coincide con lo buscado? Cada palabra puede ir en cualquier orden y posición
 * («barra cafe» encuentra «Barra de Café»). Sin tildes, pero quien escribe «ñ» busca una «ñ»:
 * «n» sigue encontrando «piña», «ñ» ya no encuentra cualquier «n» (QA 26).
 */
export function coincideBusqueda(nombre: string | null | undefined, busqueda: string | null | undefined): boolean {
  const palabras = paraBuscarConEnie(busqueda).split(' ').filter(Boolean);
  if (palabras.length === 0) return true;
  const base = paraBuscar(nombre);
  const conEnie = paraBuscarConEnie(nombre);
  return palabras.every(w => w.includes('ñ') ? conEnie.includes(w) : base.includes(w));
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
