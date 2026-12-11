import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

type Glifo = 'cumple' | 'boda' | 'corporativo' | 'baby' | 'quince' | 'otros' | 'evento';

/**
 * Icono de línea del tipo de evento (estilo SF Symbols). Solo presentación:
 * acepta el id del chip (`cumple`, `boda`…) o el nombre guardado («Cumpleaños»…).
 */
@Component({
  selector: 'app-evento-icono',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', style: 'display: inline-grid; place-items: center; line-height: 0' },
  template: `
    <svg [attr.width]="size" [attr.height]="size" viewBox="0 0 24 24" fill="none"
         stroke="currentColor" [attr.stroke-width]="trazo" stroke-linecap="round" stroke-linejoin="round">
      @switch (glifo) {
        @case ('cumple') {
          <path d="M4 20.5h16"/>
          <path d="M5.5 20.5v-6.25A2.25 2.25 0 0 1 7.75 12h8.5a2.25 2.25 0 0 1 2.25 2.25v6.25"/>
          <path d="M5.5 16.2c1.08 0 1.08.9 2.17.9s1.08-.9 2.16-.9 1.09.9 2.17.9 1.08-.9 2.17-.9 1.08.9 2.16.9 1.09-.9 2.17-.9"/>
          <path d="M12 12V8.75"/>
          <path d="M12 3.6c.95 1.05.95 2.3 0 3-.95-.7-.95-1.95 0-3z"/>
        }
        @case ('boda') {
          <circle cx="12" cy="15" r="5.5"/>
          <path d="M9.4 4h5.2l1.6 2.1L12 9.5 7.8 6.1z"/>
          <path d="M7.8 6.1h8.4"/>
        }
        @case ('corporativo') {
          <path d="M3.5 20.5h17"/>
          <path d="M5.5 20.5V5.25A1.75 1.75 0 0 1 7.25 3.5h6.5a1.75 1.75 0 0 1 1.75 1.75V20.5"/>
          <path d="M15.5 9.5h2.25a1.75 1.75 0 0 1 1.75 1.75v9.25"/>
          <path d="M8.75 7.5h.5M11.75 7.5h.5M8.75 11h.5M11.75 11h.5M8.75 14.5h.5M11.75 14.5h.5"/>
        }
        @case ('baby') {
          <path d="M10.6 5.4c0-1.15.62-1.9 1.4-1.9s1.4.75 1.4 1.9"/>
          <rect x="8.75" y="5.4" width="6.5" height="2.35" rx="1"/>
          <path d="M9.4 7.75h5.2l.65 2.6v8.15a2 2 0 0 1-2 2h-2.5a2 2 0 0 1-2-2v-8.15z"/>
          <path d="M12.6 12.25h2.6M12.6 15.25h2.6"/>
        }
        @case ('quince') {
          <path d="M4.6 17.5 3.5 8.25l4.9 3.75L12 6l3.6 6 4.9-3.75-1.1 9.25z"/>
          <path d="M5.5 20.5h13"/>
        }
        @case ('otros') {
          <path d="M11 3.5c.42 3.75 2 5.33 5.75 5.75C13 9.67 11.42 11.25 11 15c-.42-3.75-2-5.33-5.75-5.75C9 8.83 10.58 7.25 11 3.5z"/>
          <path d="M17.75 14c.22 1.7.95 2.43 2.65 2.65-1.7.22-2.43.95-2.65 2.65-.22-1.7-.95-2.43-2.65-2.65 1.7-.22 2.43-.95 2.65-2.65z"/>
        }
        @default {
          <rect x="4" y="5" width="16" height="15.5" rx="3"/>
          <path d="M4 10h16M8.5 3.5v3M15.5 3.5v3"/>
        }
      }
    </svg>
  `,
})
export class EventoIconoComponent {
  @Input() size = 22;
  @Input() trazo = 1.6;

  glifo: Glifo = 'evento';

  @Input() set tipo(valor: string | null | undefined) {
    const t = (valor ?? '').toLowerCase();
    if (t.includes('cumple')) this.glifo = 'cumple';
    else if (t.includes('matrimonio') || t.includes('boda')) this.glifo = 'boda';
    else if (t.includes('corporativo')) this.glifo = 'corporativo';
    else if (t.includes('baby')) this.glifo = 'baby';
    else if (t.includes('quince')) this.glifo = 'quince';
    else if (t.includes('otro')) this.glifo = 'otros';
    else this.glifo = 'evento';
  }
}
