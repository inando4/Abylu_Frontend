import { devolverFoco, rescatarFoco, vigilarFoco } from '../../shared/ui/foco';
import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HeaderComponent } from '../../components/header/header.component';
import { EventoIconoComponent } from '../../shared/ui/evento-icono.component';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { guardarBlob } from '../../shared/ui/descarga';
import { ETIQUETA_ESTADO, confirmarRespuestaVigente, esEditable } from '../../shared/ui/estado';
import { cuandoEvento, diasEntre, enlaceWhatsapp, fechaLarga, hoy, parseFecha, telefonoLegible } from '../../shared/ui/fechas';
import { CotizacionService } from '../../core/services';
import { concatMap, tap } from 'rxjs/operators';
import { CotizacionResponse, EstadoCotizacion } from '../../shared/models';

/** Paso de la línea de tiempo del estado. */
interface Paso {
  titulo: string;
  detalle: string;
  estado: 'hecho' | 'actual' | 'pendiente' | 'ok' | 'ko';
}

/**
 * Detalle de una cotización (/historial/:id).
 *
 * Tarjeta principal (estado, fecha, total), la pregunta que toca responder según
 * el estado, accesos rápidos (PDF, WhatsApp, otra cotización para el mismo cliente)
 * y la línea de tiempo Creada → Enviada → Respuesta → Evento.
 */
@Component({
  selector: 'app-detalle-cotizacion',
  imports: [CommonModule, RouterLink, HeaderComponent, EventoIconoComponent],
  templateUrl: './detalle-cotizacion.component.html',
  styleUrl: './detalle-cotizacion.component.css'
})
export class DetalleCotizacionComponent implements OnInit {
  /** Tras «Reintentar», el foco no se pierde cuando el botón desaparece. */
  protected readonly vigilarFoco = vigilarFoco;


  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private cotizacionService = inject(CotizacionService);
  private toast = inject(ToastService);
  private titulo = inject(Title);
  private confirm = inject(ConfirmService);

  cotizacion: CotizacionResponse | null = null;
  cargando = true;
  error = '';
  cambiandoEstado = false;
  /** Qué respuesta se está guardando: el botón pulsado muestra el progreso (QA 41). */
  pedido: EstadoCotizacion | 'BORRADOR_ACEPTADA' | null = null;
  descargandoPdf = false;

  ngOnInit(): void {
    const id = idDeRuta(this.route.snapshot.paramMap.get('id'));
    if (!Number.isInteger(id) || id <= 0) {
      // Igual que cualquier URL inexistente: se dice por qué se llega a la agenda.
      // El aviso sale al llegar: creado antes, el cambio de pantalla lo cerraría.
      this.router.navigate(['/historial'], { replaceUrl: true })
        .then(() => this.toast.mostrar('Esa página no existe: te llevamos a la agenda.', 'info', 4000));
      return;
    }
    this.cargarCotizacion(id);
  }

  /** Por qué no se pudo abrir la cotización (para el estado vacío). */
  noCargo: 'no-existe' | 'fallo' | null = null;
  /** El fallo al abrir fue de red: se dice así, en vez de «puede que no exista». */
  cargaSinRed = false;

  reintentarCarga(): void {
    const id = idDeRuta(this.route.snapshot.paramMap.get('id'));
    if (Number.isInteger(id) && id > 0) this.cargarCotizacion(id);
  }

  private cargarCotizacion(id: number): void {
    this.noCargo = null;
    this.cargando = true;
    this.error = '';
    this.reintentoEstado = null;

    this.cotizacionService.buscarPorId(id).subscribe({
      next: (data) => {
        this.cotizacion = data;
        this.cargando = false;
        this.titulo.setTitle(`${data.numeroCotizacion} · Abylu`);
      },
      error: (e) => {
        this.noCargo = e?.status === 404 ? 'no-existe' : 'fallo';
        this.cargaSinRed = e?.status === 0;
        this.titulo.setTitle(`${this.noCargo === 'no-existe' ? 'Cotización no encontrada' : 'No se pudo abrir la cotización'} · Abylu`);
        this.error = 'No se pudo cargar la cotización.';
        this.cargando = false;
      }
    });
  }

