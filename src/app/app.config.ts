import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { RouteReuseStrategy, provideRouter, withRouterConfig } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { routes } from './app.routes';
import { authInterceptor } from './core/interceptors/auth.interceptor';
import { ReusoPorId } from './core/routing/reuso-por-id';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    // El scroll al cambiar de pantalla lo maneja AppComponent (ver «Scroll arriba»): el
    // withInMemoryScrolling del router también subía al tope al cerrar cualquier sheet.
    // Una pantalla que no se puede abrir (sin conexión) ya la explica AppComponent con su toast:
    // la navegación se da por fallida sin promesa rechazada ni «ERROR» en consola (QA 20).
    provideRouter(routes, withRouterConfig({ resolveNavigationPromiseOnError: true })),
    // withInterceptors registra el authInterceptor: adjunta el JWT y captura los 401.
    provideHttpClient(withInterceptors([authInterceptor])),
    // Editar otra cotización (Atrás/Adelante entre dos ediciones) crea la pantalla de nuevo.
    { provide: RouteReuseStrategy, useClass: ReusoPorId },
  ]
};
