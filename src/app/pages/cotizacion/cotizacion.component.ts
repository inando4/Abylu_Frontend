import { Component, DestroyRef, ElementRef, OnInit, PLATFORM_ID, inject } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { ReactiveFormsModule, FormsModule, FormBuilder, FormGroup, FormArray, Validators, AbstractControl } from '@angular/forms';
import { HeaderComponent } from '../../components/header/header.component';
import { SheetDirective } from '../../shared/ui/sheet.directive';
import { EventoIconoComponent } from '../../shared/ui/evento-icono.component';
import { emojiProducto } from '../../shared/ui/emoji';
import { guardarBlob } from '../../shared/ui/descarga';
import { ToastService } from '../../shared/ui/toast.service';
import { atajoDia, fechaCorta, fechaLarga, hoy, isoLocal, sumarDias, telefonoLegible } from '../../shared/ui/fechas';
import { ProductoService, CotizacionService } from '../../core/services';
import { AuthService } from '../../core/services/auth.service';
import { debounceTime } from 'rxjs/operators';
import { Producto, ProductoPrecioEscala, CrearCotizacionRequest, ItemCotizacionRequest, CotizacionResponse, DetalleResponse } from '../../shared/models';

interface TipoEvento {
  id: string;
  name: string;
  emoji: string;
}

interface CotizacionFormItem {
  productoId: number | null;
  cantidad: number | null;
  esIlimitado: boolean;
  precioUnitarioManual: number | null;
  descripcionManual: string | null;
  esPersonalizado: boolean;
  nombreProducto: string;
}

interface CotizacionFormValue {
  clienteTelefono: string;
  fechaEvento: string;
  tipoEvento: string;
  lugarEvento: string;
  notas: string;
  descuento: number;
  movilidad: number;
  horasServicio: number | string | null;
  items: CotizacionFormItem[];
}

@Component({
  selector: 'app-cotizacion',
  imports: [CommonModule, ReactiveFormsModule, FormsModule, HeaderComponent, SheetDirective, EventoIconoComponent],
  templateUrl: './cotizacion.component.html',
  styleUrl: './cotizacion.component.css'
})
export class CotizacionComponent implements OnInit {

