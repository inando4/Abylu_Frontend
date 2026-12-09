import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ConfirmService } from './confirm.service';
import { SheetDirective } from './sheet.directive';
import { trozosSinCorte } from './texto';

/** Pinta el diálogo que pide ConfirmService (uno a la vez). */
@Component({
  selector: 'app-confirm-host',
  imports: [SheetDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (confirm.actual(); as c) {
      <div class="sheet-layer" appSheet [sheetHistorial]="c.historial !== false" (sheetDismiss)="confirm.responder(false)">
        <div class="sheet-scrim" (click)="confirm.responder(false)"></div>
        <section class="sheet sheet--compact" data-sheet-panel tabindex="-1"
                 data-testid="confirmacion" role="alertdialog" aria-modal="true"
                 aria-labelledby="cf-titulo" [attr.aria-describedby]="c.texto ? 'cf-texto' : null">
          <div class="sheet-head" data-sheet-handle>
            <span class="grabber" aria-hidden="true"></span>
          </div>
          <div class="sheet-body">
            <div class="confirm-hero">
              <span class="confirm-icon" [class]="'confirm-icon cf-' + (c.tono ?? 'aviso')" aria-hidden="true">
                @switch (c.tono) {
                  @case ('ok') {
                    <svg width="24" height="24" viewBox="0 0 16 16" fill="none">
                      <path d="M3.5 8.4l2.8 2.8L12.5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                  }
                  @case ('peligro') {
                    <svg width="20" height="20" viewBox="0 0 14 14">
                      <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                    </svg>
                  }
                  @default {
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"
                         stroke-linecap="round" stroke-linejoin="round">
                      <path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.2M12 17h.01"/>
                    </svg>
                  }
                }
              </span>
              <h2 class="confirm-title" id="cf-titulo">@for (p of trozos(c.titulo); track $index) {@if (p.codigo) {<span class="sin-corte">{{ p.t }}</span>} @else {{{ p.t }}}}</h2>
              @if (c.texto) {
                <p class="confirm-copy" id="cf-texto">@for (p of trozos(c.texto); track $index) {@if (p.codigo) {<span class="sin-corte">{{ p.t }}</span>} @else {{{ p.t }}}}</p>
              }
            </div>

            @if (c.detalle?.length) {
              <div class="group">
                @for (d of c.detalle; track d.etiqueta) {
                  <div class="cell kv">
                    <span class="kv-label">{{ d.etiqueta }}</span>
                    <strong class="kv-value">{{ d.valor }}</strong>
                  </div>
                }
              </div>
            }

            <div class="confirm-actions">
              <!-- Foco inicial en la opción que no cambia nada (lo habitual en un diálogo de aviso). -->
              <button type="button" class="btn btn-gray" data-sheet-autofocus="siempre"
                      (click)="confirm.responder(false)">{{ c.cancelar ?? 'Cancelar' }}</button>
              <button type="button" data-testid="confirmacion-ok"
                      [class]="'btn ' + (c.tono === 'ok' ? 'btn-success-solid' : c.tono === 'peligro' ? 'btn-danger-solid' : 'btn-primary')"
                      (click)="confirm.responder(true)">{{ c.confirmar }}</button>
            </div>
          </div>
        </section>
      </div>
    }
  `,
})
export class ConfirmHostComponent {
  protected readonly trozos = trozosSinCorte;
  readonly confirm = inject(ConfirmService);
}
