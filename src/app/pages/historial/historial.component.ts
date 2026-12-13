import { devolverFoco, rescatarFoco, vigilarFoco } from '../../shared/ui/foco';
import { Component, ElementRef, OnDestroy, OnInit, PLATFORM_ID, inject } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { concatMap, debounceTime, distinctUntilChanged, tap } from 'rxjs/operators';
import { HeaderComponent } from '../../components/header/header.component';
import { EventoIconoComponent } from '../../shared/ui/evento-icono.component';
import { SwipeRowDirective } from '../../shared/ui/swipe-row.directive';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { guardarBlob } from '../../shared/ui/descarga';
import { ACCION_ESTADO, ETIQUETA_ESTADO, SIGUIENTES, confirmarRespuestaVigente, esEditable } from '../../shared/ui/estado';
import {
  DIAS_INICIAL, MESES_LARGOS, cuandoEvento, diasEntre, enlaceWhatsapp, etiquetaDia, fechaCorta, fechaLarga,
  hoy, inicioSemana, isoLocal, normalizarTelefono, parseFecha, relativo, sumarDias, telefonoLegible,
} from '../../shared/ui/fechas';
import { CotizacionService } from '../../core/services';
import { CotizacionResponse, CotizacionSummaryResponse, EstadoCotizacion } from '../../shared/models';
import { siguePaso } from '../../shared/ui/texto';

type Filtro = 'TODAS' | EstadoCotizacion;
/** Por fecha del evento (agenda) o por fecha de creación, la última primero. */
type Orden = 'evento' | 'recientes';

interface GrupoDia {
  iso: string;
  etiqueta: string;
  /** Texto secundario: fecha completa cuando la etiqueta es «Hoy»/«Mañana»/«Ayer». */
  detalle: string;
  items: CotizacionSummaryResponse[];
  esHoy: boolean;
}

interface DiaSemana {
  iso: string;
  inicial: string;
  numero: number;
  esHoy: boolean;
  cantidad: number;
  /** Tono del punto: pendiente manda sobre aceptada. */
  tono: 'pend' | 'ok' | 'neutro' | null;
  /** Lo que dice el lector de pantalla: cuántas y en qué estado (el punto solo lo dice en color). */
  resumen: string;
}

const TAM_PAGINA = 100;
/** Cotización abierta en el panel de escritorio (sobrevive a ir a editar y volver). */
const CLAVE_SEL = 'abylu.agenda.sel';
const CLAVE_ESTADO = 'abylu.agenda';
/** Cómo se nombra lo que deja ver cada filtro (singular, plural). */
const PALABRAS_FILTRO: Record<Filtro, [string, string]> = {
  TODAS: ['cotización', 'cotizaciones'], BORRADOR: ['borrador', 'borradores'], ENVIADA: ['pendiente', 'pendientes'],
  ACEPTADA: ['aceptada', 'aceptadas'], RECHAZADA: ['rechazada', 'rechazadas'],
};
/** Posición de la lista al abrir una cotización: al volver, la agenda sigue donde estaba. */
const CLAVE_SCROLL = 'abylu.agenda.scroll';
/** Al buscar se trae todo de una vez: el backend filtra por prefijo y aquí se busca en cualquier parte. */
const TAM_BUSQUEDA = 1000;

/**
 * Agenda (/historial): las cotizaciones vistas como eventos.
 *
 * - Arriba, lo que pide acción: las ENVIADA esperando respuesta.
 * - Tira de semana con los días que tienen eventos; tocar un día filtra la lista.
 * - Lista agrupada por día del evento: Próximos (más cercano primero) y Pasados.
 * - «Más recientes»: las mismas cotizaciones por día de creación, sin calendario ni pendientes.
 * - Móvil: swipe en las filas (o «⋯») para marcar la respuesta o bajar el PDF.
 * - Desktop: split view, la lista a la izquierda y la cotización a la derecha.
 *
 * Se piden páginas grandes (100) y se agrupa en el cliente, con «Cargar más».
 */
/** «2 cotizaciones: 1 enviada, 1 aceptada» (QA 34: el estado solo se veía en el color del punto). */
function resumenDia(lista: CotizacionSummaryResponse[]): string {
  if (lista.length === 0) return 'sin cotizaciones';
  const orden: EstadoCotizacion[] = ['ENVIADA', 'ACEPTADA', 'BORRADOR', 'RECHAZADA'];
  const plural: Record<EstadoCotizacion, [string, string]> = {
    BORRADOR: ['borrador', 'borradores'], ENVIADA: ['enviada', 'enviadas'],
    ACEPTADA: ['aceptada', 'aceptadas'], RECHAZADA: ['rechazada', 'rechazadas'],
  };
  const partes = orden.map(e => [e, lista.filter(c => c.estado === e).length] as const)
    .filter(([, n]) => n > 0).map(([e, n]) => `${n} ${plural[e][n === 1 ? 0 : 1]}`);
  const total = lista.length === 1 ? '1 cotización' : `${lista.length} cotizaciones`;
  return lista.length === 1 ? `${total} ${plural[lista[0].estado][0]}` : `${total}: ${partes.join(', ')}`;
}

@Component({
  selector: 'app-historial',
  imports: [CommonModule, RouterLink, HeaderComponent, EventoIconoComponent, SwipeRowDirective],
  templateUrl: './historial.component.html',
  styleUrl: './historial.component.css'
})
export class HistorialComponent implements OnInit, OnDestroy {
  /** Tras «Reintentar», el foco no se pierde cuando el botón desaparece. */
  protected readonly vigilarFoco = vigilarFoco;