  private fb = inject(FormBuilder);
  private productoService = inject(ProductoService);
  private cotizacionService = inject(CotizacionService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private auth = inject(AuthService);
  private host: HTMLElement = inject(ElementRef).nativeElement;
  private toast = inject(ToastService);
  private destroyRef = inject(DestroyRef);
  private browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly cantidadDefault = 50;

  /** Desktop (≥1024 px): vista previa en vivo a la derecha. */
  esDesktop = false;
  /** Vista previa en sheet (móvil). */
  previewAbierta = false;
  /** Ítems con el editor de precio desplegado. */
  private abiertos = new WeakSet<AbstractControl>();

  productos: Producto[] = [];
  escalas: ProductoPrecioEscala[] = [];

  /** ID de la cotización en modo edición. null = modo creación. */
  cotizacionId: number | null = null;
  /** Número visible de la cotización editada (para títulos/labels). */
  numeroCotizacion = '';

  cargando = false;
  guardandoBorrador = false;
  error = '';

  get modoEdicion(): boolean {
    return this.cotizacionId != null;
  }

  pickerOpen = false;
  /** Texto del buscador del picker. */
  pickerSearch = '';
  confirmOpen = false;
  /** Qué acción confirma el diálogo: generar/descargar PDF o solo guardar borrador. */
  confirmAccion: 'pdf' | 'borrador' = 'pdf';

  readonly tiposEvento: TipoEvento[] = [
    { id: 'cumple',      name: 'Cumpleaños',  emoji: '🎂' },
    { id: 'boda',        name: 'Matrimonio',  emoji: '💍' },
    { id: 'corporativo', name: 'Corporativo', emoji: '🏢' },
    { id: 'baby',        name: 'Baby shower', emoji: '🍼' },
    { id: 'quince',      name: 'Quinceañero', emoji: '👑' },
    { id: 'otros',       name: 'Otros',       emoji: '✨' },
  ];



  cotizacionForm!: FormGroup;

  get items(): FormArray {
    return this.cotizacionForm.get('items') as FormArray;
  }

  get subtotal(): number {
    return this.items.controls.reduce((sum, item) => {
      const subtotalItem = item.get('subtotalItem')?.value || 0;
      return sum + subtotalItem;
    }, 0);
  }

  get total(): number {
    const descuento = +this.cotizacionForm.get('descuento')?.value || 0;
    const movilidad = +this.cotizacionForm.get('movilidad')?.value || 0;
    const total = this.subtotal + movilidad - descuento;
    return total > 0 ? total : 0;
  }

  /**
   * Filas de productos que caben en la tabla del PDF sin que salte a una segunda página.
   * Debe coincidir con PlantillaService.MAX_FILAS_ITEMS del backend.
   */
  readonly maxFilasPdf = 8;

  /** Con descuento, la movilidad se imprime como una fila más de la tabla del PDF (igual que el backend). */
  get movilidadEnTabla(): boolean {
    const descuento = +this.cotizacionForm.get('descuento')?.value || 0;
    const movilidad = +this.cotizacionForm.get('movilidad')?.value || 0;
    return descuento > 0 && movilidad > 0;
  }

  /**
   * Explica por qué la cotización no cabe en el PDF y qué quitar; null si cabe.
   * Mismo texto que CotizacionService.mensajeExcesoFilas, que la rechaza con 400.
   */
  get mensajeExcesoFilas(): string | null {
    const items = this.items.length;
    const filas = items + (this.movilidadEnTabla ? 1 : 0);
    const sobran = filas - this.maxFilasPdf;
    if (sobran <= 0) return null;

    const quitar = `Quita ${sobran} ${sobran === 1 ? 'producto' : 'productos'}`;
    if (!this.movilidadEnTabla) {
      return `El PDF admite como máximo ${this.maxFilasPdf} productos y esta cotización tiene ${items}. ${quitar} para continuar.`;
    }
    // Quitar el descuento saca la movilidad de la tabla: solo basta si sobra esa fila.
    const oDescuento = items <= this.maxFilasPdf ? ' o quita el descuento' : '';
    return `El PDF admite como máximo ${this.maxFilasPdf} filas y esta cotización ocupa ${filas}: `
      + `${items} productos + la movilidad, que se imprime como una fila más porque hay descuento. `
      + `${quitar}${oDescuento} para continuar.`;
  }

  /** Se pidió generar/guardar con demasiadas filas: muestra el aviso junto a los botones mientras siga así. */
  avisarExcesoFilas = false;

  /** IDs de productos del catálogo ya en el carrito (para deshabilitar tiles). */
  get idsEnCarrito(): number[] {
    return this.items.controls
      .map(c => c.get('productoId')?.value)
      .filter((v): v is number => v != null)
      .map(v => +v);
  }

  /**
   * Productos del picker: filtrados por el buscador y ordenados
   * alfabéticamente para un scroll predecible en una sola columna.
   */
  get productosVisibles(): Producto[] {
    let lista = this.productos;

    const term = this.pickerSearch.trim().toLowerCase();
    if (term) {
      lista = lista.filter(p => p.nombre.toLowerCase().includes(term));
    }

    return [...lista].sort((a, b) =>
      this.nombreCorto(a.nombre).localeCompare(
        this.nombreCorto(b.nombre), 'es', { sensitivity: 'base' }
      )
    );
  }

  ngOnInit(): void {
    this.initForm();
    this.cargarProductos();
    this.cargarEscalas();

    if (this.browser) {
      const mq = window.matchMedia('(min-width: 1024px)');
      this.esDesktop = mq.matches;
      const alCambiar = () => { this.esDesktop = mq.matches; if (this.esDesktop) this.previewAbierta = false; };
      mq.addEventListener('change', alCambiar);
      this.destroyRef.onDestroy(() => mq.removeEventListener('change', alCambiar));
    }

    // Los avisos de «faltan datos» se van solos cuando ya no aplican.
    const sub = this.cotizacionForm.valueChanges.subscribe(() => {
      if (this.error === 'Completa los campos obligatorios' && this.cotizacionForm.valid) this.error = '';
      if (this.error === 'Agrega al menos un producto al carrito' && this.items.length > 0) this.error = '';
    });
    this.destroyRef.onDestroy(() => sub.unsubscribe());

    // Atajos desde la agenda («Cotizar para este día») o desde un cliente.
    const q = this.route.snapshot.queryParamMap;
    const fecha = q.get('fecha');
    const telefono = q.get('telefono');

    // Lo que quedó a medias (p. ej. se cortó la conversación) se recupera al volver.
    if (!this.route.snapshot.paramMap.get('id') && !fecha && !telefono) this.restaurarBorradorLocal();
    const auto = this.cotizacionForm.valueChanges.pipe(debounceTime(400))
      .subscribe(() => this.guardarBorradorLocal());
    this.destroyRef.onDestroy(() => auto.unsubscribe());
    if (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha)) this.cotizacionForm.patchValue({ fechaEvento: fecha });
    if (telefono) this.cotizacionForm.patchValue({ clienteTelefono: telefono });

    const idParam = this.route.snapshot.paramMap.get('id');
    if (idParam) {
      const id = Number(idParam);
      if (!id || isNaN(id)) {
        this.router.navigate(['/historial']);
        return;
      }
      this.cargarCotizacionParaEditar(id);
    }
  }

