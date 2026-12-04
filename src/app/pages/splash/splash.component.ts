import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Router } from '@angular/router';

/**
 * Splash Screen — pantalla de lanzamiento estilo app nativa (Propuesta C).
 *
 * Timeline:
 *   t=0.05s  → `started`: el logo se materializa (opacidad + escala + desenfoque)
 *   t=0.65s  → aparece la frase
 *   t=0.90s  → cápsula de progreso (lineal hasta el final)
 *   t=1.10s  → firma "By N4ND0"
 *   t=3.70s  → `fadeOut`: fundido global
 *   t=4.20s  → navegación a la agenda
 *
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
  private timers: ReturnType<typeof setTimeout>[] = [];
  private salio = false;

  started = false;
  fadeOut = false;

  ngOnInit(): void {
    // Activar las animaciones (un tick después para garantizar el reflow inicial)
    this.timers.push(setTimeout(() => this.started = true, 50));

    // Fade-out global antes de navegar (con 1.5s extra para que el usuario lea la firma)
    this.timers.push(setTimeout(() => this.fadeOut = true, 3700));

    this.timers.push(setTimeout(() => this.salir(), 4200));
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

  private salir(): void {
    if (this.salio) return;
    this.salio = true;
    this.router.navigate(['/historial'], { replaceUrl: true });
  }
}
