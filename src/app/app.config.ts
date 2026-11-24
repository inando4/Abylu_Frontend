import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { provideRouter, withInMemoryScrolling } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { routes } from './app.routes';
import { authInterceptor } from './core/interceptors/auth.interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    // Cada navegación arranca arriba (como al entrar a una pantalla nueva en iOS).
    provideRouter(routes, withInMemoryScrolling({ scrollPositionRestoration: 'top' })),
    // withInterceptors registra el authInterceptor: adjunta el JWT y captura los 401.
    provideHttpClient(withInterceptors([authInterceptor])),
  ]
};
