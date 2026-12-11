import { vigilarFoco } from '../../shared/ui/foco';
import { Component, DestroyRef, ElementRef, Injector, OnInit, PLATFORM_ID, afterNextRender, inject } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { HeaderComponent } from '../../components/header/header.component';
import { AnaliticaService, CotizacionService } from '../../core/services';
import { hoy, isoLocal, telefonoLegible } from '../../shared/ui/fechas';
import { formatCategoria, siguePaso } from '../../shared/ui/texto';
import { AnaliticaResumen, PeriodoComparado, PuntoSerie } from '../../shared/models';

/**
 * Atajos de rango. 'todo' se manda sin fechas y lo resuelve el backend;
 * 'custom' es el estado tras editar una fecha a mano (ningún chip activo).
 */
export type PresetPeriodo = 'mes' | 'meses6' | 'anio' | 'todo' | 'custom';

/** Contra qué se compara: el rango contiguo anterior o el mismo del año pasado. */
export type ModoComparacion = 'anterior' | 'anio';

/** Una barra ya posicionada en el viewBox del SVG. */
interface Barra {
  x: number;
  y: number;
  alto: number;
  ancho: number;
  tipo: 'pasado' | 'actual' | 'futuro';
  etiqueta: string;
  mostrarEtiqueta: boolean;
  ingreso: number;
  cantidad: number;
  clave: string;
}

const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun',
                      'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// Geometría del gráfico, en unidades del viewBox.
const SLOT = 26;
const BARRA = 15;
const ALTO_UTIL = 92;
const BASE_Y = 92;

/**
 * Redondeo de porcentajes simétrico: −72,5 % es «−73 %», como +72,5 % es «+73 %» (Math.round
 * redondea hacia +∞ y daba «−72 %», QA 42). toPrecision quita el ruido de coma flotante.
 */
const redondearPct = (x: number): number => Math.sign(x) * Math.round(Number(Math.abs(x).toPrecision(12)));

@Component({
  selector: 'app-reportes',
  imports: [CommonModule, HeaderComponent],
  templateUrl: './reportes.component.html',
  styleUrl: './reportes.component.css'
})
export class ReportesComponent implements OnInit {
  /** Tras «Reintentar», el foco no se pierde cuando el botón desaparece. */
  protected readonly vigilarFoco = vigilarFoco;


  private analiticaService = inject(AnaliticaService);
  private cotizacionService = inject(CotizacionService);
  private router = inject(Router);
  private destroyRef = inject(DestroyRef);
  private browser = isPlatformBrowser(inject(PLATFORM_ID));
  private host = inject(ElementRef).nativeElement as HTMLElement;
  private injector = inject(Injector);

  /** Desktop: hay sitio para mostrar el detalle de cada tarjeta sin desplegarla. */
  esDesktop = false;

  resumen: AnaliticaResumen | null = null;
  cargando = false;
  error = '';

  presetActivo: PresetPeriodo = 'anio';
  /** Tarjeta resumen desplegada (una a la vez, como en Salud). */
  abierta: 'ticket' | 'conversion' | 'potencial' | 'antelacion' | null = null;
  /** Top de productos completo o solo los tres primeros. */
  topCompleto = false;
  modoComparacion: ModoComparacion = 'anio';
  sinSalidaOpen = false;

  /** Rango del formulario, en 'YYYY-MM-DD'. Se sincroniza con el preset. */
  desde = '';
  hasta = '';

  /** Barras del gráfico, recalculadas al llegar cada resumen. */
  barras: Barra[] = [];
  anchoGrafico = 0;
  barraSeleccionada: Barra | null = null;
  /** true cuando el rango es tan largo que las barras pasan a ser años. */
  porAnio = false;

