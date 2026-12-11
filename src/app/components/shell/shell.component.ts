import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  NgZone,
  OnInit,
  PLATFORM_ID,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { instalarEscudoToques } from '../../shared/ui/escudo-toques';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { AuthService } from '../../core/services/auth.service';
import { SheetDirective } from '../../shared/ui/sheet.directive';

/**
 * Estructura de app nativa (iOS / iPadOS):
 *
 * - Móvil (<64em: 1024 px con la letra normal): tab bar flotante abajo — Agenda · Productos · [Cotizar] ·
 *   Reportes · Cuenta. Cotizar es la acción central, al alcance del pulgar.
 *   La cuenta abre un sheet. En el compositor la tab bar se retira y su sitio lo
 *   ocupa la barra de acción de la cotización (total + generar).
 * - Desktop (≥64em: 1024 px con la letra normal): barra lateral fija con «Nueva cotización», las secciones
 *   y la cuenta abajo; el contenido vive a su derecha.
 *
 * Cambiar de pestaña no anima nada: se hace decenas de veces al día.
 */
@Component({
  selector: 'app-shell',
  imports: [RouterLink, RouterLinkActive, SheetDirective],
  templateUrl: './shell.component.html',
  styleUrl: './shell.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShellComponent implements OnInit {

  private auth = inject(AuthService);
  private confirm = inject(ConfirmService);
  private router = inject(Router);
  private zone = inject(NgZone);
  private destroyRef = inject(DestroyRef);
  private browser = isPlatformBrowser(inject(PLATFORM_ID));

  /** URL actual (sin query) — la pasa AppComponent. */
  readonly url = input('');

  readonly usuario = this.auth.usuario;
  readonly esInvitado = this.auth.esInvitado;

  readonly inicial = computed(() => {
    const u = this.usuario();
    return u ? u.trim().charAt(0).toUpperCase() : '·';
  });

  /** En el compositor la tab bar cede su sitio a la barra de acción. */
  readonly enCompositor = computed(() => this.url().startsWith('/cotizacion'));

  readonly cuentaAbierta = signal(false);

  ngOnInit(): void {
    if (this.browser) instalarEscudoToques();
    if (this.browser) {
      // Fuera de Angular: solo anota la hora, no hace falta detectar cambios en cada scroll.
      this.zone.runOutsideAngular(() => addEventListener('scroll', this.alDesplazar, { passive: true }));
      this.destroyRef.onDestroy(() => removeEventListener('scroll', this.alDesplazar));
    }
    if (!this.browser) return;
    // La tab bar se minimiza al bajar y vuelve al subir (solo clases, fuera de Angular).
    const raiz = document.documentElement;
    const reducido = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ultimoY = window.scrollY;
    // Solo un desplazamiento que hace la persona la esconde: el salto que provoca quitar una fila
    // o mover el foco la dejaba fuera de pantalla sin que nadie hubiera bajado (QA 18).
    let ultimaInteraccion = 0;
    // Solo gestos que desplazan: un toque o Enter que dispara una acción (p. ej. «Desactivar»)
    // no cuentan, y el desplazamiento que hace la app después ya no esconde la barra (QA 21).
    const TECLAS = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ', 'Tab']);
    const marcar = (e: Event) => {
      if (e instanceof KeyboardEvent && (!TECLAS.has(e.key) || (e.key === ' ' && (e.target as HTMLElement)?.closest?.('button, a, input, textarea, select, [role="button"]')))) return;
      ultimaInteraccion = performance.now();
    };
    const gestos = ['wheel', 'touchmove', 'keydown'] as const;
    const alScroll = () => {
      const y = Math.max(0, window.scrollY);
      const dy = y - ultimoY;
      if (Math.abs(dy) < 8) return;
      const delUsuario = performance.now() - ultimaInteraccion < 800;
      const alFinal = window.innerHeight + y >= raiz.scrollHeight - 24;
      if (dy < 0 || delUsuario || alFinal) {
        raiz.classList.toggle('chrome-min', dy > 0 && y > 140 && !alFinal && !reducido.matches);
      }
      ultimoY = y;
    };
    // La rueda sobre un campo numérico enfocado (movilidad, descuento, cantidad…) le cambiaba el
    // valor sin que nadie lo notara, y se guardaba así (QA 19): la rueda desplaza, no edita.
    const ruedaSinEditar = (e: WheelEvent) => {
      const t = e.target;
      if (e.ctrlKey || !(t instanceof HTMLInputElement) || t.type !== 'number' || document.activeElement !== t) return;
      e.preventDefault();
      const f = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
      let p = t.parentElement;
      while (p && p !== document.body) {
        if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) break;
        p = p.parentElement;
      }
      const destino = p && p !== document.body ? p : (document.scrollingElement ?? document.documentElement);
      destino.scrollBy({ top: e.deltaY * f, left: e.deltaX * f });
    };
    this.zone.runOutsideAngular(() => {
      window.addEventListener('scroll', alScroll, { passive: true });
      gestos.forEach(g => window.addEventListener(g, marcar, { passive: true, capture: true }));
      // En document, no en window: zone.js junta los de un mismo evento y fase en un solo listener
      // nativo, y el de window ya es pasivo (`marcar`), donde preventDefault no hace nada.
      document.addEventListener('wheel', ruedaSinEditar, { passive: false, capture: true });
    });
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('scroll', alScroll);
      document.removeEventListener('wheel', ruedaSinEditar, { capture: true });
      gestos.forEach(g => window.removeEventListener(g, marcar, { capture: true }));
      raiz.classList.remove('chrome-min');
    });
  }

  abrirCuenta(): void {
    this.cuentaAbierta.set(true);
  }

  cerrarCuenta(): void {
    this.cuentaAbierta.set(false);
  }

  async cerrarSesion(): Promise<void> {
    if (this.auth.esInvitado()) {
      const ok = await this.confirm.pedir({
        titulo: '¿Salir del modo invitado?',
        texto: 'Al volver a entrar como invitado, los datos de prueba empiezan de cero.',
        confirmar: 'Salir',
        cancelar: 'Seguir aquí',
        tono: 'peligro',
      });
      if (!ok) return;
    }
    this.cerrarCuenta();
    // Los datos de prueba empiezan de cero: la cotización a medias del invitado tampoco sigue.
    // Se borra después de salir: al cerrarse, el cotizador guarda lo último en el dispositivo y
    // volvía a dejarla para el siguiente visitante (QA 18).
    const prefijo = this.auth.esInvitado() ? `abylu_compositor_${this.auth.usuario() ?? 'anon'}` : null;
    this.auth.logout();
    this.router.navigate(['/login']).finally(() => {
      if (!prefijo) return;
      try {
        Object.keys(localStorage).filter(k => k === prefijo || k.startsWith(prefijo + '_')).forEach(k => localStorage.removeItem(k));
      } catch { /* sin almacenamiento */ }
    });
  }

  /**
   * Con teclado (o con el teclado en pantalla) el control enfocado nunca queda debajo de las
   * barras fijas: la barra de navegación arriba, y la tab bar o la barra del total abajo.
   */
  @HostListener('document:focusin', ['$event'])
  alEnfocar(e: FocusEvent): void {
    const el = e.target as HTMLElement | null;
    if (!this.browser || !el || el === document.body) return;
    if (el.closest('.sheet-layer, .tabbar, .compose-bar, .navbar, .toast-stack, .skip-link')) return;
    // El título que recibe el foco al cambiar de pantalla no mueve la página (al volver a la
    // agenda, la lista se queda donde estaba).
    if (el.matches('h1, h2')) return;
    // Dos cuadros: un desplazamiento suave recién pedido emite su primer scroll en el siguiente
    // cuadro; con uno solo se medía antes de que empezara y se cortaba a medio camino.
    requestAnimationFrame(() => requestAnimationFrame(() => this.trasDesplazar(el)));
  }

  /** Último evento de scroll de la página (para no cortar un desplazamiento suave en curso). */
  private ultimoScroll = 0;
  private readonly alDesplazar = () => { this.ultimoScroll = performance.now(); };

  /**
   * Quien enfoca un campo y lleva la vista hasta él con un desplazamiento suave (ir al primer
   * error, a una fila nueva) no debe verse cortado: un scrollBy instantáneo lo detiene a medio
   * camino. Se espera a que la página se quede quieta y recién se comprueba (máx. ~1,2 s).
   */
  private trasDesplazar(el: HTMLElement, intentos = 0): void {
    // `data-desplazando`: alguien pidió un desplazamiento suave que quizá aún no empezó (QA 30).
    const pedido = document.documentElement.dataset['desplazando'] === '1';
    if (intentos < 12 && (pedido || performance.now() - this.ultimoScroll < 90)) {
      setTimeout(() => this.trasDesplazar(el, intentos + 1), 100);
      return;
    }
    this.despejarFoco(el);
  }

  private despejarFoco(el: HTMLElement): void {
    if (document.activeElement !== el || !el.isConnected) return;
    const vv = window.visualViewport;
    const alto = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const r = el.getBoundingClientRect();
    if (r.height === 0) return;
    // Chips en una fila que se desliza: Chrome no la mueve si el chip ya asoma un poco, y el
    // enfocado quedaba cortado (o bajo el desvanecido del borde). Se trae entero a la vista.
    const fila = el.closest<HTMLElement>('.chip-row');
    if (fila && fila !== el && fila.scrollWidth > fila.clientWidth + 1) {
      const fr = fila.getBoundingClientRect();
      const fade = fila.classList.contains('chip-row--fade') && !window.matchMedia('(min-width: 64em)').matches ? 28 : 0;
      const izq = fr.left + 8;
      const der = fr.right - 8 - fade;
      if (r.right > der) fila.scrollBy({ left: Math.min(r.right - der, r.left - izq) });
      else if (r.left < izq) fila.scrollBy({ left: r.left - izq });
    }
    let piso = alto;
    let techo = vv ? vv.offsetTop : 0;
    document.querySelectorAll<HTMLElement>('.tabbar, .compose-bar, .navbar').forEach(b => {
      if (getComputedStyle(b).position !== 'fixed') return;
      const br = b.getBoundingClientRect();
      if (br.height === 0 || br.right <= r.left || br.left >= r.right) return;
      if (b.classList.contains('navbar')) {
        if (b.classList.contains('is-scrolled') || br.bottom > techo) techo = Math.max(techo, br.bottom);
      } else if (br.top < alto && br.top > alto / 3) {
        piso = Math.min(piso, br.top);
      }
    });
    const margen = 12;
    // Al subir, también la etiqueta del campo (arriba en su fila) queda a la vista, si cabe.
    const filaCampo = el.closest<HTMLElement>('.crow, .it, .cell');
    const ft = filaCampo ? filaCampo.getBoundingClientRect().top : r.top;
    const tope = ft < r.top && r.bottom - ft <= piso - techo - 2 * margen ? ft : r.top;
    if (r.bottom > piso - margen && r.height < piso - techo) {
      window.scrollBy({ top: r.bottom - piso + margen });
    } else if (tope < techo + margen) {
      window.scrollBy({ top: tope - techo - margen });
    }
  }

  /** La hoja de cuenta es solo de móvil: se cierra si la ventana pasa a desktop. */
  @HostListener('window:resize')
  onResize(): void {
    if (this.browser && window.matchMedia('(min-width: 64em)').matches && this.cuentaAbierta()) {
      this.cuentaAbierta.set(false);
    }
  }
}
