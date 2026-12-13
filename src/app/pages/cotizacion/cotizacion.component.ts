import { rescatarFoco, vigilarFoco } from '../../shared/ui/foco';
import { Title } from '@angular/platform-browser';
import { AfterViewInit, ChangeDetectorRef, Component, DestroyRef, ElementRef, HostListener, OnInit, PLATFORM_ID, inject, OnDestroy } from '@angular/core';
import { CommonModule, Location, isPlatformBrowser } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, NavigationCancel, NavigationEnd, NavigationError, Router, RouterLink } from '@angular/router';
import { ReactiveFormsModule, FormsModule, FormBuilder, FormGroup, FormArray, Validators, AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import { HeaderComponent } from '../../components/header/header.component';
import { SheetDirective } from '../../shared/ui/sheet.directive';
import { EventoIconoComponent } from '../../shared/ui/evento-icono.component';
import { emojiProducto } from '../../shared/ui/emoji';
import { guardarBlob } from '../../shared/ui/descarga';
import { ToastService, recortar } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { coincideBusqueda, formatCategoria, paraBuscar } from '../../shared/ui/texto';
import { ConCambiosSinGuardar } from '../../guards/cambios-sin-guardar.guard';
import { atajoDia, esCelularValido, fechaCorta, fechaLarga, hoy, isoLocal, normalizarTelefono, sumarDias, telefonoLegible } from '../../shared/ui/fechas';
import { ProductoService, CotizacionService } from '../../core/services';
import { AuthService } from '../../core/services/auth.service';
import { Observable, ReplaySubject, forkJoin, of } from 'rxjs';
import { catchError, debounceTime, defaultIfEmpty, filter, take } from 'rxjs/operators';
import { Producto, ProductoPrecioEscala, CrearCotizacionRequest, ItemCotizacionRequest, CotizacionResponse, DetalleResponse } from '../../shared/models';
import { ProductoGestion } from '../../shared/models';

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
  /** El precio lo puso la usuaria: cambiar la cantidad ya no lo recalcula por escala. */
  precioManual?: boolean;
  subtotalFijo?: number | null;
}

/** Valores con los que se arma el FormGroup de un ítem. */
type ValoresItem = Partial<CotizacionFormItem> & {
  precioUnitarioVista?: number | null; subtotalItem?: number | null; subtotalFijo?: number | null;
  cobroEscala?: number | null; importeSinCantidad?: boolean; importeBase?: number | null; cantidadBase?: number | null;
};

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

/** Largo máximo de los textos libres (columnas varchar(255) del backend). */
export const MAX_TEXTO = 255;

const celular: ValidatorFn = (c) =>
  !c.value || esCelularValido(c.value) ? null : { celular: true };

/** 1234.5 → «1,234.50» (mismo formato que el resto de importes de la app). */
const soles2 = (n: number): string =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const textoNoVacio: ValidatorFn = (c) =>
  typeof c.value === 'string' && c.value.trim() === '' && c.value !== '' ? { required: true } : null;

const entero: ValidatorFn = (c) =>
  c.value === null || c.value === '' || Number.isInteger(+c.value) ? null : { entero: true };

/** Redondeo al céntimo (precios que se muestran y se envían). */
/**
 * Al céntimo, mitad hacia arriba. `Math.round(n * 100) / 100` dejaba 1.005 en 1.00 (100.4999… en
 * binario) y subía 1.115 a 1.12: el mismo «…5» se redondeaba distinto según el número (QA 33).
 */
const centimos = (n: number) => Math.round(Number((n * 100).toPrecision(15))) / 100;

/** Topes de un producto de la cotización: más allá es casi seguro un error de tipeo. */
const MAX_CANTIDAD = 10_000;

/**
 * Guardado de una cotización nueva que sigue en curso tras salir de la pantalla (misma pestaña).
 * Si se vuelve a «Nueva cotización» antes de que termine, la pantalla nueva lo espera y termina
 * como él, en vez de presentarla «a medias» con un aviso falso y dejar guardarla dos veces (QA 41).
 */
interface EnvioDudoso { tel: string; fecha: string; lugar: string; desde: number; /** Lo que se mandó, para saber si después cambió. */ v?: string }
interface EnvioNueva { clave: string; pdf: boolean; adoptante: CotizacionComponent | null; latido?: ReturnType<typeof setInterval> }
let envioNueva: EnvioNueva | null = null;

/**
 * Cambios sin guardar de una edición, en el dispositivo: `base` es la cotización del servidor sobre la
 * que se hicieron y `envio`, lo que se mandaría al guardarlos (para saber si ya están guardados).
 */
interface CopiaEdicion { t: number; base: string | null; envio: string; v: CotizacionFormValue }

/**
 * Identifica esta pestaña (sessionStorage sobrevive a recargar, pero es de cada pestaña): la marca
 * de «guardándose» dice quién guarda, para distinguir «se recargó esta» de «la guarda otra» (QA 42).
 */
const idPestana = (): string => {
  try {
    let id = sessionStorage.getItem('abylu_pestana');
    if (!id) { id = Math.random().toString(36).slice(2, 10); sessionStorage.setItem('abylu_pestana', id); }
    return id;
  } catch { return ''; }
};
/** La pestaña que guarda renueva su marca cada 2 s; más vieja que esto, ya no está guardando. */
const MARCA_VIVA_MS = 6000;
const MAX_PRECIO_UNITARIO = 100_000;

/**
 * Importe con el que una fila cuenta en el total, al céntimo; `null` si aún no cuenta
 * (cantidad o precio inválidos). La fila, la vista previa y el total usan esta misma regla.
 */
function importeDeFila(it: AbstractControl): number | null {
  const cuenta = it.get('esIlimitado')?.value
    || (!!it.get('cantidad')?.valid && !!it.get('precioUnitarioManual')?.valid);
  return cuenta ? centimos(Math.max(0, +it.get('subtotalItem')?.value || 0)) : null;
}

/** Suma de los ítems cuya cantidad y precio son válidos (los demás aún no cuentan). */
function subtotalValido(items: AbstractControl[]): number {
  return centimos(items.reduce((s, it) => s + (importeDeFila(it) ?? 0), 0));
}

@Component({
  selector: 'app-cotizacion',
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterLink, HeaderComponent, SheetDirective, EventoIconoComponent],
  templateUrl: './cotizacion.component.html',
  styleUrl: './cotizacion.component.css'
})
export class CotizacionComponent implements OnInit, AfterViewInit, OnDestroy, ConCambiosSinGuardar {
  /** Tras «Reintentar», el foco no se pierde cuando el botón desaparece. */
  protected readonly vigilarFoco = vigilarFoco;


  private fb = inject(FormBuilder);
  private productoService = inject(ProductoService);
  private cotizacionService = inject(CotizacionService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private location = inject(Location);
  /**
   * Adónde se llegó con un clic (no con Atrás/Adelante) desde una pantalla anterior: si fue el
   * detalle de esta misma cotización, al guardar se vuelve a esa entrada del historial.
   */
  private readonly urlPrevia: string | null = (() => {
    const nav = this.router.getCurrentNavigation();
    if (!nav || nav.trigger !== 'imperative' || nav.extras.replaceUrl) return null;
    return nav.previousNavigation?.finalUrl ? this.router.serializeUrl(nav.previousNavigation.finalUrl) : null;
  })();
  private auth = inject(AuthService);
  private host: HTMLElement = inject(ElementRef).nativeElement;
  private toast = inject(ToastService);
  private titulo = inject(Title);
  private confirm = inject(ConfirmService);
  private destroyRef = inject(DestroyRef);
  private cdr = inject(ChangeDetectorRef);
  private browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly cantidadDefault = 50;

  /** Desktop (≥64em, 1024 px con la letra normal): vista previa en vivo a la derecha. */
  esDesktop = false;
  /** Vista previa en sheet (móvil). */
  previewAbierta = false;
  /** Ítems con el editor de precio desplegado. */
  /** Fila con «Ajustar precio» abierto (una a la vez). */
  private abierto: AbstractControl | null = null;

  productos: Producto[] = [];
  escalas: ProductoPrecioEscala[] = [];

  /** ID de la cotización en modo edición. null = modo creación. */
  cotizacionId: number | null = null;
  /** Número visible de la cotización editada (para títulos/labels). */
  numeroCotizacion = '';
  /** La cotización que se edita ya se envió: el cliente tiene la versión anterior (QA 24). */
  editandoEnviada = false;

  cargando = false;
  guardandoBorrador = false;
  private _error = '';
  /** Al aparecer un error se calla el aviso de progreso: se oía «Guardando…» después (QA 30). */
  get error(): string { return this._error; }
  set error(texto: string) {
    this._error = texto;
    if (texto) this.callar();
  }

  /** Se intentó generar o guardar: desde ahí todos los errores de campo quedan a la vista. */
  intentado = false;
  /** Fecha con la que llegó la cotización editada: puede quedar en el pasado sin bloquear. */
  private fechaOriginal = '';
  /** Teléfono guardado de la cotización que se edita (tal cual lo tiene el backend). */
  private telefonoOriginal = '';
  /** Valor del formulario recién precargado (edición), para saber si hay cambios sin guardar. */
  private valorInicial = '';
  /** Ya se guardó: salir no pide confirmación. */
  private guardado = false;
  readonly maxTexto = MAX_TEXTO;
  readonly maxCantidad = MAX_CANTIDAD;

  /** Cerca del máximo se muestra el contador (el campo no deja pasar de 255: así no es en silencio). */
  cercaDelMaximo(valor: string | null | undefined): boolean {
    return (valor?.length ?? 0) > MAX_TEXTO - 40;
  }

  get modoEdicion(): boolean {
    return this.cotizacionId != null || this.idRuta != null;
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

  /**
   * Suma de los ítems. Un ítem con cantidad o precio inválidos (0, negativo, decimales en
   * la cantidad) no suma: el total en vivo nunca muestra una cifra que no se podría guardar.
   */
  get subtotal(): number {
    return subtotalValido(this.items.controls);
  }

  get total(): number {
    const total = this.subtotal + this.movilidad - this.descuento;
    return total > 0 ? centimos(total) : 0;
  }

  /**
   * El total aún deja fuera algo escrito (una línea, el descuento o la movilidad con datos
   * inválidos): se rotula «provisional» y se atenúa, para no dictarle al cliente una cifra que
   * no es (QA 26).
   */
  get totalProvisional(): boolean {
    return this.descuentoSinAplicar || this.movilidadSinAplicar
      || this.items.controls.some(it => importeDeFila(it) === null)
      // Cotización recuperada con los precios aún cargando: lo que se ve es una estimación (QA 41).
      || (this.esperandoPrecios && this.items.controls.some(it => {
        const v = it.getRawValue();
        return v.productoId != null && !v.esPersonalizado && !v.precioManual && !v.esIlimitado;
      }))
      || this.items.controls.some(it => this.precioDesconocido(it));
  }

  /**
   * Filas de productos que caben en la tabla del PDF sin que salte a una segunda página.
   * Debe coincidir con PlantillaService.MAX_FILAS_ITEMS del backend.
   */
  readonly maxFilasPdf = 8;

  /** Con descuento, la movilidad se imprime como una fila más de la tabla del PDF (igual que el backend). */
  get movilidadEnTabla(): boolean {
    // Solo un descuento y una movilidad que cuentan en el total (válidos): el contador de líneas y
    // el aviso «no cabe» hablan de lo mismo que la vista previa, y no culpan a los productos de
    // un descuento que hay que corregir.
    return this.descuento > 0 && this.movilidad > 0;
  }

  /**
   * Horas que se cotizan si no se escriben: las mismas que pone el backend
   * (4 si algún producto del catálogo va para 50 o más, si no 3).
   */
  get horasPorDefecto(): number {
    const grande = this.items.controls.some(it =>
      it.get('productoId')?.value != null && !it.get('esIlimitado')?.value && (+it.get('cantidad')?.value || 0) >= 50);
    return grande ? 4 : 3;
  }

  /** Horas que irán en la cotización: las escritas o, si está vacío, las automáticas. */
  get horasEfectivas(): number {
    const c = this.cotizacionForm.get('horasServicio')!;
    const v = c.value;
    return v !== null && v !== '' && c.valid ? +v : this.horasPorDefecto;
  }

  get horasAutomaticas(): boolean {
    const v = this.cotizacionForm.get('horasServicio')?.value;
    return v === null || v === '';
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
      return `Una cotización admite como máximo ${this.maxFilasPdf} productos y esta tiene ${items}. ${quitar} para continuar.`;
    }
    // Quitar el descuento saca la movilidad de la tabla: solo basta si sobra esa línea.
    const oDescuento = items <= this.maxFilasPdf ? ' o quita el descuento' : '';
    return `Una cotización admite como máximo ${this.maxFilasPdf} líneas y esta ocupa ${filas}: `
      + `${items} productos + la movilidad, que cuenta como una línea cuando hay descuento. `
      + `${quitar}${oDescuento} para continuar.`;
  }

  /** Se pidió generar/guardar con demasiadas filas (se lleva la vista al aviso). */
  avisarExcesoFilas = false;

  /** Ya no cabe otro producto: los botones de agregar se desactivan. */
  get lleno(): boolean {
    return this.filasPdf >= this.maxFilasPdf;
  }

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

    const term = paraBuscar(this.pickerSearch);
    if (term) {
      lista = lista.filter(p => coincideBusqueda(p.nombre, this.pickerSearch));
    }

    return [...lista].sort((a, b) =>
      this.nombreCorto(a.nombre).localeCompare(
        this.nombreCorto(b.nombre), 'es', { sensitivity: 'base' }
      )
    );
  }

