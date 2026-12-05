import { Component, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { ShellComponent } from './components/shell/shell.component';
import { ToastHostComponent } from './shared/ui/toast-host.component';
import { ConfirmHostComponent } from './shared/ui/confirm-host.component';

/** Rutas sin estructura de app (pantallas públicas). */
const SIN_SHELL = ['/', '/login'];

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, ShellComponent, ToastHostComponent, ConfirmHostComponent],
  templateUrl: './app.component.html'
})
export class AppComponent {
  private router = inject(Router);

  /** URL actual sin query ni fragmento. */
  readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map(e => e.urlAfterRedirects.split(/[?#]/)[0]),
    ),
    { initialValue: '' },
  );

  constructor() {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
    // Scroll arriba: cada pantalla nueva arranca arriba (como en iOS). Solo con un cambio
    // real de pantalla (NavigationEnd). Abrir y cerrar un sheet usa entradas del historial
    // con la misma URL: el router las ignora (NavigationSkipped) y la página no se mueve.
    // Con withInMemoryScrolling({ scrollPositionRestoration: 'top' }) esas también
    // subían al tope, y al cerrar el catálogo o una confirmación se perdía el sitio.
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe(() => setTimeout(() => window.scrollTo(0, 0)));
  }

  /** Enlace «Saltar al contenido»: lleva el foco a la pantalla sin pasar por la navegación. */
  saltarAlContenido(event: Event): void {
    event.preventDefault();
    const main = document.getElementById('contenido');
    const destino = main?.querySelector<HTMLElement>('h1') ?? main;
    destino?.setAttribute('tabindex', '-1');
    destino?.focus();
  }

  get conShell(): boolean {
    const u = this.url();
    return u !== '' && !SIN_SHELL.includes(u);
  }
}
