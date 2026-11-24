import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { HeaderComponent } from '../../components/header/header.component';
import { EventoIconoComponent } from '../../shared/ui/evento-icono.component';
import { ToastService } from '../../shared/ui/toast.service';
import { guardarBlob } from '../../shared/ui/descarga';
import { esEditable } from '../../shared/ui/estado';
import { diasEntre, enlaceWhatsapp, fechaLarga, hoy, parseFecha, relativo, telefonoLegible } from '../../shared/ui/fechas';
import { CotizacionService } from '../../core/services';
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
 * el estado, accesos rápidos (PDF, WhatsApp, cotizar de nuevo) y la línea de
 * tiempo Creada → Enviada → Respuesta → Evento.
 */
@Component({
  selector: 'app-detalle-cotizacion',
  imports: [CommonModule, HeaderComponent, EventoIconoComponent],
  templateUrl: './detalle-cotizacion.component.html',
  styleUrl: './detalle-cotizacion.component.css'
})
export class DetalleCotizacionComponent implements OnInit {

  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private cotizacionService = inject(CotizacionService);
  private toast = inject(ToastService);

  cotizacion: CotizacionResponse | null = null;
  cargando = true;
  error = '';
  cambiandoEstado = false;
  descargandoPdf = false;

  ngOnInit(): void {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    if (!id || isNaN(id)) {
      this.router.navigate(['/historial']);
      return;
    }
    this.cargarCotizacion(id);
  }

  private cargarCotizacion(id: number): void {
    this.cargando = true;
    this.error = '';

    this.cotizacionService.buscarPorId(id).subscribe({
      next: (data) => {
        this.cotizacion = data;
        this.cargando = false;
      },
      error: () => {
        this.error = 'No se pudo cargar la cotización.';
        this.cargando = false;
      }
    });
  }

  cambiarEstado(nuevoEstado: EstadoCotizacion): void {
    if (!this.cotizacion || this.cambiandoEstado) return;

    this.cambiandoEstado = true;
    this.error = '';
    this.cotizacionService.cambiarEstado(this.cotizacion.id, nuevoEstado).subscribe({
      next: (data) => {
        this.cotizacion = data;
        this.cambiandoEstado = false;
      },
      error: () => {
        this.error = 'No se pudo cambiar el estado.';
        this.cambiandoEstado = false;
      }
    });
  }

  /** Descarga directa: el botón ya dice lo que hace, no hace falta confirmarlo. */
  descargarPdf(): void {
    if (!this.cotizacion || this.descargandoPdf) return;
    this.error = '';
    this.descargandoPdf = true;
    const numero = this.cotizacion.numeroCotizacion;
    const aviso = this.toast.enCurso(`Generando PDF de ${numero}…`);

    this.cotizacionService.descargarPdf(this.cotizacion.id).subscribe({
      next: (blob) => {
        guardarBlob(blob, `Cotizacion-${numero}.pdf`);
        this.descargandoPdf = false;
        this.toast.actualizar(aviso, 'PDF descargado');
      },
      error: () => {
        this.error = 'No se pudo descargar el PDF.';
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
    const enviada = c.estado !== 'BORRADOR';
    const fecha = parseFecha(c.fechaEvento);
    const pasoEvento = fecha ? diasEntre(hoy(), fecha) < 0 : false;

    const respuesta: Paso =
      c.estado === 'ACEPTADA' ? { titulo: 'Aceptada', detalle: 'El cliente confirmó el evento.', estado: 'ok' }
      : c.estado === 'RECHAZADA' ? { titulo: 'Rechazada', detalle: 'El cliente no siguió adelante.', estado: 'ko' }
      : c.estado === 'ENVIADA' ? { titulo: 'Esperando respuesta', detalle: 'Marca lo que te diga el cliente.', estado: 'actual' }
      : { titulo: 'Respuesta del cliente', detalle: 'Después de enviarla.', estado: 'pendiente' };

    return [
      { titulo: 'Creada', detalle: c.numeroCotizacion, estado: 'hecho' },
      enviada
        ? { titulo: 'Enviada al cliente', detalle: 'El PDF ya salió.', estado: 'hecho' }
        : { titulo: 'Borrador', detalle: 'Aún no se la enviaste al cliente.', estado: 'actual' },
      respuesta,
      {
        titulo: c.estado === 'RECHAZADA' ? 'Evento (no confirmado)' : 'Evento',
        detalle: `${this.larga(c.fechaEvento)} · ${relativo(c.fechaEvento)}`,
        estado: c.estado === 'ACEPTADA' && pasoEvento ? 'hecho' : 'pendiente',
      },
    ];
  }

  tel(t: string): string { return telefonoLegible(t); }
  larga(iso: string): string { return fechaLarga(iso, 'auto'); }
  rel(iso: string): string { return relativo(iso); }
}