  /**
   * Precarga el formulario con los datos de una cotización existente.
   * Depende de que DetalleResponse incluya productoId (null = personalizado).
   */
  private cargarCotizacionParaEditar(id: number): void {
    this.cargando = true;
    this.cotizacionService.buscarPorId(id).subscribe({
      next: (cotizacion) => {
        if (cotizacion.estado === 'ACEPTADA' || cotizacion.estado === 'RECHAZADA') {
          this.router.navigate(['/historial', id]);
          return;
        }
        // Guarda: si el backend aún no expone productoId en DetalleResponse,
        // precargar y guardar convertiría cada ítem del catálogo en manual
        // (e ilimitados a cantidad/precio 0). Bloqueamos la edición hasta entonces.
        if (cotizacion.detalles.some(d => !('productoId' in d))) {
          this.error = 'No se puede editar todavía: el backend debe exponer productoId en DetalleResponse.';
          this.cargando = false;
          return;
        }
        this.precargarFormulario(cotizacion);
        this.cargando = false;
      },
      error: () => {
        this.error = 'No se pudo cargar la cotización para editar.';
        this.cargando = false;
      }
    });
  }

  private precargarFormulario(cotizacion: CotizacionResponse): void {
    this.cotizacionId = cotizacion.id;
    this.numeroCotizacion = cotizacion.numeroCotizacion;

    this.cotizacionForm.patchValue({
      clienteTelefono: cotizacion.clienteTelefono,
      lugarEvento:     cotizacion.lugarEvento,
      tipoEvento:      cotizacion.tipoEvento || '',
      fechaEvento:     cotizacion.fechaEvento,
      notas:           cotizacion.notas || '',
      descuento:       cotizacion.descuento || 0,
      movilidad:       cotizacion.movilidad || 0,
      horasServicio:   cotizacion.horasServicio || '',
    });

    this.items.clear();
    cotizacion.detalles.forEach(det => this.items.push(this.crearGrupoDesdeDetalle(det)));
  }

  /** Reconstruye un FormGroup de ítem desde una línea de DetalleResponse. */
  private crearGrupoDesdeDetalle(det: DetalleResponse): FormGroup {
    const esPersonalizado = det.productoId == null;

    return this.fb.group({
      productoId:           [det.productoId],
      cantidad:             [det.esIlimitado ? null : det.cantidad],
      esIlimitado:          [det.esIlimitado],
      precioUnitarioManual: [det.esIlimitado ? null : det.precioUnitario],
      descripcionManual:    [esPersonalizado ? (det.descripcionManual ?? det.productoNombre) : null],
      esPersonalizado:      [esPersonalizado],
      nombreProducto:       [det.productoNombre],
      precioUnitarioVista:  [det.precioUnitario],
      subtotalItem:         [det.subtotal],
    });
  }

  private initForm(): void {
    this.cotizacionForm = this.fb.group({
      clienteTelefono: ['', Validators.required],
      lugarEvento:     ['', Validators.required],
      tipoEvento:      [''],
      fechaEvento:     ['', Validators.required],
      notas:           [''],
      descuento:       [0, [Validators.required, Validators.min(0)]],
      movilidad:       [0, [Validators.required, Validators.min(0)]],
      horasServicio:   [''],
      items:           this.fb.array([])
    });
  }

  private cargarProductos(): void {
    this.productoService.listarActivos().subscribe({
      next: (data) => this.productos = data,
      error: () => this.error = 'No se pudieron cargar los productos. ¿Está corriendo el backend?'
    });
  }

  private cargarEscalas(): void {
    this.productoService.listarEscalas().subscribe({
      next: (data) => this.escalas = data,
      error: () => console.warn('No se pudieron cargar las escalas de precio')
    });
  }

  private buscarEscala(productoId: number, cantidad: number): ProductoPrecioEscala | undefined {
    return this.escalas.find(e => e.productoId === productoId && e.cantidad === cantidad);
  }

  /** Mapa de emojis por palabra clave del nombre del producto. */
  emojiPara(producto: { nombre: string; categoria: string }): string {
    return emojiProducto(producto);
  }

