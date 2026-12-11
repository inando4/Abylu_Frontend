import { inject } from '@angular/core';
import { Routes } from '@angular/router';
import { ToastService } from './shared/ui/toast.service';
import { authGuard, sinSesionGuard } from './guards/auth.guard';
import { cambiosSinGuardarGuard } from './guards/cambios-sin-guardar.guard';

/**
 * Rutas de la aplicación — equivalente a @RequestMapping en Spring.
 *
 * En Spring:  GET /api/productos → ProductoController
 * En Angular: URL /cotizacion    → CotizacionComponent
 *
 * loadComponent usa "lazy loading": el componente solo se descarga cuando
 * el usuario navega a esa ruta. Optimiza el tamaño inicial de la app.
 *
 * `canActivate: [authGuard]` protege las rutas del negocio: sin sesión, el guard
 * redirige a /login (solo en el navegador — ver auth.guard.ts para el detalle SSR).
 */
export const routes: Routes = [
  {
    path: '',
    title: 'Abylu',                    // URL raíz: localhost:4200/ (splash, pública)
    loadComponent: () => import('./pages/splash/splash.component')
      .then(m => m.SplashComponent),
  },
  {
    path: 'login',
    title: 'Entrar · Abylu',               // localhost:4200/login (pública)
    canActivate: [sinSesionGuard],
    loadComponent: () => import('./pages/login/login.component')
      .then(m => m.LoginComponent),
  },
  {
    path: 'cotizacion',
    title: 'Nueva cotización · Abylu',          // localhost:4200/cotizacion (modo creación)
    canActivate: [authGuard],
    loadComponent: () => import('./pages/cotizacion/cotizacion.component')
      .then(m => m.CotizacionComponent),
  },
  {
    path: 'cotizacion/:id',
    title: 'Editar cotización · Abylu',      // localhost:4200/cotizacion/42 (modo edición)
    data: { recrearPorId: true },
    canActivate: [authGuard],
    canDeactivate: [cambiosSinGuardarGuard],
    loadComponent: () => import('./pages/cotizacion/cotizacion.component')
      .then(m => m.CotizacionComponent),
  },
  {
    path: 'historial',
    title: 'Agenda · Abylu',           // localhost:4200/historial
    canActivate: [authGuard],
    loadComponent: () => import('./pages/historial/historial.component')
      .then(m => m.HistorialComponent),
  },
  {
    path: 'productos',
    title: 'Productos · Abylu',           // localhost:4200/productos (gestión de catálogo)
    canActivate: [authGuard],
    loadComponent: () => import('./pages/productos/productos.component')
      .then(m => m.ProductosComponent),
  },
  {
    path: 'reportes',
    title: 'Reportes · Abylu',            // localhost:4200/reportes (analítica, Tarea 4)
    canActivate: [authGuard],
    loadComponent: () => import('./pages/reportes/reportes.component')
      .then(m => m.ReportesComponent),
  },
  {
    path: 'historial/:id',
    title: 'Cotización · Abylu',       // localhost:4200/historial/42
    canActivate: [authGuard],
    loadComponent: () => import('./pages/detalle-cotizacion/detalle-cotizacion.component')
      .then(m => m.DetalleCotizacionComponent),
  },
  // Cualquier otra URL lleva a la agenda (o al login, por el guard) en vez de una pantalla en
  // blanco, y lo dice: sin el aviso parecía que el enlace había funcionado.
  {
    path: '**',
    redirectTo: () => {
      inject(ToastService).mostrar('Esa página no existe: te llevamos a la agenda.', 'info', 4000);
      return 'historial';
    },
  },
];
