import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { routes } from './app.routes';
import { authInterceptor } from './core/interceptors/auth.interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    // El scroll al cambiar de pantalla lo maneja AppComponent (ver «Scroll arriba»): el
    // withInMemoryScrolling del router también subía al tope al cerrar cualquier sheet.
    provideRouter(routes),
    // withInterceptors registra el authInterceptor: adjunta el JWT y captura los 401.
    provideHttpClient(withInterceptors([authInterceptor])),
  ]
};