  /** Aceptó / Rechazó piden confirmación: son definitivos. */
  /** Repite el último cambio de estado que falló (sin volver a preguntar, QA 28). */
  reintentoEstado: (() => void) | null = null;

  async cambiarEstado(nuevoEstado: EstadoCotizacion, yaConfirmado = false): Promise<void> {
    if (!this.cotizacion || this.cambiandoEstado) return;
    this.pedido = nuevoEstado;
    const origen = typeof document !== 'undefined' ? document.activeElement : null;
    if (!yaConfirmado && (nuevoEstado === 'ACEPTADA' || nuevoEstado === 'RECHAZADA')) {
      const { ok, actual } = await confirmarRespuestaVigente(this.confirm, { ...this.cotizacion, pdfViejo: this.pdfViejo }, nuevoEstado,
        this.cotizacionService.buscarPorId(this.cotizacion.id), () => this.cambiandoEstado = true);
      if (actual && this.cotizacion?.id === actual.id) this.cotizacion = actual;
      if (!ok || !this.cotizacion) { this.cambiandoEstado = false; return; }
    }

    this.cambiandoEstado = true;
    this.error = '';
    this.reintentoEstado = null;
    this.cotizacionService.cambiarEstado(this.cotizacion.id, nuevoEstado).subscribe({
      next: (data) => {
        this.cotizacion = data;
        this.cambiandoEstado = false;
        this.toast.mostrar(`${data.numeroCotizacion} · ${ETIQUETA_ESTADO[data.estado].toLowerCase()}`);
        rescatarFoco('.hero');
      },
      error: (e) => this.trasFalloEstado(e, () => this.cambiarEstado(nuevoEstado, true),
        'No se pudo cambiar el estado. Revisa tu conexión e inténtalo de nuevo.',
        'No se pudo cambiar el estado: el servidor no respondió bien. Inténtalo de nuevo en un momento.', origen),
    });
  }

  /**
   * Sin red, se dice así. Con otro error puede que la cotización ya haya cambiado en otra pestaña
   * o dispositivo (el servidor rechaza Aceptó sobre una aceptada): se vuelve a leer y, si cambió,
   * se muestra como está ahora en vez de dejar botones que nunca van a funcionar.
   */
  private trasFalloEstado(e: unknown, reintento: () => void, sinRed: string, otroFallo: string, origen: Element | null): void {
    const antes = this.cotizacion;
    // El foco vuelve al botón pulsado (para reintentar); si ya no está, a la cabecera.
    const fin = (texto: string) => {
      this.cambiandoEstado = false; this.error = texto; this.reintentoEstado = texto ? reintento : null;
      devolverFoco(origen, '.hero');
    };
    if (!antes || (e as { status?: number } | null)?.status === 0) { fin(sinRed); return; }
    this.cotizacionService.buscarPorId(antes.id).subscribe({
      next: (data) => {
        if (data.estado === antes.estado) { fin(otroFallo); return; }
        this.cotizacion = data;
        fin('');
        this.toast.mostrar(`${data.numeroCotizacion} ya estaba ${ETIQUETA_ESTADO[data.estado].toLowerCase()}: se cambió en otra pestaña o dispositivo.`, 'info', 6000);
      },
      error: () => fin(otroFallo),
    });
  }