  formatCategoria(categoria: string): string {
    if (categoria === 'ilimitado') return 'Ilimitado';
    if (categoria === 'snack') return 'Snack';
    return categoria.charAt(0).toUpperCase() + categoria.slice(1);
  }

  /** Nombre limpio para el tile del picker. */
  nombreCorto(nombre: string): string {
    return nombre
      .replace(/^Carrito de /i, '')
      .replace(/^Estación de /i, '')
      .replace(/^Barra de /i, '')
      .replace(/^Dispensador de /i, '');
  }

  /** Toggle del chip de tipo de evento — re-tocarlo des-selecciona. */
  seleccionarTipo(tipo: TipoEvento): void {
    const actual = this.cotizacionForm.get('tipoEvento')?.value;
    const yaActivo = actual === tipo.name || actual === tipo.id;
    this.cotizacionForm.patchValue({ tipoEvento: yaActivo ? '' : tipo.name });
  }

  esTipoActivo(tipo: TipoEvento): boolean {
    const v = this.cotizacionForm.get('tipoEvento')?.value;
    return v === tipo.name || v === tipo.id;
  }

  /* ── Picker ── */
  abrirPicker(): void {
    this.pickerSearch = '';
    this.pickerOpen = true;
  }
  cerrarPicker(): void { this.pickerOpen = false; }

  cerrarConfirmacion(): void {
    if (this.cargando || this.guardandoBorrador) return;
    this.confirmOpen = false;
  }

  confirmarGeneracion(): void {
    if (this.cargando || this.guardandoBorrador) return;
    this.confirmOpen = false;
    if (this.confirmAccion === 'borrador') {
      this.ejecutarGuardarBorrador();
    } else {
      this.guardarYDescargarPdf();
    }
  }

  seleccionarProducto(producto: Producto, cantidad?: number): void {
    if (this.idsEnCarrito.includes(producto.id)) return;

    this.items.push(this.crearGrupoProducto(producto, cantidad));
    this.cerrarPicker();
  }

  private crearGrupoProducto(producto: Producto, cantidadElegida?: number): FormGroup {
    if (producto.categoria === 'ilimitado') {
      return this.fb.group({
        productoId:           [producto.id, Validators.required],
        cantidad:             [null],
        esIlimitado:          [true],
        precioUnitarioManual: [null],
        descripcionManual:    [null],
        esPersonalizado:      [false],
        nombreProducto:       [producto.nombre],
        precioUnitarioVista:  [producto.precioUnitario],
        subtotalItem:         [producto.precioUnitario],
      });
    }

    const cantidad = cantidadElegida ?? this.cantidadDefault;
    const escala = this.buscarEscala(producto.id, cantidad);
    const subtotal = escala ? escala.precioTotal : cantidad * producto.precioUnitario;
    const precioUnit = escala ? escala.precioTotal / cantidad : producto.precioUnitario;

    return this.fb.group({
      productoId:           [producto.id, Validators.required],
      cantidad:             [cantidad],
      esIlimitado:          [false],
      precioUnitarioManual: [precioUnit],
      descripcionManual:    [null],
      esPersonalizado:      [false],
      nombreProducto:       [producto.nombre],
      precioUnitarioVista:  [precioUnit],
      subtotalItem:         [subtotal],
    });
  }

  agregarItemPersonalizado(): void {
    this.items.push(this.fb.group({
      productoId:           [null],
      cantidad:             [1],
      esIlimitado:          [false],
      precioUnitarioManual: [0],
      descripcionManual:    [''],
      esPersonalizado:      [true],
      nombreProducto:       [''],
      precioUnitarioVista:  [0],
      subtotalItem:         [0],
    }));
  }

  eliminarItem(index: number): void {
    this.items.removeAt(index);
  }

  productoDeItem(index: number): Producto | undefined {
    const id = this.items.at(index).get('productoId')?.value;
    if (id == null) return undefined;
    return this.productos.find(p => p.id === +id);
  }

  /** Cuando cambia la cantidad: si hay escala usarla, si no, recalcula subtotal con precio actual. */
  onCantidadCambiada(index: number): void {
    const itemGroup = this.items.at(index) as FormGroup;
    const cantidad = itemGroup.get('cantidad')?.value;
    const productoId = itemGroup.get('productoId')?.value;

    if (!cantidad || cantidad <= 0) {
      itemGroup.patchValue({ subtotalItem: 0 });
      return;
    }

    if (productoId) {
      const escala = this.buscarEscala(+productoId, +cantidad);
      if (escala) {
        const precioCalculado = escala.precioTotal / cantidad;
        itemGroup.patchValue({
          subtotalItem: escala.precioTotal,
          precioUnitarioVista: precioCalculado,
          precioUnitarioManual: precioCalculado,
        });
        return;
      }
    }

    const precio = +itemGroup.get('precioUnitarioManual')?.value || 0;
    if (precio > 0) {
      itemGroup.patchValue({ subtotalItem: cantidad * precio });
    }
  }

