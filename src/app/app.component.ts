import { Component, PLATFORM_ID, inject } from '@angular/core';
import { Location, isPlatformBrowser } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationError, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { ShellComponent } from './components/shell/shell.component';
import { ToastHostComponent } from './shared/ui/toast-host.component';
import { ConfirmHostComponent } from './shared/ui/confirm-host.component';
import { ToastService } from './shared/ui/toast.service';
import { instalarComaDecimal } from './shared/ui/coma-decimal';

/** Rutas sin estructura de app (pantallas públicas). */
const SIN_SHELL = ['/', '/login'];

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, ShellComponent, ToastHostComponent, ConfirmHostComponent],
  templateUrl: './app.component.html'
})
export class AppComponent {
  private router = inject(Router);
  private ubicacion = inject(Location);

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
    instalarComaDecimal();
    // Scroll arriba: cada pantalla nueva arranca arriba (como en iOS). Solo con un cambio
    // real de pantalla (NavigationEnd). Abrir y cerrar un sheet usa entradas del historial
    // con la misma URL: el router las ignora (NavigationSkipped) y la página no se mueve.
    // Con withInMemoryScrolling({ scrollPositionRestoration: 'top' }) esas también
    // subían al tope, y al cerrar el catálogo o una confirmación se perdía el sitio.
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe(e => {
        setTimeout(() => window.scrollTo(0, 0));
        if (e.id > 1) this.enfocarPantalla();
      });
    // Sin conexión, la pantalla pedida (se carga aparte) no llega: el menú «no hacía nada».
    // Se avisa y se ofrece reintentar cuando vuelva la red. El navegador recuerda el módulo que
    // falló y no lo vuelve a pedir: con red, la pantalla se abre cargando la página de nuevo.
    const toast = inject(ToastService);
    // Pegar un texto más largo que el campo lo corta sin decirlo (maxlength): se avisa de cuánto
    // quedó fuera, para que no se guarde una nota a medias creyendo que entró entera.
    document.addEventListener('paste', (ev: ClipboardEvent) => {
      const campo = ev.target;
      if (!(campo instanceof HTMLTextAreaElement || (campo instanceof HTMLInputElement && campo.type === 'text'))) return;
      if (campo.maxLength <= 0) return;
      const pegado = ev.clipboardData?.getData('text') ?? '';
      const seleccion = (campo.selectionEnd ?? 0) - (campo.selectionStart ?? 0);
      const fuera = campo.value.length - seleccion + pegado.length - campo.maxLength;
      if (fuera <= 0) return;
      setTimeout(() => toast.mostrar(
        `Se pegó solo una parte: el campo admite ${campo.maxLength.toLocaleString('en-US')} caracteres y quedaron fuera ${fuera.toLocaleString('en-US')}. Revisa el final del texto.`,
        'error', 8000));
    }, true);
    this.router.events
      .pipe(filter((e): e is NavigationError => e instanceof NavigationError))
      .subscribe(e => {
        const msg = String((e.error as Error | undefined)?.message ?? e.error ?? '');
        if (!/dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(msg)) return;
        // El módulo que falló (o la raíz) dice si el servidor ya responde.
        const sonda = msg.match(/https?:\/\/\S+?\.js/)?.[0] ?? document.baseURI;
        const avisar = () => toast.mostrar(navigator.onLine === false
          ? 'Sin conexión: no se pudo abrir esa pantalla.'
          : 'No se pudo abrir esa pantalla. Revisa tu conexión e inténtalo de nuevo.', 'error', 8000,
          { etiqueta: 'Reintentar', ejecutar: () => this.abrirDeNuevo(e.url, sonda, avisar, true) });
        this.abrirDeNuevo(e.url, sonda, avisar, false);
      });
  }

  /**
   * Abre la pantalla cargando la página de nuevo (el módulo que falló no se vuelve a pedir sin
   * recargar). Solo una vez por pantalla en poco tiempo: si vuelve a fallar, se avisa.
   */
  private abrirDeNuevo(url: string, sonda: string, avisar: () => void, aPedido: boolean): void {
    if (navigator.onLine === false) { avisar(); return; }
    fetch(sonda, { method: 'HEAD', cache: 'no-store' }).then(
      () => { if (!this.recargarUnaVez(url, aPedido)) avisar(); },
      () => avisar(),
    );
  }

  private recargarUnaVez(ruta: string, aPedido: boolean): boolean {
    // La ruta del router no lleva la base (en GitHub Pages, /Abylu_Frontend/): se le añade.
    const url = this.ubicacion.prepareExternalUrl(ruta);
    if (aPedido) { location.assign(url); return true; }
    try {
      const clave = 'abylu_recarga_pantalla';
      const antes = JSON.parse(sessionStorage.getItem(clave) ?? 'null') as { url: string; t: number } | null;
      if (antes && antes.url === url && Date.now() - antes.t < 20000) return false;
      sessionStorage.setItem(clave, JSON.stringify({ url, t: Date.now() }));
    } catch {
      return false;
    }
    location.assign(url);
    return true;
  }

  /**
   * Tras cambiar de pantalla (sobre todo cuando se espera al servidor: entrar, guardar), el foco
   * no se queda en <body>: pasa al título de la pantalla nueva. Si la pantalla aún carga su
   * título, se reintenta un poco más tarde. Si algo ya tiene el foco, no se toca.
   */
  private navFoco = 0;
  private enfocarPantalla(intento = 0, nav = ++this.navFoco): void {
    setTimeout(() => {
      if (nav !== this.navFoco) return;
      const a = document.activeElement as HTMLElement | null;
      const perdido = !a || a === document.body || !a.isConnected;
      if (!perdido) return;
      const titulo = [...document.querySelectorAll<HTMLElement>('#contenido h1, main h1, h1')]
        .find(h => h.getClientRects().length > 0 && !h.closest('[aria-hidden="true"], [inert]'));
      if (!titulo) {
        // La pantalla puede tardar en traer sus datos (con red lenta, el detalle tras guardar): se
        // espera lo que tarda una lectura en darse por fallida (20 s), no 1,3 s (QA 39).
        if (intento < 66) this.enfocarPantalla(intento + 1, nav);
        return;
      }
      if (!titulo.hasAttribute('tabindex')) titulo.setAttribute('tabindex', '-1');
      titulo.focus({ preventScroll: true });
    }, intento === 0 ? 120 : 300);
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
