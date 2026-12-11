import { Component, OnDestroy, OnInit, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router } from '@angular/router';

/**
 * Splash Screen — pantalla de lanzamiento estilo app nativa (Propuesta C).
 *
 * Timeline (corta: es una bienvenida, no una espera):
 *   t=0.05s  → `started`: el logo se materializa (opacidad + escala + desenfoque)
 *   t=0.38s  → aparece la frase
 *   t=0.50s  → cápsula de progreso (lineal hasta el final)
 *   t=0.65s  → firma "By N4ND0"
 *   t=2.00s  → `fadeOut`: fundido global
 *   t=2.40s  → navegación a la agenda
 *
 * Solo se ve una vez por sesión del navegador: al volver a la raíz se entra directo.
 * Tocar la pantalla (o cualquier tecla) la salta. Reemplaza la URL para que
 * Atrás no vuelva a la bienvenida.
 */
@Component({
  selector: 'app-splash',
  templateUrl: './splash.component.html',
  styleUrl: './splash.component.css',
  host: { '(document:keydown)': 'saltar()' },
})
export class SplashComponent implements OnInit, OnDestroy {

  private router = inject(Router);
  private platformId = inject(PLATFORM_ID);
  private timers: ReturnType<typeof setTimeout>[] = [];
  private salio = false;

  started = false;
  fadeOut = false;

  ngOnInit(): void {
    if (this.yaVista()) { this.salir(); return; }

    // Activar las animaciones (un tick después para garantizar el reflow inicial)
    this.timers.push(setTimeout(() => this.started = true, 50));

    // Fundido global antes de navegar, con tiempo para leer la firma. Con «reducir
    // movimiento» la bienvenida es breve: sin animación, no hay nada que esperar.
    const reducido = isPlatformBrowser(this.platformId)
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.timers.push(setTimeout(() => this.fadeOut = true, reducido ? 700 : 2000));

    this.timers.push(setTimeout(() => this.salir(), reducido ? 900 : 2400));
  }

  ngOnDestroy(): void {
    this.timers.forEach(clearTimeout);
  }

  /** Tocar o pulsar una tecla: fundido corto y a la app. */
  saltar(): void {
    if (this.salio || this.fadeOut) return;
    this.fadeOut = true;
    this.timers.push(setTimeout(() => this.salir(), 220));
  }

  /** La bienvenida se ve una vez al día en el dispositivo (y nunca dos veces en la misma pestaña). */
  private yaVista(): boolean {
    if (!isPlatformBrowser(this.platformId)) return false;
    try {
      const hoy = new Date().toDateString();
      if (sessionStorage.getItem('abylu.splash') === '1' || localStorage.getItem('abylu.splash.dia') === hoy) return true;
      sessionStorage.setItem('abylu.splash', '1');
      localStorage.setItem('abylu.splash.dia', hoy);
    } catch { /* sin almacenamiento: se muestra siempre */ }
    return false;
  }

  private salir(): void {
    if (this.salio) return;
    this.salio = true;
    this.router.navigate(['/historial'], { replaceUrl: true });
  }
}
