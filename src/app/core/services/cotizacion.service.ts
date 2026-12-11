import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, Subject, switchMap, tap } from 'rxjs';
import { CrearCotizacionRequest, CotizacionResponse, CotizacionSummaryResponse, PageResponse, EstadoCotizacion } from '../../shared/models';
import { environment } from '../../../environments/environment';

/**
 * Service para cotizaciones — se comunica con CotizacionController.java.
 *
 * Maneja dos operaciones principales:
 *   1. Crear cotización (POST)
 *   2. Generar y descargar PDF (GET con responseType blob)
 */
@Injectable({ providedIn: 'root' })
export class CotizacionService {

  private http = inject(HttpClient);
  private url = `${environment.apiBaseUrl}/cotizaciones`;

  /**
   * Cada cotización que el servidor confirmó al crear, editar o cambiar de estado. Si el servidor
   * tarda y mientras tanto se cambia de pantalla, la de destino ya había leído los datos viejos y
   * contradecía al aviso (QA 33): la Agenda y Reportes escuchan esto y se ponen al día.
   */
  private readonly _cambios = new Subject<CotizacionResponse>();
  readonly cambios$ = this._cambios.asObservable();

  /**
   * GET /api/cotizaciones — Lista cotizaciones paginadas.
   *
   * Soporta filtro por prefijo de teléfono y paginación.
   * Equivale a CotizacionController.listar() del backend.
   */
  listar(telefono?: string, page = 0, size = 10): Observable<PageResponse<CotizacionSummaryResponse>> {
    let params = new HttpParams()
      .set('page', page.toString())
      .set('size', size.toString());
    if (telefono) {
      params = params.set('telefono', telefono);
    }
    return this.http.get<PageResponse<CotizacionSummaryResponse>>(this.url, { params });
  }

  /**
   * POST /api/cotizaciones — Crea una nueva cotización.
   *
   * Equivale a CotizacionController.crear() del backend.
   * El body se serializa automáticamente a JSON (igual que @RequestBody en Spring).
   */
  crear(request: CrearCotizacionRequest): Observable<CotizacionResponse> {
    return this.http.post<CotizacionResponse>(this.url, request).pipe(tap(c => this._cambios.next(c)));
  }

  /**
   * PUT /api/cotizaciones/{id} — Actualiza una cotización existente.
   *
   * Recibe el mismo cuerpo que crear (CrearCotizacionRequest). El backend
   * conserva id, numeroCotizacion y fechaCreacion, reemplaza evento e ítems
   * y recalcula totales. Solo permitido en estados BORRADOR y ENVIADA.
   */
  actualizar(id: number, request: CrearCotizacionRequest): Observable<CotizacionResponse> {
    return this.http.put<CotizacionResponse>(`${this.url}/${id}`, request).pipe(tap(c => this._cambios.next(c)));
  }

  /**
   * GET /api/cotizaciones/{id} — Obtiene una cotización por ID.
   */
  buscarPorId(id: number): Observable<CotizacionResponse> {
    return this.http.get<CotizacionResponse>(`${this.url}/${id}`);
  }

  /**
   * GET /api/cotizaciones/{id}/pdf — Descarga el PDF generado.
   *
   * responseType: 'blob' le dice a HttpClient que la respuesta NO es JSON,
   * sino bytes crudos (un archivo). Es como recibir un byte[] en Java.
   */
  descargarPdf(id: number): Observable<Blob> {
    return this.http.get(`${this.url}/${id}/pdf`, { responseType: 'blob' }).pipe(tap(() => this.olvidarPdfDesactualizado(id)));
  }

  /**
   * Enviadas que se editaron después y cuyo PDF nuevo aún no se descargó: el cliente tiene la versión
   * anterior. El aviso al guardar duraba unos segundos y luego el detalle seguía «esperando respuesta»
   * a un precio que el cliente nunca vio (QA 43). El servidor no guarda cuándo se editó, así que se
   * recuerda en este dispositivo (se lee cada vez: otra pestaña puede haberlo cambiado).
   */
  private static readonly CLAVE_PDF_VIEJO = 'abylu_pdf_desactualizado';

  private leerPdfViejo(): number[] {
    try {
      const v = JSON.parse(localStorage.getItem(CotizacionService.CLAVE_PDF_VIEJO) ?? '[]');
      return Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : [];
    } catch { return []; }
  }

  private escribirPdfViejo(ids: number[]): void {
    try {
      if (ids.length) localStorage.setItem(CotizacionService.CLAVE_PDF_VIEJO, JSON.stringify(ids.slice(-50)));
      else localStorage.removeItem(CotizacionService.CLAVE_PDF_VIEJO);
    } catch { /* sin almacenamiento: solo se pierde el recordatorio */ }
  }

  pdfDesactualizado(id: number): boolean { return this.leerPdfViejo().includes(id); }

  marcarPdfDesactualizado(id: number): void {
    const ids = this.leerPdfViejo();
    if (!ids.includes(id)) this.escribirPdfViejo([...ids, id]);
  }

  private olvidarPdfDesactualizado(id: number): void {
    const ids = this.leerPdfViejo();
    if (ids.includes(id)) this.escribirPdfViejo(ids.filter(x => x !== id));
  }

  /**
   * PATCH /api/cotizaciones/{id}/estado — Cambia el estado de una cotización.
   */
  cambiarEstado(id: number, estado: EstadoCotizacion): Observable<CotizacionResponse> {
    return this.http.patch<CotizacionResponse>(`${this.url}/${id}/estado`, { estado }).pipe(tap(c => {
      // Con respuesta del cliente ya no hay nada que reenviar.
      if (c.estado === 'ACEPTADA' || c.estado === 'RECHAZADA') this.olvidarPdfDesactualizado(c.id);
      this._cambios.next(c);
    }));
  }

  /**
   * Flujo completo: Crear cotización → Descargar PDF.
   *
   * switchMap es un operador de RxJS. Funciona así:
   *   1. Espera a que el POST termine y devuelva la cotización creada
   *   2. Toma el ID de la respuesta
   *   3. Inicia automáticamente el GET del PDF
   *
   * Es como encadenar dos CompletableFuture con .thenCompose() en Java.
   */
  crearYDescargarPdf(request: CrearCotizacionRequest): Observable<Blob> {
    return this.crear(request).pipe(
      switchMap(cotizacion => this.descargarPdf(cotizacion.id))
    );
  }

  /**
   * Flujo completo de edición: Actualizar cotización → Descargar PDF.
   *
   * Mismo patrón que crearYDescargarPdf pero con PUT en vez de POST,
   * conservando el id de la cotización editada.
   */
  actualizarYDescargarPdf(id: number, request: CrearCotizacionRequest): Observable<Blob> {
    return this.actualizar(id, request).pipe(
      switchMap(cotizacion => this.descargarPdf(cotizacion.id))
    );
  }
}