  ngOnInit(): void {
    if (this.browser) {
      const mq = window.matchMedia('(min-width: 64em)');
      this.esDesktop = mq.matches;
      const alCambiar = () => this.esDesktop = mq.matches;
      mq.addEventListener('change', alCambiar);
      this.destroyRef.onDestroy(() => mq.removeEventListener('change', alCambiar));
    }
    this.destroyRef.onDestroy(() => this.peticion?.unsubscribe());
    // Un cambio confirmado después de llegar (p. ej. «Aceptó» y enseguida «Reportes»): las cifras
    // se piden de nuevo, sin esqueleto, para que no contradigan al aviso (QA 33).
    const cambios = this.cotizacionService.cambios$.subscribe(() => this.refrescar());
    this.destroyRef.onDestroy(() => cambios.unsubscribe());
    // Al volver con Atrás (p. ej. desde «Ver en la agenda»), el periodo elegido sigue ahí.
    const previo = this.leerPeriodo();
    if (previo?.preset === 'custom' && previo.desde && previo.hasta) {
      this.presetActivo = 'custom';
      this.desde = previo.desde;
      this.hasta = previo.hasta;
      if (previo.comparar) this.modoComparacion = previo.comparar;
      this.cargar();
    } else {
      if (previo?.comparar) this.modoComparacion = previo.comparar;
      this.aplicarPreset(previo?.preset && previo.preset !== 'custom' ? previo.preset : 'anio', false);
    }
  }

  private static readonly CLAVE_PERIODO = 'abylu.reportes.periodo';

  private leerPeriodo(): { preset: PresetPeriodo; desde?: string; hasta?: string; comparar?: ModoComparacion } | null {
    if (!this.browser) return null;
    try {
      const p = JSON.parse(sessionStorage.getItem(ReportesComponent.CLAVE_PERIODO) ?? 'null');
      const presets: PresetPeriodo[] = ['mes', 'meses6', 'anio', 'todo', 'custom'];
      if (!p || !presets.includes(p.preset)) return null;
      const iso = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
      return { preset: p.preset, desde: iso(p.desde), hasta: iso(p.hasta),
        comparar: p.comparar === 'anterior' || p.comparar === 'anio' ? p.comparar : undefined };
    } catch { return null; }
  }

  private guardarPeriodo(): void {
    if (!this.browser) return;
    try {
      sessionStorage.setItem(ReportesComponent.CLAVE_PERIODO, JSON.stringify({
        preset: this.presetActivo, desde: this.desde, hasta: this.hasta, comparar: this.modoComparacion,
      }));
    } catch { /* sin almacenamiento: vuelve a «Año» */ }
  }

  // ══════════ Periodo ══════════

  /** Lo que se anuncia al cargar un periodo elegido por la persona (no en la carga inicial). */
  anuncioPeriodo = '';
  private anunciarAlCargar = false;

