import { PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../core/services/auth.service';

/**
 * Protege rutas que requieren sesión.
 *
 * SSR: en el servidor devuelve `true` — el token vive en localStorage (solo navegador),
 * así que si el guard corriera en prerender no hallaría token y "quemaría" un redirect a
 * /login en el HTML. Al hidratar en el cliente, el guard vuelve a correr y sí redirige.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const platformId = inject(PLATFORM_ID);
  if (!isPlatformBrowser(platformId)) {
    return true;
  }

  const auth = inject(AuthService);
  const router = inject(Router);

  // Se recuerda adónde iba (un enlace directo a un reporte o una cotización) para volver ahí
  // después de entrar. La agenda es el destino por defecto: no hace falta anotarla.
  const volver = state.url && state.url !== '/historial' ? { volver: state.url } : {};
  return auth.isAuthenticated() ? true : router.createUrlTree(['/login'], { queryParams: volver });
};

/** /login con la sesión abierta (p. ej. al volver con Atrás) lleva directo a la agenda. */
export const sinSesionGuard: CanActivateFn = () => {
  if (!isPlatformBrowser(inject(PLATFORM_ID))) return true;
  const auth = inject(AuthService);
  return auth.isAuthenticated() ? inject(Router).createUrlTree(['/historial']) : true;
};
