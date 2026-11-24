import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { HeaderComponent } from '../../components/header/header.component';
import { SheetDirective } from '../../shared/ui/sheet.directive';
import { EventoIconoComponent } from '../../shared/ui/evento-icono.component';
import { CotizacionService } from '../../core/services';
import { CotizacionResponse, EstadoCotizacion } from '../../shared/models';

@Component({
  selector: 'app-detalle-cotizacion',
  imports: [CommonModule, HeaderComponent, SheetDirective, EventoIconoComponent],
  templateUrl: './detalle-cotizacion.component.html',
  styleUrl: './detalle-cotizacion.component.css'
})
export class DetalleCotizacionComponent implements OnInit {

  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private cotizacionService = inject(CotizacionService);

  cotizacion: CotizacionResponse | null = null;
  cargando = true;
  error = '';
  cambiandoEstado = false;
  confirmPdfOpen = false;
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

  /** Abre el diálogo de confirmación antes de descargar el PDF. */
  descargarPdf(): void {
    if (!this.cotizacion || this.descargandoPdf) return;
    this.error = '';
    this.confirmPdfOpen = true;
  }

  cerrarConfirmacionPdf(): void {
    if (this.descargandoPdf) return;
    this.confirmPdfOpen = false;
  }

  confirmarDescargaPdf(): void {
    if (!this.cotizacion || this.descargandoPdf) return;

    this.descargandoPdf = true;
    this.cotizacionService.descargarPdf(this.cotizacion.id).subscribe({
      next: (blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Cotizacion-${this.cotizacion!.numeroCotizacion}.pdf`;
        a.click();
        window.URL.revokeObjectURL(url);
        this.descargandoPdf = false;
        this.confirmPdfOpen = false;
      },
      error: () => {
        this.error = 'No se pudo descargar el PDF.';
        this.descargandoPdf = false;
        this.confirmPdfOpen = false;
      }
    });
  }

  /** Paso de la línea de vida (Borrador → Enviada → Aceptada/Rechazada), para el indicador visual. */
  get pasoEstado(): number {
    switch (this.cotizacion?.estado) {
      case 'ENVIADA': return 1;
      case 'ACEPTADA':
      case 'RECHAZADA': return 2;
      default: return 0;
    }
  }

  editar(): void {
    if (!this.cotizacion) return;
    this.router.navigate(['/cotizacion', this.cotizacion.id]);
  }

  volver(): void {
    this.router.navigate(['/historial']);
  }

  formatearFecha(fechaIso: string): string {
    if (!fechaIso) return '';
    const fecha = new Date(fechaIso);
    return fecha.toLocaleDateString('es-PE', {
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    });
  }
}
