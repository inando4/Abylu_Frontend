import { Component, OnInit, OnDestroy, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { HeaderComponent } from '../../components/header/header.component';
import { CotizacionService } from '../../core/services';
import { CotizacionSummaryResponse, PageResponse } from '../../shared/models';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';

@Component({
  selector: 'app-historial',
  imports: [CommonModule, HeaderComponent],
  templateUrl: './historial.component.html',
  styleUrl: './historial.component.css'
})
export class HistorialComponent implements OnInit, OnDestroy {

  private cotizacionService = inject(CotizacionService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);

  pagina: PageResponse<CotizacionSummaryResponse> | null = null;
  telefonoBusqueda = '';
  cargando = false;
  error = '';

  private busqueda$ = new Subject<string>();
  private busquedaSub!: Subscription;

  ngOnInit(): void {
    this.busquedaSub = this.busqueda$.pipe(
      debounceTime(300),
      distinctUntilChanged()
    ).subscribe(telefono => {
      this.telefonoBusqueda = telefono;
      this.cargarCotizaciones(0);
    });

    // ?telefono=987654321 → llega desde "Clientes que repiten" en /reportes.
    // Se siembra la búsqueda antes de la primera carga para no pedir dos veces.
    const telefono = this.route.snapshot.queryParamMap.get('telefono');
    if (telefono) {
      this.telefonoBusqueda = telefono;
    }

    this.cargarCotizaciones(0);
  }

  ngOnDestroy(): void {
    this.busquedaSub?.unsubscribe();
  }

  onBusquedaCambiada(event: Event): void {
    const valor = (event.target as HTMLInputElement).value;
    this.busqueda$.next(valor);
  }

  cargarCotizaciones(page: number): void {
    this.cargando = true;
    this.error = '';

    const telefono = this.telefonoBusqueda.trim() || undefined;

    this.cotizacionService.listar(telefono, page).subscribe({
      next: (data) => {
        this.pagina = data;
        this.cargando = false;
      },
      error: () => {
        this.error = 'No se pudieron cargar las cotizaciones. ¿Está corriendo el backend?';
        this.cargando = false;
      }
    });
  }

  paginaAnterior(): void {
    if (this.pagina && !this.pagina.first) {
      this.cargarCotizaciones(this.pagina.number - 1);
    }
  }

  paginaSiguiente(): void {
    if (this.pagina && !this.pagina.last) {
      this.cargarCotizaciones(this.pagina.number + 1);
    }
  }

  verDetalle(id: number): void {
    this.router.navigate(['/historial', id]);
  }

  /** Emoji del tipo de evento para el avatar de la fila (solo presentación). */
  emojiTipo(tipo: string | null | undefined): string {
    const t = (tipo ?? '').toLowerCase();
    if (t.includes('cumple')) return '🎂';
    if (t.includes('matrimonio') || t.includes('boda')) return '💍';
    if (t.includes('corporativo')) return '🏢';
    if (t.includes('baby')) return '🍼';
    if (t.includes('quince')) return '👑';
    if (t.includes('otro')) return '✨';
    return '🗓️';
  }

  formatearFecha(fechaIso: string): string {
    if (!fechaIso) return '';
    const fecha = new Date(fechaIso);
    return fecha.toLocaleDateString('es-PE', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }
}
