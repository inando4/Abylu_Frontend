import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { ToastService } from './toast.service';
import { rescatarFoco } from './foco';
import { trozosSinCorte } from './texto';

/** Pila de avisos sobre la tab bar (móvil) o abajo al centro del contenido (desktop). */
@Component({
  selector: 'app-toast-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="toast-stack" role="status" aria-live="polite">
      @for (t of toasts(); track t.id) {
        <div class="toast" [class]="'toast toast--' + t.tipo" [class.has-action]="!!t.accion"
             (focusin)="entrar(t.id, $event)" (focusout)="salir(t.id, $event)"
             (pointerenter)="conRaton($event) && servicio.pausar(t.id)" (pointerleave)="conRaton($event) && !dentroConFoco(t.id) && servicio.reanudar(t.id)">
          @if (t.enCurso) {
            <span class="spinner toast-spin" aria-hidden="true"></span>
          } @else if (t.tipo === 'error') {
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="8.5" fill="currentColor"/>
              <path d="M10 5.8v5.2" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
              <circle cx="10" cy="14.2" r="1.2" fill="#fff"/>
            </svg>
          } @else if (t.tipo === 'info') {
            <!-- Antes llevaba el check sobre un círculo del mismo color: se veía vacío (QA 30). -->
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/>
              <circle cx="10" cy="6.3" r="1.25" fill="currentColor"/>
              <path d="M10 9.2v5.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          } @else {
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="8.5" fill="currentColor"/>
              <path d="M6.4 10.3l2.4 2.4 4.8-5.2" stroke="#fff" stroke-width="2" fill="none"
                    stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          }
          <span class="toast-txt">@for (p of trozos(t.texto); track $index) {@if (p.codigo) {<span class="sin-corte">{{ p.t }}</span>} @else {{{ p.t }}}}</span>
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
  protected readonly trozos = trozosSinCorte;
  readonly servicio = inject(ToastService);
  readonly toasts = this.servicio.toasts;
  /** Dónde estaba el foco antes de entrar al aviso (adonde vuelve si el aviso desaparece). */
  private focoPrevio: HTMLElement | null = null;
  private conFoco: number | null = null;

  constructor() {
    effect(() => {
      const ids = this.toasts().map(t => t.id);
      if (this.conFoco === null || ids.includes(this.conFoco)) return;
      // El aviso que tenía el foco se cerró (pulsado o por tiempo): el foco no se queda en <body>.
      this.conFoco = null;
      const previo = this.focoPrevio;
      this.focoPrevio = null;
      setTimeout(() => {
        const a = document.activeElement;
        if (a && a !== document.body && a.isConnected) return;
        if (previo?.isConnected && previo.getClientRects().length > 0 && !previo.closest('[inert]')) previo.focus();
        else rescatarFoco('#contenido h1', 'main h1', 'h1');
      }, 120);
    });
    effect(() => {
      const t = this.toasts().at(-1);
      // Se espera a que el foco llegue a su sitio (rescatarFoco) y a que el aviso termine de entrar.
      if (t?.tipo === 'error' && t.accion) setTimeout(() => this.destaparFoco(), 400);
    });
  }

  /**
   * Un error con «Reintentar» devuelve el foco al control que falló, que puede quedar justo debajo
   * del aviso: se desplaza la página lo necesario para que se vea (QA 45).
   */
  private destaparFoco(): void {
    const aviso = document.querySelector('.toast-stack .toast.has-action')?.getBoundingClientRect();
    const a = document.activeElement;
    if (!aviso || !a || a === document.body || a.closest('.toast-stack, .sheet-layer')) return;
    const r = a.getBoundingClientRect();
    const tapado = r.height > 0 && r.bottom > aviso.top - 8 && r.top < aviso.bottom && r.right > aviso.left && r.left < aviso.right;
    if (tapado) scrollBy({ top: r.bottom - aviso.top + 16 });
  }

  entrar(id: number, e: FocusEvent): void {
    if (this.conFoco === null) {
      const desde = e.relatedTarget as HTMLElement | null;
      this.focoPrevio = desde && !desde.closest('.toast-stack') ? desde : this.focoPrevio;
    }
    this.conFoco = id;
    this.servicio.pausar(id);
  }

  salir(id: number, e: FocusEvent): void {
    const el = e.currentTarget as HTMLElement;
    const hacia = e.relatedTarget as Node | null;
    if (hacia && el.contains(hacia)) return;
    setTimeout(() => {
      // Si el aviso se quitó con el foco dentro, de devolverlo se encarga el effect.
      if (!el.isConnected) return;
      if (this.conFoco === id) this.conFoco = null;
      this.servicio.reanudar(id);
    });
  }

  /** Solo el ratón pausa al pasar por encima: en táctil el «hover» se queda pegado tras un toque y
   *  el aviso no se cerraba nunca (QA 44). Además se mira si el equipo tiene ratón: tras tocar
   *  «Deshacer», Chrome simula uno sobre el aviso siguiente, que se quedaba fijo (QA 45). */
  conRaton(e: PointerEvent): boolean {
    return e.pointerType === 'mouse' && matchMedia('(hover: hover)').matches;
  }

  dentroConFoco(id: number): boolean {
    return this.conFoco === id;
  }
}
