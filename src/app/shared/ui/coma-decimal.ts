/**
 * En los campos numéricos, la coma decimal («50,5», teclado en español) se descartaba sin
 * aviso y el importe se multiplicaba ×10 o ×100 («505»). Se convierte en punto al teclearla
 * y al pegar (también «S/ 1,234.50» o «1.234,50»), en todos los campos de la app. La coma de
 * miles con la que la app escribe los importes («1,000») se respeta: no se vuelve decimal.
 */
export function instalarComaDecimal(): void {
  if (typeof document === 'undefined') return;
  const esNumero = (t: EventTarget | null): t is HTMLInputElement =>
    t instanceof HTMLInputElement && t.type === 'number';

  document.addEventListener('beforeinput', (e: InputEvent) => {
    // «2,000.50» (como la app escribe los importes): al llegar el punto, los «.000» que dejó
    // la coma eran miles. Se quitan y el punto queda como decimal.
    if (esNumero(e.target) && e.data === '.' && e.inputType !== 'insertFromPaste' && e.target.dataset['comaTecleada']
        && /^-?\d{1,3}(\.\d{3})+$/.test(e.target.value)) {
      e.preventDefault();
      const campo = e.target;
      delete campo.dataset['comaTecleada'];
      campo.value = campo.value.replace(/\./g, '');
      document.execCommand('insertText', false, '.');
      return;
    }
    if (!esNumero(e.target) || !e.data || !e.data.includes(',') || e.inputType === 'insertFromPaste') return;
    e.preventDefault();
    const campo = e.target;
    // «1,000,000»: una segunda coma tras 3 cifras dice que la primera era de miles. Se quita su
    // punto y, desde ahí, las comas de miles se ignoran. Antes quedaba «1.000000» → S/ 1 (QA 28).
    if (campo.dataset['miles']) return;
    if (campo.dataset['comaTecleada'] && /^-?\d+\.\d{3}$/.test(campo.value)) {
      campo.dataset['miles'] = '1';
      campo.value = campo.value.replace('.', '');
      campo.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    // «50,5» es decimal, pero «1,500» (como la app escribe los miles) no se sabe hasta terminar.
    // Se pone punto y, al salir del campo, si quedaron grupos de 3 cifras, eran miles. En los
    // campos de enteros «10,5» queda como 10.5 y su validación lo marca (no se vuelve 105).
    campo.dataset['comaTecleada'] = '1';
    document.execCommand('insertText', false, e.data.replace(/,/g, '.'));
  }, true);

  // En captura y con «blur»: corre antes que los manejadores del propio campo al salir.
  document.addEventListener('blur', (e: FocusEvent) => {
    const campo = e.target;
    if (!esNumero(campo)) return;
    delete campo.dataset['miles'];
    if (!campo.dataset['comaTecleada']) return;
    delete campo.dataset['comaTecleada'];
    if (!/^-?\d{1,3}(\.\d{3})+$/.test(campo.value)) return;
    campo.value = campo.value.replace(/\./g, '');
    campo.dispatchEvent(new Event('input', { bubbles: true }));
  }, true);

  // Campo vaciado sin salir de él: lo que se escriba ahora es otro número («50,5» vuelve a ser decimal).
  document.addEventListener('input', (e: Event) => {
    if (esNumero(e.target) && e.target.value === '' && !e.target.validity.badInput) {
      delete e.target.dataset['miles'];
      delete e.target.dataset['comaTecleada'];
    }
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
