import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router } from '@angular/router';
import { EMPTY, TimeoutError, catchError, throwError, timeout } from 'rxjs';
import { AuthService } from '../services/auth.service';

/**
 * Adjunta el JWT a cada request saliente y reacciona a los 401.
 *
 * SSR: solo actúa en el navegador. En el servidor no hay token (localStorage no existe),
 * así que la request sale tal cual — nunca se intenta leer storage en prerender.
 *
 * Ante un 401 (token ausente/expirado/ inválido) limpia la sesión y manda a /login.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const platformId = inject(PLATFORM_ID);
  const auth = inject(AuthService);
  const router = inject(Router);

  if (!isPlatformBrowser(platformId)) {
    return next(req);
  }

  const token = auth.token;
  const request = token
    ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
    : req;

  // Una petición que nunca responde (servidor colgado) dejaba «Cargando…», «Entrando…» o
  // «Guardando…» para siempre (QA 28: en un envío no se podía ni cancelar). Se da por fallida como
  // sin conexión y cada pantalla ofrece su «Reintentar». Las lecturas a los 20 s; un guardado
  // lento sí puede estar ocurriendo (o el servidor despertando: el primer envío tras un rato
  // tarda), así que espera un minuto, y el PDF (hasta medio minuto) dos.
  const esDocumento = /\/(pdf|docx)(\?|$)/.test(req.url);
  const tope = esDocumento ? 120_000 : req.method === 'GET' ? 20_000 : 60_000;
  const respuesta$ = next(request).pipe(
    timeout(tope),
    catchError(e => throwError(() => e instanceof TimeoutError
      ? new HttpErrorResponse({ status: 0, statusText: 'Timeout', url: req.urlWithParams })
      : e)),
  );

  return respuesta$.pipe(
    catchError((error: HttpErrorResponse) => {
      // No redirigir si el 401 viene del propio login (credenciales incorrectas).
      const esLogin = req.url.includes('/auth/login');
      if (error.status === 401 && !esLogin) {
        // Se dice por qué se sale y, al volver a entrar, se regresa a la pantalla en la que estaba
        // (o a la que se iba), como con un enlace directo.
        const nav = router.getCurrentNavigation();
        const url = (nav?.finalUrl ?? nav?.extractedUrl)?.toString() ?? router.url;
        const yaEnLogin = url.startsWith('/login');
        // El invitado no puede «seguir donde estaba»: volver a entrar reinicia la demo (QA 26).
        const eraInvitado = auth.esInvitado();
        auth.logout();
        if (!yaEnLogin) {
          router.navigate(['/login'], {
            queryParams: {
              sesion: eraInvitado ? 'caducada-invitado' : 'caducada',
              ...(url && url !== '/historial' && url !== '/' ? { volver: url } : {}),
            },
          });
          // La pantalla se va: si recibiera el error, anunciaría «No se pudieron cargar…» justo
          // antes de «Tu sesión caducó» (lector de pantalla, QA 19). Lo escrito lo guarda el
          // cotizador al salir, no su manejador de error.
          return EMPTY;
        }
      }
      return throwError(() => error);
    }),
  );
};
