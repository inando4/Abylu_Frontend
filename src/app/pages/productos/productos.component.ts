import { rescatarFoco, vigilarFoco } from '../../shared/ui/foco';
import { Component, ElementRef, OnInit, PLATFORM_ID, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import {
  AbstractControl,
  FormArray,
  FormControl,
  FormBuilder,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { HeaderComponent } from '../../components/header/header.component';
import { SheetDirective } from '../../shared/ui/sheet.directive';
import { SwipeRowDirective } from '../../shared/ui/swipe-row.directive';
import { emojiProducto } from '../../shared/ui/emoji';
import { ToastService, recortar } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { coincideBusqueda, formatCategoria, paraBuscar, siguePaso } from '../../shared/ui/texto';
import { ProductoService } from '../../core/services';
import { CrearProductoRequest, ProductoGestion } from '../../shared/models';
import { catchError, of } from 'rxjs';

/** Importes en soles: como máximo 2 decimales (el resto se perdería al mostrarlos). */
const dosDecimales: ValidatorFn = (c) =>
  c.value === null || c.value === '' || Math.abs(+c.value * 100 - Math.round(+c.value * 100)) < 1e-6 ? null : { decimales: true };
const entero: ValidatorFn = (c) =>
  c.value === null || c.value === '' || Number.isInteger(+c.value) ? null : { entero: true };

/** Mismos topes que el formulario de cotización: una escala fuera de ellos no se podría cotizar. */
export const MAX_CANTIDAD_ESCALA = 10_000;
export const MAX_UNITARIO_ESCALA = 100_000;
/** Precio por unidad de la escala (paquete ÷ cantidad): ni más del tope ni menos de un céntimo. */
const unitarioCotizable: ValidatorFn = (g) => {
  const c = Number(g.get('cantidad')?.value);
  const p = Number(g.get('precioTotal')?.value);
  if (!(c >= 1) || !(p > 0) || g.get('cantidad')?.invalid || g.get('precioTotal')?.invalid) return null;
  if (p / c > MAX_UNITARIO_ESCALA) return { unitarioAlto: true };
  if (p / c < 0.01) return { unitarioBajo: true };
  return null;
};

/** Grupo visual de la lista: una categoría con sus productos activos. */
interface GrupoCategoria {
  categoria: string;
  productos: ProductoGestion[];
}

/**
 * Validator del FormArray de escalas: las cantidades no pueden repetirse
 * (chocarían con el unique (producto_id, cantidad) — el backend respondería 400).
 */
function cantidadesUnicas(control: AbstractControl): ValidationErrors | null {
  const cantidades = (control as FormArray).controls
    .map(g => g.get('cantidad')?.value)
    .filter(v => v !== null && v !== undefined && v !== '')
    .map(Number)
    // Solo cuentan las cantidades válidas: dos «-10» ya tienen su error de rango y además decía
    // «Las escalas 2 y 3 son de -10 unidades» (QA 34).
    .filter(n => Number.isInteger(n) && n >= 1);
  return new Set(cantidades).size === cantidades.length
    ? null
    : { cantidadesDuplicadas: true };
}

/**
 * Gestión de catálogo (Tarea 3). Misma página para ambos roles: el backend decide
 * el ámbito según el token (CLIENTE → catálogo real, INVITADO → catálogo demo).
 *
 * Tres piezas de UI:
 * - Lista de activos agrupada por categoría + sección colapsable de desactivados.
 * - Bottom-sheet con el formulario de crear/editar (patrón del picker de cotización).
 * - Desactivar al momento, con «Deshacer» en el aviso.
 */
@Component({
  selector: 'app-productos',
  imports: [CommonModule, ReactiveFormsModule, HeaderComponent, SheetDirective, SwipeRowDirective],
  templateUrl: './productos.component.html',
  styleUrl: './productos.component.css'
})
export class ProductosComponent implements OnInit {
  /** Tras «Reintentar», el foco no se pierde cuando el botón desaparece. */
  protected readonly vigilarFoco = vigilarFoco;


  private productoService = inject(ProductoService);
  private fb = inject(FormBuilder);
  private toast = inject(ToastService);
  private confirm = inject(ConfirmService);
  private host: HTMLElement = inject(ElementRef).nativeElement;
  private cdr = inject(ChangeDetectorRef);
  private browser = isPlatformBrowser(inject(PLATFORM_ID));

  /** Producto recién creado o editado: se lleva a la vista y se resalta un momento. */
  resaltadoId: number | null = null;

  productos: ProductoGestion[] = [];
  categorias: string[] = [];
  cargando = false;
  error = '';

  /** Búsqueda por nombre dentro del catálogo (client-side, la lista ya está cargada). */
  busqueda = '';

  /** Sheet de formulario. `editando` = null → modo crear. */
  sheetOpen = false;
  editando: ProductoGestion | null = null;
  guardando = false;
  errorGuardar = '';

  form: FormGroup = this.fb.group({
    nombre: ['', [Validators.required, Validators.maxLength(255),
                  // Solo espacios cuenta como vacío (si no, el servidor lo rechaza con un texto técnico).
                  (c: AbstractControl) => c.value && !String(c.value).trim() ? { required: true } : null,
                  (c: AbstractControl) => this.nombreUnico(c)]],
    precioUnitario: [0, [Validators.required, Validators.min(0)]],
    categoria: ['', Validators.required],
    escalas: this.fb.array([], cantidadesUnicas),
  });

  /**
   * Productos que se están desactivando (evita el doble toque). Por producto: con uno solo a la
   * vez, desactivar otro mientras tanto se perdía sin aviso (QA 25).
   */
  desactivando = new Set<number>();

  /** Sección de desactivados (colapsada por defecto). */
  desactivadosOpen = false;
  reactivandoId: number | null = null;

  ngOnInit(): void {
    // Precio fijo y escalas son excluyentes: los ilimitados cobran SOLO el precio
    // fijo (se descartan las escalas), y el resto de categorías SOLO escalas (el
    // precio fijo se fuerza a 0, igual que en el catálogo real).
    // Cambiar de categoría y volver no pierde nada: las escalas (o el precio fijo) que se
    // apartan quedan en memoria hasta guardar o cerrar, y reaparecen al volver.
    this.form.get('categoria')!.valueChanges.subscribe(categoria => {
      const precio = this.form.get('precioUnitario')!;
      if (categoria === 'ilimitado') {
        if (this.escalas.length > 0) this.escalasApartadas = this.escalas.getRawValue();
        this.escalas.clear();
        if (this.precioApartado != null) precio.setValue(this.precioApartado, { emitEvent: false });
        // Sin precio todavía, el campo empieza vacío: con un «0» de relleno, teclear 300 daba
        // «0300» (QA 34).
        else if (!(+precio.value > 0)) precio.setValue(null, { emitEvent: false });
        // Mismo tope por unidad que las escalas: un cero de más no pasa sin aviso (QA 22).
        precio.setValidators([Validators.required, Validators.min(0.01), Validators.max(100_000), dosDecimales]);
      } else {
        if (+precio.value > 0) this.precioApartado = +precio.value;
        precio.setValue(0, { emitEvent: false });
        precio.setValidators([Validators.required, Validators.min(0)]);
        if (this.escalas.length === 0 && this.escalasApartadas?.length) {
          for (const e of this.escalasApartadas) this.escalas.push(this.crearGrupoEscala(e.cantidad, e.precioTotal));
        }
      }
      precio.updateValueAndValidity({ emitEvent: false });
    });

    this.cargar();
  }

  /** `alTerminar` corre con la lista ya pintada (p. ej. para llevar la vista al producto). */
  /** Con dos cargas a la vez (dos desactivar seguidos) vale la última: la otra puede traer la lista vieja. */
  private cargaN = 0;

  cargar(alTerminar?: () => void): void {
    this.cargando = true;
    this.error = '';
    const n = ++this.cargaN;

    this.productoService.listarGestion().subscribe({
      next: (data) => {
        if (n !== this.cargaN) return;
        this.productos = data;
        this.cargando = false;
        // Con la lista ya pintada (la detección de cambios puede ir después de un setTimeout).
        if (alTerminar) { this.cdr.detectChanges(); setTimeout(alTerminar); }
      },
      error: (e) => {
        if (n !== this.cargaN) return;
        this.error = `No se pudo cargar el catálogo. ${siguePaso(e)}`;
        this.cargando = false;
      }
    });

    this.cargarCategorias();
  }

  /**
   * Sin categorías el formulario no puede crear: si fallan solas (el catálogo sí cargó), el
   * selector quedaba vacío y «Crear» pedía «Elige una categoría» sin salida (QA 28). Se avisa en
   * el propio campo con «Reintentar».
   */
  errorCategorias = false;
  cargandoCategorias = false;
  cargarCategorias(): void {
    this.cargandoCategorias = true;
    this.productoService.listarCategorias().subscribe({
      next: (data) => {
        this.categorias = data; this.errorCategorias = false; this.cargandoCategorias = false;
        // Formulario nuevo abierto sin categorías: toma la de por defecto.
        const c = this.form?.get('categoria');
        if (this.sheetOpen && !this.editando && c && !c.value) {
          c.setValue(this.categorias.find(x => x !== 'ilimitado') ?? this.categorias[0] ?? '');
        }
      },
      error: () => { this.errorCategorias = true; this.cargandoCategorias = false; },
    });
  }

  /** Las del ámbito y, si no está entre ellas (o no cargaron), la del producto que se edita. */
  get opcionesCategoria(): string[] {
    const actual = this.form.get('categoria')?.value as string;
    return actual && !this.categorias.includes(actual) ? [actual, ...this.categorias] : this.categorias;
  }

  // ══════════ Derivados para la vista ══════════

  get activos(): ProductoGestion[] {
    return this.productos.filter(p => p.activo);
  }

  get desactivados(): ProductoGestion[] {
    return this.productos.filter(p => !p.activo);
  }

  /** Desactivados que coinciden con la búsqueda (la búsqueda también mira aquí). */
  get desactivadosFiltrados(): ProductoGestion[] {
    const termino = paraBuscar(this.busqueda);
    return termino ? this.desactivados.filter(p => coincideBusqueda(p.nombre, this.busqueda)) : this.desactivados;
  }

  /** Activos que coinciden con la búsqueda (sin término, todos). */
  get activosFiltrados(): ProductoGestion[] {
    const termino = paraBuscar(this.busqueda);
    if (!termino) return this.activos;
    return this.activos.filter(p => coincideBusqueda(p.nombre, this.busqueda));
  }

  /** Activos (filtrados) agrupados por categoría, en orden alfabético (igual que el catálogo al cotizar). */
  /** Resultado de la búsqueda para lectores de pantalla (región aria-live siempre presente). */
  get anuncioBusqueda(): string {
    if (!this.busqueda || this.cargando) return '';
    const n = this.activosFiltrados.length, off = this.desactivadosFiltrados.length;
    if (n > 0) return `${n} ${n === 1 ? 'producto coincide' : 'productos coinciden'}`;
    // Texto propio (no el del estado vacío) para no leerlo dos veces al recorrer la página.
    return off > 0
      ? `Sin resultados activos para «${this.busqueda}»; ${off === 1 ? '1 desactivado' : `${off} desactivados`} abajo.`
      : `Sin resultados para «${this.busqueda}».`;
  }

  get grupos(): GrupoCategoria[] {
    const mapa = new Map<string, ProductoGestion[]>();
    for (const p of this.activosFiltrados) {
      const lista = mapa.get(p.categoria) ?? [];
      lista.push(p);
      mapa.set(p.categoria, lista);
    }
    return [...mapa.entries()]
      .sort(([a], [b]) => formatCategoria(a).localeCompare(formatCategoria(b), 'es'))
      .map(([categoria, productos]) => ({ categoria, productos }));
  }

  onBusquedaCambiada(event: Event): void {
    this.busqueda = (event.target as HTMLInputElement).value;
    // Si lo buscado está entre los desactivados, la sección se abre para que se vea.
    if (this.busqueda.trim() && this.desactivadosFiltrados.length > 0) this.desactivadosOpen = true;
  }

  limpiarBusqueda(): void {
    this.busqueda = '';
    // La «×» desaparece al pulsarla: el foco vuelve al buscador (QA 22).
    rescatarFoco('[data-testid="buscar-producto"]');
  }

  emoji(p: ProductoGestion): string {
    return emojiProducto(p);
  }

  /** Mismo formato de categoría que usa el picker de cotización. */
  formatCategoria(categoria: string): string {
    return formatCategoria(categoria);
  }

  /** Lleva la vista al producto (que no quede bajo la barra inferior) y lo resalta. */
  private mostrarProducto(id: number): void {
    if (!this.browser) return;
    const fila = this.host.querySelector<HTMLElement>(`[data-testid="producto-${id}"]`);
    // No está a la vista (p. ej. quedó en Desactivados, plegado): el foco va a esa sección (QA 29).
    if (!fila) { rescatarFoco('.toggle-desactivados', '[data-testid="btn-nuevo-producto"]'); return; }
    // La lista se volvió a pintar: el foco (que estaba en la hoja o en «Reactivar») pasa a la fila.
    rescatarFoco(`[data-testid="producto-${id}"] .prod-main`, '[data-testid="btn-nuevo-producto"]');
    const reducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    fila.scrollIntoView({ block: 'center', behavior: reducido ? 'auto' : 'smooth' });
    this.resaltadoId = id;
    setTimeout(() => { if (this.resaltadoId === id) this.resaltadoId = null; }, 2200);
  }

  // ══════════ Sheet de crear / editar ══════════

  get escalas(): FormArray {
    return this.form.get('escalas') as FormArray;
  }

  /** true si la categoría elegida en el form es 'ilimitado' (precio fijo, sin escalas). */
  get esIlimitado(): boolean {
    return this.form.get('categoria')?.value === 'ilimitado';
  }

  /** Escalas o precio fijo apartados al cambiar de categoría (vuelven si se regresa). */
  escalasApartadas: { cantidad: number; precioTotal: number }[] | null = null;
  precioApartado: number | null = null;
  /** Valores al abrir el formulario: si se deshace lo cambiado, cerrar no pregunta (QA 26). */
  private valorInicial = '';

  abrirNuevo(): void {
    if (this.errorCategorias && !this.cargandoCategorias) this.cargarCategorias();
    this.editando = null;
    this.errorGuardar = '';
    this.escalas.clear();
    // Antes del reset: si no, cambiar la categoría en el reset devolvería escalas apartadas
    // de un producto anterior (filas fantasma al abrir otro).
    this.escalasApartadas = null;
    this.precioApartado = null;
    this.form.reset({
      nombre: '',
      precioUnitario: 0,
      // Por defecto una categoría con escalas (no 'ilimitado', que es el caso especial).
      categoria: this.categorias.find(c => c !== 'ilimitado') ?? this.categorias[0] ?? '',
    });
    this.escalasApartadas = null;
    this.precioApartado = null;
    this.intentoGuardar = false;
    this.valorInicial = JSON.stringify(this.form.getRawValue());
    this.sheetOpen = true;
  }

  abrirEditar(producto: ProductoGestion): void {
    if (this.errorCategorias && !this.cargandoCategorias) this.cargarCategorias();
    this.editando = producto;
    this.errorGuardar = '';
    this.escalas.clear();
    this.escalasApartadas = null;
    this.precioApartado = null;
    // El reset va ANTES de poblar las escalas: resetear después las dejaría en null.
    this.form.reset({
      nombre: producto.nombre,
      precioUnitario: producto.precioUnitario,
      categoria: producto.categoria,
    });
    for (const e of producto.escalas) {
      this.escalas.push(this.crearGrupoEscala(e.cantidad, e.precioTotal));
    }
    this.escalasApartadas = null;
    this.precioApartado = null;
    this.intentoGuardar = false;
    this.valorInicial = JSON.stringify(this.form.getRawValue());
    this.sheetOpen = true;
  }

  /** Ya hay otro producto (activo o desactivado) con ese nombre: se confundirían en la lista. */
  private nombreUnico(c: AbstractControl): ValidationErrors | null {
    // Mismo criterio que la búsqueda: sin tildes, mayúsculas ni espacios de más («Canchita Démo»).
    const nombre = paraBuscar(String((c as FormControl<string>).value ?? ''));
    if (!nombre) return null;
    // El propio nombre, sin tocar, no se marca: si ya había otro igual (creado desde otra pestaña),
    // se podría editar igual lo demás del producto.
    if (this.editando && paraBuscar(this.editando.nombre) === nombre) return null;
    const choca = this.productos.some(p => p.id !== this.editando?.id && paraBuscar(p.nombre) === nombre);
    return choca ? { duplicado: true } : null;
  }

  get errorNombre(): string | null {
    const c = this.form.get('nombre')!;
    // Solo tras escribir algo o intentar guardar: pasar por el campo vacío (p. ej. tocar
    // «Añadir escala» con el foco aún en el nombre) no es un error todavía (QA 25).
    if (!c.invalid || !(c.dirty || this.intentoGuardar)) return null;
    if (c.hasError('duplicado')) return 'Ya hay un producto con ese nombre (revisa también los desactivados).';
    if (c.hasError('maxlength')) return 'El nombre admite como máximo 255 caracteres.';
    return 'El nombre es obligatorio.';
  }

  get errorCategoria(): string | null {
    const c = this.form.get('categoria')!;
    if (c.invalid && c.touched && this.errorCategorias && this.categorias.length === 0) {
      return 'No se pudieron cargar las categorías: pulsa «Reintentar».';
    }
    return c.invalid && c.touched ? 'Elige una categoría.' : null;
  }

  /** Con datos escritos, cerrar (Cancelar, Atrás, Esc o el gesto) pregunta antes de descartar. */
  async cerrarSheet(): Promise<void> {
    if (this.guardando || this.confirmando) return;
    if (this.form.dirty && JSON.stringify(this.form.getRawValue()) !== this.valorInicial) {
      const descartar = await this.confirm.pedir({
        titulo: '¿Descartar los cambios?',
        texto: this.editando ? 'Lo que cambiaste en este producto no se guardará.' : 'El producto no se creará.',
        confirmar: 'Descartar',
        cancelar: 'Seguir editando',
        tono: 'peligro',
      });
      if (!descartar || this.guardando) return;
    }
    this.sheetOpen = false;
    // El foco vuelve al producto que se editaba (o a «Nuevo» si era uno nuevo).
    rescatarFoco(...(this.editando ? [`[data-testid="producto-${this.editando.id}"] .prod-main`] : []),
      '[data-testid="btn-nuevo-producto"]');
  }

  private crearGrupoEscala(cantidad: number | null = null, precioTotal: number | null = null): FormGroup {
    return this.fb.group({
      cantidad: [cantidad, [Validators.required, Validators.min(1), Validators.max(MAX_CANTIDAD_ESCALA), entero]],
      precioTotal: [precioTotal, [Validators.required, Validators.min(0.01), dosDecimales]],
    }, { validators: unitarioCotizable });
  }

  /** Se pulsó Crear/Guardar con el formulario mal: desde ahí se marcan también las escalas vacías. */
  intentoGuardar = false;

  /**
   * Error de una celda de escala: al escribir algo inválido o tras intentar guardar. Una escala
   * recién añadida y aún vacía no se marca solo por pasar de largo (al pulsar «Añadir escala» otra vez).
   */
  /** La cantidad de esta escala se repite en otra (se marca el campo, no solo el aviso). */
  cantidadRepetida(i: number): boolean {
    if (!this.escalas.hasError('cantidadesDuplicadas')) return false;
    const c = this.escalas.at(i)?.get('cantidad');
    const v = c?.value;
    if (!c || v === null || v === '' || !(c.dirty || this.intentoGuardar)) return false;
    return this.escalas.controls.some((g, j) => j !== i && g.get('cantidad')?.value !== null
      && g.get('cantidad')?.value !== '' && Number(g.get('cantidad')?.value) === Number(v));
  }

  /** Primera cantidad que se repite entre escalas: el aviso dice cuál es (QA 22). */
  /** «Las escalas 2 y 3»: el aviso nombra las filas repetidas, no solo «las marcadas en rojo» (QA 26). */
  get filasDuplicadas(): string {
    const q = this.cantidadDuplicada;
    const filas = this.escalas.controls
      .map((g, i) => ({ v: g.get('cantidad')?.value, n: i + 1 }))
      .filter(f => f.v !== null && f.v !== '' && Number(f.v) === q)
      .map(f => f.n);
    if (filas.length < 2) return 'Hay dos escalas que';
    return `Las escalas ${filas.slice(0, -1).join(', ')} y ${filas[filas.length - 1]}`;
  }

  get cantidadDuplicada(): number | null {
    const vistas = new Set<number>();
    for (const g of this.escalas.controls) {
      const v = g.get('cantidad')?.value;
      if (v === null || v === '') continue;
      if (vistas.has(Number(v))) return Number(v);
      vistas.add(Number(v));
    }
    return null;
  }

  verErrorEscala(i: number, campo: 'cantidad' | 'precioTotal'): boolean {
    if (campo === 'cantidad' && this.cantidadRepetida(i)) return true;
    const g = this.escalas.at(i);
    // Precio por unidad fuera de rango: lo causan los dos campos juntos, se marcan ambos.
    return this.errorCelda(i, campo) || (!!g?.errors && (g.dirty || this.intentoGuardar));
  }

  private errorCelda(i: number, campo: 'cantidad' | 'precioTotal'): boolean {
    const c = this.escalas.at(i)?.get(campo);
    return !!c && c.invalid && (c.dirty || this.intentoGuardar);
  }

  /** Resumen de lo que está mal en las escalas (vacías, 0, negativas, decimales de más). */
  get errorEscalas(): string | null {
    const filas = this.escalas.controls.map((g, i) => ({ g, i })).filter(({ i }) =>
      this.errorCelda(i, 'cantidad') || this.errorCelda(i, 'precioTotal'));
    if (filas.length > 0) {
      const nums = filas.map(f => f.i + 1).join(', ');
      // Solo la regla que se incumple: antes se repetían todas, con un «mayor a 0 con como
      // máximo 2 decimales» que sonaba raro (QA 32).
      const malCantidad = filas.some(({ i }) => this.errorCelda(i, 'cantidad'));
      const conDecimales = ({ g }: { g: AbstractControl }) => !!g.get('precioTotal')?.hasError('decimales');
      const decimales = filas.some(conDecimales);
      const precioBajo = filas.some(f => this.errorCelda(f.i, 'precioTotal') && !conDecimales(f));
      const reglas = [
        malCantidad ? 'la cantidad va de 1 a 10,000, sin decimales' : '',
        precioBajo ? 'el precio debe ser mayor a 0' : '',
        decimales ? 'el precio lleva como máximo 2 decimales' : '',
      ].filter(Boolean).join(', y ');
      return `Revisa ${filas.length === 1 ? 'la escala' : 'las escalas'} ${nums}: ${reglas}.`;
    }
    // Precio por unidad fuera de lo que admite el formulario de cotización.
    const unit = this.escalas.controls.map((g, i) => ({ g, i }))
      .filter(({ g }) => g.errors && (g.dirty || this.intentoGuardar));
    if (unit.length === 0) return null;
    const { g, i } = unit[0];
    return g.hasError('unitarioAlto')
      ? `La escala ${i + 1} sale a más de S/ 100,000 por unidad: así no se podría cotizar. Revisa la cantidad o el precio.`
      : `La escala ${i + 1} sale a menos de S/ 0.01 por unidad. Revisa la cantidad o el precio.`;
  }

  /**
   * Aviso (no bloquea): una escala de más cantidad cuesta menos que otra de menos cantidad
   * («50 → S/ 600, 100 → S/ 500»). Suele ser un error al teclear, pero puede ser a propósito.
   */
  get avisoEscalas(): string | null {
    const filas = this.escalas.controls
      .map(g => ({ c: +g.get('cantidad')?.value, p: +g.get('precioTotal')?.value }))
      .filter(f => f.c >= 1 && f.p > 0)
      .sort((a, b) => a.c - b.c);
    for (let i = 1; i < filas.length; i++) {
      if (filas[i].p < filas[i - 1].p) {
        return `Ojo: ${filas[i].c} unidades cuestan menos que ${filas[i - 1].c}. Revisa si el precio es correcto.`;
      }
    }
    return null;
  }

  /** «S/ 355» o «S/ 355.50»: sin decimales si es entero, si no siempre dos. */
  /** Todos los precios de una fila con el mismo formato: «S/ 191» junto a «S/ 95.50» chocaba (QA 27). */
  formatoFila(p: { precioUnitario: number; escalas?: { precioTotal: number }[] | null }): string {
    const valores = [p.precioUnitario > 0 ? p.precioUnitario : 0, ...(p.escalas ?? []).map(e => e.precioTotal)];
    return valores.some(v => !Number.isInteger(v)) ? '1.2-2' : '1.0-0';
  }

  agregarEscala(): void {
    this.escalas.push(this.crearGrupoEscala());
    this.form.markAsDirty();
    // El foco va a la cantidad de la escala nueva (lo siguiente que hay que escribir).
    if (this.browser) {
      this.cdr.detectChanges();
      const n = this.escalas.length;
      this.host.querySelector<HTMLElement>(`[aria-label="Cantidad de la escala ${n}"]`)?.focus();
    }
  }

  quitarEscala(index: number): void {
    this.escalas.removeAt(index);
    this.form.markAsDirty();
    // El foco pasa a la «−» de la escala que ocupa su lugar (o a «Añadir escala»).
    if (this.browser) {
      setTimeout(() => {
        const quitar = this.host.querySelectorAll<HTMLElement>('.escala-quitar');
        (quitar[Math.min(index, quitar.length - 1)] ?? this.host.querySelector<HTMLElement>('.add-escala'))?.focus();
      });
    }
  }

  /** Esperando «Revisa los precios por cantidad»: aún no se guarda nada (no se muestra «Guardando…», QA 28). */
  private confirmando = false;

  guardar(): void {
    if (this.guardando || this.confirmando) return;
    if (this.form.invalid) {
      this.intentoGuardar = true;
      this.form.markAllAsTouched();
      // Que se vea qué falta: el primer campo marcado recibe el foco.
      if (this.browser) {
        setTimeout(() => this.host.querySelector<HTMLElement>('.sheet-form .ng-invalid[formcontrolname], .sheet-form [aria-invalid="true"]')
          ?.focus());
      }
      return;
    }

    // Sin cambios no se envía nada (QA 38: decía «Cambios guardados»). Tampoco se pisa así, con los
    // datos de cuando se abrió, lo que otra pestaña o dispositivo haya cambiado mientras tanto.
    if (this.editando && JSON.stringify(this.form.getRawValue()) === this.valorInicial) {
      this.sheetOpen = false;
      this.toast.mostrar(`«${recortar(this.editando.nombre)}» · no había cambios que guardar`, 'info');
      rescatarFoco(`[data-testid="producto-${this.editando.id}"] .prod-main`, '[data-testid="btn-nuevo-producto"]');
      return;
    }

    // Quitar todas sus escalas deja el producto «Sin precios definidos» y no se puede deshacer:
    // al cotizarlo habría que escribir el precio a mano. Se pregunta (QA 29).
    const antes = this.editando;
    const teniaPrecios = !!antes && (antes.escalas.length > 0 || antes.precioUnitario > 0);
    if (teniaPrecios && !this.esIlimitado && this.escalas.length === 0 && !(Number(this.form.value.precioUnitario) > 0)) {
      this.confirmando = true;
      this.confirm.pedir({
        titulo: `¿Dejar «${(this.form.value.nombre as string).trim()}» sin precios?`,
        // Lo mismo que dice la nota del formulario: un ilimitado que pasa a otra categoría pierde su
        // precio fijo, no «precios por cantidad», que nunca tuvo (QA 33).
        texto: (antes!.categoria === 'ilimitado' && antes!.precioUnitario > 0
          ? `Se quita su precio fijo de S/ ${antes!.precioUnitario.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} y no tiene precios por cantidad.`
          : 'Quitaste todos sus precios por cantidad.') + ' Al cotizarlo tendrás que escribir el precio a mano.',
        confirmar: 'Guardar sin precios',
        cancelar: 'Revisar',
        tono: 'aviso',
      }).then(ok => {
        this.confirmando = false;
        if (ok) { this.enviarGuardado(); return; }
        if (this.browser) setTimeout(() => this.host.querySelector<HTMLElement>('.add-escala')?.focus());
      });
      return;
    }

    // Más cantidad por menos dinero casi siempre es un precio mal escrito (200 por 2000): se
    // pregunta antes de guardar, ya que la nota del formulario pasaba desapercibida.
    const aviso = this.avisoEscalas;
    if (aviso) {
      this.confirmando = true;
      this.confirm.pedir({
        titulo: 'Revisa los precios por cantidad',
        texto: aviso.replace(/^Ojo: /, '').replace(/ Revisa si el precio es correcto\.$/, '') + ' ¿Guardar así?',
        confirmar: 'Guardar así',
        cancelar: 'Revisar',
        tono: 'aviso',
      }).then(ok => {
        this.confirmando = false;
        if (ok) { this.enviarGuardado(); return; }
        if (this.browser) setTimeout(() => this.host.querySelector<HTMLElement>(`[aria-label="Precio total de la escala ${this.escalaMasBarataIdx + 1}"]`)?.focus());
      });
      return;
    }
    this.enviarGuardado();
  }

  /** Índice de la escala que cuesta menos que una de menor cantidad (para llevar el foco). */
  private get escalaMasBarataIdx(): number {
    const filas = this.escalas.controls.map((g, i) => ({ i, c: +g.get('cantidad')?.value, p: +g.get('precioTotal')?.value }))
      .filter(f => f.c >= 1 && f.p > 0).sort((a, b) => a.c - b.c);
    for (let k = 1; k < filas.length; k++) if (filas[k].p < filas[k - 1].p) return filas[k].i;
    return 0;
  }

  private enviarGuardado(): void {
    const v = this.form.value;
    // Siempre la lista completa: el backend reemplaza las escalas en bloque.
    const request: CrearProductoRequest = {
      nombre: (v.nombre as string).trim(),
      precioUnitario: Number(v.precioUnitario),
      categoria: v.categoria,
      escalas: this.escalas.controls.map(g => ({
        cantidad: Number(g.value.cantidad),
        precioTotal: Number(g.value.precioTotal),
      })),
    };

    const llamada = this.editando
      ? this.productoService.actualizar(this.editando.id, request)
      : this.productoService.crear(request);

    this.guardando = true;
    this.errorGuardar = '';

    const eraNuevo = !this.editando;
    // Otra pestaña u otro dispositivo pudo crear ese nombre después de cargar la lista: se
    // comprueba con la lista al día (si no carga, se guarda igual y responde el servidor).
    this.productoService.listarGestion().pipe(catchError(() => of(null))).subscribe(lista => {
      if (lista) {
        this.productos = lista;
        const nombre = this.form.get('nombre')!;
        nombre.updateValueAndValidity();
        if (nombre.hasError('duplicado')) {
          this.guardando = false;
          nombre.markAsTouched();
          // El aviso «Ya hay un producto con ese nombre» queda junto al campo, que recibe el foco.
          if (this.browser) setTimeout(() => this.host.querySelector<HTMLElement>('#prod-nombre')?.focus());
          return;
        }
      }
      this.enviarProducto(llamada, eraNuevo);
    });
  }

  private enviarProducto(llamada: ReturnType<ProductoService['crear']>, eraNuevo: boolean): void {
    llamada.subscribe({
      next: (producto) => {
        this.guardando = false;
        this.sheetOpen = false;
        this.busqueda = '';
        // Se desactivó en otra pestaña o dispositivo mientras se editaba aquí: el cambio se guarda,
        // pero el producto pasa a Desactivados; sin aviso parecía desaparecer (QA 23).
        if (!eraNuevo && producto.activo === false && this.editando?.activo) {
          this.toast.mostrar(`Cambios guardados. «${recortar(producto.nombre)}» ya estaba desactivado (se cambió en otra pestaña o dispositivo): sigue en Desactivados.`, 'info', 7000);
        } else {
          this.toast.mostrar(eraNuevo ? `«${recortar(producto.nombre)}» agregado al catálogo` : 'Cambios guardados');
        }
        this.cargar(() => this.mostrarProducto(producto.id));
      },
      error: (err) => {
        this.guardando = false;
        // El texto del servidor solo cuando explica un dato rechazado (400); si no, uno propio.
        this.errorGuardar = err?.status === 0
          ? 'No hay conexión con el servidor. Revisa tu internet e inténtalo de nuevo.'
          : err?.status === 400 && typeof err?.error?.message === 'string' ? err.error.message
          : 'No se pudo guardar el producto. Inténtalo de nuevo.';
        rescatarFoco('[data-testid="btn-guardar-producto"]');
        // En una pantalla baja el aviso queda al pie de la hoja, fuera de la vista: se lleva a ella
        // (si no, «Guardar» parecía no hacer nada).
        if (this.browser) setTimeout(() => this.host.querySelector<HTMLElement>('[data-testid="error-guardar-producto"]')
          ?.scrollIntoView({ block: 'nearest' }), 120);
      }
    });
  }

  // ══════════ Desactivar (soft delete) / Reactivar ══════════

  /**
   * Desactivar es reversible (soft delete): se hace al momento y el aviso ofrece «Deshacer».
   * Una confirmación además del «Deshacer» sería pedir permiso dos veces.
   */
  desactivar(producto: ProductoGestion): void {
    if (this.desactivando.has(producto.id)) return;
    this.desactivando.add(producto.id);
    // Tras desactivar, el foco pasa al producto vecino (el de abajo o, si era el último, el de arriba).
    const orden = this.grupos.flatMap(g => g.productos);
    const i = orden.findIndex(p => p.id === producto.id);
    const vecino = orden[i + 1] ?? orden[i - 1];
    this.productoService.eliminar(producto.id).subscribe({
      next: () => {
        this.desactivando.delete(producto.id);
        this.desactivadosOpen = true; // que se vea a dónde fue
        this.toast.mostrar(`«${recortar(producto.nombre)}» pasó a Desactivados`, 'ok', 6000,
          { etiqueta: 'Deshacer', ejecutar: () => this.reactivar(producto, true) });
        this.cargar(() => rescatarFoco(
          ...(vecino ? [`[data-testid="producto-${vecino.id}"] .prod-main`] : []),
          '.toggle-desactivados', '[data-testid="btn-nuevo-producto"]'));
      },
      error: () => {
        this.desactivando.delete(producto.id);
        this.toast.mostrar('No se pudo desactivar el producto. Revisa tu conexión.', 'error', 6000,
          { etiqueta: 'Reintentar', ejecutar: () => this.desactivar(producto) });
        rescatarFoco('.pr-page h1', 'h1');
      }
    });
  }

  /** PUT con activo=true y escalas=null (no tocar): recupera el producto tal cual estaba. */
  reactivar(producto: ProductoGestion, deshaciendo = false): void {
    if (this.reactivandoId != null) return;
    this.reactivandoId = producto.id;
    this.productoService.actualizar(producto.id, {
      nombre: producto.nombre,
      precioUnitario: producto.precioUnitario,
      categoria: producto.categoria,
      activo: true,
      escalas: null,
    }).subscribe({
      next: () => {
        this.reactivandoId = null;
        this.toast.mostrar(`«${recortar(producto.nombre)}» vuelve a estar en el catálogo`);
        this.cargar(() => this.mostrarProducto(producto.id));
      },
      error: () => {
        this.reactivandoId = null;
        // Con el verbo del botón que se pulsó: «Deshacer» no es «Reactivar» para quien lo tocó.
        this.toast.mostrar(deshaciendo
          ? `No se pudo deshacer: «${recortar(producto.nombre)}» sigue en Desactivados. Revisa tu conexión.`
          : 'No se pudo reactivar el producto. Revisa tu conexión.', 'error', 6000,
          { etiqueta: 'Reintentar', ejecutar: () => this.reactivar(producto, deshaciendo) });
        // A su «Reactivar» (sigue en Desactivados), no al título: en móvil además subía la página
        // y la fila se perdía de vista (QA 44).
        rescatarFoco(`[data-testid="reactivar-${producto.id}"]`, '.toggle-desactivados', '.pr-page h1', 'h1');
      }
    });
  }
}
