import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ToastService } from './toast.service';

/** Pila de avisos sobre la tab bar (móvil) o abajo al centro del contenido (desktop). */
@Component({
  selector: 'app-toast-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="toast-stack" role="status" aria-live="polite">
      @for (t of toasts(); track t.id) {
        <div class="toast" [class]="'toast toast--' + t.tipo" [class.has-action]="!!t.accion">
          @if (t.enCurso) {
            <span class="spinner toast-spin" aria-hidden="true"></span>
          } @else if (t.tipo === 'error') {
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="8.5" fill="currentColor"/>
              <path d="M10 5.8v5.2" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
              <circle cx="10" cy="14.2" r="1.2" fill="#fff"/>
            </svg>
          } @else {
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="8.5" fill="currentColor"/>
              <path d="M6.4 10.3l2.4 2.4 4.8-5.2" stroke="#fff" stroke-width="2" fill="none"
                    stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          }
          <span class="toast-txt">{{ t.texto }}</span>
          @if (t.accion; as accion) {
            <button type="button" class="toast-act" data-testid="toast-accion"
                    (click)="servicio.ejecutar(t)">{{ accion.etiqueta }}</button>
          }
        </div>
      }
    </div>
  `,
})
export class ToastHostComponent {
  readonly servicio = inject(ToastService);
  readonly toasts = this.servicio.toasts;
}
