import { rescatarFoco } from '../../shared/ui/foco';
import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthService } from '../../core/services/auth.service';

/**
 * Pantalla de inicio de sesión. Ruta pública `/login`.
 *
 * Al autenticar correctamente navega a la agenda (/historial), reemplazando /login en el
 * historial para que Atrás no vuelva al formulario de acceso. Los errores 401 (credenciales
 * incorrectas) se muestran en un banner; el interceptor NO redirige en este caso
 * porque la URL es /auth/login.
 */
@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule],
  templateUrl: './login.component.html',
  styleUrl: './login.component.css',
})
export class LoginComponent {

  private fb = inject(FormBuilder);
  private auth = inject(AuthService);
  private router = inject(Router);

  cargando = signal(false);
  error = signal<string | null>(null);

  /** Se llegó aquí porque la sesión caducó (401): se explica en vez de expulsar sin más. */
  private readonly motivoSalida = this.router.parseUrl(this.router.url).queryParams['sesion'];
  readonly sesionCaducada = this.motivoSalida === 'caducada' || this.motivoSalida === 'caducada-invitado';
  /** La sesión que caducó era de invitado: al volver a entrar la demo empieza de cero (QA 26). */
  readonly caducoInvitado = this.motivoSalida === 'caducada-invitado';
  mostrarPassword = signal(false);

  form = this.fb.nonNullable.group({
    username: ['', Validators.required],
    password: ['', Validators.required],
  });

  /** Se intentó entrar: recién ahí se marcan los campos vacíos (tabular hasta «invitado» no regaña). */
  intentado = signal(false);

  /** Qué botón está entrando (el spinner va en ese, no en el otro). */
  entrandoComo = signal<'cuenta' | 'invitado' | null>(null);

  private fallo(mensaje: string, foco: string): void {
    this.cargando.set(false);
    this.entrandoComo.set(null);
    this.error.set(mensaje);
    // El botón estuvo deshabilitado mientras esperaba: el foco vuelve a él (no queda en <body>).
    rescatarFoco(foco);
  }

  enviar(): void {
    this.intentado.set(true);
    if (this.form.invalid || this.cargando()) {
      this.form.markAllAsTouched();
      const primero = this.form.controls.username.invalid ? 'username' : 'password';
      if (this.form.invalid) setTimeout(() => document.getElementById(primero)?.focus());
      return;
    }

    this.cargando.set(true);
    this.entrandoComo.set('cuenta');
    this.error.set(null);

    this.auth.login(this.form.getRawValue()).subscribe({
      next: () => this.router.navigateByUrl(this.destino(), { replaceUrl: true }),
      error: (err: HttpErrorResponse) => {
        this.fallo(
          err.status === 401
            ? 'Usuario o contraseña incorrectos.'
            : err.status === 0
              ? 'No hay conexión con el servidor. Revisa tu internet e inténtalo de nuevo.'
              : 'No se pudo iniciar sesión. Inténtalo de nuevo.',
          '[data-testid="btn-entrar"]',
        );
      },
    });
  }

  /** Tras entrar: la pantalla que se pidió con un enlace directo (solo rutas internas) o la agenda. */
  private destino(invitado = false): string {
    const volver = this.router.parseUrl(this.router.url).queryParams['volver'];
    const valido = typeof volver === 'string' && volver.startsWith('/') && !volver.startsWith('//') && !volver.startsWith('/login');
    // Entrar como invitado reinicia los datos de prueba: una cotización concreta del enlace ya no
    // existe y se abría con error (QA 22). Se conserva la sección, no el registro.
    if (valido && invitado && /\/\d+(?:[/?#]|$)/.test(volver)) return '/' + volver.split('/')[1].split(/[?#]/)[0];
    return valido ? volver : '/historial';
  }

  /** Muestra u oculta la contraseña en el campo correspondiente. */
  togglePassword(): void {
    this.mostrarPassword.update(v => !v);
  }

  /** Entra como invitado (modo demo), sin credenciales. */
  entrarComoInvitado(): void {
    if (this.cargando()) {
      return;
    }

    this.cargando.set(true);
    this.entrandoComo.set('invitado');
    this.error.set(null);

    this.auth.guestLogin().subscribe({
      next: () => this.router.navigateByUrl(this.destino(true), { replaceUrl: true }),
      error: (err: HttpErrorResponse) => this.fallo(
        err?.status === 0
          ? 'No hay conexión con el servidor. Revisa tu internet e inténtalo de nuevo.'
          : 'No se pudo entrar como invitado. Inténtalo de nuevo.',
        '[data-testid="btn-invitado"]',
      ),
    });
  }
}
