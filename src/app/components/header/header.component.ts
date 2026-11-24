import {
  AfterViewInit,
  Component,
  ElementRef,
  HostListener,
  Input,
  NgZone,
  OnDestroy,
  PLATFORM_ID,
  ViewChild,
  inject,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { SheetDirective } from '../../shared/ui/sheet.directive';

/** Pestaña activa de la pantalla anterior: la lente de la tab bar se desliza desde ahí. */
let ultimoIndice = -1;

interface Pestana {
  ruta: string;
  label: string;
  icono: 'nueva' | 'historial' | 'productos' | 'reportes';
}

/**
 * Barra de navegación + tab bar.
 *
 * Móvil: barra superior translúcida (logo o botón atrás, título compacto que aparece
 * al hacer scroll, avatar → hoja de cuenta) y una tab bar flotante abajo que se
 * esconde al bajar y vuelve al subir. Desktop (≥768px): barra superior con un
 * segmented control de secciones y la sesión a la derecha.
 */
@Component({
  selector: 'app-header',
  imports: [RouterLink, RouterLinkActive, SheetDirective],
  templateUrl: './header.component.html',
  styleUrl: './header.component.css'
})
export class HeaderComponent implements AfterViewInit, OnDestroy {

  private auth = inject(AuthService);
  private router = inject(Router);
  private platformId = inject(PLATFORM_ID);
  private zone = inject(NgZone);

  /** Título compacto que aparece en la barra cuando el título grande sale de pantalla. */
  @Input() titulo = '';
  /** Si se indica, la barra muestra «‹ volverLabel» en lugar del logo. */
  @Input() volverA: string | null = null;
  @Input() volverLabel = 'Atrás';

  @ViewChild('barra') barra?: ElementRef<HTMLElement>;
  @ViewChild('tabs') tabs?: ElementRef<HTMLElement>;
  @ViewChild('seg') seg?: ElementRef<HTMLElement>;

  /** Username en sesión (reactivo), para mostrarlo en la barra. */
  readonly usuario = this.auth.usuario;

  /** true si la sesión es de modo invitado, para rotular la barra. */
  readonly esInvitado = this.auth.esInvitado;

  readonly pestanas: Pestana[] = [
    { ruta: '/cotizacion', label: 'Nueva',     icono: 'nueva' },
    { ruta: '/historial',  label: 'Historial', icono: 'historial' },
    { ruta: '/productos',  label: 'Productos', icono: 'productos' },
    { ruta: '/reportes',   label: 'Reportes',  icono: 'reportes' },
  ];

  /** Hoja de cuenta (móvil). */
  menuAbierto = false;

  /** Índice de la sección actual (para la lente de la tab bar y el segmented de desktop). */
  readonly indiceActivo = this.calcularIndice();

  private quitarScroll?: () => void;

  get inicial(): string {
    const u = this.usuario();
    return u ? u.trim().charAt(0).toUpperCase() : '·';
  }

  ngAfterViewInit(): void {
    if (!isPlatformBrowser(this.platformId)) return;

    const raiz = document.documentElement;
    raiz.classList.remove('chrome-min');
    const reducido = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ultimoY = window.scrollY;

    // Fuera de la zona de Angular: solo se tocan clases, no hay que detectar cambios.
    const alScroll = () => {
      const y = Math.max(0, window.scrollY);
      const barra = this.barra?.nativeElement;
      barra?.classList.toggle('is-scrolled', y > 2);
      barra?.classList.toggle('show-title', y > 44);

      const dy = y - ultimoY;
      if (Math.abs(dy) < 8) return;
      const alFinal = window.innerHeight + y >= raiz.scrollHeight - 24;
      raiz.classList.toggle('chrome-min', dy > 0 && y > 120 && !alFinal && !reducido.matches);
      ultimoY = y;
    };

    this.zone.runOutsideAngular(() => window.addEventListener('scroll', alScroll, { passive: true }));
    this.quitarScroll = () => window.removeEventListener('scroll', alScroll);
    alScroll();

    this.deslizarLente(reducido.matches);
  }

  /**
   * Cada pantalla crea su propia barra: para que la lente no "salte", arranca en la
   * pestaña anterior y se desliza con muelle hasta la actual (solo presentación).
   */
  private deslizarLente(reducido: boolean): void {
    const desde = ultimoIndice;
    ultimoIndice = this.indiceActivo;
    if (reducido || desde < 0 || this.indiceActivo < 0 || desde === this.indiceActivo) return;

    const barras = [this.tabs?.nativeElement, this.seg?.nativeElement]
      .filter((b): b is HTMLElement => !!b);
    barras.forEach(b => {
      b.classList.add('lens-instant');
      b.style.setProperty('--i', String(desde));
    });
    // Un frame en la pestaña anterior y luego, con transición, a la actual.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      barras.forEach(b => {
        b.classList.remove('lens-instant');
        b.style.setProperty('--i', String(this.indiceActivo));
      });
    }));
  }

  private calcularIndice(): number {
    const url = this.router.url.split(/[?#]/)[0];
    return this.pestanas.findIndex(p => url === p.ruta || url.startsWith(p.ruta + '/'));
  }

  ngOnDestroy(): void {
    this.quitarScroll?.();
    if (isPlatformBrowser(this.platformId)) {
      document.documentElement.classList.remove('chrome-min');
    }
  }

  toggleMenu(): void {
    this.menuAbierto = !this.menuAbierto;
  }

  cerrarMenu(): void {
    this.menuAbierto = false;
  }

  cerrarSesion(): void {
    this.cerrarMenu();
    this.auth.logout();
    this.router.navigate(['/login']);
  }

  /** Cierra la hoja de cuenta cuando la ventana pasa a tamaño desktop. */
  @HostListener('window:resize')
  onResize(): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }
    if (window.innerWidth >= 768 && this.menuAbierto) {
      this.menuAbierto = false;
    }
  }
}
