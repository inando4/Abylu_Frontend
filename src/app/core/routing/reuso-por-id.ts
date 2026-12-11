import { Injectable } from '@angular/core';
import { ActivatedRouteSnapshot, BaseRouteReuseStrategy } from '@angular/router';

/**
 * Por defecto Angular reutiliza el componente si solo cambia un parámetro de la ruta. La edición
 * lee su id al crearse: al saltar en el historial de «Editar DEMO-0002» a «Editar DEMO-0001», la
 * URL cambiaba y la pantalla seguía mostrando la otra (QA 30). Las rutas con
 * `data: { recrearPorId: true }` se vuelven a crear si cambia el id.
 */
@Injectable()
export class ReusoPorId extends BaseRouteReuseStrategy {
  override shouldReuseRoute(futura: ActivatedRouteSnapshot, actual: ActivatedRouteSnapshot): boolean {
    const misma = super.shouldReuseRoute(futura, actual);
    if (!misma || !futura.data?.['recrearPorId']) return misma;
    return futura.paramMap.get('id') === actual.paramMap.get('id');
  }
}
