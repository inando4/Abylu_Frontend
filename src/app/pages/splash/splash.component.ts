import { Component, OnInit, inject } from '@angular/core';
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
 *   t=4.20s  → navegación a /cotizacion
 */
@Component({
  selector: 'app-splash',
  templateUrl: './splash.component.html',
  styleUrl: './splash.component.css'
})
export class SplashComponent implements OnInit {

  private router = inject(Router);

  started = false;
  fadeOut = false;

  ngOnInit(): void {
    // Activar las animaciones (un tick después para garantizar el reflow inicial)
    setTimeout(() => this.started = true, 50);

    // Fade-out global antes de navegar (con 1.5s extra para que el usuario lea la firma)
    setTimeout(() => this.fadeOut = true, 3700);

    // Navegar a la cotización tras el fade-out
    setTimeout(() => this.router.navigate(['/cotizacion']), 4200);
  }
}
