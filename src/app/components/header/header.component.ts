import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  NgZone,
  OnDestroy,
  PLATFORM_ID,
  ViewChild,
  inject,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { RouterLink } from '@angular/router';

/**
 * Barra de navegación de cada pantalla (la navegación entre secciones vive en el shell).
 *
 * Móvil: translúcida y fija arriba; el título compacto aparece cuando el título
 * grande sale de pantalla. Lleva «‹ Atrás» o el logo, y acciones a la derecha
 * (contenido proyectado con el atributo `navTrail`).
 * Desktop: misma barra, alineada al contenido (a la derecha de la barra lateral).
 */
@Component({
  selector: 'app-header',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './header.component.html',
  styleUrl: './header.component.css'
})
export class HeaderComponent implements AfterViewInit, OnDestroy {

  private platformId = inject(PLATFORM_ID);
  private zone = inject(NgZone);

  /** Título compacto que aparece en la barra al hacer scroll. */
  @Input() titulo = '';
  /** Si se indica, la barra muestra «‹ volverLabel» en lugar del logo. */
  @Input() volverA: string | null = null;
  @Input() volverLabel = 'Atrás';
  /** En desktop la pantalla tiene su propia cabecera (split view): no se pinta la barra. */
  @Input() soloMovil = false;

  @ViewChild('barra') barra?: ElementRef<HTMLElement>;

  private quitarScroll?: () => void;

  ngAfterViewInit(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const alScroll = () => {
      const y = Math.max(0, window.scrollY);
      const barra = this.barra?.nativeElement;
      barra?.classList.toggle('is-scrolled', y > 2);
      barra?.classList.toggle('show-title', y > 44);
    };
    this.zone.runOutsideAngular(() => window.addEventListener('scroll', alScroll, { passive: true }));
    this.quitarScroll = () => window.removeEventListener('scroll', alScroll);
    alScroll();
  }

  ngOnDestroy(): void {
    this.quitarScroll?.();
  }
}