  /** Subtotal editado → recalcular precio unitario. */
  onSubtotalCambiado(index: number): void {
    const itemGroup = this.items.at(index) as FormGroup;
    const cantidad = +itemGroup.get('cantidad')?.value || 0;
    const subtotal = +itemGroup.get('subtotalItem')?.value || 0;

    if (cantidad > 0 && subtotal >= 0) {
      const precioCalculado = subtotal / cantidad;
      itemGroup.patchValue({
        precioUnitarioVista: precioCalculado,
        precioUnitarioManual: precioCalculado,
      });
    }
  }

  /** Precio unitario editado → recalcular subtotal. */
  onPrecioManualCambiado(index: number): void {
    const itemGroup = this.items.at(index) as FormGroup;
    const cantidad = +itemGroup.get('cantidad')?.value || 0;
    const precio = +itemGroup.get('precioUnitarioManual')?.value || 0;

    if (cantidad > 0 && precio >= 0) {
      itemGroup.patchValue({
        precioUnitarioVista: precio,
        subtotalItem: cantidad * precio,
      });
    }
  }

  generarPdf(): void {
    if (!this.validarFormulario()) return;

    this.error = '';
    this.confirmAccion = 'pdf';
    this.confirmOpen = true;
  }

  /** Validación compartida entre "Generar cotización" y "Guardar borrador". */
  private validarFormulario(): boolean {
    this.avisarExcesoFilas = false;
    if (this.cotizacionForm.invalid) {
      this.cotizacionForm.markAllAsTouched();
      this.error = 'Completa los campos obligatorios';
      this.enfocarPrimerError();
      return false;
    }

    if (this.items.length === 0) {
      this.error = 'Agrega al menos un producto al carrito';
      return false;
    }

    if (this.mensajeExcesoFilas) {
      // El texto lo calcula el getter: el aviso se va solo en cuanto la cotización vuelve a caber.
      this.error = '';
      this.avisarExcesoFilas = true;
      return false;
    }

    return true;
  }

  /** El backend responde 400 con un `message` pensado para el usuario (p. ej. el tope de filas del PDF). */
  private mensajeDeError(err: unknown, porDefecto: string): string {
    const e = err as HttpErrorResponse;
    return e?.status === 400 && typeof e.error?.message === 'string' ? e.error.message : porDefecto;
  }

  /** Valida y abre el diálogo de confirmación para guardar como borrador. */
  guardarBorrador(): void {
    if (this.cargando || this.guardandoBorrador) return;
    if (!this.validarFormulario()) return;

    this.error = '';
    this.confirmAccion = 'borrador';
    this.confirmOpen = true;
  }

  /**
   * Guarda la cotización sin descargar el PDF. Al crear se pide explícitamente
   * BORRADOR (sin el flag el backend la crea ENVIADA); en modo edición el PUT
   * conserva el estado actual.
   */
  private ejecutarGuardarBorrador(): void {
    this.guardandoBorrador = true;

    const formValue = this.cotizacionForm.value as CotizacionFormValue;
    const request = this.crearCotizacionRequest(formValue);

    const peticion$ = this.modoEdicion
      ? this.cotizacionService.actualizar(this.cotizacionId!, request)
      : this.cotizacionService.crear({ ...request, borrador: true });

    peticion$.subscribe({
      next: (cotizacion) => {
        this.guardandoBorrador = false;
        this.olvidarBorradorLocal();
        this.router.navigate(['/historial', cotizacion.id]);
      },
      error: (err) => {
        this.error = this.mensajeDeError(err, 'Error al guardar el borrador. Verifica los datos e intenta de nuevo.');
        this.guardandoBorrador = false;
        console.error('Error:', err);
      }
    });
  }

