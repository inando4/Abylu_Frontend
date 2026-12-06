/**
 * En los campos numéricos, la coma decimal («50,5», teclado en español) se descartaba sin
 * aviso y el importe se multiplicaba ×10 o ×100 («505»). Se convierte en punto al teclearla
 * y al pegar (también «S/ 1,234.50» o «1.234,50»), en todos los campos de la app.
 */
export function instalarComaDecimal(): void {
  if (typeof document === 'undefined') return;
  const esNumero = (t: EventTarget | null): t is HTMLInputElement =>
    t instanceof HTMLInputElement && t.type === 'number';

  document.addEventListener('beforeinput', (e: InputEvent) => {
    if (!esNumero(e.target) || !e.data || !e.data.includes(',') || e.inputType === 'insertFromPaste') return;
    e.preventDefault();
    document.execCommand('insertText', false, e.data.replace(/,/g, '.'));
  }, true);

  document.addEventListener('paste', (e: ClipboardEvent) => {
    if (!esNumero(e.target)) return;
    const texto = e.clipboardData?.getData('text') ?? '';
    const limpio = importeDesdeTexto(texto);
    if (limpio === texto.trim()) return;
    e.preventDefault();
    document.execCommand('insertText', false, limpio);
  }, true);
}

/** «S/ 1,234.50» → «1234.50»; «1.234,50» → «1234.50»; «50,5» → «50.5»; «1,234» → «1234». */
export function importeDesdeTexto(texto: string): string {
  let s = texto.replace(/S\/|\s/g, '');
  const coma = s.lastIndexOf(',');
  const punto = s.lastIndexOf('.');
  if (coma >= 0 && punto >= 0) {
    // El último separador es el decimal; el otro agrupa miles.
    s = coma > punto ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (/^-?\d{1,3}(,\d{3})+$/.test(s)) {
    s = s.replace(/,/g, '');
  } else {
    s = s.replace(/,/g, '.');
  }
  return s;
}
