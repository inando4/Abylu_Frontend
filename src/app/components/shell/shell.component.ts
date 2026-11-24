import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  NgZone,
  OnInit,
  PLATFORM_ID,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { SheetDirective } from '../../shared/ui/sheet.directive';

/**
 * Estructura de app nativa (iOS / iPadOS):
 *
 * - Móvil (<1024 px): tab bar flotante abajo — Agenda · Productos · [Cotizar] ·
 *   Reportes · Cuenta. Cotizar es la acción central, al alcance del pulgar.
 *   La cuenta abre un sheet. En el compositor la tab bar se retira y su sitio lo
 *   ocupa la barra de acción de la cotización (total + generar).
 * - Desktop (≥1024 px): barra lateral fija con «Nueva cotización», las secciones
 *   y la cuenta abajo; el contenido vive a su derecha.
 *
 * Cambiar de pestaña no anima nada: se hace decenas de veces al día.
 */
@Component({
  selector: 'app-shell',
  imports: [RouterLink, RouterLinkActive, SheetDirective],
  templateUrl: './shell.component.html',
  styleUrl: './shell.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShellComponent implements OnInit {

  private auth = inject(AuthService);
  private router = inject(Router);
  private zone = inject(NgZone);
  private destroyRef = inject(DestroyRef);
  private browser = isPlatformBrowser(inject(PLATFORM_ID));

  /** URL actual (sin query) — la pasa AppComponent. */
  readonly url = input('');

  readonly usuario = this.auth.usuario;
  readonly esInvitado = this.auth.esInvitado;

  readonly inicial = computed(() => {
    const u = this.usuario();
    return u ? u.trim().charAt(0).toUpperCase() : '·';
  });

  /** En el compositor la tab bar cede su sitio a la barra de acción. */
  readonly enCompositor = computed(() => this.url().startsWith('/cotizacion'));

  readonly cuentaAbierta = signal(false);

  ngOnInit(): void {
    if (!this.browser) return;
    // La tab bar se minimiza al bajar y vuelve al subir (solo clases, fuera de Angular).
    const raiz = document.documentElement;
    const reducido = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ultimoY = window.scrollY;
    const alScroll = () => {
      const y = Math.max(0, window.scrollY);
      const dy = y - ultimoY;
      if (Math.abs(dy) < 8) return;
      const alFinal = window.innerHeight + y >= raiz.scrollHeight - 24;
      raiz.classList.toggle('chrome-min', dy > 0 && y > 140 && !alFinal && !reducido.matches);
      ultimoY = y;
    };
    this.zone.runOutsideAngular(() => window.addEventListener('scroll', alScroll, { passive: true }));
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('scroll', alScroll);
      raiz.classList.remove('chrome-min');
    });
  }

  abrirCuenta(): void {
    this.cuentaAbierta.set(true);
  }

  cerrarCuenta(): void {
    this.cuentaAbierta.set(false);
  }

  cerrarSesion(): void {
    this.cerrarCuenta();
    this.auth.logout();
    this.router.navigate(['/login']);
  }

  /** La hoja de cuenta es solo de móvil: se cierra si la ventana pasa a desktop. */
  @HostListener('window:resize')
  onResize(): void {
    if (this.browser && window.innerWidth >= 1024 && this.cuentaAbierta()) {
      this.cuentaAbierta.set(false);
    }
  }
}