  /**
   * El cliente aceptó una cotización que seguía en borrador (se la mandaron por otro lado):
   * se registra en un paso, pasando por «enviada» como exige el flujo de estados.
   */
  async aceptarDesdeBorrador(yaConfirmado = false): Promise<void> {
    const c = this.cotizacion;
    if (!c || c.estado !== 'BORRADOR' || this.cambiandoEstado) return;
    this.pedido = 'BORRADOR_ACEPTADA';
    const origen = typeof document !== 'undefined' ? document.activeElement : null;
    if (!yaConfirmado) {
      const { ok, actual } = await confirmarRespuestaVigente(this.confirm, c, 'ACEPTADA', this.cotizacionService.buscarPorId(c.id),
        () => this.cambiandoEstado = true);
      if (actual && this.cotizacion?.id === actual.id) this.cotizacion = actual;
      if (!ok) { this.cambiandoEstado = false; return; }
    }

    this.cambiandoEstado = true;
    this.error = '';
    this.reintentoEstado = null;
    // Dos pasos en el servidor: si falla el segundo, la cotización ya quedó enviada.
    let enviada = false;
    this.cotizacionService.cambiarEstado(c.id, 'ENVIADA').pipe(
      tap(r => { enviada = true; this.cotizacion = r; }),
      concatMap(() => this.cotizacionService.cambiarEstado(c.id, 'ACEPTADA')),
    ).subscribe({
      next: (data) => {
        this.cotizacion = data;
        this.cambiandoEstado = false;
        this.toast.mostrar(`${data.numeroCotizacion} · aceptada`);
        rescatarFoco('.hero');
      },
      error: (e) => {
        if (!enviada) {
          this.trasFalloEstado(e, () => this.aceptarDesdeBorrador(true),
            'No se pudo registrar la respuesta. Revisa tu conexión e inténtalo de nuevo.',
            'No se pudo registrar la respuesta: el servidor no respondió bien. Inténtalo de nuevo en un momento.', origen);
          return;
        }
        this.cambiandoEstado = false;
        this.error = 'Quedó marcada como enviada, pero no se pudo registrar que el cliente aceptó. Pulsa «Aceptó» para intentarlo de nuevo.';
        // Ya está enviada: «Reintentar» registra solo que aceptó.
        this.reintentoEstado = () => this.cambiarEstado('ACEPTADA', true);
        devolverFoco(origen, '.hero');
      }
    });
  }

  /** Descarga directa: el botón ya dice lo que hace, no hace falta confirmarlo. */
  /** El último error fue del PDF: el aviso ofrece «Reintentar». */
  errorPdf = false;

  /** La editaron después de enviarla y aún no se descargó el PDF nuevo (QA 43). */
  get pdfViejo(): boolean {
    return this.cotizacion?.estado === 'ENVIADA' && this.cotizacionService.pdfDesactualizado(this.cotizacion.id);
  }

  descargarPdf(): void {
    if (!this.cotizacion || this.descargandoPdf) return;
    // Desde el aviso: al desaparecer, el foco pasa al botón de descarga en vez de perderse.
    const desdeAviso = typeof document !== 'undefined' && !!document.activeElement?.closest('[data-testid="aviso-pdf-viejo"]');
    this.error = '';
    this.reintentoEstado = null;
    this.errorPdf = false;
    this.descargandoPdf = true;
    const numero = this.cotizacion.numeroCotizacion;
    const aviso = this.toast.enCurso(`Generando PDF de ${numero}… puede tardar hasta medio minuto`);

    this.cotizacionService.descargarPdf(this.cotizacion.id).subscribe({
      next: (blob) => {
        guardarBlob(blob, `Cotizacion-${numero}.pdf`);
        this.descargandoPdf = false;
        if (desdeAviso) setTimeout(() => document.querySelector<HTMLElement>('.tiles .tile')?.focus());
        // Un borrador recién descargado suele ser para mandarlo: se ofrece marcarlo como enviado.
        if (this.cotizacion?.estado === 'BORRADOR') {
          this.toast.actualizar(aviso, `${numero} · PDF descargado`, 'ok', 7000,
            { etiqueta: 'Marcar enviada', ejecutar: () => this.cambiarEstado('ENVIADA') });
        } else {
          this.toast.actualizar(aviso, 'PDF descargado');
        }
      },
      error: () => {
        this.error = 'No se pudo generar el PDF. Revisa tu conexión e inténtalo de nuevo.';
        this.errorPdf = true;
        this.descargandoPdf = false;
        this.toast.cerrar(aviso);
      }
    });
  }

  get editable(): boolean {
    return esEditable(this.cotizacion?.estado);
  }

  editar(): void {
    if (!this.cotizacion) return;
    this.router.navigate(['/cotizacion', this.cotizacion.id]);
  }