  private cotizacionService = inject(CotizacionService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private toast = inject(ToastService);
  private confirm = inject(ConfirmService);
  private host: HTMLElement = inject(ElementRef).nativeElement;
  private browser = isPlatformBrowser(inject(PLATFORM_ID));

  readonly ETIQUETA = ETIQUETA_ESTADO;
  readonly ACCION = ACCION_ESTADO;

  cotizaciones: CotizacionSummaryResponse[] = [];
  totalElementos = 0;
  private pagina = 0;
  ultima = true;
  cargando = false;
  cargandoMas = false;
  error = '';

  /** Dígitos que se buscan (sin espacios ni +51). */
  telefonoBusqueda = '';
  /** Lo que se ve en el buscador. */
  textoBusqueda = '';
  filtro: Filtro = 'TODAS';
  orden: Orden = 'evento';
  diaSeleccionado: string | null = null;
  semanaInicio = inicioSemana(hoy());
  pasadosAbiertos = false;

  /**
   * Cotizaciones con una acción en curso (estado o PDF) y lo que su fila muestra mientras tanto.
   * Por cotización: con una sola a la vez, la acción sobre otra se perdía sin aviso (QA 25).
   */
  ocupados = new Map<number, string>();
  /** Qué respuesta se está guardando en cada una: el botón pulsado muestra el progreso (QA 41). */
  private pedidos = new Map<number, { que: string; numero: string }>();
  guardando(id: number, que: string): boolean {
    return this.ocupados.get(id) === 'Guardando…' && this.pedidos.get(id)?.que === que;
  }
  get anuncioGuardando(): string {
    for (const [id, v] of this.ocupados) {
      if (v === 'Guardando…') return `Guardando el cambio de ${this.pedidos.get(id)?.numero ?? 'la cotización'}…`;
    }
    return '';
  }

  // ── Derivados (se recalculan al cambiar datos o filtros) ──
  pendientes: CotizacionSummaryResponse[] = [];
  proximos: GrupoDia[] = [];
  pasados: GrupoDia[] = [];
  /** Solo en «Más recientes»: agrupadas por el día en que se crearon. */
  recientes: GrupoDia[] = [];
  cantidadPasados = 0;
  semana: DiaSemana[] = [];
  conteo: Record<Filtro, number> = { TODAS: 0, BORRADOR: 0, ENVIADA: 0, ACEPTADA: 0, RECHAZADA: 0 };
  eventosSemana = 0;
  /** Pendientes de respuesta en toda la agenda (para el resumen de arriba). */
  pendientesTotal = 0;

  readonly filtros: { id: Filtro; label: string }[] = [
    { id: 'TODAS', label: 'Todas' },
    { id: 'ENVIADA', label: 'Pendientes' },
    { id: 'ACEPTADA', label: 'Aceptadas' },
    { id: 'BORRADOR', label: 'Borradores' },
    { id: 'RECHAZADA', label: 'Rechazadas' },
  ];

  // ── Split view (desktop) ──
  esDesktop = false;
  seleccionadaId: number | null = null;
  preview: CotizacionResponse | null = null;
  cargandoPreview = false;
  errorPreview = '';

  private busqueda$ = new Subject<string>();
  private subs: Subscription[] = [];
  private quitarMedia?: () => void;
  private previewSub?: Subscription;

  ngOnInit(): void {
    // Un cambio confirmado después de llegar aquí (p. ej. «Marcar como enviada» en el detalle y
    // «‹ Agenda» antes de que el servidor respondiera) se aplica a la lista (QA 33).
    this.subs.push(this.cotizacionService.cambios$.subscribe(res => this.aplicarCambio(res)));
    // Se busca por los dígitos: «987 654 321», «+51 987654321» o «987-654-321» encuentran lo mismo.
    this.subs.push(this.busqueda$.pipe(debounceTime(300), distinctUntilChanged()).subscribe(telefono => {
      const antes = !!this.telefonoBusqueda;
      this.telefonoBusqueda = telefono;
      // El día elegido en la tira sigue acotando (igual que al elegirlo con la búsqueda escrita):
      // la franja «Eventos del …» con «Ver todo» deja claro que la búsqueda va dentro de ese día.
      // Si ya están todas en memoria (cabían en una página), se filtra aquí sin volver a pedir:
      // sin red, la búsqueda sigue funcionando.
      if (antes !== !!telefono && !this.cargadaParaBuscar) this.cargar();
      else this.recalcular();
    }));

    // ?telefono=987654321 → llega desde «Clientes que repiten» en /reportes.
    // Se siembra la búsqueda antes de la primera carga para no pedir dos veces.
    // ?filtro=ENVIADA → llega desde «Esperando respuesta» en /reportes: se ven las pendientes.
    const telefono = this.route.snapshot.queryParamMap.get('telefono');
    const filtro = this.route.snapshot.queryParamMap.get('filtro') as Filtro | null;
    if (telefono) {
      this.telefonoBusqueda = normalizarTelefono(telefono);
      this.textoBusqueda = telefonoLegible(telefono);
    } else if (filtro && this.filtros.some(f => f.id === filtro)) {
      this.filtro = filtro;
    }
    if (telefono || filtro) {
      // El atajo ya quedó aplicado (y se recuerda como cualquier filtro): sin él en la URL, lo que
      // se elija después sobrevive a Atrás y a recargar en vez de volver al del atajo.
      if (this.browser) this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
      // Lo pedido manda sobre «deja a la vista la recién guardada»: si no, al llegar de Reportes
      // tras crear una cotización, el atajo se deshacía (QA 19).
      if (this.browser) { try { sessionStorage.removeItem('abylu.agenda.mostrar'); } catch { /* sin almacenamiento */ } }
    } else {
      this.restaurarEstado();
      const previo = this.leerScroll();
      this.scrollPendiente = previo?.y ?? null;
      this.panelPendiente = previo?.panel ?? null;
      // Al volver de editar o crear (no solo del detalle), el panel sigue en la que se tenía
      // abierta: antes saltaba a la primera de la lista (QA 23).
      this.selPendiente = previo?.sel ?? this.selRecordada();
      // Se abrió una de «Pasados»: al volver, la sección sigue desplegada (con ella a la vista).
      if (previo?.pasados) this.pasadosAbiertos = true;
      this.focoPendiente = previo?.id ?? null;
    }

    if (this.browser) {
      // Abierta de un día para otro: «hoy», el calendario y los «en N días» siguen al reloj (QA 28).
      this.relojDia = setInterval(this.revisarDia, 60_000);
      document.addEventListener('visibilitychange', this.revisarDia);
      addEventListener('focus', this.revisarDia);
      addEventListener('scroll', this.alDesplazar, { passive: true });
      // En escritorio la lista se desplaza dentro de su panel (el scroll no llega a la ventana).
      addEventListener('scroll', this.alDesplazarPanel, { passive: true, capture: true });
      const mq = window.matchMedia('(min-width: 64em)');
      this.esDesktop = mq.matches;
      const alCambiar = () => {
        this.esDesktop = mq.matches;
        if (this.esDesktop && this.seleccionadaId == null) this.seleccionarPorDefecto();
      };
      mq.addEventListener('change', alCambiar);
      this.quitarMedia = () => mq.removeEventListener('change', alCambiar);
    }

    this.cargar();
  }

  ngOnDestroy(): void {
    if (this.browser) {
      const nav = this.router.getCurrentNavigation();
      const destino = (nav?.finalUrl ?? nav?.extractedUrl)?.toString() ?? '';
      try {
        sessionStorage.setItem(CLAVE_SCROLL, JSON.stringify({
          y: this.ultimoScroll, panel: this.ultimoPanel, sel: this.esDesktop ? this.seleccionadaId : null, destino,
          pasados: this.pasadosAbiertos,
        }));
      } catch { /* sin almacenamiento */ }
      removeEventListener('scroll', this.alDesplazar);
      removeEventListener('scroll', this.alDesplazarPanel, true);
    }
    this.subs.forEach(s => s.unsubscribe());
    this.previewSub?.unsubscribe();
    this.quitarMedia?.();
    clearInterval(this.relojDia);
    if (this.browser) {
      document.removeEventListener('visibilitychange', this.revisarDia);
      removeEventListener('focus', this.revisarDia);
    }
  }

  private relojDia?: ReturnType<typeof setInterval>;
  private diaVisto = hoy();
  /** Pasó la medianoche: si se veía la semana de hoy, se pasa a la nueva, y todo se recalcula. */
  private revisarDia = (): void => {
    const ahora = hoy();
    if (isoLocal(ahora) === isoLocal(this.diaVisto)) return;
    const eraLaActual = isoLocal(this.semanaInicio) === isoLocal(inicioSemana(this.diaVisto));
    this.diaVisto = ahora;
    if (eraLaActual) this.semanaInicio = inicioSemana(ahora);
    this.recalcular();
  };

  // ══════════ Datos ══════════

  onBusquedaCambiada(event: Event): void {
    const campo = event.target as HTMLInputElement;
    // Solo dígitos y separadores: es un buscador de teléfonos.
    // El «+51» ya está fijo delante del campo: escrito o pegado se quita (no «+51  +51 987…», QA 19).
    const limpio = campo.value.replace(/[^\d\s+\-()]/g, '').replace(/^\s*\+\s*51(?=[\s\-(]|9)\s*/, '');
    if (limpio !== campo.value) campo.value = limpio;
    this.textoBusqueda = limpio;
    this.anuncioFiltro = '';
    this.busqueda$.next(normalizarTelefono(this.textoBusqueda));
  }

  cargar(): void {
    this.cargando = true;
    this.error = '';
    const tam = this.telefonoBusqueda ? TAM_BUSQUEDA : TAM_PAGINA;

    this.cotizacionService.listar(undefined, 0, tam).subscribe({
      next: (data) => {
        this.cotizaciones = data.content;
        this.dejarAVistaLaGuardada();
        this.cargadaParaBuscar = tam === TAM_BUSQUEDA || data.last;
        this.totalElementos = data.totalElements;
        this.pagina = data.number;
        this.ultima = data.last;
        this.cargando = false;
        this.recalcular();
        // Al volver del detalle, la vista previa sigue en la cotización que se estaba viendo.
        const sel = this.selPendiente;
        this.selPendiente = null;
        if (this.esDesktop && sel != null && this.visibles.some(c => c.id === sel)) this.seleccionar(sel);
        if (this.esDesktop) this.seleccionarPorDefecto(true);
        this.trasPintar();
      },
      error: (e) => {
        this.error = `No se pudieron cargar las cotizaciones. ${siguePaso(e)}`;
        this.cargando = false;
        // Lo que ya se tenía se recalcula con la búsqueda actual: la lista, los contadores y el
        // subtítulo no se contradicen (p. ej. al borrar la búsqueda sin red).
        this.recalcular();
      }
    });
  }

  /**
   * Buscar sin red: la búsqueda pide todo al servidor y no llegó, así que lo que hay en memoria
   * (la primera página) no sirve como resultado. No se muestra ni se anuncia nada sobre él.
   */
  /** La agenda no cargó: el calendario no puede afirmar qué días tienen o no cotizaciones. */
  get sinDatos(): boolean {
    return (!!this.error && this.cotizaciones.length === 0) || this.busquedaSinCargar;
  }

  get busquedaSinCargar(): boolean {
    return !!this.error && !!this.telefonoBusqueda && !this.cargadaParaBuscar;
  }
  /** La lista en memoria es la de búsqueda (todo de una vez), no solo la primera página. */
  private cargadaParaBuscar = false;

  /** Al volver de una cotización: posición de antes. */
  private scrollPendiente: number | null = null;
  /** Última posición vista en la agenda (al salir, el router ya puede haber subido la página). */
  private ultimoScroll = 0;
  private readonly alDesplazar = () => { this.ultimoScroll = window.scrollY; };
  /** Escritorio: posición del panel de la lista y cotización que se veía en la vista previa. */
  private ultimoPanel = 0;
  private panelPendiente: number | null = null;
  private selPendiente: number | null = null;
  private readonly alDesplazarPanel = (e: Event) => {
    const el = e.target as HTMLElement | null;
    if (el?.classList?.contains('ag-list-pane')) this.ultimoPanel = el.scrollTop;
  };

  private leerScroll(): { y: number | null; panel: number | null; sel: number | null; pasados: boolean; id: number | null } | null {
    if (!this.browser) return null;
    try {
      const s = JSON.parse(sessionStorage.getItem(CLAVE_SCROLL) ?? 'null');
      sessionStorage.removeItem(CLAVE_SCROLL);
      if (!s || !/^\/historial\/\d+/.test(s.destino)) return null;
      const n = (v: unknown) => typeof v === 'number' && v > 0 ? v : null;
      return { y: n(s.y), panel: n(s.panel), sel: n(s.sel), pasados: s.pasados === true, id: n(+s.destino.split('/')[2]) };
    } catch { return null; }
  }

  private focoPendiente: number | null = null;

  /** Con la lista ya pintada: vuelve a la posición guardada y deja a la vista el filtro activo. */
  private trasPintar(): void {
    if (!this.browser) return;
    const y = this.scrollPendiente;
    const panel = this.panelPendiente;
    this.scrollPendiente = null;
    this.panelPendiente = null;
    const id = this.focoPendiente;
    this.focoPendiente = null;
    setTimeout(() => requestAnimationFrame(() => {
      if (y != null) window.scrollTo(0, y);
      // Al volver del detalle, el teclado sigue donde estaba: en la cotización que se abrió, no
      // en el título de la Agenda (QA 28). Solo si nadie movió el foco entretanto.
      const activo = document.activeElement;
      const abierta = id == null ? null : [...this.host.querySelectorAll<HTMLElement>(`[data-row-id="${id}"]`)]
        .find(e => e.getClientRects().length > 0);
      if (abierta && (!activo || activo === document.body || activo.tagName === 'H1')) abierta.focus({ preventScroll: true });
      const lista = this.host.querySelector<HTMLElement>('.ag-list-pane');
      if (panel != null && lista) { lista.scrollTop = panel; this.ultimoPanel = panel; }
      const chip = this.host.querySelector<HTMLElement>('.ag-filtros .fchip.on');
      const fila = chip?.parentElement;
      if (chip && fila && (chip.offsetLeft < fila.scrollLeft || chip.offsetLeft + chip.offsetWidth > fila.scrollLeft + fila.clientWidth)) {
        fila.scrollLeft = chip.offsetLeft - 16;
      }
    }));
  }

  cargarMas(): void {
    if (this.ultima || this.cargandoMas) return;
    this.cargandoMas = true;
    this.cotizacionService.listar(undefined, this.pagina + 1, TAM_PAGINA).subscribe({
      next: (data) => {
        const ids = new Set(this.cotizaciones.map(c => c.id));
        this.cotizaciones = [...this.cotizaciones, ...data.content.filter(c => !ids.has(c.id))];
        this.pagina = data.number;
        this.ultima = data.last;
        if (data.last) this.cargadaParaBuscar = true;
        this.cargandoMas = false;
        this.recalcular();
      },
      error: (e) => {
        this.error = `No se pudieron cargar las cotizaciones. ${siguePaso(e)}`;
        this.cargandoMas = false;
      }
    });
  }

  // ══════════ Filtros ══════════

  elegirFiltro(f: Filtro): void {
    this.filtro = f;
    this.recalcular();
    this.anunciarLista();
  }

  elegirOrden(o: Orden): void {
    if (this.orden === o) return;
    this.orden = o;
    // En «Más recientes» no hay calendario: un día elegido seguiría filtrando sin verse.
    if (o === 'recientes') this.diaSeleccionado = null;
    this.recalcular();
    // En escritorio, la vista previa pasa a la primera de la lista (la de antes podía quedar lejos).
    if (this.esDesktop) this.seleccionarPorDefecto();
    if (this.sinCargar) { this.anunciarLista(); return; }
    this.anunciar(`${o === 'recientes' ? 'Últimas creadas primero' : 'Por fecha del evento'}: ${this.cuantas(this.conteo[this.filtro]).toLowerCase()}.`);
  }

  /** Las tarjetas de «Pendientes de respuesta» van arriba, salvo si algo acota o reordena la lista. */
  get conPendientes(): boolean {
    return this.pendientes.length > 0 && this.filtro === 'TODAS' && !this.diaSeleccionado && this.orden === 'evento';
  }

  /** Tocar un día filtra la agenda a ese día; volver a tocarlo lo quita. */
  elegirDia(iso: string): void {
    this.diaSeleccionado = this.diaSeleccionado === iso ? null : iso;
    this.recalcular();
    this.anunciarLista();
  }

  /** Lo que se anuncia al cambiar filtro o día (la lista cambia sin que el foco se mueva). */
  anuncioFiltro = '';
  /** La lista no cargó y no hay nada de antes: lo que se ve no son «cero cotizaciones». */
  get sinCargar(): boolean { return !!this.error && this.cotizaciones.length === 0; }

  private anunciarLista(): void {
    if (this.sinCargar) {
      // Decir «ninguna cotización» sería afirmar algo que no se sabe (QA 27).
      const donde = this.diaSeleccionado ? `${this.larga(this.diaSeleccionado)}: ` : '';
      this.anunciar(`${donde}la agenda no se pudo cargar; usa «Reintentar».`);
      return;
    }
    const n = this.conteo[this.filtro];
    const etiqueta = this.filtros.find(f => f.id === this.filtro)?.label ?? '';
    const donde = this.diaSeleccionado ? `${this.larga(this.diaSeleccionado)}: ` : this.filtro === 'TODAS' ? 'Toda la agenda: ' : '';
    const cuantas = n === 0 ? 'ninguna cotización' : `${n} ${n === 1 ? 'cotización' : 'cotizaciones'}`;
    const texto = `${donde}${this.filtro === 'TODAS' ? '' : etiqueta.toLowerCase() + ', '}${cuantas}.`;
    this.anunciar(texto);
  }

  private anunciar(texto: string): void {
    // Vaciar y volver a poner: repetir el mismo texto también se anuncia.
    this.anuncioFiltro = '';
    setTimeout(() => this.anuncioFiltro = texto.charAt(0).toUpperCase() + texto.slice(1), 60);
  }

  /** «Semana del 30 de noviembre al 6 de diciembre»: el título del calendario cambió sin mover el foco. */
  private anunciarSemana(): void {
    const a = this.semanaInicio;
    const fin = sumarDias(a, 6);
    const mesA = a.getMonth() === fin.getMonth() ? '' : ` de ${MESES_LARGOS[a.getMonth()]}`;
    this.anunciar(`Semana del ${a.getDate()}${mesA} al ${fin.getDate()} de ${MESES_LARGOS[fin.getMonth()]}${this.semanaEsActual ? ' (esta semana)' : ''}.`);
  }

  /** Cotizaciones cuyo teléfono contiene lo buscado (en cualquier parte del número). */
  private get coincidentes(): CotizacionSummaryResponse[] {
    const q = this.telefonoBusqueda;
    if (!q) return this.cotizaciones;
    return this.cotizaciones.filter(c => normalizarTelefono(c.clienteTelefono).includes(q)
      || (c.clienteTelefono ?? '').replace(/\D/g, '').includes(q));
  }

  moverSemana(delta: number): void {
    this.semanaInicio = sumarDias(this.semanaInicio, delta * 7);
    // Un día elegido que ya no está en la tira dejaría de verse pero seguiría filtrando.
    const dia = parseFecha(this.diaSeleccionado);
    if (dia) {
      const n = diasEntre(this.semanaInicio, dia);
      if (n < 0 || n >= 7) this.diaSeleccionado = null;
    }
    this.recalcular();
    this.anunciarSemana();
  }

  irAHoy(): void {
    this.semanaInicio = inicioSemana(hoy());
    this.diaSeleccionado = null;
    this.recalcular();
    this.anunciarSemana();
    // «Hoy» desaparece al pulsarlo: el foco pasa al día de hoy (QA 22).
    rescatarFoco('.week-days .wd.is-today', '#week-title');
  }

  get semanaEsActual(): boolean {
    return isoLocal(this.semanaInicio) === isoLocal(inicioSemana(hoy()));
  }

  get tituloSemana(): string {
    const fin = sumarDias(this.semanaInicio, 6);
    const a = this.semanaInicio;
    const mes = MESES_LARGOS[a.getMonth()];
    if (a.getMonth() === fin.getMonth()) return `${mes.charAt(0).toUpperCase()}${mes.slice(1)} ${a.getFullYear()}`;
    const mesFin = MESES_LARGOS[fin.getMonth()];
    // Semana entre dos años: cada mes con el suyo («Dic 2026 – ene 2027», no «Dic – ene 2027», QA 28).
    const anioA = a.getFullYear() !== fin.getFullYear() ? ` ${a.getFullYear()}` : '';
    return `${mes.charAt(0).toUpperCase()}${mes.slice(1, 3)}${anioA} – ${mesFin.slice(0, 3)} ${fin.getFullYear()}`;
  }

  /** Las que coinciden con la búsqueda y con el filtro de estado (lo que la lista puede mostrar). */
  private get coincidentesEnFiltro(): CotizacionSummaryResponse[] {
    return this.filtro === 'TODAS' ? this.coincidentes : this.coincidentes.filter(c => c.estado === this.filtro);
  }

  /**
   * «3 cotizaciones», «1 pendiente», «Ningún borrador»…: los números de la agenda hablan de lo
   * que el filtro de estado deja ver (QA 17: decían 3 y la lista mostraba 2).
   */
  private cuantas(n: number): string {
    const [uno, varios] = PALABRAS_FILTRO[this.filtro];
    if (n === 0) return this.filtro === 'BORRADOR' ? 'Ningún borrador' : `Ninguna ${uno}`;
    return `${n} ${n === 1 ? uno : varios}`;
  }

  /** Buscando con un día elegido: las del cliente que quedan fuera por ser de otros días. */
  get fueraDelDia(): number {
    if (!this.diaSeleccionado || !this.telefonoBusqueda || !this.textoBusqueda.trim()) return 0;
    return Math.max(0, this.coincidentesEnFiltro.length - this.conteo[this.filtro]);
  }

  private get notaFueraDelDia(): string {
    const f = this.fueraDelDia;
    return f > 0 ? ` · ${f} más en otros días` : '';
  }

  /** Hay un filtro que acota la lista. */
  get filtrando(): boolean {
    return this.filtro !== 'TODAS' || !!this.diaSeleccionado || !!this.telefonoBusqueda.trim();
  }

  get resumen(): string {
    if (this.cargando && this.cotizaciones.length === 0) return 'Cargando tu agenda…';
    if (this.error && this.cotizaciones.length === 0) return 'No se pudo cargar tu agenda';
    if (this.busquedaSinCargar) return `No se pudo buscar «${this.textoBusqueda.trim()}»`;
    if (this.telefonoBusqueda && this.textoBusqueda.trim()) {
      const n = this.diaSeleccionado ? this.conteo[this.filtro] : this.coincidentesEnFiltro.length;
      return `${this.cuantas(n)} con «${this.textoBusqueda.trim()}»${this.diaSeleccionado ? ' el ' + this.larga(this.diaSeleccionado) : ''}${this.notaFueraDelDia}`;
    }
    if (this.diaSeleccionado) {
      // Con un día elegido, el subtítulo habla de ese día (igual que los contadores de los filtros).
      const n = this.conteo.TODAS;
      const pend = this.conteo.ENVIADA;
      const dia = this.larga(this.diaSeleccionado);
      if (this.filtro !== 'TODAS') {
        const t = this.cuantas(this.conteo[this.filtro]);
        return `${dia.charAt(0).toUpperCase() + dia.slice(1)}: ${t.charAt(0).toLowerCase() + t.slice(1)}`;
      }
      return `${dia.charAt(0).toUpperCase() + dia.slice(1)}: ${n === 0 ? 'nada agendado' : `${n} ${n === 1 ? 'cotización' : 'cotizaciones'}`}`
        + (pend > 0 ? ` · ${pend} ${pend === 1 ? 'pendiente' : 'pendientes'}` : '');
    }
    const partes: string[] = [];
    const p = this.pendientesTotal;
    partes.push(p === 0 ? 'Nada pendiente de respuesta'
      : `${p} ${p === 1 ? 'pendiente' : 'pendientes'} de respuesta`);
    if (this.eventosSemana > 0) {
      partes.push(`${this.eventosSemana} ${this.eventosSemana === 1 ? 'evento' : 'eventos'} esta semana`);
    }
    return partes.join(' · ');
  }

  /** Filtro, búsqueda, semana y día elegidos: se recuerdan en la pestaña al ir y volver. */
  private guardarEstado(): void {
    if (!this.browser) return;
    try {
      sessionStorage.setItem(CLAVE_ESTADO, JSON.stringify({
        texto: this.textoBusqueda, filtro: this.filtro, orden: this.orden, dia: this.diaSeleccionado,
        semana: isoLocal(this.semanaInicio), guardado: isoLocal(hoy()),
      }));
    } catch { /* sin almacenamiento: la agenda arranca limpia */ }
  }

  private restaurarEstado(): void {
    if (!this.browser) return;
    try {
      const e = JSON.parse(sessionStorage.getItem(CLAVE_ESTADO) ?? 'null');
      if (!e) return;
      if (this.filtros.some(f => f.id === e.filtro)) this.filtro = e.filtro;
      if (e.orden === 'recientes') this.orden = 'recientes';
      if (typeof e.texto === 'string' && e.texto) {
        this.textoBusqueda = e.texto;
        this.telefonoBusqueda = normalizarTelefono(e.texto);
      }
      // La semana y el día elegidos solo se recuerdan en el mismo día: si la pestaña sigue
      // abierta de un día para otro, la agenda vuelve a la semana de hoy.
      if (e.guardado !== isoLocal(hoy())) return;
      const semana = parseFecha(e.semana);
      if (semana) this.semanaInicio = inicioSemana(semana);
      if (typeof e.dia === 'string' && parseFecha(e.dia)) this.diaSeleccionado = e.dia;
    } catch { /* estado guardado ilegible: se ignora */ }
  }

  /** Resultado de buscar por teléfono, para lectores de pantalla (región aria-live fija). */
  get anuncioBusqueda(): string {
    // Al vaciar el buscador, la búsqueda anterior sigue aplicada unos ms (debounce): no se
    // anuncia «Ningún teléfono contiene «»».
    if (!this.telefonoBusqueda || !this.textoBusqueda.trim() || this.cargando || this.busquedaSinCargar) return '';
    // Mientras se teclea, el recuento aún es del término anterior: se anuncia cuando ya se aplicó
    // (si no, se oía «2 cotizaciones con «00009»» antes de «Ningún teléfono contiene…»).
    if (normalizarTelefono(this.textoBusqueda) !== this.telefonoBusqueda) return '';
    const n = this.conteo[this.filtro];
    if (this.diaSeleccionado) {
      return `${this.cuantas(n)} con «${this.textoBusqueda}» el ${this.larga(this.diaSeleccionado)}${this.notaFueraDelDia}.`;
    }
    if (n > 0) return `${this.cuantas(n)} con «${this.textoBusqueda}»`;
    return this.conteo.TODAS > 0
      ? `${this.cuantas(0)} con «${this.textoBusqueda}»: las demás están en otro estado.`
      : `Ningún teléfono contiene «${this.textoBusqueda}».`;
  }

  /** Lo que la lista muestra ahora mismo, en orden (riel de pendientes incluido). */
  private get visibles(): CotizacionSummaryResponse[] {
    const riel = this.conPendientes ? this.pendientes.slice(0, 4) : [];
    return [
      ...riel,
      ...this.recientes.flatMap(g => g.items),
      ...this.proximos.flatMap(g => g.items),
      ...(this.verPasados ? this.pasados.flatMap(g => g.items) : []),
    ];
  }

  private recalcular(): void {
    // Lo anunciado al tocar un filtro describe la lista de entonces: si cambian los datos (p. ej.
    // se acepta desde la vista previa) ya no vale y contradecía lo visible (QA 19).
    this.anuncioFiltro = '';
    const hoyD = hoy();
    const todas = this.coincidentes;

    // Los contadores de los filtros cuentan lo que la lista puede mostrar (búsqueda y día incluidos).
    const enDia = this.diaSeleccionado ? todas.filter(c => (c.fechaEvento || '').startsWith(this.diaSeleccionado!)) : todas;
    const conteo: Record<Filtro, number> = { TODAS: enDia.length, BORRADOR: 0, ENVIADA: 0, ACEPTADA: 0, RECHAZADA: 0 };
    enDia.forEach(c => conteo[c.estado]++);
    this.conteo = conteo;
    this.pendientesTotal = this.cotizaciones.filter(c => c.estado === 'ENVIADA').length;

    // Pendientes: el evento más cercano primero (los vencidos también piden respuesta).
    this.pendientes = todas
      .filter(c => c.estado === 'ENVIADA')
      .sort((a, b) => (a.fechaEvento || '').localeCompare(b.fechaEvento || ''));

    // Semana: cuántas cotizaciones caen cada día (lo mismo que se lista al tocarlo).
    // El tono destaca lo que sigue en juego: pendiente > aceptada > el resto (borrador o rechazada).
    const porDia = new Map<string, CotizacionSummaryResponse[]>();
    todas.forEach(c => {
      if (!c.fechaEvento) return;
      const k = c.fechaEvento.slice(0, 10);
      porDia.set(k, [...(porDia.get(k) ?? []), c]);
    });
    this.semana = Array.from({ length: 7 }, (_, i) => {
      const d = sumarDias(this.semanaInicio, i);
      const iso = isoLocal(d);
      const lista = porDia.get(iso) ?? [];
      const tono: DiaSemana['tono'] = lista.length === 0 ? null
        : lista.some(c => c.estado === 'ENVIADA') ? 'pend'
        : lista.some(c => c.estado === 'ACEPTADA') ? 'ok' : 'neutro';
      return { iso, inicial: DIAS_INICIAL[d.getDay()], numero: d.getDate(), esHoy: diasEntre(hoyD, d) === 0, cantidad: lista.length, tono, resumen: resumenDia(lista) };
    });
    const inicioHoy = inicioSemana(hoyD);
    this.eventosSemana = todas.filter(c => {
      const d = parseFecha(c.fechaEvento);
      if (!d || c.estado === 'RECHAZADA') return false;
      const n = diasEntre(inicioHoy, d);
      return n >= 0 && n < 7;
    }).length;

    // Lista principal.
    let lista = this.filtro === 'TODAS' ? todas : todas.filter(c => c.estado === this.filtro);
    if (this.diaSeleccionado) lista = lista.filter(c => (c.fechaEvento || '').startsWith(this.diaSeleccionado!));

    // Las que ya están arriba en «Pendientes de respuesta» no se repiten en la lista.
    if (this.conPendientes) {
      const enRiel = new Set(this.pendientes.slice(0, 4).map(c => c.id));
      lista = lista.filter(c => !enRiel.has(c.id));
    }

    const porCreacion = this.orden === 'recientes';
    this.recientes = porCreacion ? this.agrupar(lista, -1, 'fechaCreacion') : [];
    if (porCreacion) lista = [];

    const futuras = lista.filter(c => { const d = parseFecha(c.fechaEvento); return !d || diasEntre(hoyD, d) >= 0; });
    const viejas = lista.filter(c => { const d = parseFecha(c.fechaEvento); return !!d && diasEntre(hoyD, d) < 0; });

    this.proximos = this.agrupar(futuras, 1);
    this.pasados = this.agrupar(viejas, -1);
    this.cantidadPasados = viejas.length;

    this.guardarEstado();
    // B6: en desktop la vista de la derecha siempre corresponde a algo de la lista.
    if (this.esDesktop && !this.cargando) this.seleccionarPorDefecto(true);
  }

  /** Pasados abiertos si se pidió, si se está filtrando o si no hay nada por delante. */
  get verPasados(): boolean {
    return this.pasadosAbiertos || this.filtrando || this.proximos.length === 0;
  }

  private agrupar(lista: CotizacionSummaryResponse[], orden: 1 | -1, fecha: 'fechaEvento' | 'fechaCreacion' = 'fechaEvento'): GrupoDia[] {
    const mapa = new Map<string, CotizacionSummaryResponse[]>();
    lista.forEach(c => {
      const k = (c[fecha] || '').slice(0, 10);
      mapa.set(k, [...(mapa.get(k) ?? []), c]);
    });
    return [...mapa.entries()]
      .sort(([a], [b]) => orden * a.localeCompare(b))
      .map(([iso, items]) => {
        const etiqueta = etiquetaDia(iso);
        const especial = ['Hoy', 'Mañana', 'Ayer'].includes(etiqueta);
        return {
          iso,
          etiqueta,
          detalle: especial ? fechaCorta(iso) : relativo(iso),
          items: items.sort((a, b) => b.id - a.id),
          esHoy: etiqueta === 'Hoy',
        };
      });
  }

  // ══════════ Selección (desktop) y navegación ══════════

  abrir(c: CotizacionSummaryResponse): void {
    if (this.esDesktop) {
      this.seleccionar(c.id);
    } else {
      this.router.navigate(['/historial', c.id]);
    }
  }

  private seleccionarPorDefecto(conservar = false): void {
    const visibles = this.visibles;
    if (conservar && this.seleccionadaId != null && visibles.some(c => c.id === this.seleccionadaId)) return;
    const primera = visibles[0];
    if (primera) this.seleccionar(primera.id);
    else { this.seleccionadaId = null; this.preview = null; }
  }

  private selRecordada(): number | null {
    if (!this.browser) return null;
    try { const n = Number(sessionStorage.getItem(CLAVE_SEL)); return n > 0 ? n : null; } catch { return null; }
  }

  seleccionar(id: number): void {
    if (this.seleccionadaId === id && this.preview?.id === id) return;
    this.seleccionadaId = id;
    if (this.browser) { try { sessionStorage.setItem(CLAVE_SEL, String(id)); } catch { /* sin almacenamiento */ } }
    this.cargandoPreview = true;
    this.errorPreview = '';
    this.previewSub?.unsubscribe();
    this.previewSub = this.cotizacionService.buscarPorId(id).subscribe({
      next: (data) => {
        this.preview = data;
        this.cargandoPreview = false;
      },
      error: () => {
        this.errorPreview = 'No se pudo cargar la cotización.';
        this.cargandoPreview = false;
        // No se deja a la vista (y operable) la anterior: se muestra el fallo con «Reintentar».
        if (this.preview?.id !== id) this.preview = null;
      }
    });
  }

  /** Tras responder, el foco no se pierde: vuelve a la vista previa o a la fila de esa cotización. */
  private focoTrasRespuesta(id: number): void {
    rescatarFoco('.pv-hero', `[data-row-id="${id}"]`, '.ag-title h1');
  }

  /** Falló: el foco vuelve al botón pulsado (o a la fila, en la misma columna). */
  private focoTrasFallo(origen: Element | null, id: number): void {
    devolverFoco(origen, `[data-row-id="${id}"]`, '.pv-hero', '.ag-title h1');
  }

  /** Precio por unidad que no cabe en céntimos (salió de pactar el total): se muestra «≈». */
  aprox(n: number | null | undefined): boolean {
    return n != null && Math.abs(Math.round(n * 100) - n * 100) > 1e-6;
  }

  /** Un día anterior a hoy no ofrece cotizar (el formulario no admite fechas pasadas). */
  diaPasado(iso: string): boolean {
    const d = parseFecha(iso);
    return !!d && diasEntre(hoy(), d) < 0;
  }

  reintentarPreview(): void {
    const id = this.seleccionadaId;
    if (id == null) return;
    this.seleccionadaId = null;
    this.seleccionar(id);
  }

  /** ↑/↓ recorren la lista (desktop): mueven el foco y la selección. */
  onListaKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const filas = Array.from(this.host.querySelectorAll<HTMLButtonElement>('[data-row-id]'));
    const i = filas.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    event.preventDefault();
    const sig = filas[event.key === 'ArrowDown' ? Math.min(filas.length - 1, i + 1) : Math.max(0, i - 1)];
    sig.focus();
    if (this.esDesktop) this.seleccionar(Number(sig.dataset['rowId']));
  }

  nuevaParaDia(iso: string): void {
    this.router.navigate(['/cotizacion'], { queryParams: { fecha: iso } });
  }

  // ══════════ Acciones rápidas ══════════

  siguientes(estado: EstadoCotizacion): EstadoCotizacion[] {
    return SIGUIENTES[estado];
  }

  editable(estado: EstadoCotizacion): boolean {
    return esEditable(estado);
  }

  /** Aceptó / Rechazó piden confirmación (son definitivos); marcar enviada no. */
  async cambiarEstado(c: CotizacionSummaryResponse | CotizacionResponse, estado: EstadoCotizacion, fila?: SwipeRowDirective, yaConfirmado = false): Promise<void> {
    if (this.ocupados.has(c.id)) return;
    this.pedidos.set(c.id, { que: estado, numero: c.numeroCotizacion });
    const origen = this.browser ? document.activeElement : null;
    if (!yaConfirmado && (estado === 'ACEPTADA' || estado === 'RECHAZADA')) {
      const { ok, actual } = await confirmarRespuestaVigente(this.confirm, { ...c, pdfViejo: this.pdfViejo(c) }, estado, this.cotizacionService.buscarPorId(c.id),
        () => this.ocupados.set(c.id, 'Guardando…'));
      if (actual) this.aplicarCambio(actual);
      if (!ok) { this.ocupados.delete(c.id); fila?.cerrar(); return; }
    }
    this.ocupados.set(c.id, 'Guardando…');
    this.cotizacionService.cambiarEstado(c.id, estado).subscribe({
      next: (res) => {
        this.ocupados.delete(c.id);
        fila?.cerrar();
        this.cotizaciones = this.cotizaciones.map(x => x.id === res.id ? { ...x, estado: res.estado, total: res.total } : x);
        if (this.preview?.id === res.id) this.preview = res;
        this.recalcular();
        this.toast.mostrar(`${res.numeroCotizacion} · ${ETIQUETA_ESTADO[res.estado].toLowerCase()}`);
        this.focoTrasRespuesta(res.id);
      },
      error: (e) => {
        this.ocupados.delete(c.id);
        // Desde las acciones deslizables, el foco vuelve a «⋯»: devolverlo al botón pulsado lo
        // dejaba dentro de las acciones, que al cerrarse quedan inertes, y caía a <body> (QA 24).
        const enAcciones = origen instanceof Element && !!origen.closest('[data-swipe-actions]');
        fila?.cerrar(enAcciones);
        this.trasFalloEstado(c, e, 'No se pudo cambiar el estado. Revisa tu conexión e inténtalo de nuevo.',
          'No se pudo cambiar el estado: el servidor no respondió bien. Inténtalo de nuevo en un momento.');
        this.focoTrasFallo(enAcciones ? null : origen, c.id);
      }
    });
  }

  /**
   * Sin red, se dice así. Con otro error puede que la cotización ya haya cambiado en otra pestaña
   * o dispositivo: se vuelve a leer y, si cambió, la agenda la muestra como está ahora.
   */
  private trasFalloEstado(c: { id: number; estado: string }, e: unknown, sinRed: string, otroFallo: string): void {
    if ((e as { status?: number } | null)?.status === 0) { this.toast.mostrar(sinRed, 'error', 5000); return; }
    this.cotizacionService.buscarPorId(c.id).subscribe({
      next: (res) => {
        if (res.estado === c.estado) { this.toast.mostrar(otroFallo, 'error', 5000); return; }
        this.cotizaciones = this.cotizaciones.map(x => x.id === res.id ? { ...x, estado: res.estado, total: res.total } : x);
        if (this.preview?.id === res.id) this.preview = res;
        this.recalcular();
        this.toast.mostrar(`${res.numeroCotizacion} ya estaba ${ETIQUETA_ESTADO[res.estado].toLowerCase()}: se cambió en otra pestaña o dispositivo.`, 'info', 6000);
        // La tarjeta pudo cambiar de sitio (salir de pendientes): el foco no se queda en <body> (QA 29).
        this.focoTrasRespuesta(res.id);
      },
      error: () => this.toast.mostrar(otroFallo, 'error', 5000),
    });
  }

  /** Borrador que el cliente aceptó sin haberse marcado como enviado: se registra en un paso. */
  async aceptarDesdeBorrador(c: CotizacionResponse): Promise<void> {
    if (this.ocupados.has(c.id) || c.estado !== 'BORRADOR') return;
    this.pedidos.set(c.id, { que: 'BORRADOR_ACEPTADA', numero: c.numeroCotizacion });
    const origen = this.browser ? document.activeElement : null;
    const { ok, actual } = await confirmarRespuestaVigente(this.confirm, c, 'ACEPTADA', this.cotizacionService.buscarPorId(c.id),
      () => this.ocupados.set(c.id, 'Guardando…'));
    if (actual) this.aplicarCambio(actual);
    if (!ok) { this.ocupados.delete(c.id); return; }
    this.ocupados.set(c.id, 'Guardando…');
    // Son dos pasos en el servidor: si el segundo falla, la cotización ya quedó enviada y
    // la pantalla tiene que mostrarlo así (reintentar desde «enviada», no desde «borrador»).
    let enviada: CotizacionResponse | null = null;
    this.cotizacionService.cambiarEstado(c.id, 'ENVIADA').pipe(
      tap(r => enviada = r),
      concatMap(() => this.cotizacionService.cambiarEstado(c.id, 'ACEPTADA')),
    ).subscribe({
      next: (res) => {
        this.ocupados.delete(c.id);
        this.cotizaciones = this.cotizaciones.map(x => x.id === res.id ? { ...x, estado: res.estado, total: res.total } : x);
        if (this.preview?.id === res.id) this.preview = res;
        this.recalcular();
        this.toast.mostrar(`${res.numeroCotizacion} · aceptada`);
        this.focoTrasRespuesta(res.id);
      },
      error: (err) => {
        this.ocupados.delete(c.id);
        const e = enviada as CotizacionResponse | null;
        if (e) {
          this.cotizaciones = this.cotizaciones.map(x => x.id === e.id ? { ...x, estado: e.estado, total: e.total } : x);
          if (this.preview?.id === e.id) this.preview = e;
          this.recalcular();
          this.toast.mostrar(`${e.numeroCotizacion} quedó como enviada, pero no se registró que aceptó.`, 'error', 9000,
            { etiqueta: 'Reintentar', ejecutar: () => this.cambiarEstado(e, 'ACEPTADA', undefined, true) });
        } else {
          this.trasFalloEstado(c, err, 'No se pudo registrar la respuesta. Revisa tu conexión e inténtalo de nuevo.',
            'No se pudo registrar la respuesta: el servidor no respondió bien. Inténtalo de nuevo en un momento.');
        }
        this.focoTrasFallo(origen, c.id);
      }
    });
  }

  /** La editaron después de enviarla y aún no se descargó el PDF nuevo (QA 43). */
  pdfViejo(c: CotizacionSummaryResponse | CotizacionResponse): boolean {
    return c.estado === 'ENVIADA' && this.cotizacionService.pdfDesactualizado(c.id);
  }

  descargarPdf(c: CotizacionSummaryResponse | CotizacionResponse, fila?: SwipeRowDirective): void {
    if (this.ocupados.has(c.id)) return;
    this.ocupados.set(c.id, '');
    fila?.cerrar();
    const aviso = this.toast.enCurso(`Generando PDF de ${c.numeroCotizacion}… puede tardar hasta medio minuto`);
    this.cotizacionService.descargarPdf(c.id).subscribe({
      next: (blob) => {
        guardarBlob(blob, `Cotizacion-${c.numeroCotizacion}.pdf`);
        this.ocupados.delete(c.id);
        // Un borrador recién descargado suele ser porque se va a mandar: se ofrece marcarlo.
        const actual = this.cotizaciones.find(x => x.id === c.id) ?? c;
        if (actual.estado === 'BORRADOR') {
          this.toast.actualizar(aviso, `${c.numeroCotizacion} · PDF descargado`, 'ok', 7000,
            { etiqueta: 'Marcar enviada', ejecutar: () => this.cambiarEstado(actual, 'ENVIADA') });
        } else {
          this.toast.actualizar(aviso, 'PDF descargado');
        }
      },
      error: () => {
        this.ocupados.delete(c.id);
        this.toast.actualizar(aviso, 'No se pudo generar el PDF. Revisa tu conexión.', 'error', 8000,
          { etiqueta: 'Reintentar', ejecutar: () => this.descargarPdf(c) });
      }
    });
  }

  editar(id: number): void {
    this.router.navigate(['/cotizacion', id]);
  }

  // ══════════ Formato ══════════

  etiqueta(e: EstadoCotizacion): string { return ETIQUETA_ESTADO[e]; }
  tel(t: string): string { return telefonoLegible(t); }
  wa(t: string): string | null { return enlaceWhatsapp(t); }
  corta(iso: string): string { return fechaCorta(iso); }
  larga(iso: string): string { return fechaLarga(iso, 'auto'); }
  rel(iso: string): string { return relativo(iso); }

  /**
   * En el móvil los pendientes son un carril horizontal: la tarjeta que recibe el foco (con Tab o
   * tras «Marcar enviada») quedaba casi fuera de la pantalla, con el anillo de foco cortado
   * (QA 31). Se desliza el carril, sin mover la página, hasta mostrarla entera.
   */
  mostrarEnCarril(e: FocusEvent): void {
    const carril = e.currentTarget as HTMLElement;
    const tarjeta = (e.target as HTMLElement | null)?.closest<HTMLElement>('.pend-card');
    if (!tarjeta || carril.scrollWidth <= carril.clientWidth + 1) return;
    const margen = parseFloat(getComputedStyle(carril).scrollPaddingInlineStart) || 0;
    const r = carril.getBoundingClientRect();
    const t = tarjeta.getBoundingClientRect();
    const delta = t.left < r.left + margen ? t.left - r.left - margen
      : t.right > r.right - margen ? Math.min(t.right - r.right + margen, t.left - r.left - margen)
      : 0;
    if (Math.abs(delta) < 1) return;
    const suave = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    carril.scrollBy({ left: delta, behavior: suave ? 'smooth' : 'auto' });
  }

  /** Pone al día la cotización que cambió (si ya estaba al día, no hace nada). */
  private aplicarCambio(res: CotizacionResponse): void {
    const x = this.cotizaciones.find(c => c.id === res.id);
    if (!x) {
      // Recién creada: si la lista ya había llegado, se vuelve a pedir para que aparezca.
      if (!this.cargando && !this.error) this.cargar();
      return;
    }
    const nuevo: CotizacionSummaryResponse = {
      ...x, estado: res.estado, total: res.total, subtotal: res.subtotal, descuento: res.descuento,
      movilidad: res.movilidad, fechaEvento: res.fechaEvento, tipoEvento: res.tipoEvento,
      lugarEvento: res.lugarEvento, clienteTelefono: res.clienteTelefono,
    };
    if (JSON.stringify(nuevo) === JSON.stringify(x)) return;
    this.cotizaciones = this.cotizaciones.map(c => c.id === res.id ? nuevo : c);
    if (this.preview?.id === res.id) this.preview = res;
    this.recalcular();
  }

  /** Cuándo es el evento («no se hará» si se rechazó). */
  cuando(c: { fechaEvento: string; estado: string }): string { return cuandoEvento(c.fechaEvento, c.estado); }

  /** Días al evento (negativo si ya pasó), para el tono de las tarjetas pendientes. */
  dias(iso: string): number {
    const d = parseFecha(iso);
    return d ? diasEntre(hoy(), d) : 0;
  }

  /** «aceptadas», «pendientes»…: para los mensajes de lista vacía. */
  get filtroEnTexto(): string {
    return (this.filtros.find(f => f.id === this.filtro)?.label ?? '').toLowerCase();
  }

  /**
   * Recién guardada una cotización, el filtro, la búsqueda o el día que la agenda recuerda no
   * deben esconderla: se quita lo que la oculte (QA 17).
   */
  private dejarAVistaLaGuardada(): void {
    if (!this.browser) return;
    let id = NaN;
    try {
      id = Number(sessionStorage.getItem('abylu.agenda.mostrar'));
      sessionStorage.removeItem('abylu.agenda.mostrar');
    } catch { return; }
    const c = this.cotizaciones.find(x => x.id === id);
    if (!c) return;
    // Y en escritorio queda abierta en el panel.
    this.selPendiente = id;
    let cambio = false;
    if (this.filtro !== 'TODAS' && c.estado !== this.filtro) { this.filtro = 'TODAS'; cambio = true; }
    if (this.telefonoBusqueda && !this.coincidentes.some(x => x.id === id)) {
      this.textoBusqueda = ''; this.telefonoBusqueda = ''; cambio = true;
    }
    if (this.diaSeleccionado && !(c.fechaEvento || '').startsWith(this.diaSeleccionado)) { this.diaSeleccionado = null; cambio = true; }
    if (cambio) this.guardarEstado();
  }

  /** «Ver todo» quita el día elegido y desaparece: el foco vuelve a ese día de la tira (QA 23). */
  verTodoDelDia(): void {
    const iso = this.diaSeleccionado;
    if (!iso) return;
    this.elegirDia(iso);
    rescatarFoco(`.week-days .wd[data-iso="${iso}"]`, '#week-title');
  }

  verTodas(): void {
    this.filtro = 'TODAS';
    this.recalcular();
    // El botón vivía en la lista vacía, que desaparece: el foco va al filtro «Todas» (QA 22).
    rescatarFoco('.ag-filtros .fchip.on');
  }

  get etiquetaDiaSel(): string {
    return this.diaSeleccionado ? fechaLarga(this.diaSeleccionado, false) : '';
  }
}