  /**
   * Guarda (POST o PUT), descarga el PDF y lleva al detalle de la cotización,
   * donde está WhatsApp para enviarla. Se hace en dos pasos (en vez de
   * crearYDescargarPdf) para conocer el id: si el PDF falla, la cotización ya
   * existe y se abre su detalle en lugar de invitar a crearla otra vez.
   */
  private guardarYDescargarPdf(): void {
    this.cargando = true;
    this.error = '';

    const formValue = this.cotizacionForm.value as CotizacionFormValue;
    const request = this.crearCotizacionRequest(formValue);

    const peticion$ = this.modoEdicion
      ? this.cotizacionService.actualizar(this.cotizacionId!, request)
      : this.cotizacionService.crear(request);

    peticion$.subscribe({
      next: (cotizacion) => {
        this.olvidarBorradorLocal();
        const itemsDesc = formValue.items
          .map(item => this.descripcionParaArchivo(item))
          .join(', ');
        // En modo invitado el archivo no debe llevar la marca real del negocio.
        const prefijo = this.auth.esInvitado() ? 'Cotizacion' : 'Cotizacion ABYLU';

        this.cotizacionService.descargarPdf(cotizacion.id).subscribe({
          next: (pdfBlob) => {
            guardarBlob(pdfBlob, `${prefijo} - ${itemsDesc}.pdf`);
            this.cargando = false;
            this.toast.mostrar(`${cotizacion.numeroCotizacion} · PDF descargado`);
            this.router.navigate(['/historial', cotizacion.id]);
          },
          error: () => {
            this.cargando = false;
            this.toast.mostrar('No se pudo descargar el PDF.', 'error', 3600);
            this.router.navigate(['/historial', cotizacion.id]);
          }
        });
      },
      error: (err) => {
        this.error = this.mensajeDeError(err, this.modoEdicion
          ? 'Error al guardar los cambios. Verifica los datos e intenta de nuevo.'
          : 'Error al generar el PDF. Verifica los datos e intenta de nuevo.');
        this.cargando = false;
        console.error('Error:', err);
      }
    });
  }

  private crearCotizacionRequest(formValue: CotizacionFormValue): CrearCotizacionRequest {
    return {
      clienteTelefono: formValue.clienteTelefono,
      fechaEvento: formValue.fechaEvento,
      tipoEvento: formValue.tipoEvento || '',
      lugarEvento: formValue.lugarEvento,
      notas: formValue.notas || '',
      descuento: +formValue.descuento || 0,
      movilidad: +formValue.movilidad || 0,
      horasServicio: formValue.horasServicio?.toString() || '',
      items: formValue.items.map(item => this.crearItemRequest(item)),
    };
  }

  private descripcionParaArchivo(item: CotizacionFormItem): string {
    if (item.esPersonalizado) {
      return `${item.cantidad} ${item.descripcionManual || 'Personalizado'}`;
    }

    const nombre = item.nombreProducto || 'Producto';
    if (item.esIlimitado && nombre.toLowerCase() === 'dispensador de bebidas') {
      return `16 Lt. ${nombre}`;
    }

    return item.esIlimitado ? `Ilimitado ${nombre}` : `${item.cantidad} ${nombre}`;
  }

  private crearItemRequest(item: CotizacionFormItem): ItemCotizacionRequest {
    if (item.esPersonalizado) {
      return {
        productoId: null,
        cantidad: +item.cantidad!,
        esIlimitado: false,
        precioUnitarioManual: +item.precioUnitarioManual!,
        descripcionManual: item.descripcionManual,
      };
    }

    return {
      productoId: +item.productoId!,
      cantidad: item.esIlimitado ? null : +item.cantidad!,
      esIlimitado: item.esIlimitado,
      precioUnitarioManual: item.precioUnitarioManual != null ? +item.precioUnitarioManual : null,
      descripcionManual: null,
    };
  }

  // ══════════ Compositor: entrada rápida ══════════

  /** Lleva la vista (y el foco) a la primera fila que hay que corregir. */
  private enfocarPrimerError(): void {
    if (!this.browser) return;
    setTimeout(() => {
      const campo = this.host.querySelector<HTMLElement>('.composer .ng-invalid[formcontrolname]');
      if (!campo) return;
      campo.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      // La fecha abre su selector al enfocarla en móvil: solo se lleva la vista.
      if ((campo as HTMLInputElement).type !== 'date') campo.focus({ preventScroll: true });
    });
  }

  /** Fila con error visible (tras intentar generar o al salir del campo). */
  invalido(nombre: string): boolean {
    const c = this.cotizacionForm.get(nombre);
    return !!c && c.invalid && c.touched;
  }

  /** Datos obligatorios que faltan, en palabras (para la barra). */
  get faltantes(): string[] {
    const f: string[] = [];
    if (this.cotizacionForm.get('clienteTelefono')?.invalid) f.push('teléfono');
    if (this.cotizacionForm.get('lugarEvento')?.invalid) f.push('lugar');
    if (this.cotizacionForm.get('fechaEvento')?.invalid) f.push('fecha');
    if (this.items.length === 0) f.push('carritos');
    return f;
  }

