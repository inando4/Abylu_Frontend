/** Emoji del producto: primero por nombre exacto del catálogo real, luego por palabra clave. */
const EXACTOS: Record<string, string> = {
  'algodón de azúcar en domo': '🍭',
  'helados': '🍦',
  'salchipapa': '🍟',
  'nuggets': '🍗',
  'café': '☕',
  'emoliente frutado': '🍵',
  'pizzetas': '🍕',
  'bebidas personalizadas': '🥤',
  'mini churros rellenos': '🥖',
  'chocolate caliente': '☕',
  'fresas con chocolate': '🍓',
  'fuente de chocolate': '🍫',
  'pan c/ hot dog': '🌭',
  'salchicono': '🍟',
  'popcorn salado': '🍿',
  'manzanas acarameladas': '🍎',
  'yoguis de hot dog': '🌭',
  'candy bar': '🍬',
  'algodón de azúcar': '🍭',
  'mini donas': '🍩',
  'brochetas de pollo': '🍢',
  'mini pancakes': '🥞',
  'waffles': '🧇',
  'dispensador de bebidas': '🥤',
  'fresas con crema': '🍓',
  'hamburguesa + papitas fritas': '🍔',
  'hamburguesa de carne': '🍔',
  'mini hamburguesas': '🍔',
  'fruti bar': '🥭',
  'churro relleno': '🥖',
  'choripan': '🍔',
};

export function emojiProducto(producto: { nombre: string; categoria: string }): string {
  const n = producto.nombre.toLowerCase();
  const exacto = EXACTOS[n];
  if (exacto) return exacto;

  if (n.includes('hot dog') || n.includes('hotdog')) return '🌭';
  if (n.includes('hamburg')) return '🍔';
  if (n.includes('anticucho')) return '🍢';
  if (n.includes('canchita') || n.includes('popcorn') || n.includes('pop corn')) return '🍿';
  if (n.includes('algod')) return '🍭';
  if (n.includes('nacho')) return '🧀';
  if (n.includes('postre') || n.includes('waffle') || n.includes('helado')) return '🧇';
  if (n.includes('café') || n.includes('cafe')) return '☕';
  if (n.includes('cóctel') || n.includes('coctel') || n.includes('barra')) return '🍹';
  if (n.includes('piqueo') || n.includes('queso')) return '🧀';
  if (n.includes('churro')) return '🥖';
  if (n.includes('bebida') || n.includes('jugo') || n.includes('refresco') || n.includes('dispens')) return '🥤';
  if (n.includes('pizza')) return '🍕';
  if (producto.categoria === 'ilimitado') return '⚡';
  return '🍽️';
}
