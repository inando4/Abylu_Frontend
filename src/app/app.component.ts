import { Component, inject } from '@angular/core';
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

  get conShell(): boolean {
    const u = this.url();
    return u !== '' && !SIN_SHELL.includes(u);
  }
}