  /** Pegar «+51 987 654 321» desde WhatsApp deja solo los 9 dígitos. */
  onPegarTelefono(event: ClipboardEvent): void {
    const texto = event.clipboardData?.getData('text') ?? '';
    let digitos = texto.replace(/\D/g, '');
    if (digitos.length === 11 && digitos.startsWith('51')) digitos = digitos.slice(2);
    if (digitos.length === 9) {
      event.preventDefault();
      this.cotizacionForm.patchValue({ clienteTelefono: digitos });
    }
  }

  /** Atajos de fecha: hoy, mañana y el próximo fin de semana. */
  get atajosFecha(): { iso: string; label: string }[] {
    const h = hoy();
    const lista = [
      { iso: isoLocal(h), label: 'Hoy' },
      { iso: isoLocal(sumarDias(h, 1)), label: 'Mañana' },
    ];
    for (let i = 2; i <= 8 && lista.length < 4; i++) {
      const d = sumarDias(h, i);
      if (d.getDay() === 6 || d.getDay() === 0) lista.push({ iso: isoLocal(d), label: atajoDia(d) });
    }
    return lista;
  }

  /** Tocar el chip «otra fecha» abre el calendario del sistema (si el navegador lo permite). */
  abrirSelectorFecha(event: Event): void {
    const input = (event.currentTarget as HTMLElement).querySelector('input');
    try { (input as HTMLInputElement & { showPicker?: () => void })?.showPicker?.(); } catch { /* sin gesto válido */ }
  }

  elegirFecha(iso: string): void {
    const c = this.cotizacionForm.get('fechaEvento')!;
    c.setValue(iso);
    c.markAsTouched();
  }

  get fechaElegida(): string {
    return this.cotizacionForm.get('fechaEvento')?.value || '';
  }

  /** La fecha elegida no es ninguno de los atajos: se resalta el selector. */
  get fechaEsOtra(): boolean {
    const f = this.fechaElegida;
    return !!f && !this.atajosFecha.some(a => a.iso === f);
  }

  get fechaLegible(): string {
    return fechaCorta(this.fechaElegida);
  }

  pasoHoras(delta: number): void {
    const c = this.cotizacionForm.get('horasServicio')!;
    const actual = Number(c.value) || 0;
    const sig = Math.min(24, Math.max(1, (actual || (delta > 0 ? 0 : 2)) + delta));
    c.setValue(sig);
  }

  /** Escalas de un producto, de menor a mayor cantidad. */
  escalasDe(productoId: number | null | undefined): ProductoPrecioEscala[] {
    if (productoId == null) return [];
    return this.escalas
      .filter(e => e.productoId === +productoId)
      .sort((a, b) => a.cantidad - b.cantidad);
  }

  /**
   * Stepper de cantidad: con escalas salta a la escala anterior/siguiente (lo que
   * se cotiza casi siempre); sin escalas, de 10 en 10 (de 1 en 1 los personalizados).
   */
  pasoCantidad(index: number, delta: number): void {
    const g = this.items.at(index) as FormGroup;
    const actual = Number(g.get('cantidad')?.value) || 0;
    const escalas = this.escalasDe(g.get('productoId')?.value).map(e => e.cantidad);
    let sig: number;
    const sigEscala = delta > 0 ? escalas.find(q => q > actual) : [...escalas].reverse().find(q => q < actual);
    if (sigEscala != null) {
      sig = sigEscala;
    } else {
      const paso = g.get('esPersonalizado')?.value ? 1 : 10;
      sig = Math.max(1, actual + delta * paso);
    }
    g.patchValue({ cantidad: sig });
    this.onCantidadCambiada(index);
  }

  elegirEscala(index: number, cantidad: number): void {
    (this.items.at(index) as FormGroup).patchValue({ cantidad });
    this.onCantidadCambiada(index);
  }

  estaAbierto(item: AbstractControl): boolean {
    return this.abiertos.has(item);
  }

  toggleAbierto(item: AbstractControl): void {
    if (this.abiertos.has(item)) this.abiertos.delete(item);
    else this.abiertos.add(item);
  }

  /** Filas que ocupará la tabla del PDF (ítems + la movilidad cuando hay descuento). */
  get filasPdf(): number {
    return this.items.length + (this.movilidadEnTabla ? 1 : 0);
  }

  get movilidad(): number {
    return +this.cotizacionForm.get('movilidad')?.value || 0;
  }

  get descuento(): number {
    return +this.cotizacionForm.get('descuento')?.value || 0;
  }