  /** Nueva cotización para el mismo cliente (el teléfono ya puesto). */
  cotizarDeNuevo(): void {
    if (!this.cotizacion) return;
    this.router.navigate(['/cotizacion'], { queryParams: { telefono: this.cotizacion.clienteTelefono } });
  }

  get whatsapp(): string | null {
    return enlaceWhatsapp(this.cotizacion?.clienteTelefono);
  }

  /** Línea de tiempo: no hay sellos de fecha por estado, así que se muestra el avance. */
  get pasos(): Paso[] {
    const c = this.cotizacion;
    if (!c) return [];
    const fecha = parseFecha(c.fechaEvento);
    const pasoEvento = fecha ? diasEntre(hoy(), fecha) < 0 : false;

    const respuesta: Paso =
      c.estado === 'ACEPTADA' ? { titulo: 'Aceptada', detalle: 'El cliente confirmó el evento.', estado: 'ok' }
      : c.estado === 'RECHAZADA' ? { titulo: 'Rechazada', detalle: 'El cliente no siguió adelante.', estado: 'ko' }
      : c.estado === 'ENVIADA' ? { titulo: 'Esperando respuesta', detalle: 'Marca lo que te diga el cliente.', estado: 'actual' }
      : { titulo: 'Respuesta del cliente', detalle: 'Después de enviarla.', estado: 'pendiente' };

    // Toda respuesta pasa por «enviada» (también «El cliente ya aceptó» desde un borrador,
    // que registra los dos pasos). La app no sabe cómo llegó a enviada (marcada a mano, creada
    // con «Generar PDF» o al registrar la respuesta): el texto dice solo lo que consta.
    // Con respuesta, no se afirma un envío que quizá no hubo (se aceptó desde el borrador): se
    // dice lo que sí consta, que el cliente la conoce.
    const envio: Paso[] = c.estado === 'BORRADOR'
      ? [{ titulo: 'Borrador', detalle: 'Aún no se la enviaste al cliente.', estado: 'actual' }]
      : c.estado === 'ENVIADA'
        ? [{ titulo: 'Enviada', detalle: 'Quedó registrada como enviada.', estado: 'hecho' }]
        : [{ titulo: 'Presentada al cliente', detalle: 'El cliente ya la conoce: dio su respuesta.', estado: 'hecho' }];
    return [
      { titulo: 'Creada', detalle: c.numeroCotizacion, estado: 'hecho' },
      ...envio,
      respuesta,
      {
        // Rechazada: el evento no va a ocurrir; «en 2 semanas» lo hacía parecer próximo (QA 30).
        titulo: 'Evento',
        detalle: `${this.larga(c.fechaEvento)} · ${cuandoEvento(c.fechaEvento, c.estado)}`,
        estado: c.estado === 'ACEPTADA' && pasoEvento ? 'hecho' : 'pendiente',
      },
    ];
  }

  /** Precio por unidad que no cabe en céntimos (salió de pactar el total): se muestra «≈». */
  aprox(n: number | null | undefined): boolean {
    return n != null && Math.abs(Math.round(n * 100) - n * 100) > 1e-6;
  }

  tel(t: string): string { return telefonoLegible(t); }
  larga(iso: string): string { return fechaLarga(iso, 'auto'); }

  /** Cuándo es el evento («no se hará» si se rechazó). */
  cuando(c: { fechaEvento: string; estado: string }): string { return cuandoEvento(c.fechaEvento, c.estado); }

  /** Importes de 7+ cifras: letra menor para que el total quepa en una línea (QA 18). */
  largo(v: number | null | undefined): 'l' | 'xl' | null {
    if (v == null) return null;
    const d = Math.round(Math.abs(v)).toString().length;
    return d >= 9 ? 'xl' : d >= 7 ? 'l' : null;
  }
}

/** Solo dígitos: «1e3» o «2e0» serían 1000 y 2 para Number(), y abrirían otra cotización. */
function idDeRuta(p: string | null): number {
  return p && /^\d+$/.test(p) ? Number(p) : NaN;
}