  aplicarPreset(preset: PresetPeriodo, delUsuario = true): void {
    this.anunciarAlCargar = delUsuario;
    this.presetActivo = preset;
    clearTimeout(this.fueraTimer);
    this.fechaFuera = null;
    const hoy = new Date();

    if (preset === 'todo') {
      // Sin fechas: el backend responde con el rango que aplicó y lo mostramos.
      this.desde = '';
      this.hasta = '';
    } else if (preset === 'mes') {
      this.desde = this.iso(new Date(hoy.getFullYear(), hoy.getMonth(), 1));
      this.hasta = this.iso(new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0));
    } else if (preset === 'meses6') {
      this.desde = this.iso(new Date(hoy.getFullYear(), hoy.getMonth() - 5, 1));
      this.hasta = this.iso(new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0));
    } else {
      this.desde = this.iso(new Date(hoy.getFullYear(), 0, 1));
      this.hasta = this.iso(new Date(hoy.getFullYear(), 11, 31));
    }

    this.cargar();
  }

  /** Editar una fecha a mano deja de ser un preset: ningún chip queda activo. */
  /** Fecha con un año fuera de 1900–2100: con 9999 el servidor fallaba y 0001 se ignoraba sin aviso (QA 23). */
  fechaFuera: 'desde' | 'hasta' | null = null;
  private fueraTimer?: ReturnType<typeof setTimeout>;

  onFechaCambiada(campo: 'desde' | 'hasta', event: Event): void {
    const input = event.target as HTMLInputElement;
    // A medio teclear (el «0» de «06») el valor es '' pero el campo no está vacío. Si se adoptaba,
    // el [value] reescribía el campo entero: se perdía lo tecleado y quedaba otra fecha o ninguna
    // (QA 36). Se espera a que la fecha esté completa; al salir del campo se resuelve.
    if (input.value === '' && input.validity?.badInput) return;
    this[campo] = input.value;
    this.presetActivo = 'custom';
    clearTimeout(this.fueraTimer);
    this.fechaFuera = null;
    const enRango = (f: string) => /^\d{4}-/.test(f) && +f.slice(0, 4) >= 1900 && +f.slice(0, 4) <= 2100;
    const fuera = this.desde && !enRango(this.desde) ? 'desde' : this.hasta && !enRango(this.hasta) ? 'hasta' : null;
    if (fuera) {
      // Al teclear el año el campo pasa por 0002, 0020…: el aviso espera a que se deje de escribir.
      this.fueraTimer = setTimeout(() => this.fechaFuera = fuera, 900);
      return;
    }

    // Un rango invertido daría 400; se espera a que el usuario termine. Al teclear el año, el
    // campo pasa por 0002, 0020, 0202…: no se consulta hasta que el año está completo (QA 18).
    const anioCompleto = (f: string) => /^[1-9]\d{3}-/.test(f) && +f.slice(0, 4) >= 1900;
    if (this.desde && this.hasta && this.desde <= this.hasta && anioCompleto(this.desde) && anioCompleto(this.hasta)) {
      this.anunciarAlCargar = true;
      this.cargar();
    }
  }

  /** Se sale del campo con una fecha a medias: vuelve a la que se está mostrando. */
  alSalirFecha(campo: 'desde' | 'hasta', event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.value === '' && input.validity?.badInput) input.value = this[campo];
  }

  private peticion?: Subscription;

  private refrescar(): void {
    if (this.cargando || this.error || !this.resumen) return;
    this.peticion?.unsubscribe();
    this.peticion = this.analiticaService.resumen(this.desde || undefined, this.hasta || undefined).subscribe({
      next: (data) => {
        this.resumen = data;
        this.construirBarras(data);
        this.ajustarEtiquetas();
      },
      error: () => { /* Se queda lo que había: el aviso ya dijo qué cambió. */ },
    });
  }

  cargar(): void {
    this.cargando = true;
    this.error = '';
    this.barraSeleccionada = null;
    this.guardarPeriodo();

    // Si falta alguna fecha, el backend la resuelve y se adopta lo que conteste:
    // así los inputs nunca quedan vacíos mostrando datos de un rango invisible
    // (pasa con el preset "Todo" y al borrar una de las dos). Cuando el usuario
    // tiene las dos puestas no se tocan, para no pisarle lo que acaba de escribir.
    const faltaAlguna = !this.desde || !this.hasta;

    // Solo cuenta la última petición: si «Todo» tarda y mientras tanto se elige «Mes»,
    // la respuesta tardía de «Todo» no debe pisar el periodo que se ve.
    this.peticion?.unsubscribe();
    this.peticion = this.analiticaService.resumen(this.desde || undefined, this.hasta || undefined)
      .subscribe({
        next: (data) => {
          this.resumen = data;
          if (faltaAlguna) {
            this.desde = data.desde;
            this.hasta = data.hasta;
          }
          this.construirBarras(data);
          this.cargando = false;
          this.mostrarUltimosMeses();
          this.ajustarEtiquetas();
          if (this.anunciarAlCargar) {
            this.anunciarAlCargar = false;
            const total = (data.ingresoAceptado ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            this.anuncioPeriodo = '';
            setTimeout(() => this.anuncioPeriodo = `Periodo ${this.rangoCorto(data.desde, data.hasta)}: ingreso aceptado S/ ${total}.`, 60);
          }
        },
        error: (e) => {
          this.error = `No se pudieron cargar los reportes. ${siguePaso(e)}`;
          this.resumen = null;
          this.cargando = false;
        }
      });
  }

  /** El periodo ya empezó: en uno futuro no hay «lo vendido hasta hoy» que comparar. */
  get periodoEmpezo(): boolean {
    const desde = this.resumen?.desde;
    return !desde || desde <= isoLocal(hoy());
  }

  // ══════════ Comparación ══════════

  /**
   * Un periodo de más de un año se pisa con el mismo de un año antes (la misma cotización
   * contaría en los dos): entonces se compara con el periodo previo.
   */
  get anioSolapa(): boolean {
    const r = this.resumen;
    return !!r?.mismoPeriodoAnioAnterior && r.mismoPeriodoAnioAnterior.hasta >= r.desde;
  }

  /** La comparación que de verdad se muestra. */
  get modoEfectivo(): ModoComparacion {
    return this.anioSolapa ? 'anterior' : this.modoComparacion;
  }

  get comparado(): PeriodoComparado | null {
    // «Todo» ya es todo el histórico: no hay un periodo previo con el que compararlo.
    if (!this.resumen || this.presetActivo === 'todo') return null;
    return this.modoEfectivo === 'anterior'
      ? this.resumen.periodoAnterior
      : this.resumen.mismoPeriodoAnioAnterior;
  }

  cambiarComparacion(modo: ModoComparacion): void {
    // Los dos periodos ya vienen en la misma respuesta: no hay que recargar.
    this.modoComparacion = modo;
    this.guardarPeriodo();
  }

  /** Etiqueta del periodo con el que se compara, para no dejar el delta sin contexto. */
  get etiquetaComparacion(): string {
    const c = this.comparado;
    if (!c) return '';
    // Un año natural completo se nombra por su número («vs 2025»); cualquier otro periodo, con
    // sus fechas («vs dic 2025»), también al comparar con el año pasado.
    const anioCompleto = c.desde.endsWith('-01-01') && c.hasta.endsWith('-12-31') && c.desde.slice(0, 4) === c.hasta.slice(0, 4);
    return this.modoEfectivo === 'anio' && anioCompleto
      ? `vs ${c.desde.slice(0, 4)}`
      : `vs ${this.rangoCorto(c.desde, c.hasta)}`;
  }

  /** '+23%' / '−12%' / '—' si no hay base con la que comparar. */
  formatearDelta(delta: number | null): string {
    if (delta === null || delta === undefined) return '—';
    const pct = redondearPct(delta * 100);
    if (pct === 0) return '0%';
    return pct > 0 ? `+${pct}%` : `−${Math.abs(pct)}%`;
  }

  claseDelta(delta: number | null): string {
    if (delta === null || delta === undefined) return 'flat';
    if (delta > 0) return 'up';
    if (delta < 0) return 'down';
    return 'flat';
  }

  // ══════════ Gráfico ══════════

  /**
   * Convierte la serie en rectángulos ya posicionados.
   *
   * Se calcula una vez por respuesta y no en un getter: el template lo leería
   * en cada ciclo de detección de cambios.
   */
  private construirBarras(data: AnaliticaResumen): void {
    let serie: PuntoSerie[] = data.serieMensual ?? [];

    // Con el preset "Todo" el rango puede abarcar décadas (una sola cotización
    // con fecha de evento antigua ya estira el histórico): 300 barras mensuales
    // no se leen ni con scroll. Por encima de dos años se agrupa por año.
    // Solo suma puntos existentes, así que el total del gráfico no cambia.
    this.porAnio = serie.length > 24;
    if (this.porAnio) {
      const acc = new Map<number, PuntoSerie>();
      for (const p of serie) {
        const a = acc.get(p.anio);
        if (a) {
          a.cantidad += p.cantidad;
          a.ingreso += p.ingreso;
        } else {
          acc.set(p.anio, { anio: p.anio, mes: 1, cantidad: p.cantidad, ingreso: p.ingreso });
        }
      }
      serie = [...acc.values()].sort((x, y) => x.anio - y.anio);
    }

    this.anchoGrafico = Math.max(serie.length * SLOT, SLOT);
    const max = serie.reduce((m, p) => Math.max(m, p.ingreso), 0);

    const hoy = new Date();
    const anioHoy = hoy.getFullYear();
    const mesHoy = hoy.getMonth() + 1;

    // Con muchas barras las etiquetas se solapan: se muestran salteadas, contando desde el
    // periodo en curso, que así siempre lleva su etiqueta (QA 26: «dic» se quedaba sin ella).
    const paso = serie.length <= 12 ? 1 : serie.length <= 24 ? 2 : 3;
    const iActual = serie.findIndex(p => this.porAnio ? p.anio === anioHoy : p.anio === anioHoy && p.mes === mesHoy);
    const ancla = iActual >= 0 ? iActual : 0;

    this.barras = serie.map((p, i) => {
      const alto = max > 0 ? (p.ingreso / max) * ALTO_UTIL : 0;
      const esActual = this.porAnio
        ? p.anio === anioHoy
        : p.anio === anioHoy && p.mes === mesHoy;
      const esFuturo = this.porAnio
        ? p.anio > anioHoy
        : p.anio > anioHoy || (p.anio === anioHoy && p.mes > mesHoy);

      return {
        x: i * SLOT + (SLOT - BARRA) / 2,
        y: BASE_Y - alto,
        alto,
        ancho: BARRA,
        tipo: esActual ? 'actual' : esFuturo ? 'futuro' : 'pasado',
        etiqueta: this.porAnio ? String(p.anio) : MESES_CORTOS[p.mes - 1],
        mostrarEtiqueta: (i - ancla) % paso === 0,
        ingreso: p.ingreso,
        cantidad: p.cantidad,
        clave: this.porAnio ? `a${p.anio}` : `${p.anio}-${p.mes}`,
      } as Barra;
    });
  }

  seleccionarBarra(barra: Barra): void {
    this.barraSeleccionada = this.barraSeleccionada?.clave === barra.clave ? null : barra;
  }

  /**
   * Con muchos meses el gráfico tiene scroll y se abría en el primero: en un rango largo se veía
   * vacío con lo vendido fuera, a la derecha (QA 18). Se abre mostrando el último mes con ventas
   * (o el mes en curso, o el final).
   */
  /**
   * Con letra grande o poco ancho, las etiquetas de los meses se pisaban («enfebmar…», QA 21):
   * se mide lo que ocupan y se saltean las necesarias.
   */
  private ajustarEtiquetas(): void {
    if (!this.browser) return;
    afterNextRender(() => {
      const w = this.host.querySelector<HTMLElement>('[data-testid="chart-ingresos"]');
      const ets = w ? [...w.querySelectorAll<HTMLElement>('.x-labels .xl')] : [];
      ets.forEach(e => e.style.visibility = '');
      if (ets.length < 2) return;
      const cajas = ets.map(e => e.getBoundingClientRect());
      const ancho = Math.max(...cajas.map(c => c.width));
      const centros = cajas.map(c => c.left + c.width / 2);
      const sep = Math.min(...centros.slice(1).map((x, k) => x - centros[k]));
      const salto = sep > 0 ? Math.ceil((ancho + 6) / sep) : 1;
      // Se cuenta desde el periodo en curso (o el último), que así nunca queda sin nombre: con
      // «ene, mar… nov», la barra de diciembre parecía de noviembre (QA 29).
      const actual = ets.findIndex(e => e.classList.contains('xl-actual'));
      const ancla = actual >= 0 ? actual : ets.length - 1;
      if (salto > 1) ets.forEach((e, k) => { if (((k - ancla) % salto + salto) % salto !== 0) e.style.visibility = 'hidden'; });
    }, { injector: this.injector });
  }

  /** Caracteres del importe (con «S/»): la tarjeta achica la cifra para que quepa entera. */
  cifras(v: number | null | undefined, decimales: boolean): number | null {
    if (v == null) return null;
    return Math.round(Math.abs(v)).toLocaleString('en-US').length + (decimales ? 3 : 0) + 2;
  }

  private mostrarUltimosMeses(): void {
    if (!this.browser || !this.minAnchoGrafico) return;
    afterNextRender(() => {
      const w = this.host.querySelector<HTMLElement>('[data-testid="chart-ingresos"]');
      const n = this.barras.length;
      if (!w || n === 0 || w.scrollWidth <= w.clientWidth) return;
      let i = -1;
      this.barras.forEach((b, k) => { if (b.ingreso > 0) i = k; });
      if (i < 0) i = this.barras.findIndex(b => b.tipo === 'actual');
      if (i < 0) i = n - 1;
      const porBarra = w.scrollWidth / n;
      // La barra elegida queda a la vista con un par de meses de contexto a su derecha.
      w.scrollLeft = Math.max(0, Math.min(w.scrollWidth, (i + 3) * porBarra) - w.clientWidth);
    }, { injector: this.injector });
  }

  /** Ancho mínimo en px para que con muchos meses el gráfico haga scroll en vez de aplastarse. */
  get minAnchoGrafico(): number | null {
    return this.barras.length > 14 ? this.barras.length * 24 : null;
  }

  get baseY(): number { return BASE_Y; }

  toggle(k: 'ticket' | 'conversion' | 'potencial' | 'antelacion'): void {
    if (this.esDesktop) return;
    this.abierta = this.abierta === k ? null : k;
  }

  mostrar(k: 'ticket' | 'conversion' | 'potencial' | 'antelacion'): boolean {
    return this.esDesktop || this.abierta === k;
  }

  /**
   * En móvil la tarjeta abierta ocupa toda la fila; su pareja de fila también, o quedaba sola a
   * media anchura con un hueco al lado (QA 26).
   */
  ancha(k: 'ticket' | 'conversion' | 'potencial' | 'antelacion'): boolean {
    if (this.esDesktop || !this.abierta) return false;
    const pareja = { ticket: 'conversion', conversion: 'ticket', potencial: 'antelacion', antelacion: 'potencial' } as const;
    return pareja[this.abierta] === k;
  }

  /** Diferencia de conversión en puntos porcentuales frente al periodo comparado. */
  get deltaConversionPts(): number | null {
    const actual = this.resumen?.conversion.tasaAceptacion;
    const antes = this.comparado?.tasaAceptacion;
    if (actual == null || antes == null) return null;
    return redondearPct((actual - antes) * 100);
  }

  formatearPts(pts: number | null): string {
    if (pts == null) return '—';
    if (pts === 0) return '0 pts';
    return pts > 0 ? `+${pts} pts` : `−${Math.abs(pts)} pts`;
  }

  claseNum(n: number | null): string {
    if (n == null) return 'flat';
    return n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  }

  /** Arco del anillo de conversión (circunferencia de r=15.9 ≈ 100). */
  get arcoConversion(): string {
    const t = this.resumen?.conversion.tasaAceptacion ?? 0;
    return `${Math.round(t * 100)} 100`;
  }

  /**
   * Porcentaje de cada estado en la barra apilada de conversión. Mismo denominador que el
   * porcentaje de aceptadas: sin borradores, que nunca llegaron al cliente (QA 26).
   */
  pctEstado(n: number): number {
    const c = this.resumen?.conversion;
    if (!c) return 0;
    const total = c.aceptadas + c.rechazadas + c.enviadas;
    return total > 0 ? (n / total) * 100 : 0;
  }

  get topVisible() {
    const top = this.resumen?.topProductos ?? [];
    return this.topCompleto ? top : top.slice(0, 3);
  }

  irPendientes(): void {
    this.router.navigate(['/historial'], { queryParams: { filtro: 'ENVIADA' } });
  }

  // ══════════ Navegación ══════════

  /** Salta al historial ya filtrado por ese cliente. */
  tel(t: string): string { return telefonoLegible(t); }

  /** Nombre del producto con más ingreso en el periodo (o «—»). */
  get masVendido(): string {
    const top = this.resumen?.topProductos ?? [];
    return top.length > 0 ? top[0].nombre : '—';
  }

  /** Atajo de «En corto»: baja a la sección (con el foco en su título). */
  irA(event: Event, id: string): void {
    event.preventDefault();
    const titulo = document.getElementById(id);
    if (!titulo) return;
    const reducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    titulo.closest('section')?.scrollIntoView({ block: 'start', behavior: reducido ? 'auto' : 'smooth' });
    titulo.setAttribute('tabindex', '-1');
    titulo.focus({ preventScroll: true });
  }

  verCliente(telefono: string): void {
    this.router.navigate(['/historial'], { queryParams: { telefono } });
  }

  // ══════════ Formato ══════════

  /** Date → 'YYYY-MM-DD' sin pasar por UTC (toISOString restaría un día). */
  private iso(d: Date): string {
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const dia = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mes}-${dia}`;
  }

  /** «9 dic 2026», igual que el rango de la cabecera. */
  formatearFecha(iso: string): string {
    if (!iso) return '';
    const d = new Date(iso + 'T00:00:00');
    return `${d.getDate()} ${MESES_CORTOS[d.getMonth()]} ${d.getFullYear()}`;
  }

  rangoCorto(desde: string, hasta: string): string {
    if (!desde || !hasta) return '';
    const d = new Date(desde + 'T00:00:00');
    const h = new Date(hasta + 'T00:00:00');
    const mismoAnio = d.getFullYear() === h.getFullYear();
    const mismoMes = mismoAnio && d.getMonth() === h.getMonth();
    const mesAnio = (x: Date) => `${MESES_CORTOS[x.getMonth()]} ${x.getFullYear()}`;
    // Meses completos: «dic 2026» o «jul 2026 – dic 2026».
    const ultimoDia = new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate();
    if (d.getDate() === 1 && h.getDate() === ultimoDia) {
      return mismoMes ? mesAnio(d) : `${mesAnio(d)} – ${mesAnio(h)}`;
    }
    // Con días sueltos se muestran los días: si no, «1–15 dic» y «16–31 dic» se leerían igual.
    if (desde === hasta) return `${d.getDate()} ${mesAnio(d)}`;
    if (mismoMes) return `${d.getDate()}–${h.getDate()} ${mesAnio(d)}`;
    if (mismoAnio) return `${d.getDate()} ${MESES_CORTOS[d.getMonth()]} – ${h.getDate()} ${mesAnio(h)}`;
    return `${d.getDate()} ${mesAnio(d)} – ${h.getDate()} ${mesAnio(h)}`;
  }

  /** «Desde» posterior a «Hasta»: no se pide nada y se avisa junto a las fechas. */
  /** Rango a medida con una fecha borrada: se avisa (las cifras siguen siendo del rango anterior). */
  get fechaVacia(): 'desde' | 'hasta' | 'ambas' | null {
    if (this.presetActivo !== 'custom') return null;
    // Las dos borradas: se nombran las dos (antes solo «Desde», QA 27).
    return !this.desde && !this.hasta ? 'ambas' : !this.desde ? 'desde' : !this.hasta ? 'hasta' : null;
  }

  get rangoInvertido(): boolean {
    return !!this.desde && !!this.hasta && this.desde > this.hasta;
  }

  /**
   * Ítems a medida que el ojo ve iguales van juntos: el servidor agrupa sin distinguir mayúsculas
   * pero no junta «Servicio  de mozos» (doble espacio) con «Servicio de mozos», y salían dos
   * chips idénticos (QA 28). Se suman y se queda el nombre de la variante más usada.
   */
  private fueraDe: { de: unknown; v: { descripcion: string; veces: number }[] } = { de: null, v: [] };
  /**
   * El servidor manda solo los 5 primeros de cada ranking: con 5 puede haber más, y se presentaban
   * como la lista entera (faltaba un producto vendido y «5 clientes» era un conteo falso, QA 43).
   */
  readonly topeServidor = 5;

  /** Ítems a medida que no salen en los chips (el servidor solo manda los más repetidos). */
  get fueraSinListar(): number {
    const f = this.resumen?.itemsFueraCatalogo;
    if (!f) return 0;
    return Math.max(0, f.total - (f.top ?? []).reduce((s, i) => s + i.veces, 0));
  }

  get fueraTop(): { descripcion: string; veces: number }[] {
    const top = this.resumen?.itemsFueraCatalogo?.top ?? [];
    if (this.fueraDe.de === top) return this.fueraDe.v;
    const grupos = new Map<string, { descripcion: string; veces: number; max: number }>();
    for (const i of top) {
      const clave = i.descripcion.replace(/\s+/g, ' ').trim().toLocaleLowerCase('es');
      const g = grupos.get(clave);
      if (!g) { grupos.set(clave, { descripcion: i.descripcion.replace(/\s+/g, ' ').trim(), veces: i.veces, max: i.veces }); continue; }
      g.veces += i.veces;
      if (i.veces > g.max) { g.max = i.veces; g.descripcion = i.descripcion.replace(/\s+/g, ' ').trim(); }
    }
    const v = [...grupos.values()].sort((a, b) => b.veces - a.veces).map(({ descripcion, veces }) => ({ descripcion, veces }));
    this.fueraDe = { de: top, v };
    return v;
  }

  categoria(c: string): string {
    return formatCategoria(c);
  }

  /** Porcentaje del total, para el desglose por tipo de evento. */
  porcentaje(parte: number): number {
    const total = this.resumen?.ingresoAceptado ?? 0;
    return total > 0 ? (parte / total) * 100 : 0;
  }

  /**
   * Porcentajes enteros del desglose por tipo que suman 100: redondear cada uno por su cuenta
   * daba 50 % + 38 % + 13 % = 101 % (QA 24). Se reparte por mayor resto.
   */
  private pctTipo: { de: unknown; v: number[] } = { de: null, v: [] };
  porcentajeTipo(i: number): number {
    const lista = this.resumen?.porTipoEvento ?? [];
    if (this.pctTipo.de !== lista) {
      const exactos = lista.map(t => this.porcentaje(t.ingreso));
      const base = exactos.map(Math.floor);
      const suma = exactos.reduce((a, x) => a + x, 0);
      // Solo si de verdad suman 100 (con datos); si no, cada uno redondeado.
      if (Math.abs(suma - 100) < 0.01) {
        let faltan = 100 - base.reduce((a, x) => a + x, 0);
        exactos.map((x, k) => ({ k, resto: x - base[k] })).sort((a, b) => b.resto - a.resto)
          .forEach(({ k }) => { if (faltan > 0) { base[k]++; faltan--; } });
        this.pctTipo = { de: lista, v: base };
      } else {
        this.pctTipo = { de: lista, v: exactos.map(Math.round) };
      }
    }
    return this.pctTipo.v[i] ?? 0;
  }

  /** Ancho de la barra de ranking, relativo al primero de la lista. */
  anchoRanking(ingreso: number): number {
    const mayor = this.resumen?.topProductos?.[0]?.ingreso ?? 0;
    return mayor > 0 ? (ingreso / mayor) * 100 : 0;
  }

  get hayDatos(): boolean {
    return !!this.resumen && this.resumen.cotizacionesAceptadas > 0;
  }

  /**
   * Importes muy largos no caben en las tarjetas a media anchura del móvil (QA 17): según sus
   * cifras se les baja la letra (CSS en [data-largo]).
   */
  largo(v: number | null | undefined): 'l' | 'xl' | null {
    if (v == null) return null;
    const d = Math.round(Math.abs(v)).toString().length;
    return d >= 9 ? 'xl' : d >= 7 ? 'l' : null;
  }
}