  /** Productos del picker agrupados por categoría (con búsqueda, una sola lista). */
  get gruposPicker(): { categoria: string; productos: Producto[] }[] {
    const visibles = this.productosVisibles;
    if (this.pickerSearch.trim()) return [{ categoria: '', productos: visibles }];
    const mapa = new Map<string, Producto[]>();
    visibles.forEach(p => mapa.set(p.categoria, [...(mapa.get(p.categoria) ?? []), p]));
    return [...mapa.entries()]
      .sort(([a], [b]) => this.formatCategoria(a).localeCompare(this.formatCategoria(b), 'es'))
      .map(([categoria, productos]) => ({ categoria, productos }));
  }

  /** Precio de referencia en el picker: la escala más chica o el precio fijo. */
  precioPicker(p: Producto): string {
    if (p.categoria === 'ilimitado') return `Ilimitado · S/ ${p.precioUnitario.toFixed(2)}`;
    const esc = this.escalasDe(p.id);
    if (esc.length) {
      const minimo = Math.min(...esc.map(e => e.precioTotal / e.cantidad));
      return `Desde S/ ${minimo.toFixed(2)} c/u · toca una escala`;
    }
    return p.precioUnitario > 0 ? `S/ ${p.precioUnitario.toFixed(2)} c/u` : 'Sin precio: lo pones tú';
  }

  // ══════════ Vista previa ══════════

  tel(t: string): string { return telefonoLegible(t); }
  corta(iso: string): string { return fechaCorta(iso); }
  larga(iso: string): string { return fechaLarga(iso); }

  nombreItem(item: AbstractControl): string {
    if (item.get('esPersonalizado')?.value) return item.get('descripcionManual')?.value || 'Producto personalizado';
    return item.get('nombreProducto')?.value || 'Producto';
  }

  /** Subtotal tal como lo imprime el PDF: con descuento, la movilidad va dentro de la tabla. */
  get subtotalPdf(): number {
    return this.subtotal + (this.movilidadEnTabla ? this.movilidad : 0);
  }

  // ══════════ Borrador local (solo en este dispositivo) ══════════

  /** Se recuperó una cotización a medias: se muestra el aviso con «Empezar de cero». */
  borradorRecuperado = false;

  private get claveLocal(): string {
    return `abylu_compositor_${this.auth.usuario() ?? 'anon'}`;
  }

  private guardarBorradorLocal(): void {
    if (!this.browser || this.modoEdicion) return;
    const v = this.cotizacionForm.getRawValue();
    const vacio = !v.clienteTelefono && !v.lugarEvento && !v.fechaEvento && this.items.length === 0;
    try {
      if (vacio) localStorage.removeItem(this.claveLocal);
      else localStorage.setItem(this.claveLocal, JSON.stringify({ t: Date.now(), v }));
    } catch { /* almacenamiento lleno o bloqueado: no es crítico */ }
  }

  private restaurarBorradorLocal(): void {
    if (!this.browser) return;
    try {
      const raw = localStorage.getItem(this.claveLocal);
      if (!raw) return;
      const { t, v } = JSON.parse(raw) as { t: number; v: CotizacionFormValue & { items: Record<string, unknown>[] } };
      // Más de 3 días: ya no es «lo que estaba haciendo».
      if (!v || Date.now() - t > 3 * 86_400_000) { localStorage.removeItem(this.claveLocal); return; }
      const { items, ...campos } = v;
      this.cotizacionForm.patchValue(campos);
      (items ?? []).forEach(item => this.items.push(this.fb.group({
        ...Object.fromEntries(Object.entries(item).map(([k, val]) => [k, [val]])),
        productoId: [item['productoId'], item['esPersonalizado'] ? [] : Validators.required],
      })));
      this.borradorRecuperado = true;
    } catch {
      /* JSON corrupto: se ignora */
    }
  }

  private olvidarBorradorLocal(): void {
    this.borradorRecuperado = false;
    if (!this.browser) return;
    try { localStorage.removeItem(this.claveLocal); } catch { /* sin almacenamiento */ }
  }

  /** «Empezar de cero»: limpia el formulario y olvida lo guardado. */
  empezarDeCero(): void {
    this.items.clear();
    this.cotizacionForm.reset({
      clienteTelefono: '', lugarEvento: '', tipoEvento: '', fechaEvento: '',
      notas: '', descuento: 0, movilidad: 0, horasServicio: '',
    });
    this.error = '';
    this.avisarExcesoFilas = false;
    this.olvidarBorradorLocal();
  }
}