  ngOnInit(): void {
    // La clave del dispositivo queda fijada con la sesión actual (ver claveLocal).
    void this.claveLocal;
    this.initForm();
    this.cargarProductos();
    this.cargarEscalas();
    // Un producto desactivado (o creado) justo antes de llegar aquí: el catálogo se pone al día (QA 33).
    const cambiosCatalogo = this.productoService.cambios$.subscribe(() => this.cargarProductos());
    this.destroyRef.onDestroy(() => cambiosCatalogo.unsubscribe());
    // Otra pestaña con la misma cotización a medias (comparten la copia del dispositivo).
    if (this.browser) {
      window.addEventListener('storage', this.alCambiarAlmacen);
      this.destroyRef.onDestroy(() => window.removeEventListener('storage', this.alCambiarAlmacen));
    }

    if (this.browser) {
      const mq = window.matchMedia('(min-width: 64em)');
      this.esDesktop = mq.matches;
      const alCambiar = () => { this.esDesktop = mq.matches; if (this.esDesktop) this.previewAbierta = false; };
      mq.addEventListener('change', alCambiar);
      this.destroyRef.onDestroy(() => mq.removeEventListener('change', alCambiar));
    }

    // Atajos desde la agenda («Cotizar para este día») o desde un cliente.
    const q = this.route.snapshot.queryParamMap;
    const fecha = q.get('fecha');
    const telefono = q.get('telefono');

    // Lo que quedó a medias (p. ej. se cortó la conversación) se recupera al volver.
    const sinId = !this.route.snapshot.paramMap.get('id');
    if (sinId && !fecha && !telefono) {
      this.restaurarBorradorLocal();
      if (!this.adoptarEnvio() && this.browser && !this.modoEdicion && this.esEnvioAjeno(this.leerMarcaEnvio())) this.esperarEnvioAjeno();
    }
    // Un atajo («Otra para este cliente», «Cotizar para este día») con algo a medias: se
    // pregunta antes de pisarlo (el autoguardado lo reemplazaba sin aviso).
    else if (sinId && this.leerBorradorLocal()) {
      this.autoguardadoEnPausa = true;
      // Detrás de la pregunta se ve lo que había a medias, no un formulario ya vaciado.
      this.restaurarBorradorLocal();
      this.borradorRecuperado = false;
      setTimeout(() => this.preguntarPorBorrador(fecha, telefono));
    }
    const auto = this.cotizacionForm.valueChanges.pipe(debounceTime(400))
      .subscribe(() => {
        // Eligió «Salir sin guardar», pero la pantalla no cambió (sin red) y siguió editando.
        if (this.modoEdicion && !this.saliendoSinGuardar) this.autoguardadoEnPausa = false;
        this.guardarBorradorLocal();
      });
    // Lo anunciado («Corrige 1 dato en rojo») ya se leyó: al seguir editando no queda un texto
    // oculto que contradiga la barra.
    const limpiarAnuncio = this.cotizacionForm.valueChanges.subscribe(() => { if (this.anuncio) this.anuncio = ''; this.revisarErrorSinPrecio(); });
    this.destroyRef.onDestroy(() => limpiarAnuncio.unsubscribe());
    // Al salir (Atrás, otra pestaña de la app) se guarda lo último aunque no haya pasado el debounce.
    this.destroyRef.onDestroy(() => {
      auto.unsubscribe();
      if (!this.guardado) this.guardarBorradorLocal();
    });
    if (!this.autoguardadoEnPausa) this.aplicarAtajo(fecha, telefono);
    // El atajo ya quedó en el formulario (y el autoguardado lo guarda): sin él en la URL, recargar
    // o volver con Adelante recupera esta cotización en vez de preguntar por ella como si fuera otra.
    // Queda en el estado de esa entrada del historial: si nadie tocó el formulario, Atrás y
    // Adelante lo vuelven a abrir con el teléfono o la fecha del atajo (QA 26).
    if (sinId && (fecha || telefono) && !this.autoguardadoEnPausa) {
      this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true, state: { atajo: this.marcarAtajo(fecha, telefono) } });
    } else if (sinId && !fecha && !telefono && this.browser && !this.hayAlgoEscrito()) {
      const atajo = history.state?.atajo as { fecha?: string | null; telefono?: string | null; id?: string } | null | undefined;
      if (atajo && (atajo.fecha || atajo.telefono) && !this.atajoUsado(atajo.id)) {
        this.aplicarAtajo(atajo.fecha ?? null, atajo.telefono ?? null);
        this.idAtajo = atajo.id ?? null;
      }
    }

    const idParam = this.route.snapshot.paramMap.get('id');
    if (idParam) {
      // Solo dígitos: «1e3» sería 1000 para Number().
      const id = /^\d+$/.test(idParam) ? Number(idParam) : NaN;
      if (!Number.isInteger(id) || id <= 0) {
        // Igual que cualquier URL inexistente: se dice por qué se llega a la agenda.
        // El aviso sale al llegar: creado antes, el cambio de pantalla lo cerraría.
        this.router.navigate(['/historial'], { replaceUrl: true })
          .then(() => this.toast.mostrar('Esa página no existe: te llevamos a la agenda.', 'info', 4000));
        return;
      }
      this.cargarCotizacionParaEditar(id);
    }
  }

  /**
   * Precarga el formulario con los datos de una cotización existente.
   * Depende de que DetalleResponse incluya productoId (null = personalizado).
   */
  /** La cotización a editar no cargó: en su lugar se ofrece reintentar (nunca crear otra). */
  errorCargaEdicion = false;
  /** La cotización a editar aún no llega: el formulario no se puede tocar (QA 19). */
  cargandoEdicion = false;
  /** El fallo al abrir la cotización fue de red (no respondió el servidor). */
  cargaSinRed = false;
  /** No se pudo abrir y había cambios sin guardar de esta cotización: siguen en el dispositivo. */
  cambiosEnEspera = false;
  /** Id de la URL de edición (existe aunque la cotización todavía no haya llegado). */
  idRuta: number | null = null;

  reintentarCargaEdicion(): void {
    if (!this.idRuta) return;
    this.errorCargaEdicion = false;
    // Sin red también fallaron el catálogo y las escalas: se piden otra vez y la edición espera a
    // las respuestas nuevas. Antes se abría con «No se pudo cargar tu catálogo» con la red ya de
    // vuelta (QA 38).
    if (this.errorCatalogo && !this.cargandoCatalogo) { this.catalogoListo = new ReplaySubject<void>(1); this.cargarProductos(); }
    if (this.errorEscalas && !this.cargandoEscalas) { this.escalasListas = new ReplaySubject<void>(1); this.cargarEscalas(); }
    this.cargarCotizacionParaEditar(this.idRuta);
  }

  private cargarCotizacionParaEditar(id: number): void {
    this.idRuta = id;
    this.cargando = true;
    this.cargandoEdicion = true;
    // Con las escalas aún sin llegar, cada producto parecería «precio puesto a mano» y al
    // cambiar la cantidad conservaría el precio viejo: se precarga cuando están las dos cosas.
    forkJoin([this.cotizacionService.buscarPorId(id), this.escalasListas.pipe(take(1)), this.catalogoListo.pipe(take(1))]).subscribe({
      next: ([cotizacion]) => {
        this.cargandoEdicion = false;
        if (cotizacion.estado === 'ACEPTADA' || cotizacion.estado === 'RECHAZADA') {
          // Se llega por un enlace o la URL: se explica por qué no se abre el formulario.
          const estado = cotizacion.estado === 'ACEPTADA' ? 'aceptadas' : 'rechazadas';
          const habia = !!this.leerEdicionLocal();
          this.olvidarEdicionLocal();
          this.router.navigate(['/historial', id], { replaceUrl: true })
            .then(() => this.toast.mostrar(`${cotizacion.numeroCotizacion} ya no se puede editar: las cotizaciones ${estado} quedan como están.`
              + (habia ? ' Los cambios que no guardaste se descartaron.' : ''), 'info', habia ? 8000 : 5000));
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
      error: (e) => {
        this.cargandoEdicion = false;
        this.errorCargaEdicion = true;
        this.cargaSinRed = e?.status === 0;
        this.cambiosEnEspera = !!this.leerEdicionLocal();
        this.titulo.setTitle('No se pudo abrir la cotización · Abylu');
        this.cargando = false;
      }
    });
  }

  private precargarFormulario(cotizacion: CotizacionResponse): void {
    this.cotizacionId = cotizacion.id;
    this.cotizacionCargada = cotizacion;
    this.huellaEdicion = this.huella(cotizacion);
    this.numeroCotizacion = cotizacion.numeroCotizacion;
    this.editandoEnviada = cotizacion.estado === 'ENVIADA';
    this.titulo.setTitle(`Editar ${cotizacion.numeroCotizacion} · Abylu`);

    this.cotizacionForm.patchValue({
      // Igual que en la agenda y la vista previa: «987 654 321».
      clienteTelefono: telefonoLegible(cotizacion.clienteTelefono),
      lugarEvento:     cotizacion.lugarEvento,
      tipoEvento:      cotizacion.tipoEvento || '',
      fechaEvento:     cotizacion.fechaEvento,
      notas:           cotizacion.notas || '',
      descuento:       cotizacion.descuento || null,
      movilidad:       cotizacion.movilidad || null,
      horasServicio:   cotizacion.horasServicio || '',
    });

    this.items.clear();
    cotizacion.detalles.forEach(det => this.items.push(this.crearGrupoDesdeDetalle(det)));
    this.avisarIlimitadosConOtroPrecio(cotizacion.total);
    this.fechaOriginal = cotizacion.fechaEvento ?? '';
    this.cotizacionForm.get('fechaEvento')!.updateValueAndValidity();
    this.telefonoOriginal = cotizacion.clienteTelefono ?? '';
    this.cotizacionForm.get('clienteTelefono')!.updateValueAndValidity();
    this.valorInicial = JSON.stringify(this.cotizacionForm.getRawValue());
    // Datos guardados que hoy no pasan la validación (p. ej. un teléfono viejo): se ven ya.
    const marcar = (g: FormGroup) => Object.values(g.controls).forEach(c => { if (c.invalid) { c.markAsTouched(); c.markAsDirty(); } });
    marcar(this.cotizacionForm);
    this.items.controls.forEach(g => marcar(g as FormGroup));
    this.recuperarEdicionLocal(cotizacion);
  }

  /** Reconstruye un FormGroup de ítem desde una línea de DetalleResponse. */
  private crearGrupoDesdeDetalle(det: DetalleResponse): FormGroup {
    const esPersonalizado = det.productoId == null;
    // Si el precio guardado no es el de su escala (o aún no se conocen), se trata como puesto a mano.
    const escala = !esPersonalizado && !det.esIlimitado && det.cantidad
      ? this.tramoEscala(det.productoId!, det.cantidad) : null;
    const precioManual = !!escala
      && Math.abs(this.totalPorEscala(escala, det.cantidad!) - det.subtotal) > 0.009;
    // «Cobrar el precio de 150» con 145: lo guardado es el total de una escala mayor. Se reconoce
    // como tal y no como «precio con el que se cotizó»: al cambiar la cantidad vuelve a la escala,
    // como en una cotización nueva (con 150 cobraba S/ 946.55, más que su escala de S/ 915, QA 28).
    const cobro = precioManual && det.cantidad
      ? this.escalasDe(det.productoId!).find(e => e.cantidad > det.cantidad! && Math.abs(e.precioTotal - det.subtotal) < 0.009)
      : undefined;
    const manual = precioManual || (!esPersonalizado && !det.esIlimitado && this.escalas.length === 0);
    // El precio de escala se muestra al céntimo; uno puesto a mano se conserva tal cual
    // (es el que reproduce el subtotal guardado).
    const exacto = !esPersonalizado && !manual && escala ? this.unitarioEscala(escala) : det.precioUnitario;
    // Un precio con muchos decimales (salió de escribir el subtotal) se muestra a 4 y se
    // recuerda el subtotal guardado para volver a enviarlo idéntico.
    const unitario = det.esIlimitado || exacto == null ? exacto : Math.round(exacto * 10000) / 10000;
    const subtotalFijo = !det.esIlimitado && det.cantidad && unitario != null
      && Math.abs(centimos(det.cantidad * unitario) - det.subtotal) > 0.004 ? det.subtotal : null;
    // Un ilimitado siempre se guarda con el precio que hoy tiene en el catálogo (así lo calcula
    // el servidor): si cambió, el formulario muestra ese precio y avisa del anterior, para que
    // lo que se ve sea lo que se guarda.
    const enCatalogo = det.esIlimitado && det.productoId != null
      ? this.productos.find(p => p.id === det.productoId) : undefined;
    const precioNuevo = enCatalogo && Math.abs(enCatalogo.precioUnitario - det.subtotal) > 0.004
      ? enCatalogo.precioUnitario : null;
    // Precio puesto a mano al cotizar: el importe guardado y su cantidad son el par exacto.
    const conBase = manual && !det.esIlimitado && !!det.cantidad && det.subtotal > 0;
    const grupo = this.grupoItem({
      cobroEscala: cobro?.cantidad ?? null,
      subtotalFijo,
      importeBase: conBase ? det.subtotal : null,
      cantidadBase: conBase ? det.cantidad : null,
      precioManual: manual,
      productoId: det.productoId,
      cantidad: det.esIlimitado ? null : det.cantidad,
      esIlimitado: det.esIlimitado,
      precioUnitarioManual: det.esIlimitado ? null : unitario,
      descripcionManual: esPersonalizado ? (det.descripcionManual ?? det.productoNombre) : null,
      esPersonalizado,
      nombreProducto: det.productoNombre,
      precioUnitarioVista: precioNuevo ?? unitario,
      subtotalItem: precioNuevo ?? det.subtotal,
    });
    if (precioNuevo != null) this.precioAnterior.set(grupo, det.subtotal);
    if (precioManual && !cobro) this.precioDeCotizacion.add(grupo);
    if (!esPersonalizado && !det.esIlimitado && this.escalas.length === 0 && det.cantidad) {
      this.sinEscalas.set(grupo, { cantidad: String(det.cantidad), importe: det.subtotal, edicion: true });
    }
    return grupo;
  }

  private initForm(): void {
    this.cotizacionForm = this.fb.group({
      clienteTelefono: ['', [Validators.required, this.celularOElQueTenia]],
      lugarEvento:     ['', [Validators.required, textoNoVacio, Validators.maxLength(MAX_TEXTO)]],
      tipoEvento:      [''],
      fechaEvento:     ['', [Validators.required, this.fechaNoPasada]],
      notas:           ['', Validators.maxLength(MAX_TEXTO)],
      // Vacíos (placeholder «0»): con un 0 escrito, teclear «30» delante de él daba 300.
      descuento:       [null as number | null, [Validators.min(0), Validators.max(1000), entero, this.legible('cot-descuento')]],
      movilidad:       [null as number | null, [Validators.min(0), Validators.max(100000), this.legible('cot-movilidad')]],
      horasServicio:   ['', [Validators.min(1), Validators.max(24), entero]],
      items:           this.fb.array([])
    }, { validators: this.descuentoCabe });
  }

  /**
   * «15-» o «-» en un campo numérico: el navegador lo entrega vacío y contaba como S/ 0 sin
   * avisar (QA 28). El texto escrito solo se ve en el propio campo (validity.badInput).
   */
  private legible(id: string): ValidatorFn {
    return () => this.browser && (document.getElementById(id) as HTMLInputElement | null)?.validity?.badInput
      ? { formato: true } : null;
  }

  /**
   * Celular de 9 dígitos; en edición se respeta el teléfono que ya tenía la cotización aunque no
   * lo sea (un fijo antiguo, el de los ejemplos del modo invitado): el cliente es su teléfono, y
   * obligar a cambiarlo para guardar sería pasar la cotización a otro cliente.
   */
  private celularOElQueTenia: ValidatorFn = (c) =>
    this.telefonoSinCambios(c.value) ? null : celular(c);

  private telefonoSinCambios(v: unknown): boolean {
    return !!this.telefonoOriginal && normalizarTelefono(String(v ?? '')) === normalizarTelefono(this.telefonoOriginal);
  }

  /** Una fecha que ya pasó no sirve para un evento nuevo (en edición se respeta la que tenía). */
  private fechaNoPasada: ValidatorFn = (c) => {
    const v: string = c.value || '';
    if (!v || v === this.fechaOriginal) return null;
    // Un año de más de 4 cifras (275760) llega como fecha «válida» del navegador.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return { invalida: true };
    return v < isoLocal(hoy()) ? { pasada: true } : null;
  };

  /** El descuento no puede dejar el total en negativo (el backend lo rechaza). */
  private descuentoCabe: ValidatorFn = (g): ValidationErrors | null => {
    const descuento = +g.get('descuento')?.value || 0;
    if (descuento <= 0) return null;
    const subtotal = subtotalValido((g.get('items') as FormArray).controls);
    const mov = g.get('movilidad');
    const movilidad = mov?.valid ? Math.max(0, +mov.value || 0) : 0;
    // Igual al subtotal + movilidad dejaría una cotización de S/ 0.00: tampoco vale.
    return descuento >= subtotal + movilidad ? { descuentoMayor: true } : null;
  };

  /** Fecha mínima del selector: hoy (o la original, si se edita una cotización ya pasada). */
  /** Fecha a más de un año: no es un error (se aceptan), pero suele ser un año mal escrito. */
  get fechaLejana(): string | null {
    const v = this.cotizacionForm.get('fechaEvento')?.value as string | null;
    if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    return v > isoLocal(sumarDias(hoy(), 366)) ? fechaLarga(v) : null;
  }

  get fechaMinima(): string {
    const h = isoLocal(hoy());
    return this.fechaOriginal && this.fechaOriginal < h ? this.fechaOriginal : h;
  }

  /** El catálogo no llegó (red): el picker lo explica y ofrece reintentar. */
  errorCatalogo = false;
  cargandoCatalogo = false;

  /** Catálogo activo recibido: con él se sabe qué productos de una cotización ya no se ofrecen. */
  catalogoCargado = false;
  private catalogoListo = new ReplaySubject<void>(1);

  private cargarProductos(): void {
    this.cargandoCatalogo = true;
    this.productoService.listarActivos().subscribe({
      next: (data) => {
        this.productos = data;
        this.errorCatalogo = false;
        this.cargandoCatalogo = false;
        this.catalogoCargado = true;
        this.reubicarPorNombre();
        this.catalogoListo.next();
        // Productos desactivados en la cotización: ahora se pueden detectar (y bloquear el guardado).
        this.items.controls.forEach(c => c.updateValueAndValidity({ emitEvent: false }));
        this.cotizacionForm.updateValueAndValidity({ emitEvent: false });
        this.repasarPreciosRecuperados();
      },
      error: () => { this.errorCatalogo = true; this.cargandoCatalogo = false; this.catalogoListo.next(); }
    });
  }

  reintentarCatalogo(): void {
    this.cargarProductos();
    if (this.escalas.length === 0) this.cargarEscalas();
  }

  /** Avisa cuando las escalas llegaron (o fallaron): la edición las necesita para precargar. */
  private escalasListas = new ReplaySubject<void>(1);
  /** Las escalas no llegaron: los precios por cantidad no se conocen (se avisa y se puede reintentar). */
  errorEscalas = false;

  /** «Reintentar» del aviso: vuelve a pedir lo que falló (catálogo, escalas o ambos). */
  reintentarCargas(): void {
    if (this.errorCatalogo && !this.cargandoCatalogo) this.reintentarCatalogo();
    if (this.errorEscalas && !this.cargandoEscalas) this.reintentarEscalas();
  }
  cargandoEscalas = false;

  /**
   * Los productos llegaron pero sus precios por cantidad todavía no: el catálogo se muestra
   * «Cargando…» en vez de «Sin precio: lo pones tú», que invitaba a escribir un precio a mano o
   * dejaba la línea en S/ 0.00 hasta que llegaran (QA 38).
   */
  get esperandoPrecios(): boolean {
    return this.cargandoEscalas && this.escalas.length === 0;
  }

  private cargarEscalas(): void {
    this.cargandoEscalas = true;
    this.productoService.listarEscalas().subscribe({
      next: (data) => {
        this.escalas = data; this.errorEscalas = false; this.cargandoEscalas = false;
        const recalculadas = this.revisarSinEscalas();
        this.revisarErrorSinPrecio();
        if (recalculadas.length) this.anunciar(`Ya cargaron los precios por cantidad: se recalculó ${recalculadas.join(', ')}.`);
        // Lo agregado mientras no había escalas («Sin precio: lo pones tú») toma ahora el
        // precio de su escala; lo que se cambió a mano se respeta.
        // Las recuperadas del dispositivo las repasa repasarPreciosRecuperados, que sabe si el
        // producto sigue activo; uno desactivado conserva su importe (QA 27).
        const recuperadas = this.repasoRecuperado?.filas;
        this.items.controls.forEach((g, i) => {
          if (recuperadas?.has(g)) return;
          const v = g.getRawValue();
          if (v.productoId == null || v.esIlimitado || v.esPersonalizado || v.precioManual) return;
          if (this.catalogoCargado && !this.productos.some(p => p.id === +v.productoId)) return;
          this.onCantidadCambiada(i);
        });
        this.escalasListas.next();
        this.repasarPreciosRecuperados();
      },
      error: () => { this.errorEscalas = true; this.cargandoEscalas = false; this.escalasListas.next(); this.repasarPreciosRecuperados(); }
    });
  }

  reintentarEscalas(): void {
    if (!this.cargandoEscalas) this.cargarEscalas();
  }

  /**
   * Lo recuperado del dispositivo puede apuntar a productos que cambiaron de id (el invitado
   * vuelve a sembrar su catálogo cada vez que entra): se reubican por su nombre. Solo en una
   * cotización nueva; en edición, un id que falta es un producto que de verdad se desactivó.
   */
  private reubicarPorNombre(): void {
    // Un producto renombrado en el catálogo: la fila muestra el nombre actual, que es el que
    // guardará el servidor y saldrá en el PDF (QA 22).
    for (const g of this.items.controls) {
      const id = g.get('productoId')?.value;
      if (g.get('esPersonalizado')?.value || id == null) continue;
      const p = this.productos.find(x => x.id === +id);
      if (p && p.nombre !== g.get('nombreProducto')?.value) g.patchValue({ nombreProducto: p.nombre }, { emitEvent: false });
    }
    if (this.modoEdicion) return;
    for (const g of this.items.controls) {
      const id = g.get('productoId')?.value;
      if (g.get('esPersonalizado')?.value || id == null || this.productos.some(p => p.id === +id)) continue;
      const nombre = paraBuscar(g.get('nombreProducto')?.value);
      const igual = this.productos.find(p => paraBuscar(p.nombre) === nombre);
      if (igual) g.patchValue({ productoId: igual.id }, { emitEvent: false });
    }
  }

  /** Producto del catálogo que ya no está activo (se desactivó después de cotizarlo). */
  private esInactivo(productoId: unknown): boolean {
    return productoId != null && this.catalogoCargado && !this.productos.some(p => p.id === +productoId);
  }

  /**
   * Un producto desactivado no se puede volver a guardar (el servidor lo rechaza): se pasa a
   * producto a medida con su mismo nombre, cantidad e importe.
   */
  pasarAMedida(index: number): void {
    const v = (this.items.at(index) as FormGroup).getRawValue();
    const cantidad = v.esIlimitado ? 1 : (+v.cantidad || 1);
    const importe = centimos(Math.max(0, +v.subtotalItem || 0));
    const unitario = Math.round(importe / cantidad * 10000) / 10000;
    const fijo = Math.abs(centimos(cantidad * unitario) - importe) > 0.004 ? importe : null;
    // Las horas automáticas solo cuentan productos del catálogo: si este las subía a 4, se
    // fijan, para que el cambio no las baje sin avisar.
    const horasAntes = this.horasAutomaticas ? this.horasPorDefecto : null;
    this.items.setControl(index, this.grupoItem({
      esPersonalizado: true, productoId: null, esIlimitado: false, precioManual: true,
      descripcionManual: v.nombreProducto, nombreProducto: v.nombreProducto,
      cantidad, precioUnitarioManual: unitario, precioUnitarioVista: unitario,
      subtotalItem: importe, subtotalFijo: fijo,
      importeBase: importe > 0 ? importe : null, cantidadBase: importe > 0 ? cantidad : null,
    }));
    if (horasAntes !== null && this.horasPorDefecto !== horasAntes) {
      this.cotizacionForm.patchValue({ horasServicio: horasAntes });
    }
    this.cotizacionForm.markAsDirty();
    this.anunciar(`«${v.nombreProducto}» ahora es un producto a medida, con el mismo importe.`);
  }

  /** Ilimitado cuyo precio de catálogo cambió desde que se cotizó: precio que tenía. */
  private precioAnterior = new WeakMap<AbstractControl, number>();
  /** Ítems que conservan el precio con el que se cotizaron (distinto del de su escala hoy). */
  private precioDeCotizacion = new WeakSet<AbstractControl>();
  precioAnteriorDe(item: AbstractControl): number | null {
    return this.precioAnterior.get(item) ?? null;
  }

  /**
   * Filas del catálogo cuyo precio se tomó sin las escalas (no cargaron): la cantidad y el importe
   * con que ese precio es seguro. Con otra cantidad, el importe es una suposición: se cobraba el
   * precio por unidad de la escala anterior y se guardaba sin aviso (QA 42).
   */
  private sinEscalas = new WeakMap<AbstractControl, { cantidad: string; importe: number; edicion: boolean }>();

  precioDesconocido(g: AbstractControl): boolean {
    if (this.escalas.length > 0) return false;
    const ref = this.sinEscalas.get(g);
    if (!ref) return false;
    const v = g.getRawValue();
    return v.productoId != null && !v.esPersonalizado && !v.esIlimitado && ref.cantidad !== String(v.cantidad ?? '');
  }

  /** El error que bloquea por filas sin precio conocido: se quita solo al resolverse. */
  private errorSinPrecio = false;

  private bloquearSinPrecio(): boolean {
    const sinPrecio = this.items.controls.filter(g => this.precioDesconocido(g)).map(g => `«${this.nombreItem(g)}»`);
    if (!sinPrecio.length) return false;
    this.error = `No se pudieron cargar los precios por cantidad, así que no se sabe cuánto ${sinPrecio.length === 1 ? 'cuesta' : 'cuestan'} ${sinPrecio.join(', ')} con la cantidad nueva. Vuelve a intentarlo o pon su precio a mano.`;
    this.errorSinPrecio = true;
    rescatarFoco('[data-testid="guardar-borrador"]');
    return true;
  }

  /** Ya no queda ninguna fila sin precio conocido (llegaron las escalas o se puso a mano). */
  private revisarErrorSinPrecio(): void {
    if (this.errorSinPrecio && !this.items.controls.some(g => this.precioDesconocido(g))) {
      this.errorSinPrecio = false;
      if (this.error.startsWith('No se pudieron cargar los precios por cantidad')) this.error = '';
    }
  }

  /**
   * Llegaron las escalas: las filas de una edición abiertas sin ellas se tomaron como «a mano»; las
   * que en realidad tenían el precio de su escala vuelven a calcularse con ella. Devuelve sus nombres
   * si su importe cambió.
   */
  private revisarSinEscalas(): string[] {
    const recalculadas: string[] = [];
    this.items.controls.forEach((g, i) => {
      const ref = this.sinEscalas.get(g);
      if (!ref) return;
      this.sinEscalas.delete(g);
      if (!ref.edicion) return;   // Las recuperadas del dispositivo las repasa repasarPreciosRecuperados.
      const v = g.getRawValue();
      const cant = +ref.cantidad;
      const escala = v.productoId != null && cant > 0 ? this.tramoEscala(+v.productoId, cant) : null;
      if (!escala) return;
      // Lo guardado no era el precio de su escala: se puso a mano y sigue valiendo.
      if (Math.abs(this.totalPorEscala(escala, cant) - ref.importe) > 0.009) { this.precioDeCotizacion.add(g); return; }
      const antes = importeDeFila(g);
      g.patchValue({ precioManual: false, importeBase: null, cantidadBase: null, subtotalFijo: null });
      this.onCantidadCambiada(i);
      if (antes !== importeDeFila(g)) recalculadas.push(`«${v.nombreProducto}»`);
    });
    return recalculadas;
  }

  /**
   * Un ilimitado se guarda siempre con su precio actual del catálogo (así lo calcula el servidor).
   * Si cambió desde que se cotizó, el total ya no es el guardado: se avisa arriba, con el total
   * nuevo, y no solo en su línea (en el móvil quedaba fuera de la vista, QA 42).
   */
  /** Total guardado de la edición: el aviso de ilimitados se rehace tras «Mantener» (QA 43). */
  private totalGuardado = 0;

  private avisarIlimitadosConOtroPrecio(totalGuardado: number): void {
    this.totalGuardado = totalGuardado;
    const nombres = this.items.controls.filter(g => this.precioAnterior.has(g)).map(g => `«${g.getRawValue().nombreProducto}»`);
    if (nombres.length === 0) return;
    const uno = nombres.length === 1;
    const quien = uno ? `El precio de ${nombres[0]}` : `Los precios de ${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`;
    const total = Math.abs(totalGuardado - this.total) > 0.004 ? `: al guardar, el total pasa de S/ ${soles2(totalGuardado)} a S/ ${soles2(this.total)}` : '';
    this.avisoPreciosRecuperados = `${quien} ${uno ? 'cambió' : 'cambiaron'} en tu catálogo desde que se cotizó${total}.`
      + ` Para cobrar el de antes, pulsa «Mantener» en ${uno ? 'su línea' : 'cada línea'}.`;
  }

  /**
   * «Mantener S/ 450»: el ilimitado conserva el precio con el que se cotizó. Como ilimitado el
   * servidor cobraría el de hoy, así que pasa a producto a medida con ese importe (QA 42).
   */
  mantenerPrecioAnterior(index: number): void {
    const g = this.items.at(index);
    const antes = this.precioAnterior.get(g);
    if (antes == null) return;
    const nombre = g.getRawValue().nombreProducto;
    g.patchValue({ subtotalItem: antes, precioUnitarioVista: antes });
    this.pasarAMedida(index);
    if (!this.items.controls.some(x => this.precioAnterior.has(x))) this.avisoPreciosRecuperados = '';
    // Quedan otras: el aviso nombra solo esas y el total que de verdad se guardaría.
    else this.avisarIlimitadosConOtroPrecio(this.totalGuardado);
    this.anunciar(`«${nombre}» se queda en S/ ${soles2(antes)}, como producto a medida.`);
    // El botón desaparece con la línea vieja: el foco va al importe de la nueva.
    if (this.browser) setTimeout(() => {
      const fila = this.host.querySelectorAll<HTMLElement>('.cell.it')[index];
      (fila?.querySelector<HTMLElement>('.it-price') ?? fila?.querySelector<HTMLElement>('input'))?.focus({ preventScroll: true });
    });
  }

  /**
   * Escala que rige una cantidad: la mayor cuya cantidad no supera la pedida (140 → la de
   * 100). Por debajo de la escala más chica se usa esa. null si el producto no tiene escalas.
   * El precio por unidad sale de esa escala; si la cantidad coincide, el total es el de la escala.
   */
  tramoEscala(productoId: number, cantidad: number): ProductoPrecioEscala | null {
    const lista = this.escalasDe(productoId);
    if (lista.length === 0 || !(cantidad > 0)) return null;
    return [...lista].reverse().find(e => e.cantidad <= cantidad) ?? lista[0];
  }

  /** Total de una cantidad según su escala (exacto si coincide; si no, por unidad). */
  private totalPorEscala(escala: ProductoPrecioEscala, cantidad: number): number {
    if (escala.cantidad === cantidad) return escala.precioTotal;
    return centimos(cantidad * this.unitarioEscala(escala));
  }

  /** Precio por unidad de una escala, al céntimo (1205 / 150 → 8.03, no 8.0333…). */
  private unitarioEscala(escala: ProductoPrecioEscala): number {
    return centimos(escala.precioTotal / escala.cantidad);
  }

  /** Mapa de emojis por palabra clave del nombre del producto. */
  emojiPara(producto: { nombre: string; categoria: string }): string {
    return emojiProducto(producto);
  }

  formatCategoria(categoria: string): string {
    return formatCategoria(categoria);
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
  /**
   * La agenda recuerda su filtro, búsqueda y día: si alguno escondiera la cotización recién
   * guardada, al volver «desaparecería». Se le pide que la deje a la vista.
   */
  private mostrarEnAgenda(id: number): void {
    if (!this.browser) return;
    try { sessionStorage.setItem('abylu.agenda.mostrar', String(id)); } catch { /* sin almacenamiento */ }
  }

  /**
   * Lo recuperado del dispositivo se armó con los precios de entonces. Cuando llega el catálogo
   * (productos y escalas) se cobran los de hoy y se dice qué cambió, en vez de cambiar importes
   * en silencio o seguir mostrando un precio viejo hasta guardar (QA 17).
   */
  private repasoRecuperado: { filas: Map<AbstractControl, number | null>; total: number; cantidades?: Map<AbstractControl, unknown> } | null = null;
  avisoPreciosRecuperados = '';

  private repasarPreciosRecuperados(): void {
    const r = this.repasoRecuperado;
    if (!r || this.modoEdicion || this.cargandoCatalogo || this.cargandoEscalas || this.errorCatalogo || !this.catalogoCargado) return;
    // Sin escalas, los ilimitados (que no dependen de ellas) ya se pueden repasar: se veían con el
    // precio viejo y se guardaban con el nuevo, sin aviso (QA 43). El resto espera a las escalas.
    if (this.errorEscalas) { this.repasarIlimitadosRecuperados(r); return; }
    this.repasoRecuperado = null;
    const cambiados: string[] = [];
    const sinPrecio: string[] = [];
    let cantidadTocada = false;
    this.items.controls.forEach((g, i) => {
      if (!r.filas.has(g)) return;
      const v = g.getRawValue();
      if (v.productoId == null || v.esPersonalizado || v.precioManual) return;
      // Desactivado desde que se dejó: conserva su importe (ver comprobarPrecios, QA 27).
      if (!this.productos.some(p => p.id === +v.productoId)) return;
      if (v.esIlimitado) {
        const p = this.productos.find(x => x.id === v.productoId);
        if (p && Math.abs(p.precioUnitario - (+v.subtotalItem || 0)) > 0.004) {
          g.patchValue({ subtotalItem: p.precioUnitario, precioUnitarioVista: p.precioUnitario });
        }
      } else if (this.escalasDe(+v.productoId).length === 0) {
        // Se le quitaron todas sus escalas: ya no hay precio de catálogo que aplicar. Seguía con
        // el que se acababa de borrar, sin aviso (QA 35); queda como al agregarlo sin precios.
        const p = this.productos.find(x => x.id === +v.productoId);
        const precio = p?.precioUnitario ?? 0;
        const cantidad = +v.cantidad || 0;
        g.patchValue({ precioUnitarioManual: precio, precioUnitarioVista: precio, subtotalItem: centimos(cantidad * precio) });
        if (!(precio > 0)) { sinPrecio.push(`«${v.nombreProducto}»`); return; }
      } else {
        this.onCantidadCambiada(i);
      }
      // Su cantidad se cambió antes de que llegaran los precios: el importe cambió por eso, no por
      // el catálogo (decía «cambió en tu catálogo» de uno que nadie tocó, QA 41).
      if (r.cantidades && r.cantidades.get(g) !== String(v.cantidad ?? '')) { cantidadTocada = true; return; }
      const antes = r.filas.get(g);
      if (antes != null && Math.abs(antes - (importeDeFila(g) ?? 0)) > 0.004) cambiados.push(`«${v.nombreProducto}»`);
    });
    const lista = (xs: string[]) => xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;
    const faltan = sinPrecio.length === 0 ? ''
      : `${lista(sinPrecio)} ya no ${sinPrecio.length === 1 ? 'tiene' : 'tienen'} precios en tu catálogo: escribe ${sinPrecio.length === 1 ? 'su precio' : 'sus precios'} en la cotización.`;
    if (cambiados.length === 0) { if (faltan) this.avisoPreciosRecuperados = faltan; return; }
    const quien = cambiados.length === 1 ? `El precio de ${cambiados[0]}` : `Los precios de ${cambiados.slice(0, -1).join(', ')} y ${cambiados[cambiados.length - 1]}`;
    this.avisoPreciosRecuperados = `${quien} ${cambiados.length === 1 ? 'cambió' : 'cambiaron'} en tu catálogo desde que la dejaste`
      + (!cantidadTocada && Math.abs(r.total - this.total) > 0.004 ? `: el total pasó de S/ ${soles2(r.total)} a S/ ${soles2(this.total)}.` : '.')
      + (faltan ? ' ' + faltan : '');
  }

  private repasarIlimitadosRecuperados(r: NonNullable<typeof this.repasoRecuperado>): void {
    const cambiados: string[] = [];
    const totalAntes = this.total;
    this.items.controls.forEach(g => {
      if (!r.filas.has(g)) return;
      const v = g.getRawValue();
      if (v.productoId == null || v.esPersonalizado || v.precioManual || !v.esIlimitado) return;
      r.filas.delete(g);
      const p = this.productos.find(x => x.id === v.productoId);
      if (p && Math.abs(p.precioUnitario - (+v.subtotalItem || 0)) > 0.004) {
        g.patchValue({ subtotalItem: p.precioUnitario, precioUnitarioVista: p.precioUnitario });
        cambiados.push(`«${v.nombreProducto}»`);
      }
    });
    if (cambiados.length === 0) return;
    // El repaso de las demás (al llegar las escalas) compara desde aquí.
    r.total = this.total;
    const quien = cambiados.length === 1 ? `El precio de ${cambiados[0]}` : `Los precios de ${cambiados.slice(0, -1).join(', ')} y ${cambiados[cambiados.length - 1]}`;
    this.avisoPreciosRecuperados = `${quien} ${cambiados.length === 1 ? 'cambió' : 'cambiaron'} en tu catálogo desde que la dejaste: el total pasó de S/ ${soles2(totalAntes)} a S/ ${soles2(this.total)}.`;
  }

  /** «3 productos» / «No se encontraron productos con «x»» al buscar en el catálogo. */
  get anuncioPicker(): string {
    const q = this.pickerSearch.trim();
    if (!q || this.cargandoCatalogo) return '';
    const n = this.productosVisibles.length;
    return n === 0 ? `No se encontraron productos con «${q}»` : `${n} ${n === 1 ? 'producto' : 'productos'} con «${q}»`;
  }

  abrirPicker(): void {
    if (this.lleno) return;
    this.pickerSearch = '';
    this.pickerOpen = true;
    if (this.errorCatalogo && !this.cargandoCatalogo) this.reintentarCatalogo();
    this.cargarDesactivados();
  }

  /** Productos desactivados del catálogo: si se buscan, se explica por qué no aparecen. */
  private desactivados: ProductoGestion[] = [];
  private desactivadosCargados = false;

  private cargarDesactivados(): void {
    if (this.desactivadosCargados) return;
    this.desactivadosCargados = true;
    this.productoService.listarGestion().subscribe({
      next: (data) => this.desactivados = data.filter(p => !p.activo),
      error: () => this.desactivadosCargados = false,
    });
  }

  /** Desactivados que coinciden con la búsqueda del picker. */
  get desactivadosBuscados(): ProductoGestion[] {
    const term = paraBuscar(this.pickerSearch);
    if (!term) return [];
    return this.desactivados.filter(p => coincideBusqueda(p.nombre, this.pickerSearch));
  }

  irAProductos(): void {
    this.cerrarPicker();
    this.router.navigate(['/productos']);
  }
  cerrarPicker(): void { this.pickerOpen = false; }

  /** «No está en el catálogo»: lo agrega como producto a medida con lo que se buscó. */
  agregarDesdeBusqueda(): void {
    // El buscador ya no deja pasar de MAX_TEXTO; un texto pegado por otra vía tampoco crea una
    // línea que nace inválida sin decirlo (QA 34).
    const buscado = this.pickerSearch.trim().slice(0, MAX_TEXTO).trim();
    const nombre = buscado.charAt(0).toLocaleUpperCase('es') + buscado.slice(1);
    this.cerrarPicker();
    this.agregarItemPersonalizado(nombre);
  }

  /**
   * La descripción del ítem a medida crece con el texto en vez de cortarse. Donde el
   * navegador soporta `field-sizing: content` lo hace el CSS (y se adapta al ancho).
   */
  autoAltura(event: Event): void {
    if (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content')) return;
    const campo = event.target as HTMLTextAreaElement;
    campo.style.height = 'auto';
    campo.style.height = `${campo.scrollHeight}px`;
  }

  cerrarConfirmacion(): void {
    if (this.cargando || this.guardandoBorrador) return;
    this.confirmOpen = false;
  }

  confirmarGeneracion(): void {
    if (this.cargando || this.guardandoBorrador) return;
    this.confirmOpen = false;
    // La confirmación pudo quedar abierta hasta pasada la medianoche.
    const fecha = this.cotizacionForm.get('fechaEvento')!;
    fecha.updateValueAndValidity({ emitEvent: false });
    if (fecha.invalid) { this.validarFormulario(); return; }
    if (this.confirmAccion === 'borrador') {
      this.ejecutarGuardarBorrador();
    } else {
      this.guardarYDescargarPdf();
    }
  }

  /** El catálogo queda abierto para seguir agregando; «Listo» lo cierra. */
  seleccionarProducto(producto: Producto, cantidad?: number): void {
    if (this.idsEnCarrito.includes(producto.id) || this.lleno) return;
    this.items.push(this.crearGrupoProducto(producto, cantidad));
    // El botón pulsado desaparece o queda inactivo: el foco pasa a la fila del producto.
    if (this.browser) {
      setTimeout(() => {
        const activo = document.activeElement;
        if (!activo || activo === document.body || !activo.isConnected) {
          this.host.querySelector<HTMLElement>(`[data-pid="${producto.id}"]`)?.focus();
        }
      });
    }
  }

  /**
   * FormGroup de un ítem con las mismas reglas que valida el backend:
   * cantidad entera ≥ 1 y precio > 0 (salvo ilimitados), y descripción en los personalizados.
   */
  private grupoItem(v: ValoresItem): FormGroup {
    const esIlimitado = !!v.esIlimitado;
    const esPersonalizado = !!v.esPersonalizado;
    const activo: ValidatorFn = (g) =>
      !g.get('esPersonalizado')?.value && this.esInactivo(g.get('productoId')?.value) ? { inactivo: true } : null;
    return this.fb.group({
      precioManual:         [!!v.precioManual],
      productoId:           [v.productoId ?? null, esPersonalizado ? [] : Validators.required],
      cantidad:             [v.cantidad ?? null, esIlimitado ? [] : [Validators.required, Validators.min(1), Validators.max(MAX_CANTIDAD), entero]],
      esIlimitado:          [esIlimitado],
      precioUnitarioManual: [v.precioUnitarioManual ?? null, esIlimitado ? [] : [Validators.required, Validators.min(0.01), Validators.max(MAX_PRECIO_UNITARIO)]],
      descripcionManual:    [v.descripcionManual ?? null, esPersonalizado
                               ? [Validators.required, textoNoVacio, Validators.maxLength(MAX_TEXTO)] : []],
      esPersonalizado:      [esPersonalizado],
      nombreProducto:       [v.nombreProducto ?? ''],
      precioUnitarioVista:  [v.precioUnitarioVista ?? null],
      subtotalItem:         [v.subtotalItem ?? 0],
      // Subtotal escrito a mano: se envía el precio exacto que lo reproduce (no uno redondeado).
      subtotalFijo:         [v.subtotalFijo ?? null],
      // Marcas que viven en el formulario (y en el borrador guardado en el dispositivo): en
      // memoria se perdían al recargar y la misma fila se cobraba distinto (QA 21).
      /** «Cobrar S/ X»: cantidad de la escala cuyo precio se cobra. */
      cobroEscala:          [v.cobroEscala ?? null],
      /** El subtotal se escribió sin cantidad: ese importe es el de la fila. */
      importeSinCantidad:   [!!v.importeSinCantidad],
      /** Importe pactado y su cantidad: el precio exacto es importeBase / cantidadBase. */
      importeBase:          [v.importeBase ?? null],
      cantidadBase:         [v.cantidadBase ?? null],
    }, { validators: activo });
  }

  private crearGrupoProducto(producto: Producto, cantidadElegida?: number): FormGroup {
    if (producto.categoria === 'ilimitado') {
      return this.grupoItem({
        productoId: producto.id, esIlimitado: true, nombreProducto: producto.nombre,
        precioUnitarioVista: producto.precioUnitario, subtotalItem: producto.precioUnitario,
      });
    }

    // Sin escala elegida entra con la menor de sus escalas: con 50 fijo, un producto que empieza
    // en 100 quedaba por debajo de su mínima y uno de 20/30 se cobraba por unidad (QA 26).
    const cantidad = cantidadElegida ?? this.escalasDe(producto.id)[0]?.cantidad ?? this.cantidadDefault;
    const escala = this.tramoEscala(producto.id, cantidad);
    const subtotal = escala ? this.totalPorEscala(escala, cantidad) : centimos(cantidad * producto.precioUnitario);
    const precioUnit = escala ? this.unitarioEscala(escala) : producto.precioUnitario;

    return this.grupoItem({
      productoId: producto.id, cantidad, precioUnitarioManual: precioUnit, nombreProducto: producto.nombre,
      precioUnitarioVista: precioUnit, subtotalItem: subtotal,
    });
  }

  agregarItemPersonalizado(descripcion = ''): void {
    if (this.lleno) return;
    this.items.push(this.grupoItem({
      cantidad: 1, precioUnitarioManual: null, descripcionManual: descripcion, esPersonalizado: true,
      precioUnitarioVista: 0, subtotalItem: 0,
    }));
    // Lleva el foco a la descripción del nuevo ítem: es lo primero que hay que escribir.
    // Con la descripción ya puesta (desde el buscador), lo siguiente es el precio.
    // La fila entera queda a la vista, por encima de la barra del total.
    // Se pinta y se enfoca en el acto: si no, lo que se teclea enseguida le llega al botón
    // (un espacio lo volvía a pulsar y salía otra fila vacía).
    if (this.browser) {
      this.cdr.detectChanges();
      const campos = this.host.querySelectorAll<HTMLTextAreaElement>('.it-name-input');
      const campo = campos[campos.length - 1];
      const fila = campo?.closest<HTMLElement>('.it');
      if (!campo || !fila) return;
      const destino = descripcion
        ? fila.querySelector<HTMLInputElement>('input[formcontrolname="precioUnitarioManual"]') ?? campo
        : campo;
      destino.focus({ preventScroll: true });
      fila.scrollIntoView({ block: 'center', behavior: this.movimiento });
    }
  }

  eliminarItem(index: number): void {
    const grupo = this.items.at(index);
    const nombre = this.nombreItem(grupo);
    this.items.removeAt(index);
    this.enfocarTrasQuitar(index);
    this.toast.mostrar(`Quitaste ${recortar(nombre)}`, 'ok', 6000, {
      etiqueta: 'Deshacer',
      ejecutar: () => {
        // Entretanto pudo volver a agregarse (quedaría repetido) o llenarse la cotización.
        const pid = grupo.get('esPersonalizado')?.value ? null : grupo.get('productoId')?.value;
        if (pid != null && this.idsEnCarrito.includes(+pid)) {
          this.toast.mostrar(`${nombre} ya está otra vez en la cotización.`, 'info', 5000);
          return;
        }
        if (this.lleno) {
          this.toast.mostrar(`No se pudo recuperar ${nombre}: ya hay ${this.maxFilasPdf} líneas. Quita otra antes.`, 'error', 6000);
          return;
        }
        const destino = Math.min(index, this.items.length);
        this.items.insert(destino, grupo);
        this.enfocarFila(destino);
      },
    });
  }

  /** Tras quitar una fila el foco no se pierde: pasa a la «×» de la que ocupa su lugar. */
  private enfocarTrasQuitar(index: number): void {
    if (!this.browser) return;
    this.cdr.detectChanges();
    setTimeout(() => {
      const borrar = this.host.querySelectorAll<HTMLElement>('.cart .it .it-del');
      const destino = borrar[Math.min(index, borrar.length - 1)]
        ?? this.host.querySelector<HTMLElement>('.cart .add-row:not(:disabled)');
      destino?.focus({ preventScroll: true });
      destino?.scrollIntoView({ block: 'nearest', behavior: this.movimiento });
    });
  }

  /** Lleva el foco al primer campo de una fila (al deshacer, vuelve a donde estaba). */
  private enfocarFila(index: number): void {
    if (!this.browser) return;
    this.cdr.detectChanges();
    setTimeout(() => {
      const fila = this.host.querySelectorAll<HTMLElement>('.cart .it')[index];
      const campo = fila?.querySelector<HTMLElement>('textarea, input, .it-del');
      if (!fila || !campo) return;
      campo.focus({ preventScroll: true });
      fila.scrollIntoView({ block: 'center', behavior: this.movimiento });
    });
  }

  /** El precio a medida crece con lo escrito (en ch): «99999.99» no se corta. */
  anchoPrecio(valor: unknown): number {
    return Math.max(4.4, String(valor ?? '').length + 1.2);
  }

  /** El número del stepper crece con lo escrito (en ch): «1000» no se corta. */
  anchoCantidad(valor: unknown): number {
    return Math.max(3.4, String(valor ?? '').length + 1.2);
  }

  productoDeItem(index: number): Producto | undefined {
    const id = this.items.at(index).get('productoId')?.value;
    if (id == null) return undefined;
    return this.productos.find(p => p.id === +id);
  }

  /**
   * Cambió la cantidad. Con escalas (y sin precio puesto a mano) el precio sale siempre de
   * la escala que rige esa cantidad, no de la última que se tocó; si no, cantidad × precio.
   */
  onCantidadCambiada(index: number): void {
    this.anunciarEscalaMasBarata(index);
    const itemGroup = this.items.at(index) as FormGroup;
    const cantidad = +itemGroup.get('cantidad')?.value || 0;
    const productoId = itemGroup.get('productoId')?.value;
    // «Cobrar S/ X» fijó el precio de una escala para la cantidad de entonces: con otra cantidad
    // vuelve el precio por cantidad (100 pasaba a S/ 678.95 en vez de su escala de S/ 645, QA 19).
    if (itemGroup.get('cobroEscala')?.value != null) {
      itemGroup.patchValue({ cobroEscala: null, precioManual: false, subtotalFijo: null, importeBase: null, cantidadBase: null });
    }
    // Subtotal escrito con la cantidad vacía: al poner la cantidad, la fila sigue valiendo ese
    // importe (antes se descartaba y quedaba «a mano» con el precio de la escala, QA 20).
    if (itemGroup.get('importeSinCantidad')?.value) {
      const fijo = +itemGroup.get('subtotalFijo')?.value || 0;
      if (cantidad > 0 && Number.isInteger(cantidad) && cantidad <= MAX_CANTIDAD && fijo > 0) {
        const precio = Math.round((fijo / cantidad) * 10000) / 10000;
        itemGroup.patchValue({ precioUnitarioVista: precio, precioUnitarioManual: precio, subtotalItem: fijo });
      }
      return;
    }
    // Importe escrito a mano (p. ej. S/ 10 por 3): su precio exacto (10/3) sigue valiendo para
    // la cantidad nueva; el redondeado a 4 decimales daría 9,999.90 en vez de 10,000 por 3000.
    const fijoAntes = +itemGroup.get('subtotalFijo')?.value || 0;

    itemGroup.patchValue({ subtotalFijo: null });
    // Cantidad inválida (decimal, fuera de rango): la fila vale 0, igual que en el total.
    if (cantidad <= 0 || !Number.isInteger(cantidad) || cantidad > MAX_CANTIDAD) {
      itemGroup.patchValue({ subtotalItem: 0 });
      return;
    }

    if (productoId != null && !itemGroup.get('precioManual')?.value && !itemGroup.get('esPersonalizado')?.value) {
      const escala = this.tramoEscala(+productoId, cantidad);
      if (escala) {
        const unitario = this.unitarioEscala(escala);
        itemGroup.patchValue({
          subtotalItem: this.totalPorEscala(escala, cantidad),
          precioUnitarioVista: unitario,
          precioUnitarioManual: unitario,
        });
        return;
      }
    }

    // Importe pactado (S/ 100 por 3): se calcula siempre desde ese par, no desde el precio
    // recortado a 4 decimales ni desde el importe ya redondeado; si no, 999 daba 33,299.97 y
    // los céntimos se iban acumulando al cambiar la cantidad varias veces (QA 21).
    const base = +itemGroup.get('importeBase')?.value || 0;
    const cantBase = +itemGroup.get('cantidadBase')?.value || 0;
    if (base > 0 && cantBase > 0) {
      const exacto = centimos(cantidad * base / cantBase);
      const unitario = Math.round(base / cantBase * 10000) / 10000;
      itemGroup.patchValue({ subtotalItem: exacto, subtotalFijo: exacto, precioUnitarioVista: unitario, precioUnitarioManual: unitario });
      return;
    }
    const precio = +itemGroup.get('precioUnitarioManual')?.value || 0;
    const redondeado = centimos(cantidad * precio);
    const cantidadAntes = fijoAntes > 0 && precio > 0 ? Math.round(fijoAntes / precio) : 0;
    if (cantidadAntes > 0) {
      // Sin el par guardado (borradores de antes): se conserva el importe exacto siempre, no solo
      // cuando difiere del redondeado, para que el siguiente cambio no parta del precio recortado.
      const exacto = centimos(cantidad * fijoAntes / cantidadAntes);
      itemGroup.patchValue({ subtotalItem: exacto, subtotalFijo: exacto, importeBase: fijoAntes, cantidadBase: cantidadAntes });
      return;
    }
    itemGroup.patchValue({ subtotalItem: redondeado });
  }

  /** Vuelve al precio de la escala tras haberlo cambiado a mano. */
  usarPrecioEscala(index: number, ev?: Event): void {
    const grupo = this.items.at(index) as FormGroup;
    this.precioDeCotizacion.delete(grupo);
    this.sinEscalas.delete(grupo);
    grupo.patchValue({ precioManual: false, subtotalFijo: null, cobroEscala: null, importeSinCantidad: false, importeBase: null, cantidadBase: null });
    this.onCantidadCambiada(index);
    // El botón desaparece: el foco pasa al precio de la misma fila (no se pierde en la página).
    const fila = (ev?.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.it');
    if (fila) setTimeout(() => fila.querySelector<HTMLElement>('.it-price')?.focus({ preventScroll: true }));
  }

  /** De dónde sale el precio de un ítem del catálogo, para mostrarlo bajo la cantidad. */
  origenPrecio(item: AbstractControl): { texto: string; manual: boolean; aviso?: boolean; boton?: string } | null {
    const productoId = item.get('productoId')?.value;
    if (productoId == null || item.get('esIlimitado')?.value || item.get('esPersonalizado')?.value) return null;
    // Con la cantidad inválida manda su error: una pista de precio lo contradiría.
    if (!item.get('cantidad')?.valid) return null;
    const cantidad = +item.get('cantidad')?.value || 0;
    const escala = this.tramoEscala(+productoId, cantidad);
    if (!escala) return null;
    if (item.get('precioManual')?.value) {
      const cobro = item.get('cobroEscala')?.value;
      // Dice qué se cobra y qué hace el botón: «Se cobra el precio de 100 · Usar escala» no decía
      // cuánto ni que era un ahorro elegido (QA 23).
      if (cobro) {
        const soles = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const total = +item.get('subtotalItem')?.value || 0;
        return {
          texto: `Cobras el precio de ${cobro} (S/\u00a0${soles(total)}), más barato que por ${cantidad}.`,
          manual: false,
          boton: `Cobrar por ${cantidad}: S/\u00a0${soles(this.totalPorEscala(escala, cantidad))}`,
        };
      }
      // El botón dice a cuánto queda la fila antes de pulsarlo (QA 28).
      const conEscala = this.totalPorEscala(escala, cantidad).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return { texto: this.precioDeCotizacion.has(item) ? 'Precio con el que se cotizó' : 'Precio puesto a mano', manual: true,
        boton: `Usar escala: S/\u00a0${conEscala}` };
    }
    if (escala.cantidad === cantidad) return { texto: `Escala de ${escala.cantidad}`, manual: false };
    if (cantidad > 0 && cantidad < escala.cantidad) {
      return { texto: `Menos que la escala mínima (${escala.cantidad}): se cobra su precio por unidad`, manual: false, aviso: true };
    }
    return { texto: `Precio por unidad de la escala de ${escala.cantidad}`, manual: false };
  }

  /**
   * Entre escalas se cobra el precio por unidad del tramo, así que justo por debajo de una escala
   * puede salir más caro que la escala misma (99 → S/ 702.90; 100 → S/ 645). Se avisa y se ofrece
   * cobrar el precio de esa escala, que es lo que haría el vendedor.
   */
  private avisoEscalaTimer?: ReturnType<typeof setTimeout>;
  private avisoEscalaDicho = '';

  /** El aviso «Por 100 sale menos» aparece sin que el lector de pantalla lo diga: al dejar de
   *  teclear se anuncia una vez (QA 22). */
  private anunciarEscalaMasBarata(index: number): void {
    clearTimeout(this.avisoEscalaTimer);
    this.avisoEscalaTimer = setTimeout(() => {
      const item = this.items.at(index);
      const mejor = item ? this.escalaMasBarata(item) : null;
      if (!item || !mejor) { this.avisoEscalaDicho = ''; return; }
      const cantidad = item.get('cantidad')?.value;
      const clave = `${index}:${cantidad}:${mejor.cantidad}`;
      if (clave === this.avisoEscalaDicho) return;
      this.avisoEscalaDicho = clave;
      const soles = mejor.precioTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      this.anunciar(`${this.nombreItem(item)}: por ${mejor.cantidad} sale S/ ${soles}, menos que por ${cantidad}. Puedes cobrar ese precio.`);
    }, 800);
  }

  escalaMasBarata(item: AbstractControl): ProductoPrecioEscala | null {
    const v = item.getRawValue();
    if (v.productoId == null || v.esIlimitado || v.esPersonalizado || v.precioManual || !item.get('cantidad')?.valid) return null;
    const cantidad = +v.cantidad || 0;
    const importe = +v.subtotalItem || 0;
    return this.escalasDe(+v.productoId).find(e => e.cantidad > cantidad && e.precioTotal < importe - 0.004) ?? null;
  }

  /** Cobra por la fila el precio de la escala superior (queda como precio puesto a mano). */
  cobrarEscala(index: number, escala: ProductoPrecioEscala, ev?: Event): void {
    const grupo = this.items.at(index) as FormGroup;
    grupo.patchValue({ subtotalItem: escala.precioTotal });
    this.onSubtotalCambiado(index);
    grupo.patchValue({ cobroEscala: escala.cantidad });
    this.anunciar(`${this.nombreItem(grupo)}: se cobra S/ ${escala.precioTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}, el precio de ${escala.cantidad}.`);
    const fila = (ev?.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.it');
    if (fila) setTimeout(() => fila.querySelector<HTMLElement>('.it-origen-btn, .it-price')?.focus({ preventScroll: true }));
  }

  /** Subtotal editado → recalcular precio unitario. */
  onSubtotalCambiado(index: number): void {
    const itemGroup = this.items.at(index) as FormGroup;
    this.campoEditado.set(itemGroup, 'subtotal');
    this.precioDeCotizacion.delete(itemGroup);
    this.sinEscalas.delete(itemGroup);
    itemGroup.patchValue({ precioManual: true, cobroEscala: null, importeSinCantidad: false, importeBase: null, cantidadBase: null });
    const cantidad = +itemGroup.get('cantidad')?.value || 0;
    const subtotal = +itemGroup.get('subtotalItem')?.value || 0;
    // Una cantidad por corregir (2.5, más del tope) cuenta como vacía: el importe escrito se
    // conserva y se reparte al poner la cantidad buena (dividía entre 2.5, QA 26).
    const cantidadValida = cantidad > 0 && Number.isInteger(cantidad) && cantidad <= MAX_CANTIDAD;
    if (!cantidadValida && subtotal > 0) {
      itemGroup.patchValue({ importeSinCantidad: true, subtotalFijo: centimos(subtotal) });
      return;
    }

    if (cantidadValida) {
      // Un subtotal negativo deja el precio negativo: el ítem se marca para corregir.
      // 4 decimales: el subtotal escrito se conserva al céntimo (1205 / 150 → 8.0333).
      const precioCalculado = Math.round((subtotal / cantidad) * 10000) / 10000;
      itemGroup.patchValue({
        precioUnitarioVista: precioCalculado,
        precioUnitarioManual: precioCalculado,
        subtotalFijo: subtotal > 0 ? centimos(subtotal) : null,
        importeBase: subtotal > 0 ? centimos(subtotal) : null,
        cantidadBase: subtotal > 0 ? cantidad : null,
      });
      // El precio sale del subtotal escrito: si se pasa del tope por unidad se dice ya, no solo
      // «Por corregir» hasta pulsar Guardar (QA 34).
      itemGroup.get('precioUnitarioManual')!.markAsTouched();
    }
  }

  /** Precio unitario editado → recalcular subtotal. */
  onPrecioManualCambiado(index: number): void {
    const itemGroup = this.items.at(index) as FormGroup;
    this.campoEditado.set(itemGroup, 'unitario');
    this.precioDeCotizacion.delete(itemGroup);
    this.sinEscalas.delete(itemGroup);
    itemGroup.patchValue({ precioManual: true, subtotalFijo: null, cobroEscala: null, importeSinCantidad: false, importeBase: null, cantidadBase: null });
    const cantidad = +itemGroup.get('cantidad')?.value || 0;
    // Se cobra al céntimo (al salir del campo queda así): mientras se escribe 6.455 la fila ya
    // muestra lo de 6.46, en vez de un importe que salta al pulsar Tab (QA 24).
    const precio = centimos(+itemGroup.get('precioUnitarioManual')?.value || 0);

    // Con un precio o una cantidad inválidos el ítem vale 0 (no se queda el importe anterior).
    const valido = cantidad > 0 && precio > 0 && precio <= MAX_PRECIO_UNITARIO;
    itemGroup.patchValue({
      precioUnitarioVista: valido ? precio : 0,
      subtotalItem: valido ? centimos(cantidad * precio) : 0,
    });
  }

  generarPdf(): void {
    if (this.cargando || this.guardandoBorrador || this.comprobandoPrecios) return;
    if (this.otraPestana?.tipo === 'guardada') { this.mostrarAvisoOtraPestana(); return; }
    if (!this.validarFormulario()) return;

    this.error = '';
    this.cerradaEnOtraParte = false;
    // La confirmación muestra el total: antes se comprueba que el catálogo no cambió.
    this.comprobandoPara = 'pdf';
    this.comprobarEnvioDudoso(() => this.comprobarEdicionAjena(() => this.comprobarPrecios(() => {
      this.confirmAccion = 'pdf';
      this.confirmOpen = true;
    })));
  }

  /** Se están releyendo los precios del catálogo antes de guardar. */
  comprobandoPrecios = false;

  /** La cotización tal como estaba en el servidor al abrir la edición (sin el estado). */
  private huellaEdicion: string | null = null;

  private huella(c: CotizacionResponse): string {
    const { estado: _estado, ...resto } = c;
    return JSON.stringify(resto);
  }

  /**
   * Dos ediciones abiertas de la misma cotización: la segunda en guardar borraba en silencio lo
   * que había guardado la primera (QA 29). Antes de guardar se relee: si cambió desde que se abrió
   * aquí, se pregunta. Sin respuesta, o ya con respuesta del cliente, decide el servidor.
   */
  private comprobarEdicionAjena(seguir: () => void): void {
    if (!this.modoEdicion || this.cotizacionId == null || !this.huellaEdicion) { seguir(); return; }
    this.comprobandoPrecios = true;
    const id = this.cotizacionId;
    this.cotizacionService.buscarPorId(id).pipe(catchError(e => of(e?.status > 0 && e?.status !== 401 ? 'fallo' as const : null))).subscribe(async actual => {
      if (actual === 'fallo') { this.comprobarSiExiste(id, seguir); return; }
      this.comprobandoPrecios = false;
      if (!actual || actual.estado === 'ACEPTADA' || actual.estado === 'RECHAZADA' || this.huella(actual) === this.huellaEdicion || this.edicionDudosa) {
        seguir();
        return;
      }
      const soles = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const reemplazar = await this.confirm.pedir({
        titulo: `${actual.numeroCotizacion} cambió mientras la editabas`,
        texto: `Se guardaron otros cambios en otra pestaña o dispositivo (ahora suma S/ ${soles(actual.total)}). Si guardas, se reemplazan por lo que ves aquí.`,
        confirmar: 'Guardar lo de aquí',
        cancelar: 'No guardar',
        tono: 'aviso',
      });
      if (!reemplazar) {
        this.comprobandoPara = null;
        this.error = `${actual.numeroCotizacion} cambió en otra pestaña o dispositivo desde que la abriste aquí, y no se guardó nada. Para partir de lo último, sal sin guardar y vuelve a abrirla; para quedarte con lo de aquí, guarda de nuevo.`;
        // Al volver a guardar ya no se pregunta: se sabe y se aceptó lo que hay en el servidor.
        this.huellaEdicion = this.huella(actual);
        rescatarFoco('[data-testid="guardar-borrador"]');
        return;
      }
      this.huellaEdicion = this.huella(actual);
      seguir();
    });
  }
  /**
   * La cotización no se pudo releer: si ya no existe (se borró mientras se editaba; en el modo
   * invitado pasa cuando alguien más entra y el demo se reinicia), guardar fallaría siempre con
   * «Inténtalo de nuevo» (QA 33). Se ofrece guardar lo que se ve como una cotización nueva.
   */
  private comprobarSiExiste(id: number, seguir: () => void): void {
    const tel = normalizarTelefono(this.telefonoOriginal);
    this.cotizacionService.listar(tel || undefined, 0, 200).pipe(catchError(() => of(null))).subscribe(async pagina => {
      this.comprobandoPrecios = false;
      if (!pagina || pagina.content.some(c => c.id === id)) { seguir(); return; }
      const numero = this.numeroCotizacion || 'La cotización';
      const nueva = await this.confirm.pedir({
        titulo: `${numero} ya no existe`,
        texto: this.auth.esInvitado()
          ? 'Se borró mientras la editabas: el demo se reinicia cuando alguien más entra como invitado. Puedes guardar lo que ves aquí como una cotización nueva.'
          : 'Se borró mientras la editabas. Puedes guardar lo que ves aquí como una cotización nueva.',
        confirmar: 'Guardar como nueva',
        cancelar: 'No guardar',
        tono: 'aviso',
      });
      if (!nueva) {
        this.comprobandoPara = null;
        this.error = `${numero} ya no existe, así que no se guardó nada. Lo que escribiste sigue aquí: guárdalo como una cotización nueva cuando quieras.`;
        rescatarFoco('[data-testid="guardar-borrador"]');
        return;
      }
      // Desde aquí es una cotización nueva: se crea (POST) en vez de reemplazar una que no existe.
      this.olvidarBorradorLocal();
      this.cotizacionId = null;
      this.idRuta = null;
      this.numeroCotizacion = '';
      this.editandoEnviada = false;
      this.huellaEdicion = null;
      this.titulo.setTitle('Nueva cotización · Abylu');
      seguir();
    });
  }

  /** Qué botón pidió la comprobación: ese muestra el spinner desde el primer toque (QA 23). */
  comprobandoPara: 'borrador' | 'pdf' | null = null;

  /**
   * Antes de guardar se releen los precios del catálogo: si alguien los cambió (otra pestaña,
   * otro dispositivo) mientras se armaba la cotización, el servidor guardaría otro total que el
   * que se ve. Las filas toman el precio actual y se avisa del total nuevo, sin guardar todavía,
   * para que lo que se ve sea lo que se guarda. Sin respuesta, se sigue (decide el servidor).
   */
  private comprobarPrecios(seguir: () => void): void {
    // Filas del catálogo: se comprueba que sigan activas; las de precio de catálogo, su precio.
    const enCatalogo = (g: AbstractControl) => {
      const v = g.getRawValue();
      return v.productoId != null && !v.esPersonalizado;
    };
    const delCatalogo = (g: AbstractControl) => enCatalogo(g) && !g.getRawValue().precioManual;
    if (!this.items.controls.some(enCatalogo)) { this.comprobandoPara = null; seguir(); return; }
    this.comprobandoPrecios = true;
    // Con red lenta esto tarda: sin aviso, el botón parecía no responder.
    this.anunciar('Comprobando los precios del catálogo…');
    // Sin los precios todavía, lo que se ve es provisional y la carga inicial puede recalcularlo
    // antes de esta respuesta: se compara con lo que se veía al pulsar, no con eso (se guardaba
    // otro total que el que se veía, sin dejar revisarlo, QA 41).
    const alPulsar = this.escalas.length === 0 ? { total: this.total, filas: new Map(this.items.controls.map(g => [g, importeDeFila(g)])) } : null;
    // Sin escalas todavía se puede comprobar lo demás: el precio de hoy de los ilimitados no depende
    // de ellas (se guardaban con otro precio que el que se veía, QA 43).
    forkJoin([this.productoService.listarActivos(), this.productoService.listarEscalas().pipe(catchError(() => of(null)))]).subscribe({
      next: ([productos, escalas]) => {
        this.comprobandoPrecios = false;
        this.comprobandoPara = null;
        const totalAntes = alPulsar?.total ?? this.total;
        const cambiados: string[] = [];
        let porEstimacion = false;
        this.productos = productos;
        this.catalogoCargado = true;
        this.errorCatalogo = false;
        if (escalas) this.escalas = escalas;
        const recalculadas = escalas ? this.revisarSinEscalas() : [];
        if (recalculadas.length) porEstimacion = true;
        this.items.controls.forEach((g, i) => {
          if (!delCatalogo(g)) return;
          const v = g.getRawValue();
          // Desactivado entretanto: sin escalas que aplicar, se recalculaba con el precio por
          // unidad redondeado (725 → 724.50) y se culpaba a un cambio de precio. Su importe se
          // conserva y el validador pide pasarlo a medida o quitarlo (QA 27).
          if (!productos.some(p => p.id === +v.productoId)) return;
          if (!escalas && !v.esIlimitado) return;
          const antes = alPulsar?.filas.has(g) ? alPulsar.filas.get(g) : importeDeFila(g);
          if (v.esIlimitado) {
            const p = productos.find(x => x.id === v.productoId);
            if (p && Math.abs(p.precioUnitario - (+v.subtotalItem || 0)) > 0.004) {
              // En una edición se puede seguir cobrando el de antes («Mantener»).
              if (this.modoEdicion && !this.precioAnterior.has(g)) this.precioAnterior.set(g, +v.subtotalItem || 0);
              g.patchValue({ subtotalItem: p.precioUnitario, precioUnitarioVista: p.precioUnitario });
            }
          } else {
            this.onCantidadCambiada(i);
            if (alPulsar && antes !== importeDeFila(g)) porEstimacion = true;
          }
          if (antes !== importeDeFila(g)) cambiados.push(`«${v.nombreProducto}»`);
        });
        recalculadas.forEach(n => { if (!cambiados.includes(n)) cambiados.push(n); });
        // Un producto desactivado entretanto también se detecta (y bloquea el guardado).
        this.items.controls.forEach(c => c.updateValueAndValidity({ emitEvent: false }));
        this.cotizacionForm.updateValueAndValidity({ emitEvent: false });
        if (cambiados.length > 0) {
          const quien = cambiados.length === 1 ? `El precio de ${cambiados[0]}` : `Los precios de ${cambiados.slice(0, -1).join(', ')} y ${cambiados[cambiados.length - 1]}`;
          const soles = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          const totalNuevo = Math.abs(totalAntes - this.total) > 0.004 ? `: el total pasó de S/ ${soles(totalAntes)} a S/ ${soles(this.total)}` : '';
          // Lo que cambió fue la estimación, no el catálogo: no se culpa a un cambio de precios.
          this.error = alPulsar && porEstimacion
            ? `Ya cargaron los precios del catálogo y se recalculó ${cambiados.length === 1 ? cambiados[0] : `${cambiados.slice(0, -1).join(', ')} y ${cambiados[cambiados.length - 1]}`}${totalNuevo}. Revísalo y vuelve a guardar.`
            : `${quien} ${cambiados.length === 1 ? 'cambió' : 'cambiaron'} en el catálogo mientras armabas la cotización${totalNuevo}. Revísalo y vuelve a guardar.`;
          return;
        }
        if (!escalas && this.bloquearSinPrecio()) return;
        if (!this.validarFormulario()) return;
        seguir();
      },
      error: () => {
        this.comprobandoPrecios = false;
        this.comprobandoPara = null;
        // Sin escalas no se sabe cuánto cuestan con su cantidad nueva: no se guarda una suposición.
        if (this.bloquearSinPrecio()) return;
        // Sin catálogo no se puede saber el precio de hoy de un ilimitado, y el servidor lo cobra a
        // ese precio: se guardaba otro total que el que se veía, sin aviso (QA 43).
        const ilimitados = this.items.controls.filter(g => { const v = g.getRawValue(); return v.productoId != null && !v.esPersonalizado && v.esIlimitado; })
          .map(g => `«${this.nombreItem(g)}»`);
        if (ilimitados.length) {
          this.error = `No se pudo cargar tu catálogo, así que no se puede comprobar el precio de hoy de ${ilimitados.join(', ')}: un ilimitado se guarda con el precio que tenga en tu catálogo. Vuelve a intentarlo.`;
          rescatarFoco('[data-testid="guardar-borrador"]');
          return;
        }
        seguir();
      },
    });
  }

  /**
   * El nombre tiene una palabra larga («personalizada»): pide su propia fila para que, en
   * pantallas estrechas, el importe baje de línea en vez de partir la palabra por la mitad.
   */
  palabraLarga(item: AbstractControl): boolean {
    const v = item.get('esPersonalizado')?.value ? item.get('descripcionManual')?.value : item.get('nombreProducto')?.value;
    return String(v ?? '').split(/\s+/).some(w => w.length >= 11);
  }

  /** Lleva la vista al aviso de lo que no cabe en el PDF (está con los productos, arriba). */
  irAlAvisoFilas(): void {
    this.host.querySelector<HTMLElement>('[data-testid="aviso-filas-pdf"]')
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  /** Validación compartida entre «Generar PDF» y «Guardar borrador». */
  private validarFormulario(): boolean {
    // «Hoy» elegido antes de medianoche ya es ayer: el validador solo corría al cambiar la fecha (QA 22).
    this.cotizacionForm.get('fechaEvento')?.updateValueAndValidity({ emitEvent: false });
    this.avisarExcesoFilas = false;
    this.intentado = true;

    if (this.mensajeExcesoFilas) {
      // Primero lo que no cabe: quitar productos puede resolver también otros errores.
      // El texto lo calcula el getter: el aviso se va solo en cuanto la cotización vuelve a caber.
      this.error = '';
      this.avisarExcesoFilas = true;
      if (this.browser) setTimeout(() => this.irAlAvisoFilas());
      return false;
    }

    // Lo que falta o hay que corregir se resume en la barra (junto al total) y la vista va
    // al primer campo marcado: un aviso flotante taparía justo esos mensajes.
    const resumen = this.resumenProblemas;
    if (resumen) {
      this.cotizacionForm.markAllAsTouched();
      this.error = '';
      this.anunciar(resumen);
      this.irAlPrimerError();
      return false;
    }

    return true;
  }

  // ══════════ Mensajes por campo ══════════

  get errorTelefono(): string {
    const c = this.cotizacionForm.get('clienteTelefono')!;
    if (c.hasError('required')) return 'Falta el teléfono del cliente';
    return 'Debe ser un celular de 9 dígitos que empiece con 9';
  }

  get errorLugar(): string {
    const c = this.cotizacionForm.get('lugarEvento')!;
    if (c.hasError('maxlength')) return `Máximo ${MAX_TEXTO} caracteres`;
    return 'Indica dónde será el evento';
  }

  get errorFecha(): string {
    const c = this.cotizacionForm.get('fechaEvento')!;
    if (c.hasError('invalida')) return 'Esa fecha no es válida: revisa el año';
    return c.hasError('pasada')
      ? 'Esa fecha ya pasó: elige hoy o una fecha futura'
      : 'Elige la fecha del evento';
  }

  get errorDescuento(): string | null {
    const c = this.cotizacionForm.get('descuento')!;
    if (c.hasError('formato')) return 'Escribe el descuento solo con números, como 50';
    if (c.hasError('min')) return 'El descuento no puede ser negativo';
    if (c.hasError('entero')) return 'El descuento va en soles enteros, sin céntimos';
    if (c.hasError('max')) return 'El descuento máximo es S/ 1,000';
    if (this.cotizacionForm.hasError('descuentoMayor')) {
      return `Tiene que ser menor que el subtotal más la movilidad (S/\u00a0${soles2(this.subtotal + this.movilidad)}): el total tiene que quedar por encima de S/\u00a00`;
    }
    return null;
  }

  /** Descuento o movilidad con error, visibles al escribir o tras intentar guardar. */
  verErrorAjuste(nombre: 'descuento' | 'movilidad'): boolean {
    const c = this.cotizacionForm.get(nombre)!;
    const hayError = nombre === 'descuento' ? !!this.errorDescuento : c.invalid;
    return hayError && (this.intentado || c.dirty);
  }

  /** Qué corregir en un ítem del carrito (null si está bien). */
  /** Un campo de la fila con error visible: lleva aria-invalid y apunta al mensaje de la fila. */
  campoConError(item: AbstractControl, nombre: string): boolean {
    return this.errorVisible(item.get(nombre));
  }

  /**
   * Qué campo del panel «Ajustar precio» se escribió por última vez: el precio por unidad sale del
   * subtotal escrito, y su error («Ponle un precio mayor a 0») quedaba en el campo que no se tocó
   * (QA 43). Se marca el que se escribió.
   */
  private campoEditado = new WeakMap<AbstractControl, 'subtotal' | 'unitario'>();

  errorEnSubtotal(item: AbstractControl): boolean {
    return this.campoEditado.get(item) === 'subtotal' && this.campoConError(item, 'precioUnitarioManual');
  }

  errorEnUnitario(item: AbstractControl): boolean {
    return this.campoConError(item, 'precioUnitarioManual') && !this.errorEnSubtotal(item);
  }

  /**
   * Un campo vacío que solo se enfocó y se dejó no regaña hasta intentar guardar: al ir a
   * «Agregar del catálogo» sin poner aún el precio salía «Ponle un precio» en rojo mientras la
   * barra decía «Falta: precio» (QA 28). Lo escrito se juzga al salir del campo, como siempre.
   */
  private errorVisible(c: AbstractControl | null): boolean {
    if (!c || !c.invalid) return false;
    const vacio = c.value == null || String(c.value).trim() === '';
    return this.intentado || c.dirty || (c.touched && !vacio);
  }

  errorItem(item: AbstractControl): string | null {
    if (item.valid) return null;
    if (item.hasError('inactivo')) {
      // Sin «(lo desactivaste)»: también pasa si el producto se borró (en el modo invitado, el
      // demo se reinicia cuando alguien más entra) y culpaba a quien no hizo nada (QA 33).
      return 'Ya no está en tu catálogo: pásalo a medida o quítalo para poder guardar';
    }
    // Cada campo se juzga cuando ya se tocó: escribir la descripción no regaña por el precio.
    const ver = (n: string) => this.errorVisible(item.get(n));
    const errores: string[] = [];
    if (ver('descripcionManual')) {
      errores.push(item.get('descripcionManual')!.hasError('maxlength') ? `Máximo ${MAX_TEXTO} caracteres` : 'Escribe qué incluye');
    }
    if (ver('cantidad')) {
      const c = item.get('cantidad')!;
      errores.push(c.hasError('entero') ? 'La cantidad va en números enteros'
        : c.hasError('max') ? `La cantidad máxima es ${MAX_CANTIDAD.toLocaleString('es-PE')}`
        : 'La cantidad mínima es 1');
    }
    if (ver('precioUnitarioManual')) {
      // El mensaje habla del campo marcado: si se escribió el subtotal, de él (QA 44).
      const tope = MAX_PRECIO_UNITARIO.toLocaleString('es-PE');
      errores.push(item.get('precioUnitarioManual')!.hasError('max')
        ? (this.errorEnSubtotal(item) ? `El subtotal da más de S/ ${tope} por unidad: bájalo` : `El precio por unidad no puede pasar de S/ ${tope}`)
        : 'Ponle un precio mayor a 0');
    }
    if (errores.length === 0) return null;
    // «Escribe qué incluye y ponle un precio mayor a 0».
    return errores.map((e, i) => i === 0 ? e : e.charAt(0).toLowerCase() + e.slice(1)).join(errores.length === 2 ? ' y ' : '; ');
  }

  /** El backend responde 400 con un `message` pensado para el usuario (p. ej. el tope de filas del PDF). */
  /** La cotización que se editaba ya se aceptó o rechazó en otra parte: el aviso enlaza a ella. */
  cerradaEnOtraParte = false;

  /**
   * El servidor rechazó el guardado sin decir por qué (no es la red): puede que algo cambiara en
   * otra pestaña o dispositivo. Se vuelve a leer y, si es así, se explica qué impide guardar en
   * vez de invitar a reintentar algo que nunca va a funcionar.
   */
  private explicarFallo(err: unknown, porDefecto: string, foco: string): void {
    const e = err as HttpErrorResponse;
    if (e?.status === 0 || (e?.status === 400 && typeof e.error?.message === 'string')) {
      this.error = this.mensajeDeError(err, porDefecto);
      rescatarFoco(foco);
      return;
    }
    const sinFallo = <T>(o: Observable<T>) => o.pipe(catchError(() => of(null)));
    forkJoin([
      sinFallo(this.modoEdicion && this.cotizacionId != null ? this.cotizacionService.buscarPorId(this.cotizacionId) : of(null)),
      sinFallo(this.productoService.listarActivos()),
    ]).subscribe(([cot, productos]) => {
      if (cot && (cot.estado === 'ACEPTADA' || cot.estado === 'RECHAZADA')) {
        this.cerradaEnOtraParte = true;
        this.error = `${cot.numeroCotizacion} ya no se puede editar: se marcó como ${cot.estado === 'ACEPTADA' ? 'aceptada' : 'rechazada'} en otra pestaña o dispositivo, y las cotizaciones con respuesta quedan como están. Tus cambios no se guardaron.`;
        rescatarFoco(foco);
        return;
      }
      if (productos) {
        this.productos = productos;
        this.items.controls.forEach(c => c.updateValueAndValidity({ emitEvent: false }));
        this.cotizacionForm.updateValueAndValidity({ emitEvent: false });
        const fuera = this.items.controls.filter(c => c.hasError('inactivo')).map(c => `«${this.nombreItem(c)}»`);
        if (fuera.length > 0) {
          this.validarFormulario();
          this.error = `${fuera.join(', ')} ya no ${fuera.length === 1 ? 'está' : 'están'} en tu catálogo (se desactivó en otra pestaña o dispositivo): pásalo a medida o quítalo para poder guardar.`;
          return;
        }
      }
      this.error = porDefecto;
      rescatarFoco(foco);
    });
  }

  private mensajeDeError(err: unknown, porDefecto: string): string {
    const e = err as HttpErrorResponse;
    if (e?.status === 400 && typeof e.error?.message === 'string') return e.error.message;
    // Sin respuesta a tiempo al crear: quizá sí se guardó, y reintentar la duplicaría.
    if (e?.status === 0 && e.statusText === 'Timeout' && !this.modoEdicion) {
      return 'El servidor no respondió a tiempo y puede que sí se haya guardado: búscala en la Agenda antes de intentarlo de nuevo. Lo que escribiste sigue aquí.';
    }
    // Se cortó al crear: la respuesta pudo perderse después de guardarse. Al volver a guardar se
    // comprueba antes (comprobarEnvioDudoso) para no duplicarla (QA 42).
    if (e?.status === 0 && !this.modoEdicion) {
      return 'Se cortó la conexión con el servidor y puede que sí se haya guardado: al volver a guardar lo comprobamos antes, para no duplicarla. Lo que escribiste sigue aquí.';
    }
    if (e?.status === 0) return 'Se cortó la conexión con el servidor y puede que los cambios sí se hayan guardado. Vuelve a guardar para asegurarte (no se duplica); lo que escribiste sigue aquí.';
    return porDefecto;
  }

  /**
   * Una nueva cuyo guardado quedó en duda (se cortó la conexión, o se recargó o cerró a mitad): con
   * qué buscarla antes de volver a crearla. Va también en la copia del dispositivo: se perdía al
   * recargar o salir y volver, y el siguiente «Guardar» la duplicaba (QA 43).
   */
  private envioDudoso: EnvioDudoso | null = null;
  /** Lo que se está mandando ahora (se apunta en la marca de «guardándose»). */
  private envioEnVuelo: EnvioDudoso | null = null;
  /** Por qué quedó en duda, para el aviso al recuperarla. */
  motivoInterrupcion: 'recarga' | 'corte' = 'recarga';
  /** Se cortó y aún no se avisó al recuperarla: el aviso sale una sola vez, como el de recarga (QA 35). */
  private corteSinAvisar = false;

  get hayEnvioDudoso(): boolean { return this.envioDudoso != null; }

  /**
   * Se cortó al guardar una edición: el servidor pudo guardarla igual. Volver a guardar es seguro
   * (reemplaza, no duplica), así que el reintento no pregunta «cambió mientras la editabas» por
   * sus propios cambios, y al salir no se afirma que se pierden (QA 44).
   */
  edicionDudosa = false;

  /** Hay ilimitados del catálogo: su precio de hoy es el que guarda el servidor. */
  get hayIlimitadoDelCatalogo(): boolean {
    return this.items.controls.some(g => { const v = g.getRawValue(); return v.productoId != null && !v.esPersonalizado && v.esIlimitado; });
  }

  private datosEnvio(): EnvioDudoso {
    const v = this.cotizacionForm.getRawValue();
    return {
      tel: this.telefonoSinCambios(v.clienteTelefono) ? this.telefonoOriginal : normalizarTelefono(v.clienteTelefono),
      fecha: v.fechaEvento, lugar: (v.lugarEvento ?? '').trim(), desde: Date.now(), v: this.huellaEnvio(),
    };
  }

  private huellaEnvio(): string {
    return JSON.stringify(this.crearCotizacionRequest(this.cotizacionForm.value as CotizacionFormValue));
  }

  /**
   * La que se guardó antes del corte no tiene lo que se cambió después: abrirla sin decirlo hacía
   * creer que esos cambios estaban guardados, y se perdían (QA 45).
   */
  get cambioTrasCorte(): boolean {
    const enviado = this.otraPestana?.enviado;
    return !!enviado && enviado !== this.huellaEnvio();
  }

  private anotarEnvioDudoso(err: unknown, enVuelo: EnvioDudoso | null): void {
    if ((err as HttpErrorResponse)?.status !== 0) return;
    if (this.modoEdicion) {
      this.edicionDudosa = true;
      // Si llegó a guardarse, el cliente tiene la versión anterior: el detalle lo recuerda.
      if (this.editandoEnviada && this.cotizacionId != null) this.cotizacionService.marcarPdfDesactualizado(this.cotizacionId);
      return;
    }
    if (!enVuelo) return;
    this.envioDudoso = enVuelo;
    this.corteSinAvisar = true;
    this.guardarBorradorLocal();
  }

  /**
   * Antes de volver a crear una cuyo guardado quedó en duda, se busca si el servidor sí la guardó
   * (mismo cliente, fecha y lugar, creada desde que se mandó): reintentar la duplicaba (QA 42). Si
   * está, se ofrece verla. Si no se puede comprobar, no se guarda a ciegas (QA 43).
   */
  private comprobarEnvioDudoso(seguir: () => void): void {
    const d = this.envioDudoso;
    if (!d || this.modoEdicion) { seguir(); return; }
    this.comprobandoPrecios = true;
    this.cotizacionService.listar(d.tel, 0, 50).pipe(catchError(() => of(null))).subscribe(pagina => {
      this.comprobandoPrecios = false;
      if (!pagina) {
        this.comprobandoPara = null;
        this.error = 'No se pudo comprobar si ya se había guardado (sigue sin conexión con el servidor). Vuelve a intentarlo, o búscala en la Agenda: guardarla ahora podría duplicarla.';
        rescatarFoco('[data-testid="guardar-borrador"]');
        return;
      }
      this.envioDudoso = null;
      this.corteSinAvisar = false;
      this.envioInterrumpido = false;
      const digitos = (t: string) => String(t ?? '').replace(/\D/g, '');
      // La hora de creación llega en hora de Lima, sin zona (Perú no cambia de hora: UTC−5).
      const creada = (c: { fechaCreacion: string }) => Date.parse(String(c.fechaCreacion).slice(0, 23) + '-05:00');
      const ya = pagina.content.find(c => digitos(c.clienteTelefono) === digitos(d.tel) && c.fechaEvento === d.fecha
        && (c.lugarEvento ?? '').trim() === d.lugar && !(creada(c) < d.desde - 5 * 60_000));
      if (!ya) { this.guardarBorradorLocal(); seguir(); return; }
      const accion = this.comprobandoPara;
      this.comprobandoPara = null;
      this.error = '';
      this.otraPestana = { tipo: 'guardada', id: ya.id, numero: ya.numeroCotizacion, conexion: true, enviado: d.v, accion };
      // Se pinta ya: con la detección agrupada, un setTimeout llegaba antes que el aviso y este
      // quedaba fuera de la pantalla, sin foco: parecía que no había pasado nada (QA 44).
      this.cdr.detectChanges();
      this.mostrarAvisoOtraPestana();
    });
  }

  /** Guardar como borrador es reversible: se guarda directo, sin diálogo. */
  guardarBorrador(): void {
    if (this.cargando || this.guardandoBorrador || this.comprobandoPrecios) return;
    if (this.otraPestana?.tipo === 'guardada') { this.mostrarAvisoOtraPestana(); return; }
    if (!this.validarFormulario()) return;

    this.error = '';
    this.cerradaEnOtraParte = false;
    this.comprobandoPara = 'borrador';
    this.comprobarEnvioDudoso(() => this.comprobarEdicionAjena(() => this.comprobarPrecios(() => this.ejecutarGuardarBorrador())));
  }

  /**
   * Guarda la cotización sin descargar el PDF. Al crear se pide explícitamente
   * BORRADOR (sin el flag el backend la crea ENVIADA); en modo edición el PUT
   * conserva el estado actual.
   */
  private ejecutarGuardarBorrador(): void {
    // La copia del dispositivo, al día antes de marcarla como «enviándose» (el autoguardado espera
    // 400 ms y, guardando, ya no escribe): si la pestaña se cierra o la sesión caduca, vuelve
    // lo último que se escribió (QA 38).
    if (this.saltarGuardado(() => this.ejecutarGuardarBorrador())) return;
    this.guardarBorradorLocal();
    this.guardandoBorrador = true;
    this.envioEnVuelo = this.modoEdicion ? null : this.envioDudoso ?? this.datosEnvio();
    this.marcarEnvioLocal();
    const envio = this.empezarEnvio(false);
    this.anunciar('Guardando…');

    const formValue = this.cotizacionForm.value as CotizacionFormValue;
    const request = this.crearCotizacionRequest(formValue);

    const peticion$ = this.modoEdicion
      ? this.cotizacionService.actualizar(this.cotizacionId!, request)
      : this.cotizacionService.crear({ ...request, borrador: true });

    peticion$.pipe(defaultIfEmpty(null)).subscribe({
      next: (cotizacion) => {
        if (!cotizacion) { this.envioCortado(); this.soltarEnvio(envio)?.envioCortado(); return; }
        this.guardandoBorrador = false;
        this.guardado = true;
        this.avisarGuardadaAOtras(cotizacion);
        this.olvidarBorradorLocal();
        this.mostrarEnAgenda(cotizacion.id);
        // Guardar sin tocar nada no deja al cliente con una «versión anterior» (QA 31).
        const sinCambios = this.modoEdicion && this.huellaEdicion != null && this.huella(cotizacion) === this.huellaEdicion;
        const reenviar = this.editandoEnviada && !sinCambios;
        const texto = !this.modoEdicion ? `${cotizacion.numeroCotizacion} · borrador guardado`
          : sinCambios ? `${cotizacion.numeroCotizacion} · no había cambios que guardar`
          : reenviar ? `${cotizacion.numeroCotizacion} · cambios guardados. Tu cliente tiene la versión anterior: reenvíale el PDF.`
          : `${cotizacion.numeroCotizacion} · cambios guardados`;
        // El detalle lo sigue recordando hasta que se descargue el PDF nuevo (QA 43).
        if (reenviar) this.cotizacionService.marcarPdfDesactualizado(cotizacion.id);
        this.terminarEnvio(envio, cotizacion.id, texto, reenviar ? 'info' : 'ok', reenviar ? 7000 : 2600);
      },
      error: (err) => {
        this.guardandoBorrador = false;
        this.guardarBorradorLocal();
        const quien = this.soltarEnvio(envio)?.envioCortado() ?? this;
        quien.anotarEnvioDudoso(err, this.envioEnVuelo);
        quien.desmarcarEnvioLocal();
        if (err?.status === 401) return;
        quien.explicarFallo(err, 'No se pudo guardar. Inténtalo de nuevo; lo que escribiste sigue aquí.', '[data-testid="guardar-borrador"]');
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
    if (this.saltarGuardado(() => this.guardarYDescargarPdf())) return;
    this.guardarBorradorLocal();
    this.cargando = true;
    this.envioEnVuelo = this.modoEdicion ? null : this.envioDudoso ?? this.datosEnvio();
    this.marcarEnvioLocal();
    const envio = this.empezarEnvio(true);
    this.error = '';

    const formValue = this.cotizacionForm.value as CotizacionFormValue;
    const request = this.crearCotizacionRequest(formValue);

    // Una nueva nace como borrador y pasa a «enviada» solo si el PDF se descargó: si el PDF falla,
    // no queda registrada como enviada una cotización que el cliente nunca recibió.
    const peticion$ = this.modoEdicion
      ? this.cotizacionService.actualizar(this.cotizacionId!, request)
      : this.cotizacionService.crear({ ...request, borrador: true });

    peticion$.pipe(defaultIfEmpty(null)).subscribe({
      next: (cotizacion) => {
        if (!cotizacion) { this.envioCortado(); this.soltarEnvio(envio)?.envioCortado(); return; }
        this.guardado = true;
        this.avisarGuardadaAOtras(cotizacion);
        this.olvidarBorradorLocal();
        this.mostrarEnAgenda(cotizacion.id);
        const itemsDesc = formValue.items
          .map(item => this.descripcionParaArchivo(item))
          .join(', ');
        // En modo invitado el archivo no debe llevar la marca real del negocio.
        const prefijo = this.auth.esInvitado() ? 'Cotizacion' : 'Cotizacion ABYLU';
        const aviso = this.toast.enCurso(`${cotizacion.numeroCotizacion} guardada. Generando el PDF… puede tardar hasta medio minuto`);

        this.cotizacionService.descargarPdf(cotizacion.id).subscribe({
          next: (pdfBlob) => {
            guardarBlob(pdfBlob, `${prefijo} - ${itemsDesc}.pdf`);
            const terminar = (texto: string, tipo: 'ok' | 'error' = 'ok') => {
              this.cargando = false;
              this.toast.cerrar(aviso);
              this.terminarEnvio(envio, cotizacion.id, texto, tipo, tipo === 'ok' ? 2600 : 7000);
            };
            // Un borrador que se edita y se descarga pasa a «enviada», igual que una nueva: antes
            // seguía en borrador sin ofrecer marcarla y no salía en «Pendientes» (QA 35).
            if (cotizacion.estado !== 'BORRADOR') { terminar(`${cotizacion.numeroCotizacion} · PDF descargado`); return; }
            this.cotizacionService.cambiarEstado(cotizacion.id, 'ENVIADA').subscribe({
              next: () => terminar(`${cotizacion.numeroCotizacion} · PDF descargado`),
              error: () => terminar(`${cotizacion.numeroCotizacion} · PDF descargado. Quedó como borrador: márcala como enviada cuando se la mandes.`, 'error'),
            });
          },
          error: () => {
            this.cargando = false;
            this.toast.cerrar(aviso);
            if (this.editandoEnviada) this.cotizacionService.marcarPdfDesactualizado(cotizacion.id);
            const como = cotizacion.estado === 'BORRADOR' ? ' como borrador' : '';
            this.terminarEnvio(envio, cotizacion.id, `${cotizacion.numeroCotizacion} se guardó${como}, pero el PDF falló: vuelve a intentarlo con «Descargar PDF».`, 'error', 7000);
          }
        });
      },
      error: (err) => {
        this.cargando = false;
        this.guardarBorradorLocal();
        const quien = this.soltarEnvio(envio)?.envioCortado() ?? this;
        quien.anotarEnvioDudoso(err, this.envioEnVuelo);
        quien.desmarcarEnvioLocal();
        if (err?.status === 401) return;
        quien.explicarFallo(err, this.modoEdicion
          ? 'No se pudieron guardar los cambios. Inténtalo de nuevo.'
          : 'No se pudo guardar la cotización. Inténtalo de nuevo; lo que escribiste sigue aquí.', '[data-testid="generar-pdf"]');
      }
    });
  }

  private crearCotizacionRequest(formValue: CotizacionFormValue): CrearCotizacionRequest {
    return {
      // Sin tocar, va tal cual estaba guardado (no se «normaliza» un fijo a otro cliente).
      clienteTelefono: this.telefonoSinCambios(formValue.clienteTelefono) ? this.telefonoOriginal : normalizarTelefono(formValue.clienteTelefono),
      fechaEvento: formValue.fechaEvento,
      tipoEvento: formValue.tipoEvento || '',
      lugarEvento: (formValue.lugarEvento ?? '').trim(),
      notas: (formValue.notas || '').trim(),
      descuento: +formValue.descuento || 0,
      movilidad: centimos(Math.max(0, +formValue.movilidad || 0)),
      // Las mismas horas que muestra la pantalla (las automáticas si se dejó vacío).
      horasServicio: String(this.horasEfectivas),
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
        precioUnitarioManual: this.precioAEnviar(item),
        // «Servicio  de mozos» (doble espacio) se veía igual pero Reportes lo contaba aparte (QA 28).
        descripcionManual: (item.descripcionManual ?? '').replace(/[ \t]{2,}/g, ' ').trim(),
      };
    }

    // Cantidad que coincide con una escala y precio sin tocar: sin precio manual, el
    // backend cobra el total exacto de la escala (no cantidad × un unitario redondeado).
    const escala = !item.esIlimitado && !item.precioManual && item.cantidad
      ? this.tramoEscala(+item.productoId!, +item.cantidad) : null;
    const escalaExacta = !!escala && escala.cantidad === +item.cantidad!;
    return {
      productoId: +item.productoId!,
      cantidad: item.esIlimitado ? null : +item.cantidad!,
      esIlimitado: item.esIlimitado,
      precioUnitarioManual: escalaExacta || item.precioUnitarioManual == null ? null : this.precioAEnviar(item),
      descripcionManual: null,
    };
  }

  /**
   * El backend guarda cantidad × precio sin redondear. Si ese producto no cae en céntimos se
   * envía importe / cantidad, así lo guardado es exactamente la fila que se vio: un subtotal
   * escrito (1000 / 150 → 1000.00, no 1000.01), un precio con más decimales (3 × 0.335 → 1.01)
   * o un precio recortado al reabrir una edición (73 × 6.8493 → 500.00, no 499.9989).
   */
  private precioAEnviar(item: CotizacionFormItem): number {
    const cantidad = +item.cantidad! || 0;
    const precio = +item.precioUnitarioManual!;
    const fijo = item.precioManual !== false && item.subtotalFijo != null && item.subtotalFijo > 0 ? item.subtotalFijo : null;
    const fila = fijo ?? centimos(cantidad * precio);
    return cantidad > 0 && Math.abs(cantidad * precio - fila) > 1e-9 ? fila / cantidad : precio;
  }

  /** Importe con el que cuenta la fila (`null` = aún no cuenta: se dice por qué en palabras). */
  importeFila(item: AbstractControl): number | null {
    return importeDeFila(item);
  }

  /** Fila que aún no cuenta: falta el precio, o hay un valor tecleado que no sirve. */
  textoSinImporte(item: AbstractControl): string {
    const p = item.get('precioUnitarioManual')?.value;
    const sinPrecio = p === null || p === '' || +p === 0;
    return sinPrecio && item.get('cantidad')?.valid ? 'Sin precio' : 'Por corregir';
  }

  /** Precio por unidad que no cabe en céntimos (salió de pactar el total): se muestra «≈». */
  aprox(n: unknown): boolean {
    const v = Number(n);
    return Number.isFinite(v) && Math.abs(Math.round(v * 100) - v * 100) > 1e-6;
  }

  /** Un precio tecleado con más de 2 decimales se lleva al céntimo al salir del campo. */
  /** Precio al entrar al campo: si al salir sigue igual, no se toca. */
  private precioAlEnfocar: { g: AbstractControl; v: unknown } | null = null;
  alEnfocarPrecio(index: number): void {
    const g = this.items.at(index);
    this.precioAlEnfocar = { g, v: g.get('precioUnitarioManual')?.value };
  }

  normalizarPrecio(index: number): void {
    const g = this.items.at(index) as FormGroup;
    if (g.get('subtotalFijo')?.value != null) return; // 4 decimales que reproducen un subtotal pactado
    const c = g.get('precioUnitarioManual')!;
    // Solo pasar por el campo (Tab, tocar y salir) no cambia nada. Al reabrir una edición, un precio
    // de 4 decimales («Cobrar S/ 855» con 99, un subtotal escrito) reproduce el importe guardado:
    // redondearlo al céntimo lo cambiaba (855.00 → 855.36) sin escribir nada (QA 39).
    const alEnfocar = this.precioAlEnfocar;
    this.precioAlEnfocar = null;
    if (alEnfocar?.g === g && alEnfocar.v === c.value) return;
    const n = Number(c.value);
    if (c.value === null || c.value === '' || !Number.isFinite(n) || !this.aprox(n)) return;
    c.setValue(centimos(n));
    this.onPrecioManualCambiado(index);
  }

  /** El subtotal tecleado también va al céntimo. */
  normalizarSubtotal(index: number): void {
    const c = (this.items.at(index) as FormGroup).get('subtotalItem')!;
    const n = Number(c.value);
    if (c.value === null || c.value === '' || !Number.isFinite(n) || !this.aprox(n)) return;
    c.setValue(centimos(n));
    this.onSubtotalCambiado(index);
  }

  /** Mensaje del error de movilidad según lo que falla. */
  get errorMovilidad(): string {
    const c = this.cotizacionForm.get('movilidad');
    if (c?.hasError('formato')) return 'Escribe la movilidad solo con números, como 50 o 50.50';
    return c?.hasError('max')
      ? 'La movilidad no puede pasar de S/ 100,000'
      : 'La movilidad no puede ser negativa';
  }

  // ══════════ Compositor: entrada rápida ══════════

  /** Texto para lectores de pantalla (región aria-live). */
  anuncio = '';

  private anuncioTimer?: ReturnType<typeof setTimeout>;

  private anuncioPoner?: ReturnType<typeof setTimeout>;

  private anunciar(texto: string): void {
    // Vaciar y volver a poner: repetir el mismo mensaje también se anuncia.
    this.callar();
    this.anuncioPoner = setTimeout(() => this.anuncio = texto, 60);
    this.anuncioTimer = setTimeout(() => this.anuncio = '', 5000);
  }

  /** Quita el aviso en curso (y el que estaba por ponerse). */
  private callar(): void {
    clearTimeout(this.anuncioPoner);
    clearTimeout(this.anuncioTimer);
    this.anuncio = '';
  }

  /** Lleva la vista (y el foco) al primer mensaje de error, en el orden de la pantalla. */
  irAlPrimerError(): void {
    if (!this.browser) return;
    setTimeout(() => {
      const msg = this.host.querySelector<HTMLElement>('.composer [data-error]');
      if (!msg) return;
      const zona = msg.closest<HTMLElement>('.cell') ?? msg.closest<HTMLElement>('.group-block') ?? msg;
      const objetivo = msg.dataset['error'];
      let campo = objetivo
        ? this.host.querySelector<HTMLElement>(objetivo)
        : zona.querySelector<HTMLElement>('.ng-invalid[formcontrolname]');
      // Un producto del catálogo sin precio: su campo está en «Ajustar precio», cerrado. Se abre y
      // el foco va al precio; se quedaba en el botón de guardar (QA 44).
      if (!campo && zona.matches('.it')) {
        const i = [...this.host.querySelectorAll('.composer .cell.it')].indexOf(zona);
        const item = i >= 0 ? this.items.at(i) : null;
        if (item?.get('precioUnitarioManual')?.invalid && !item.get('esPersonalizado')?.value) {
          this.abierto = item;
          this.cdr.detectChanges();
          campo = zona.querySelector<HTMLElement>('.it-edit-fields input[formcontrolname="precioUnitarioManual"]');
        }
      }
      // El foco va ya (la fecha abre su selector al enfocarla en móvil: ahí solo se lleva la
      // vista). Seleccionar el importe espera a que acabe el desplazamiento: `select()` mueve la
      // página lo justo para mostrar el campo, cortaba el desplazamiento suave y el error quedaba
      // bajo la barra (QA 30).
      let tecleado = false;
      if (campo && (campo as HTMLInputElement).type !== 'date') {
        this.seleccionAplazada = campo;
        campo.addEventListener('keydown', () => tecleado = true, { once: true });
        campo.focus({ preventScroll: true });
      }
      const seleccionar = () => {
        const c = this.seleccionAplazada;
        this.seleccionAplazada = null;
        if (c instanceof HTMLInputElement && !tecleado && document.activeElement === c && c.type !== 'date') c.select();
      };
      setTimeout(() => {
        // Se centra en el hueco que dejan la cabecera fija y la barra del total (con su etiqueta
        // a la vista); si el bloque no cabe, se alinea su borde de arriba bajo la cabecera.
        const nav = document.querySelector<HTMLElement>('app-header .navbar');
        const navRect = nav?.getBoundingClientRect();
        const arriba = navRect && navRect.height > 0 ? navRect.bottom + 8 : 8;
        const barra = this.host.querySelector<HTMLElement>('.compose-bar');
        const abajo = barra && getComputedStyle(barra).position === 'fixed'
          ? barra.getBoundingClientRect().top - 8 : window.innerHeight - 8;
        const r = zona.getBoundingClientRect();
        const libre = abajo - arriba;
        const delta = r.height <= libre ? r.top - (arriba + (libre - r.height) / 2) : r.top - arriba;
        if (Math.abs(delta) < 2 || this.movimiento !== 'smooth') {
          window.scrollBy({ top: delta, behavior: this.movimiento });
          seleccionar();
          return;
        }
        // Marca para el shell: mientras dura, no «despeja» el foco con un scroll instantáneo, que
        // cortaba este a medio camino (el campo quedaba pegado a la barra y su error debajo, QA 30).
        const raiz = document.documentElement;
        raiz.dataset['desplazando'] = '1';
        let hecho = false;
        const fin = () => {
          if (hecho) return;
          hecho = true;
          window.removeEventListener('scrollend', fin);
          delete raiz.dataset['desplazando'];
          seleccionar();
        };
        window.addEventListener('scrollend', fin);
        setTimeout(fin, 900);
        window.scrollBy({ top: delta, behavior: 'smooth' });
      });
    });
  }

  /**
   * Fila con error visible: tras intentar generar/guardar, o si se escribió algo y se
   * salió del campo. Recorrer el formulario con Tab sin escribir no pinta errores.
   */
  invalido(nombre: string): boolean {
    const c = this.cotizacionForm.get(nombre);
    if (!c || !c.invalid) return false;
    if (this.intentado) return true;
    // Fecha y horas se eligen de una vez: el error se ve al momento. Teléfono y lugar se
    // escriben de a poco: se avisa al salir del campo.
    return c.dirty && (c.touched || nombre === 'fechaEvento' || nombre === 'horasServicio');
  }

  /** Datos obligatorios vacíos, en palabras (para la barra). */
  get faltantes(): string[] {
    const f: string[] = [];
    const vacio = (n: string) => !!this.cotizacionForm.get(n)?.hasError('required');
    if (vacio('clienteTelefono')) f.push('teléfono');
    if (vacio('lugarEvento')) f.push('lugar');
    if (vacio('fechaEvento')) f.push('fecha');
    if (this.items.length === 0) f.push('productos');
    // Un producto sin precio (catálogo «Sin precio: lo pones tú») se anuncia ya, como los campos
    // vacíos, no recién al guardar (QA 21).
    const sinPrecio = this.items.controls.filter(it => this.faltaPrecio(it)).length;
    if (sinPrecio) f.push(sinPrecio === 1 ? 'precio' : 'precios');
    // Un producto a medida sin descripción también falta: la barra decía solo «Falta: precio»
    // mientras la fila pedía descripción y precio (QA 23).
    const sinDescripcion = this.items.controls.filter(it => this.faltaDescripcion(it)).length;
    if (sinDescripcion) f.push(sinDescripcion === 1 ? 'descripción' : 'descripciones');
    return f;
  }

  private faltaDescripcion(it: AbstractControl): boolean {
    return !!it.get('esPersonalizado')?.value && !!it.get('descripcionManual')?.hasError('required');
  }

  /** La fila solo tiene vacíos (precio o descripción): cuenta como «falta», no como «en rojo». */
  private soloFalta(it: AbstractControl): boolean {
    const precio = this.faltaPrecio(it);
    const descripcion = this.faltaDescripcion(it);
    if ((!precio && !descripcion) || it.errors) return false;
    return Object.entries((it as FormGroup).controls).every(([k, c]) => c.valid
      || (k === 'precioUnitarioManual' && precio) || (k === 'descripcionManual' && descripcion));
  }

  /** Fila con la cantidad bien y el precio aún sin poner (lo cuenta `faltantes`, no «en rojo»). */
  private faltaPrecio(it: AbstractControl): boolean {
    const p = it.get('precioUnitarioManual')?.value;
    return !it.get('esIlimitado')?.value && !!it.get('cantidad')?.valid && (p === null || p === '' || +p === 0);
  }

  /** Campos con un valor que no sirve (teléfono corto, fecha pasada, ítem sin precio…). */
  get porCorregir(): number {
    const f = this.cotizacionForm;
    let n = 0;
    for (const nombre of ['clienteTelefono', 'lugarEvento', 'fechaEvento', 'horasServicio', 'movilidad', 'descuento', 'notas']) {
      const c = f.get(nombre)!;
      if (c.invalid && !c.hasError('required')) n++;
    }
    if (f.hasError('descuentoMayor') && !f.get('descuento')!.invalid) n++;
    n += this.items.controls.filter(it => it.invalid && !this.soloFalta(it)).length;
    return n;
  }

  /**
   * Antes de intentar generar, la barra dice lo que falta y cuenta lo que ya se ve en rojo: con
   * el teléfono en rojo decía «Falta: lugar y fecha» y, al guardar, «Revisa 3 datos» (QA 19).
   */
  get resumenFaltantes(): string | null {
    const f = this.faltantes;
    const g = this.cotizacionForm;
    const visto = (c: AbstractControl) => c.touched || c.dirty;
    let rojos = ['clienteTelefono', 'lugarEvento', 'fechaEvento', 'horasServicio', 'movilidad', 'descuento', 'notas']
      .map(n => g.get(n)!).filter(c => c.invalid && !c.hasError('required') && visto(c)).length;
    if (g.hasError('descuentoMayor') && !g.get('descuento')!.invalid && visto(g.get('descuento')!)) rojos++;
    rojos += this.items.controls.filter(it => it.invalid && visto(it) && !this.soloFalta(it)).length;
    if (f.length === 0 && rojos === 0) return null;
    if (rojos === 0) return f.length <= 2 ? `Falta: ${f.join(' y ')}` : `Faltan ${f.length} datos`;
    if (f.length === 0) return rojos === 1 ? 'Corrige 1 dato en rojo' : `Corrige ${rojos} datos en rojo`;
    return `Revisa ${f.length + rojos} datos`;
  }

  /** Resumen corto para la barra, junto al total; null si todo está bien. */
  get resumenProblemas(): string | null {
    const f = this.faltantes;
    const r = this.porCorregir;
    if (f.length === 0 && r === 0) return null;
    if (r === 0) return f.length <= 2 ? `Falta: ${f.join(' y ')}` : `Faltan ${f.length} datos`;
    if (f.length === 0) return r === 1 ? 'Corrige 1 dato en rojo' : `Corrige ${r} datos en rojo`;
    return `Revisa ${f.length + r} datos`;
  }

  /** Campo enfocado por irAlPrimerError: su texto se selecciona al terminar de desplazar. */
  private seleccionAplazada: HTMLElement | null = null;

  /** Al entrar a un importe se selecciona: lo que se teclea reemplaza, no se pega al lado. */
  seleccionarTodo(event: FocusEvent): void {
    const input = event.target as HTMLInputElement;
    this.recienEnfocado = input;
    // Si ya se tecleó algo tras enfocar, no se selecciona: la tecla siguiente reemplazaría lo
    // escrito («25» quedaba en «5»). Se mira si hubo tecleo, no si cambió el valor: borrar y volver
    // a escribir la misma cifra («5» → «50») o un «-» (que deja el valor vacío) lo burlaban, y
    // «50» quedaba en «0» y «-5» en «5» (QA 28).
    let tecleado = false;
    const marcar = () => { tecleado = true; if (this.recienEnfocado === input) this.recienEnfocado = null; };
    input.addEventListener('keydown', marcar, { once: true });
    input.addEventListener('input', marcar, { once: true });
    // Si se llegó desde «ir al primer error», selecciona irAlPrimerError al acabar de desplazar.
    setTimeout(() => { if (!tecleado && document.activeElement === input && this.seleccionAplazada !== input) input.select(); });
    setTimeout(() => {
      input.removeEventListener('keydown', marcar); input.removeEventListener('input', marcar);
      if (this.recienEnfocado === input) this.recienEnfocado = null;
    }, 800);
  }

  /** El toque que enfocó el campo deja el cursor donde cayó: se vuelve a seleccionar todo. */
  /** «015» → «15», «0» → vacío (el placeholder ya dice 0). */
  normalizarImporte(campo: 'movilidad' | 'descuento'): void {
    const c = this.cotizacionForm.get(campo)!;
    if (c.value === null || c.value === '') return;
    const n = Number(c.value);
    if (!Number.isFinite(n)) return;
    c.setValue(n === 0 ? null : centimos(n));
  }

  seleccionarAlTocar(event: MouseEvent): void {
    if (event.target !== this.recienEnfocado) return;
    this.recienEnfocado = null;
    (event.target as HTMLInputElement).select();
  }
  private recienEnfocado: HTMLInputElement | null = null;

  /** Pegar «+51 987 654 321» desde WhatsApp deja solo los 9 dígitos. */
  onPegarTelefono(event: ClipboardEvent): void {
    const digitos = normalizarTelefono(event.clipboardData?.getData('text') ?? '');
    if (digitos.length === 9) {
      event.preventDefault();
      const c = this.cotizacionForm.get('clienteTelefono')!;
      c.setValue(telefonoLegible(digitos));
      c.markAsDirty();
    }
  }

  /** Al escribir solo entran dígitos y separadores (espacio, +, -, paréntesis). */
  onTelefonoInput(event: Event): void {
    const campo = event.target as HTMLInputElement;
    const limpio = campo.value.replace(/[^\d\s+\-()]/g, '');
    if (limpio !== campo.value) {
      const pos = (campo.selectionStart ?? limpio.length) - (campo.value.length - limpio.length);
      this.cotizacionForm.get('clienteTelefono')!.setValue(limpio);
      campo.value = limpio;
      campo.setSelectionRange(Math.max(0, pos), Math.max(0, pos));
    }
  }

  /** Al salir del campo, «987654321» o «+51987654321» quedan como «987 654 321» (como en la agenda). */
  onTelefonoBlur(): void {
    const c = this.cotizacionForm.get('clienteTelefono')!;
    const legible = telefonoLegible(c.value);
    if (normalizarTelefono(c.value).length === 9 && legible !== c.value) c.setValue(legible);
  }

  /**
   * Atajos de fecha: hoy, mañana y los dos siguientes días de fin de semana. Cada uno dice
   * su fecha («Mañana · sáb 5»): si mañana es sábado, se ve que es sábado.
   */
  get atajosFecha(): { iso: string; label: string; sub: string }[] {
    const h = hoy();
    const manana = sumarDias(h, 1);
    const lista = [
      { iso: isoLocal(h), label: 'Hoy', sub: atajoDia(h).toLowerCase() },
      { iso: isoLocal(manana), label: 'Mañana', sub: atajoDia(manana).toLowerCase() },
    ];
    for (let i = 2; i <= 9 && lista.length < 4; i++) {
      const d = sumarDias(h, i);
      if (d.getDay() === 6 || d.getDay() === 0) lista.push({ iso: isoLocal(d), label: atajoDia(d), sub: '' });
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

  /** − y + parten de las horas que se ven (las automáticas si el campo está vacío). */
  /**
   * Con el campo vacío (horas automáticas) el navegador subía o bajaba desde 1, no desde las
   * horas que se ven: las flechas hacen lo mismo que − y +.
   */
  flechaHoras(ev: Event, delta: number): void {
    const v = this.cotizacionForm.get('horasServicio')?.value;
    if (v !== null && v !== undefined && v !== '') return;
    ev.preventDefault();
    this.pasoHoras(delta);
  }

  /**
   * ↑/↓ en un importe: ±0,10 sin perder los céntimos. Con step="0.10" el navegador los
   * redondeaba (35.55 → 35.6 → 35.5, QA 27); step="0.01" deja válidos los céntimos y la
   * flecha sigue avanzando de 10 en 10 céntimos.
   */
  flechaImporte(ev: Event, delta: number): void {
    const input = ev.target as HTMLInputElement;
    if (input.readOnly || input.disabled) return;
    ev.preventDefault();
    const actual = parseFloat(input.value) || 0;
    const sig = Math.max(0, centimos(actual + delta));
    input.value = sig.toFixed(2);
    // Lo recoge el formulario y el (input) del campo, como si se hubiera escrito.
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  pasoHoras(delta: number): void {
    const c = this.cotizacionForm.get('horasServicio')!;
    const actual = Math.round(Number(c.value)) || this.horasPorDefecto;
    const sig = Math.min(24, Math.max(1, actual + delta));
    // En el límite el botón sigue enfocable (aria-disabled): no cambia nada, pero se dice por qué.
    if (sig === actual && c.value !== null && c.value !== '') {
      this.anunciar(delta < 0 ? 'El mínimo es 1 hora.' : 'El máximo es 24 horas.');
      return;
    }
    c.setValue(sig);
    c.markAsDirty();
    if (sig === 1 || sig === 24) this.anunciar(sig === 1 ? '1 hora: es el mínimo.' : '24 horas: es el máximo.');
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
    // En el límite el botón sigue enfocable (aria-disabled): no cambia nada, pero se dice por qué.
    if (delta < 0 ? actual <= 1 : actual >= MAX_CANTIDAD) {
      this.anunciar(delta < 0 ? 'La cantidad mínima es 1.' : `La cantidad máxima es ${MAX_CANTIDAD.toLocaleString('en-US')}.`);
      return;
    }
    const escalas = this.escalasDe(g.get('productoId')?.value).map(e => e.cantidad);
    let sig: number;
    const sigEscala = delta > 0 ? escalas.find(q => q > actual) : [...escalas].reverse().find(q => q < actual);
    const paso10 = g.get('esPersonalizado')?.value ? 1 : 10;
    if (sigEscala != null && delta < 0 && escalas.length > 0 && actual > escalas[escalas.length - 1]) {
      // Por encima de la escala mayor el «+» sube de 10 en 10: el «−» baja igual hasta llegar a ella.
      sig = Math.max(sigEscala, actual - paso10);
    } else if (sigEscala != null) {
      sig = sigEscala;
    } else {
      const paso = g.get('esPersonalizado')?.value ? 1 : 10;
      sig = Math.max(1, actual + delta * paso);
    }
    sig = Math.min(MAX_CANTIDAD, sig);
    g.patchValue({ cantidad: sig });
    this.onCantidadCambiada(index);
  }

  elegirEscala(index: number, cantidad: number): void {
    (this.items.at(index) as FormGroup).patchValue({ cantidad, precioManual: false });
    this.onCantidadCambiada(index);
  }

  estaAbierto(item: AbstractControl): boolean {
    return this.abierto === item;
  }

  /** Un solo «Ajustar precio» abierto a la vez: abrir otro cierra el anterior. */
  toggleAbierto(item: AbstractControl, ev?: Event): void {
    this.abierto = this.abierto === item ? null : item;
    if (!this.abierto || !this.browser) return;
    // En móvil, el panel del último producto se abriría debajo de la barra fija del pie:
    // se desplaza lo justo para verlo entero (scroll-padding descuenta la barra).
    const fila = (ev?.target as HTMLElement | null)?.closest('.it');
    setTimeout(() => (fila?.querySelector('.it-edit') as HTMLElement | null)
      ?.scrollIntoView({ block: 'nearest', behavior: this.movimiento }));
  }

  /** Esc cierra el panel y devuelve el foco a su botón (sin llegar a otros atajos de Esc). */
  cerrarAjuste(ev: Event): void {
    if (!this.abierto) return;
    ev.stopPropagation();
    const fila = (ev.target as HTMLElement).closest('.it');
    this.abierto = null;
    (fila?.querySelector('.it-price') as HTMLElement | null)?.focus();
  }

  /** Un toque o clic fuera del panel lo cierra, como cualquier menú. */
  @HostListener('document:pointerdown', ['$event'])
  alTocarFuera(ev: PointerEvent): void {
    if (!this.abierto) return;
    const t = ev.target as HTMLElement | null;
    if (t?.closest('.it-edit, .it-price')) return;
    this.abierto = null;
  }

  /**
   * El precio por unidad se muestra al céntimo; si la fila no sale de multiplicarlo (725 / 150
   * → 4.83, pero 150 × 4.83 = 724.50) se marca con «≈», como en el detalle guardado.
   */
  unitarioAprox(item: AbstractControl): boolean {
    const precio = Number(item.get('precioUnitarioManual')?.value);
    if (this.aprox(precio)) return true;
    const cantidad = +item.get('cantidad')?.value || 0;
    const fila = this.importeFila(item);
    return cantidad > 0 && Number.isFinite(precio) && fila != null && Math.abs(centimos(cantidad * precio) - fila) > 0.004;
  }

  /** Filas que ocupará la tabla del PDF (ítems + la movilidad cuando hay descuento). */
  get filasPdf(): number {
    return this.items.length + (this.movilidadEnTabla ? 1 : 0);
  }

  /** Movilidad que cuenta en el total (una negativa o inválida aún no cuenta). */
  get movilidad(): number {
    const c = this.cotizacionForm.get('movilidad');
    return c?.valid ? centimos(Math.max(0, +c.value || 0)) : 0;
  }

  /** Descuento que cuenta en el total: solo si es válido y cabe. */
  /** Hay un descuento escrito que no cuenta (inválido): el total de la barra no lo incluye. */
  /** Hay una movilidad escrita que no cuenta (inválida): el total de la barra no la incluye. */
  get movilidadSinAplicar(): boolean {
    const c = this.cotizacionForm.get('movilidad');
    const v = c?.value;
    if (c?.hasError('formato')) return true;
    return v !== null && v !== '' && v !== undefined && !!c?.invalid;
  }

  get descuentoSinAplicar(): boolean {
    const c = this.cotizacionForm.get('descuento');
    const v = c?.value;
    if (c?.hasError('formato')) return true;
    if (v === null || v === '' || v === undefined || !(+v > 0) && c?.valid) return false;
    return !c?.valid || this.cotizacionForm.hasError('descuentoMayor');
  }

  get descuento(): number {
    const c = this.cotizacionForm.get('descuento');
    if (!c?.valid || this.cotizacionForm.hasError('descuentoMayor')) return 0;
    return Math.max(0, +c.value || 0);
  }

  /** Respeta «reducir movimiento» al desplazar la vista. */
  private get movimiento(): ScrollBehavior {
    return this.browser && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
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

  /** Importes de escala como en Productos: enteros sin decimales, si no con 2. */
  digitosSoles(n: number): string {
    return Number.isInteger(n) ? '1.0-0' : '1.2-2';
  }

  /** Precio de referencia en el picker: la escala más chica o el precio fijo. */
  precioPicker(p: Producto): string {
    if (p.categoria === 'ilimitado') return `Ilimitado · S/ ${soles2(p.precioUnitario)}`;
    const esc = this.escalasDe(p.id);
    if (esc.length) {
      const minimo = Math.min(...esc.map(e => e.precioTotal / e.cantidad));
      return `Desde S/ ${soles2(minimo)} c/u · elige una escala`;
    }
    return p.precioUnitario > 0 ? `S/ ${soles2(p.precioUnitario)} c/u` : 'Sin precio: lo pones tú';
  }

  // ══════════ Vista previa ══════════

  tel(t: string): string { return telefonoLegible(t); }

  /** Cliente en la vista previa: «+51 987 654 321» si es un celular; si no, lo escrito tal cual. */
  get clienteVista(): string {
    const v = String(this.cotizacionForm.get('clienteTelefono')?.value ?? '').trim();
    if (!v) return '—';
    return esCelularValido(v) ? '+51 ' + telefonoLegible(normalizarTelefono(v)) : v;
  }
  corta(iso: string): string { return fechaCorta(iso); }
  /** «Domingo 13 de diciembre de 2026»: igual en la vista previa, el diálogo y el detalle. */
  larga(iso: string): string { const f = fechaLarga(iso); return f.charAt(0).toUpperCase() + f.slice(1); }

  nombreItem(item: AbstractControl): string {
    // Solo espacios: la vista previa mostraba la fila sin nombre (QA 23).
    // Sin descripción, el número de línea distingue a los controles de una y otra fila: dos
    // «Eliminar Producto personalizado» iguales y el aviso no decía cuál (QA 34).
    if (item.get('esPersonalizado')?.value) {
      const n = this.items.controls.indexOf(item as FormGroup) + 1;
      return String(item.get('descripcionManual')?.value ?? '').trim() || (n > 0 ? `Producto a medida (línea ${n})` : 'Producto a medida');
    }
    return item.get('nombreProducto')?.value || 'Producto';
  }


  // ══════════ Borrador local (solo en este dispositivo) ══════════

  /** Se recuperó una cotización a medias: se muestra el aviso con «Empezar de cero». */
  borradorRecuperado = false;

  private claveLocalFija: string | null = null;
  /**
   * Se fija con el usuario que empezó la cotización: ante un 401 la sesión se cierra antes de
   * que el formulario guarde lo último, y con la clave de «nadie» se perdía al volver (QA 17).
   */
  private get claveLocal(): string {
    return this.claveLocalFija ??= `abylu_compositor_${this.auth.usuario() ?? 'anon'}`;
  }

  /** Mientras se pregunta qué hacer con lo que había a medias, no se pisa. */
  private autoguardadoEnPausa = false;

  /**
   * La cotización a medias es una sola copia en el dispositivo: con dos pestañas abiertas, cada una
   * pisaba lo de la otra sin aviso y, guardada en una, la otra la guardaba otra vez (dos borradores
   * con la mitad de los datos, QA 35). Ahora, si la otra pestaña la cambia o la guarda, esta deja
   * de escribir en el dispositivo y pregunta.
   */
  otraPestana: { tipo: 'cambio' | 'guardada' | 'guardando'; id?: number; numero?: string; conexion?: boolean; enviado?: string; accion?: 'borrador' | 'pdf' | null } | null = null;

  private get claveGuardadaOtra(): string { return `${this.claveLocal}_guardada`; }

  private readonly alCambiarAlmacen = (e: StorageEvent): void => {
    if (this.modoEdicion || this.guardado || this.destruido || e.storageArea !== localStorage) return;
    const v = this.cotizacionForm.getRawValue();
    const vacio = !v.clienteTelefono && !v.lugarEvento && !v.fechaEvento && this.items.length === 0;
    // Solo lo que puso un atajo («Otra para este cliente»): no es la de la otra pestaña.
    if (vacio || this.esSoloAtajo()) return;
    if (e.key === this.claveGuardadaOtra && e.newValue) {
      try {
        const d = JSON.parse(e.newValue) as { id: number; numero: string };
        this.otraPestana = { tipo: 'guardada', id: d.id, numero: d.numero };
        this.borradorRecuperado = false;
      } catch { /* marca ilegible: se ignora */ }
      return;
    }
    if (e.key !== this.claveLocal || !e.newValue || this.otraPestana?.tipo === 'guardada') return;
    // La otra pestaña empezó a guardarla: aquí se espera, sin escribir lo que no se va a guardar.
    if (!this.guardandoBorrador && !this.cargando) {
      try { if (this.esEnvioAjeno(JSON.parse(e.newValue))) { this.esperarEnvioAjeno(); return; } } catch { return; }
    }
    if (this.otraPestana?.tipo === 'guardando') return;
    try {
      const d = JSON.parse(e.newValue) as { v?: unknown };
      if (JSON.stringify(d.v) === JSON.stringify(v)) return;
    } catch { return; }
    this.otraPestana = { tipo: 'cambio' };
  };

  /** La que se acaba de crear deja de estar «a medias» también para las otras pestañas. */
  private avisarGuardadaAOtras(c: CotizacionResponse): void {
    if (!this.browser || this.modoEdicion) return;
    try {
      localStorage.setItem(this.claveGuardadaOtra, JSON.stringify({ id: c.id, numero: c.numeroCotizacion, t: Date.now() }));
      localStorage.removeItem(this.claveGuardadaOtra);
    } catch { /* sin almacenamiento */ }
  }

  /** Guardar o «Generar PDF» con el aviso pendiente: se lleva a él en vez de duplicarla. */
  private mostrarAvisoOtraPestana(): void {
    if (!this.browser) return;
    const aviso = this.host.querySelector<HTMLElement>('[data-testid="aviso-otra-pestana"]');
    aviso?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    aviso?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }

  /** «Traer esos cambios»: lo que la otra pestaña dejó en el dispositivo pasa a esta. */
  traerDeOtraPestana(): void {
    const hay = !!this.leerBorradorLocal();
    this.otraPestana = null;
    if (!hay) return;
    const recuperado = this.borradorRecuperado;
    this.items.clear();
    this.cotizacionForm.reset({
      clienteTelefono: '', lugarEvento: '', tipoEvento: '', fechaEvento: '',
      notas: '', descuento: null, movilidad: null, horasServicio: '',
    }, { emitEvent: false });
    this.restaurarBorradorLocal();
    this.borradorRecuperado = recuperado;
    this.repasarPreciosRecuperados();
    this.anunciar('Trajiste los cambios de la otra pestaña');
  }

  /** «Seguir con esta» / «Guardar aquí otra»: esta pestaña vuelve a ser la que guarda en el dispositivo. */
  seguirConEsta(): void {
    const accion = this.otraPestana?.accion;
    this.otraPestana = null;
    this.guardarBorradorLocal();
    // Tras un corte, la pregunta salió al guardar: «Guardar aquí otra» sigue con ese guardado.
    // Antes solo cerraba la pregunta y parecía guardada (QA 45).
    if (accion === 'borrador') this.guardarBorrador();
    else if (accion === 'pdf') this.generarPdf();
  }

  /** «Ver DEMO-0003»: la que guardó la otra pestaña. */
  async verGuardadaEnOtra(): Promise<void> {
    const id = this.otraPestana?.id;
    if (id == null) return;
    if (this.cambioTrasCorte) {
      const numero = this.otraPestana?.numero;
      const ver = await this.confirm.pedir({
        titulo: '¿Dejar lo que cambiaste después?',
        texto: `${numero} se guardó antes de esos cambios. Si la abres, se pierden y tendrás que hacerlos de nuevo con «Editar».`,
        confirmar: `Ver ${numero}`,
        cancelar: 'Seguir aquí',
        tono: 'aviso',
      });
      if (!ver || this.destruido) return;
    }
    // Guardada antes del corte de red: su copia del dispositivo sigue aquí y ya no está «a medias».
    if (this.otraPestana?.conexion) this.olvidarBorradorLocal();
    this.guardado = true;
    this.router.navigate(['/historial', id]);
  }

  /** Lo guardado a medias en el dispositivo (null si no hay o caducó). */
  private leerBorradorLocal(): { v: CotizacionFormValue & { items: Record<string, unknown>[] } } | null {
    if (!this.browser) return null;
    try {
      const raw = localStorage.getItem(this.claveLocal);
      if (!raw) return null;
      const d = JSON.parse(raw) as { t: number; v: CotizacionFormValue & { items: Record<string, unknown>[] } };
      return d?.v && Date.now() - d.t <= 3 * 86_400_000 ? d : null;
    } catch { return null; }
  }

  /**
   * El formulario tal como lo dejó el atajo («Cotizar para el día», «Otra para este cliente»).
   * Mientras siga igual no es una cotización a medias: al salir se descarta y la siguiente entrada
   * no pregunta por ella (antes avisaba de una cotización que nadie había empezado, QA 24).
   */
  private valorAtajo: string | null = null;

  private esSoloAtajo(): boolean {
    if (this.valorAtajo === null) return false;
    if (JSON.stringify(this.cotizacionForm.getRawValue()) === this.valorAtajo) return true;
    this.valorAtajo = null;   // Ya se tocó: desde aquí es una cotización a medias.
    // Lo que valga ahora es el borrador: el atajo del historial ya no debe volver a ponerse. Se
    // anota por su id (en esta pestaña): una hoja abierta (catálogo) tiene su propia entrada del
    // historial con una copia del atajo, y limpiar solo la actual no bastaba.
    if (this.browser && this.idAtajo) {
      try {
        const usados = JSON.parse(sessionStorage.getItem('abylu_atajos_usados') ?? '[]') as string[];
        sessionStorage.setItem('abylu_atajos_usados', JSON.stringify([...usados, this.idAtajo].slice(-20)));
      } catch { /* almacenamiento bloqueado: no es crítico */ }
      this.idAtajo = null;
    }
    return false;
  }

  /** Id del atajo aplicado (en el estado del historial), para no reaplicarlo una vez tocado. */
  private idAtajo: string | null = null;

  private marcarAtajo(fecha: string | null, telefono: string | null) {
    this.idAtajo = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    return { fecha, telefono, id: this.idAtajo };
  }

  private atajoUsado(id: string | undefined): boolean {
    if (!id) return false;
    try { return (JSON.parse(sessionStorage.getItem('abylu_atajos_usados') ?? '[]') as string[]).includes(id); }
    catch { return false; }
  }

  /** El formulario ya tiene algo (un borrador recuperado): el atajo del historial no lo pisa. */
  private hayAlgoEscrito(): boolean {
    const v = this.cotizacionForm.getRawValue();
    return !!(v.clienteTelefono || v.lugarEvento || v.fechaEvento || this.items.length);
  }

  /** «Cotizar para este día» / «Otra para este cliente»: la fecha o el teléfono ya puestos. */
  private aplicarAtajo(fecha: string | null, telefono: string | null): void {
    if (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha)) this.cotizacionForm.patchValue({ fechaEvento: fecha });
    if (telefono) {
      // Es el teléfono con el que ya se cotizó a este cliente: vale aunque hoy no pasaría
      // como celular (un fijo antiguo, los ejemplos del modo invitado), igual que al editar.
      if (/^\d{6,15}$/.test(normalizarTelefono(telefono))) this.telefonoOriginal = telefono;
      this.cotizacionForm.patchValue({ clienteTelefono: telefonoLegible(telefono) });
    }
    // Sin atajo no se toca: tras recargar, lo restaurado puede seguir siendo solo un atajo.
    if (fecha || telefono) this.valorAtajo = JSON.stringify(this.cotizacionForm.getRawValue());
  }

  /**
   * Al cerrarse, un diálogo quita su entrada del historial (Atrás asíncrono). Cambiar la URL
   * antes deja la entrada vieja (con el atajo en la URL) y el primer Atrás no sale de la pantalla.
   */
  private esperarHistorial(): Promise<void> {
    if (!this.browser || !history.state?.abyluSheet) return Promise.resolve();
    return new Promise(res => {
      const fin = () => { clearTimeout(t); window.removeEventListener('popstate', fin); setTimeout(res); };
      const t = setTimeout(fin, 600);
      window.addEventListener('popstate', fin);
    });
  }

  private async preguntarPorBorrador(fecha: string | null, telefono: string | null): Promise<void> {
    const previo = this.leerBorradorLocal()!.v;
    const n = previo.items?.length ?? 0;
    const tel = previo.clienteTelefono ? telefonoLegible(String(previo.clienteTelefono)) : '';
    const que = [tel ? `para el ${tel}` : '', n ? `con ${n} ${n === 1 ? 'producto' : 'productos'}` : ''].filter(Boolean).join(' ');
    const nueva = await this.confirm.pedir({
      titulo: 'Tienes una cotización a medias',
      texto: `Si empiezas otra${telefono ? ` para el ${telefonoLegible(telefono)}` : ''}, se descarta la que tenías a medias${que ? ` (${que})` : ''}.`,
      confirmar: 'Empezar la nueva',
      cancelar: 'Seguir con la que tenía',
      tono: 'aviso',
    });
    if (nueva) {
      this.items.clear();
      this.cotizacionForm.reset({
        clienteTelefono: '', lugarEvento: '', tipoEvento: '', fechaEvento: '',
        notas: '', descuento: null, movilidad: null, horasServicio: '',
      });
      this.telefonoOriginal = '';
      this.aplicarAtajo(fecha, telefono);
    } else {
      this.borradorRecuperado = true;
    }
    this.autoguardadoEnPausa = false;
    // La nueva ya es «la que está a medias» (con su teléfono o su fecha en el formulario).
    if (nueva) this.guardarBorradorLocal();
    // Sin el atajo en la URL: recargar o volver con Adelante recupera la que quedó, sin preguntar.
    await this.esperarHistorial();
    this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true,
      ...(nueva ? { state: { atajo: this.marcarAtajo(fecha, telefono) } } : {}) });
  }

  private guardarBorradorLocal(): void {
    // Guardando o ya guardada: un autoguardado que llegue tarde (debounce) no debe resucitar la
    // copia del dispositivo; si no, «Cotizar» la ofrecería otra vez y se guardaría duplicada.
    if (!this.browser || this.autoguardadoEnPausa || this.guardado
      || this.guardandoBorrador || this.cargando || this.otraPestana) return;
    if (this.modoEdicion) { this.guardarEdicionLocal(); return; }
    const v = this.cotizacionForm.getRawValue();
    const vacio = !v.clienteTelefono && !v.lugarEvento && !v.fechaEvento && this.items.length === 0;
    const copia = JSON.stringify({ t: Date.now(), v, o: this.telefonoOriginal || undefined, dd: this.envioDudoso ?? undefined, dc: this.corteSinAvisar ? 1 : undefined });
    try {
      sessionStorage.removeItem(this.claveLocal);
      if (vacio) localStorage.removeItem(this.claveLocal);
      // Solo lo que puso el atajo: no es una cotización a medias. Se guarda solo para esta pestaña
      // (recargar la recupera) y al salir de la pantalla se descarta.
      else if (this.esSoloAtajo()) {
        localStorage.removeItem(this.claveLocal);
        if (!this.destruido) sessionStorage.setItem(this.claveLocal, copia);
      }
      // Con el teléfono que ya tenía el cliente («Otra para este cliente»): al recuperarla sigue valiendo.
      else localStorage.setItem(this.claveLocal, copia);
    } catch { /* almacenamiento lleno o bloqueado: no es crítico */ }
  }

  private restaurarBorradorLocal(): void {
    if (!this.browser) return;
    try {
      // Lo que solo había puesto un atajo (se recargó la pestaña): se recupera sin presentarlo
      // como una cotización a medias.
      const enDispositivo = localStorage.getItem(this.claveLocal);
      const raw = enDispositivo ?? sessionStorage.getItem(this.claveLocal);
      if (!raw) return;
      const soloAtajo = !enDispositivo;
      const { t, v, o } = JSON.parse(raw) as { t: number; v: CotizacionFormValue & { items: Record<string, unknown>[] }; o?: unknown };
      // Más de 3 días: ya no es «lo que estaba haciendo».
      if (!v || Date.now() - t > 3 * 86_400_000) { localStorage.removeItem(this.claveLocal); return; }
      const { items, ...campos } = v;
      this.telefonoOriginal = typeof o === 'string' && /^\d{6,15}$/.test(normalizarTelefono(o)) ? o : '';
      this.cotizacionForm.patchValue(campos);
      // Se guardó mientras se escribía (sin formato): se muestra como al salir del campo.
      this.onTelefonoBlur();
      (items ?? []).forEach(item => this.items.push(this.grupoItem(item as ValoresItem)));
      this.revisarRecuperado();
      this.repasoRecuperado = { filas: new Map(this.items.controls.map(g => [g, importeDeFila(g)])), total: this.total,
        cantidades: new Map(this.items.controls.map(g => [g, String(g.getRawValue().cantidad ?? '')])) };
      // Se dejó otro día y la fecha ya pasó: se marca al recuperarla, no recién al guardar (QA 25).
      const fecha = this.cotizacionForm.get('fechaEvento')!;
      if (fecha.hasError('pasada') || fecha.hasError('invalida')) { fecha.markAsDirty(); fecha.markAsTouched(); }
      this.borradorRecuperado = !soloAtajo;
      // Se recargó o cerró mientras se guardaba: puede que ya esté guardada (QA 35).
      const marca = JSON.parse(raw) as { e?: number; p?: string; dd?: EnvioDudoso; dc?: number };
      const e = marca.e;
      // La está guardando otra pestaña ahora: no hubo recarga ni cierre (lo resuelve esperarEnvioAjeno).
      this.envioInterrumpido = !this.modoEdicion && typeof e === 'number' && Date.now() - e < 30 * 60_000 && !this.esEnvioAjeno(marca);
      this.motivoInterrupcion = 'recarga';
      // Quedó en duda (corte o recarga a mitad): al guardar se comprueba antes si ya está (QA 43).
      const dd = marca.dd;
      if (!this.modoEdicion && !soloAtajo && !this.esEnvioAjeno(marca) && dd && typeof dd.tel === 'string' && typeof dd.desde === 'number'
        && Date.now() - dd.desde < 3 * 86_400_000 && (this.envioInterrumpido || e == null)) {
        this.envioDudoso = dd;
        // Sin aviso pendiente (ya se mostró una vez) la comprobación al guardar sigue, en silencio.
        if (!this.envioInterrumpido && marca.dc) { this.envioInterrumpido = true; this.motivoInterrupcion = 'corte'; }
      }
      if (soloAtajo) {
        this.valorAtajo = JSON.stringify(this.cotizacionForm.getRawValue());
        this.idAtajo = (history.state?.atajo?.id as string | undefined) ?? null;
      }
    } catch {
      /* JSON corrupto: se ignora */
    }
  }

  /** Lo recuperado del dispositivo (una nueva o una edición) vuelve con sus errores y sus precios en duda. */
  private revisarRecuperado(): void {
    // Lo que se había escrito mal vuelve con su error a la vista, como estaba antes de recargar
    // (QA 34: volvían «12345» o «-5» sin borde rojo ni mensaje). Lo vacío sigue sin regañar.
    const marcar = (c: AbstractControl | null, forzar = false) => {
      if (!c || !(c.invalid || forzar)) return;
      if (c.value == null || String(c.value).trim() === '') return;
      c.markAsDirty(); c.markAsTouched();
    };
    Object.entries(this.cotizacionForm.controls).forEach(([n, c]) => { if (n !== 'items') marcar(c); });
    if (this.cotizacionForm.hasError('descuentoMayor')) marcar(this.cotizacionForm.get('descuento'), true);
    this.items.controls.forEach(g => Object.values((g as FormGroup).controls).forEach(c => marcar(c)));
    this.items.controls.forEach(g => {
      const r = g.getRawValue();
      if (r.productoId != null && !r.esPersonalizado && !r.esIlimitado && !r.precioManual) {
        this.sinEscalas.set(g, { cantidad: String(r.cantidad ?? ''), importe: importeDeFila(g) ?? 0, edicion: false });
      }
    });
  }

  /** Salir de una cotización nueva a medias no la pierde: se avisa que quedó en este dispositivo. */
  /** Alto real de la barra fija (crece con letra grande): reserva ese espacio bajo el formulario. */
  private altoBarra?: ResizeObserver;

  ngAfterViewInit(): void {
    if (!this.browser || typeof ResizeObserver === 'undefined') return;
    const barra = this.host.querySelector<HTMLElement>('.compose-bar');
    if (!barra) return;
    this.altoBarra = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--compose-h', `${Math.ceil(barra.getBoundingClientRect().height)}px`));
    this.altoBarra.observe(barra);
  }

  /**
   * Enter en un campo que anuncia «siguiente» (enterkeyhint="next") pasa al siguiente control,
   * como promete el teclado; antes no hacía nada y lo que se seguía escribiendo caía en el
   * teléfono (QA 25).
   */
  siguienteCampo(ev: Event): void {
    if (!this.browser || (ev as KeyboardEvent).isComposing) return;
    const actual = ev.target as HTMLElement;
    const form = actual.closest('form');
    if (!form) return;
    ev.preventDefault();
    const controles = [...form.querySelectorAll<HTMLElement>('input, select, textarea, button')].filter(e =>
      !(e as HTMLInputElement).disabled && e.tabIndex >= 0 && e.getClientRects().length > 0 && !e.closest('[inert]'));
    controles[controles.indexOf(actual) + 1]?.focus();
  }

  /** La pantalla ya se cerró (la persona se fue a otra mientras se guardaba). */
  private destruido = false;

  /** Se entró como invitado (al salir del modo invitado, su cotización a medias se descarta). */
  private readonly eraInvitado = this.auth.esInvitado();

  /**
   * Tras guardar se abre el detalle; si mientras esperaba la persona se fue a otra pantalla
   * (p. ej. a editar un producto), se queda donde está y el aviso ofrece «Ver»: antes la app la
   * sacaba de ahí y perdía lo que estaba escribiendo (QA 22).
   */
  private irAlDetalle(id: number, texto: string, tipo: 'ok' | 'error' | 'info' = 'ok', ms = 2600): void {
    if (this.destruido) {
      this.toast.mostrar(texto, tipo, Math.max(ms, 6000), { etiqueta: 'Ver', ejecutar: () => this.router.navigate(['/historial', id]) });
      return;
    }
    const reemplazar = () => this.router.navigate(['/historial', id], { replaceUrl: true }).then(() => this.toast.mostrar(texto, tipo, ms));
    // Editar desde el detalle y guardar dejaba dos veces el detalle en el historial: había que
    // pulsar Atrás dos veces para volver a la Agenda (QA 32). Se vuelve a la entrada del detalle.
    if (this.urlPrevia === `/historial/${id}`) {
      this.router.events.pipe(
        filter(e => e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError),
        take(1),
      ).subscribe(e => {
        if (e instanceof NavigationEnd && this.router.url === `/historial/${id}`) this.toast.mostrar(texto, tipo, ms);
        else reemplazar();
      });
      this.location.back();
      return;
    }
    reemplazar();
  }

  ngOnDestroy(): void {
    this.destruido = true;
    clearTimeout(this.avisoEscalaTimer);
    this.altoBarra?.disconnect();
    if (this.browser) document.documentElement.style.removeProperty('--compose-h');
    if (!this.browser) return;
    try {
      if (!this.modoEdicion) sessionStorage.removeItem(this.claveLocal);
      // Se salió del modo invitado: sus datos empiezan de cero (también lo que quedó a medias),
      // así que no se promete que quedó guardado (QA 25).
      if (this.eraInvitado && !this.auth.usuario()) return;
      // Guardándose: no se promete la copia del dispositivo (decía «quedó guardada en este
      // dispositivo» de una que en ese momento se estaba guardando en el servidor, QA 35).
      // Lo mismo si «Guardar borrador» aún está comprobando (precios, si ya se guardó): al terminar
      // se guarda igual (QA 43).
      const quedo = this.modoEdicion ? this.edicionEnDispositivo && this.hayCambiosSinGuardar : !!localStorage.getItem(this.claveLocal);
      if (quedo && !this.guardandoBorrador && !this.cargando && this.comprobandoPara !== 'borrador') {
        this.toast.mostrar(this.modoEdicion
          ? `Tus cambios sin guardar en ${this.numeroCotizacion} quedaron en este dispositivo`
          : 'Tu cotización a medias quedó guardada en este dispositivo', 'info', 3600);
      }
    } catch { /* sin almacenamiento */ }
  }

  /** Se recargó o cerró la pestaña mientras se guardaba: quizá ya quedó guardada en la Agenda. */
  envioInterrumpido = false;

  /**
   * Al empezar a guardar una nueva, su copia del dispositivo lo anota: si la pestaña se recarga
   * antes de la respuesta, al volver se avisa que quizá ya se guardó en vez de presentarla como
   * «a medias» sin más (se guardaba dos veces, QA 35). Al terminar, la copia se borra (guardada)
   * o se reescribe sin la nota (falló).
   */
  /**
   * La sesión caducó en pleno guardado: el servidor no guardó nada y la pantalla se va al login
   * (el interceptor corta la respuesta). Lo escrito queda en el dispositivo tal cual y sin la nota
   * de «quizá ya se guardó», que al volver avisaba de algo falso (QA 38).
   */
  private envioCortado(): this {
    this.guardandoBorrador = false;
    this.cargando = false;
    this.guardarBorradorLocal();
    return this;
  }

  /** Una nueva empieza a guardarse: queda anotada por si se sale y se vuelve antes de que termine. */
  private empezarEnvio(pdf: boolean): EnvioNueva | null {
    if (this.modoEdicion) return null;
    // La marca se renueva mientras dure: las otras pestañas saben que sigue guardándose.
    return envioNueva = { clave: this.claveLocal, pdf, adoptante: null, latido: setInterval(() => this.marcarEnvioLocal(), 2000) };
  }

  /** Terminó: deja de estar en curso. Si otra pantalla lo esperaba, la devuelve (ella sigue). */
  private soltarEnvio(envio: EnvioNueva | null): CotizacionComponent | null {
    if (!envio) return null;
    clearInterval(envio.latido);
    if (envioNueva === envio) envioNueva = null;
    const a = envio.adoptante;
    envio.adoptante = null;
    return a && a !== this ? a : null;
  }

  private terminarEnvio(envio: EnvioNueva | null, id: number, texto: string, tipo: 'ok' | 'error' | 'info', ms: number): void {
    const a = this.soltarEnvio(envio);
    if (!a) { this.irAlDetalle(id, texto, tipo, ms); return; }
    a.cargando = false;
    a.guardandoBorrador = false;
    a.guardado = true;
    a.olvidarBorradorLocal();
    a.irAlDetalle(id, texto, tipo, ms);
  }

  /**
   * Se volvió a «Nueva cotización» mientras la que se dejó se sigue guardando: se muestra guardándose
   * (sin el aviso de «la pestaña se cerró») y al terminar sigue como si no se hubiera salido (QA 41).
   */
  private adoptarEnvio(): boolean {
    const envio = envioNueva;
    if (!envio || !this.browser || this.modoEdicion || envio.clave !== this.claveLocal || !this.borradorRecuperado) return false;
    envio.adoptante = this;
    this.envioInterrumpido = false;
    this.borradorRecuperado = false;
    if (envio.pdf) this.cargando = true; else this.guardandoBorrador = true;
    this.anunciar('Guardando…');
    return true;
  }

  /** Se eligió «Salir sin guardar» (en edición): lo que se estaba comprobando ya no se guarda. */
  private eligioSalir = false;
  /** El diálogo de «¿Salir sin guardar?» sigue abierto. */
  private salidaEnDuda: Promise<boolean> | null = null;

  private vigilarSalida(p: Promise<boolean>): Promise<boolean> {
    this.salidaEnDuda = p;
    p.then(salir => {
      if (this.salidaEnDuda === p) this.salidaEnDuda = null;
      if (!salir) return;
      this.eligioSalir = true;
      // Descartados: tampoco se quedan en el dispositivo, ni se vuelven a guardar al cerrarse.
      this.autoguardadoEnPausa = true;
      this.olvidarEdicionLocal();
    });
    return p;
  }

  /**
   * La comprobación previa terminó con el diálogo de salir abierto, o después de elegir salir:
   * se espera la respuesta (guardar con el diálogo encima llevaba al detalle con él abierto) y,
   * si se sale, no se guarda (QA 41: decía «Salir sin guardar» y guardaba igual).
   */
  private saltarGuardado(seguir: () => void): boolean {
    if (this.eligioSalir && (this.destruido || this.saliendoSinGuardar)) { this.comprobandoPara = null; return true; }
    const duda = this.salidaEnDuda;
    if (!duda) return false;
    duda.then(salir => { if (salir) this.comprobandoPara = null; else seguir(); });
    return true;
  }

  private marcarEnvioLocal(): void {
    if (!this.browser || this.modoEdicion) return;
    try {
      const raw = localStorage.getItem(this.claveLocal);
      if (!raw) return;
      localStorage.setItem(this.claveLocal, JSON.stringify({ ...JSON.parse(raw), e: Date.now(), p: idPestana(), dd: this.envioEnVuelo ?? undefined }));
    } catch { /* sin almacenamiento */ }
  }

  /**
   * Falló: la copia deja de decir «guardándose». Si no, la otra pestaña que espera avisaba de un
   * cierre que no hubo, y al recargar se avisaba de que quizá ya estaba guardada.
   */
  private desmarcarEnvioLocal(): void {
    if (!this.browser || this.modoEdicion) return;
    try {
      const raw = localStorage.getItem(this.claveLocal);
      if (!raw) return;
      const { e: _e, p: _p, dd, ...resto } = JSON.parse(raw) as { e?: number; p?: string; dd?: unknown };
      if (_e != null || (dd && !this.envioDudoso)) localStorage.setItem(this.claveLocal, JSON.stringify({ ...resto, dd: this.envioDudoso ?? undefined }));
    } catch { /* sin almacenamiento */ }
  }

  /** Marca de «guardándose» de la copia del dispositivo (null si no hay copia). */
  private leerMarcaEnvio(): { e?: number; p?: string } | null {
    try {
      const raw = localStorage.getItem(this.claveLocal);
      return raw ? JSON.parse(raw) as { e?: number; p?: string } : null;
    } catch { return null; }
  }

  /** La está guardando otra pestaña ahora mismo (su marca está viva). */
  private esEnvioAjeno(d: { e?: number; p?: string } | null): boolean {
    return !!d && typeof d.e === 'number' && !!d.p && d.p !== idPestana() && Date.now() - d.e < MARCA_VIVA_MS;
  }

  /**
   * Otra pestaña está guardando esta misma cotización: aquí se espera (sin poder tocarla ni guardarla)
   * en vez de avisar de una recarga que no hubo y dejar guardarla dos veces, o de escribir cambios
   * que la otra no va a guardar (QA 42). Al terminar llega su aviso («ya se guardó como…»); si la
   * otra se cierra a medio guardar, se avisa como tras una recarga.
   */
  private esperarEnvioAjeno(): void {
    this.envioInterrumpido = false;
    this.borradorRecuperado = false;
    this.guardandoBorrador = true;
    this.otraPestana = { tipo: 'guardando' };
    this.anunciar('Esta cotización se está guardando en otra pestaña.');
    const t = setInterval(() => {
      if (this.destruido) { clearInterval(t); return; }
      const d = this.leerMarcaEnvio();
      if (d?.e != null && Date.now() - d.e < MARCA_VIVA_MS) return;
      clearInterval(t);
      this.guardandoBorrador = false;
      if (this.otraPestana?.tipo === 'guardando') this.otraPestana = null;
      // Sin marca: terminó (si se guardó ya llegó su aviso; si falló, la copia vuelve sin marca).
      // Con la marca vieja: la otra pestaña se cerró a medio guardar.
      if (d?.e != null) this.envioInterrumpido = true;
    }, 1000);
  }

  private olvidarBorradorLocal(): void {
    this.borradorRecuperado = false;
    // La copia del dispositivo es la de la cotización nueva a medias: guardar una edición no la
    // toca (borraba en silencio la nueva que se estaba armando, QA 41). La edición tiene la suya.
    if (this.modoEdicion) { this.olvidarEdicionLocal(); return; }
    if (!this.browser) return;
    try { localStorage.removeItem(this.claveLocal); } catch { /* sin almacenamiento */ }
  }

  /** «Empezar de cero»: limpia el formulario y olvida lo guardado (con «Deshacer» unos segundos). */
  empezarDeCero(): void {
    const { items: itemsAntes, ...camposAntes } = this.cotizacionForm.getRawValue();
    const telAntes = this.telefonoOriginal;
    const dudosoAntes = this.envioDudoso;
    // La del corte era la de antes: con una nueva, no se avisa ni se la busca al guardar (QA 44).
    this.envioDudoso = null;
    this.corteSinAvisar = false;
    this.envioInterrumpido = false;
    if (this.otraPestana?.tipo === 'guardada') this.otraPestana = null;
    this.vaciarFormulario();
    this.telefonoOriginal = '';
    // El aviso con el botón desaparece: el foco va al título del formulario (sin abrir el teclado).
    if (this.browser) setTimeout(() => this.host.querySelector<HTMLElement>('.composer h1')?.focus({ preventScroll: true }));
    this.toast.mostrar('Empezaste una cotización nueva', 'info', 6000, {
      etiqueta: 'Deshacer',
      ejecutar: () => {
        this.telefonoOriginal = telAntes;
        this.envioDudoso = dudosoAntes;
        this.cotizacionForm.patchValue(camposAntes);
        (itemsAntes ?? []).forEach((item: Record<string, unknown>) => this.items.push(this.grupoItem(item as ValoresItem)));
        this.cotizacionForm.markAsDirty();
        this.borradorRecuperado = true;
        this.guardarBorradorLocal();
      },
    });
  }

  private vaciarFormulario(): void {
    this.items.clear();
    this.cotizacionForm.reset({
      clienteTelefono: '', lugarEvento: '', tipoEvento: '', fechaEvento: '',
      notas: '', descuento: null, movilidad: null, horasServicio: '',
    });
    this.error = '';
    this.intentado = false;
    this.avisarExcesoFilas = false;
    this.olvidarBorradorLocal();
  }

  // ══════════ Cambios sin guardar (edición) ══════════

  /** En edición, compara con lo que se cargó; lo nuevo se autoguarda en el dispositivo. */
  private get hayCambiosSinGuardar(): boolean {
    return this.modoEdicion && !this.guardado && !!this.valorInicial
      && JSON.stringify(this.cotizacionForm.getRawValue()) !== this.valorInicial;
  }

  /** «Salir sin guardar» tras Atrás: el guard deja pasar el Atrás que se da a continuación. */
  private saliendoSinGuardar = false;

  puedeSalir(): boolean | Promise<boolean> {
    if (!this.hayCambiosSinGuardar || this.saliendoSinGuardar) return true;
    // Ya se está guardando: no hay nada que perder. Se sale sin preguntar y el guardado avisa al
    // terminar, con «Ver» (preguntaba «¿Salir sin guardar?» con el spinner girando, QA 41).
    if (this.cargando || this.guardandoBorrador) return true;
    // La sesión caducó (un 401 cerró la sesión y lleva al login): no se pregunta nada; los
    // cambios quedan en el dispositivo y se recuperan al volver a entrar.
    if (this.browser && !this.auth.usuario()) { this.guardarEdicionLocal(); return true; }
    if (this.browser && this.router.getCurrentNavigation()?.trigger === 'popstate') return this.preguntarTrasAtras();
    // La salida la pidió un enlace: el diálogo no deja entrada en el historial. Si se confirma y
    // la pantalla nueva hay que cargarla de nuevo (tras un corte de red), no se vuelve a preguntar.
    return this.vigilarSalida(this.confirm.pedir({ ...this.opcionesSalida, historial: false })).then(salir => {
      if (salir) {
        this.saliendoSinGuardar = true;
        setTimeout(() => this.saliendoSinGuardar = false, 3000);
      }
      return salir;
    });
  }

  /** La cotización tal como llegó del servidor, para «Descartar cambios». */
  private cotizacionCargada: CotizacionResponse | null = null;
  /** La copia del dispositivo la escribió esta pantalla: si no, no la borra (puede ser de otra pestaña). */
  private edicionEnDispositivo = false;

  /** Una copia por cotización: no se mezcla con otra edición ni con la nueva a medias. */
  private get claveEdicion(): string {
    return `${this.claveLocal}_edicion_${this.idRuta}`;
  }

  /** Igual que la nueva a medias, los cambios de una edición quedan en el dispositivo hasta guardarlos. */
  private guardarEdicionLocal(): void {
    if (!this.hayCambiosSinGuardar) {
      if (this.edicionEnDispositivo) this.olvidarEdicionLocal();
      return;
    }
    try {
      // Las de otras cotizaciones que caducaron sin volver a abrirse no se quedan para siempre.
      if (!this.edicionEnDispositivo) {
        Object.keys(localStorage).filter(k => k.startsWith(`${this.claveLocal}_edicion_`) && !this.leerEdicionLocal(k))
          .forEach(k => localStorage.removeItem(k));
      }
      const copia: CopiaEdicion = { t: Date.now(), base: this.huellaEdicion, envio: this.huellaEnvio(), v: this.cotizacionForm.getRawValue() };
      localStorage.setItem(this.claveEdicion, JSON.stringify(copia));
      this.edicionEnDispositivo = true;
    } catch { /* sin almacenamiento */ }
  }

  /** Cambios sin guardar de esta edición (null si no hay o caducaron, a los 3 días como la nueva). */
  private leerEdicionLocal(clave = this.claveEdicion): CopiaEdicion | null {
    if (!this.browser) return null;
    try {
      const d = JSON.parse(localStorage.getItem(clave) ?? 'null') as CopiaEdicion | null;
      return d?.v && Date.now() - d.t <= 3 * 86_400_000 ? d : null;
    } catch { return null; }
  }

  private olvidarEdicionLocal(): void {
    this.edicionEnDispositivo = false;
    if (!this.browser) return;
    try { localStorage.removeItem(this.claveEdicion); } catch { /* sin almacenamiento */ }
  }

  /** Se recargó, se cerró la pestaña o caducó la sesión con cambios sin guardar: se reponen. */
  private recuperarEdicionLocal(cotizacion: CotizacionResponse): void {
    const copia = this.leerEdicionLocal();
    if (!copia) return;
    const cambio = copia.base !== this.huellaEdicion;
    // Se recargó mientras se guardaban, o tras un corte: el servidor ya los tiene.
    if (copia.envio === this.huellaEnvio()) {
      this.olvidarEdicionLocal();
      if (cambio) this.toast.mostrar(`Tus cambios en ${cotizacion.numeroCotizacion} ya estaban guardados`, 'ok', 4000);
      return;
    }
    if (!cambio) { this.reponerEdicion(copia.v); return; }
    this.confirm.pedir({
      titulo: `${cotizacion.numeroCotizacion} cambió mientras la editabas`,
      texto: `Tenías cambios sin guardar, pero después se guardó otra versión (ahora suma S/\u00a0${soles2(cotizacion.total)}). Si recuperas los tuyos y guardas, la reemplazan.`,
      confirmar: 'Recuperar mis cambios',
      cancelar: 'Seguir con la actual',
      tono: 'aviso',
    }).then(recuperar => {
      if (this.destruido) return;
      if (recuperar) this.reponerEdicion(copia.v);
      else this.olvidarConDeshacer(copia.v);
    });
  }

  private reponerEdicion({ items, ...campos }: CotizacionFormValue): void {
    this.cotizacionForm.patchValue(campos);
    this.onTelefonoBlur();
    // Las filas sin tocar son las mismas que se cargaron: conservan lo que se sabe de su precio
    // («Precio con el que se cotizó», «Mantener» de un ilimitado).
    const cargadas = [...this.items.controls];
    this.items.clear();
    (items ?? []).forEach(item => {
      const i = cargadas.findIndex(g => JSON.stringify(g.getRawValue()) === JSON.stringify(item));
      this.items.push(i >= 0 ? cargadas.splice(i, 1)[0] : this.grupoItem(item as ValoresItem));
    });
    this.revisarRecuperado();
    this.avisoPreciosRecuperados = '';
    this.avisarIlimitadosConOtroPrecio(this.totalGuardado);
    this.borradorRecuperado = true;
    this.guardarEdicionLocal();
  }

  /** «Descartar cambios»: vuelve a lo que está guardado (con «Deshacer» unos segundos). */
  descartarEdicion(): void {
    if (!this.cotizacionCargada) return;
    const antes = this.cotizacionForm.getRawValue();
    this.olvidarBorradorLocal();
    this.cotizacionForm.markAsPristine();
    this.cotizacionForm.markAsUntouched();
    this.error = '';
    this.intentado = false;
    this.avisarExcesoFilas = false;
    this.avisoPreciosRecuperados = '';
    this.precargarFormulario(this.cotizacionCargada);
    if (this.browser) setTimeout(() => this.host.querySelector<HTMLElement>('.composer h1')?.focus({ preventScroll: true }));
    this.olvidarConDeshacer(antes);
  }

  private olvidarConDeshacer(v: CotizacionFormValue): void {
    this.olvidarEdicionLocal();
    this.toast.mostrar(`Descartaste tus cambios en ${this.numeroCotizacion}`, 'info', 6000,
      { etiqueta: 'Deshacer', ejecutar: () => this.reponerEdicion(v) });
  }

  private get opcionesSalida() {
    return {
      titulo: '¿Salir sin guardar?',
      texto: this.edicionDudosa
        ? `Se cortó la conexión al guardar ${this.numeroCotizacion}: puede que esos cambios ya estén guardados, pero si hiciste otros después, se perderán. Si sales, revísala en la Agenda.`
        : `Los cambios en ${this.numeroCotizacion} se perderán.`,
      confirmar: 'Salir sin guardar',
      cancelar: 'Seguir editando',
      tono: 'peligro' as const,
    };
  }

  /**
   * Atrás con cambios: el navegador ya está en la entrada anterior (el detalle). Abierto ahí, el
   * diálogo pisaría con la suya la entrada de la edición y Adelante ya no volvería. Primero se
   * vuelve a la entrada de la edición (Adelante): esa navegación descarta la de Atrás sin tocar
   * el historial, y el diálogo se abre encima de la edición, con su propia entrada (Atrás lo cierra).
   */
  private preguntarTrasAtras(): Promise<boolean> {
    return new Promise(resolver => {
      addEventListener('popstate', () => setTimeout(() => {
        resolver(false); // la navegación de Atrás ya quedó descartada; por si acaso, no sale
        this.vigilarSalida(this.confirm.pedir({ ...this.opcionesSalida, historial: true })).then(salir => {
          if (!salir) return;
          this.saliendoSinGuardar = true;
          setTimeout(() => this.saliendoSinGuardar = false, 3000);
          const atras = () => history.back();
          // El diálogo quita su entrada con un Atrás propio: el nuestro va justo después.
          if (history.state?.abyluSheet) addEventListener('popstate', () => setTimeout(atras), { once: true });
          else atras();
        });
      }, 50), { once: true });
      history.forward();
    });
  }

  /** Recargar o cerrar la pestaña con cambios: el navegador pregunta antes (edición). */
  @HostListener('window:beforeunload', ['$event'])
  alDescargar(event: BeforeUnloadEvent): void {
    if (this.hayCambiosSinGuardar && !this.saliendoSinGuardar) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  /** La página se va (Atrás a otra carga, cerrar la app): lo nuevo se guarda en el dispositivo ya. */
  @HostListener('window:pagehide')
  alOcultarPagina(): void {
    if (!this.guardado) this.guardarBorradorLocal();
  }
}
