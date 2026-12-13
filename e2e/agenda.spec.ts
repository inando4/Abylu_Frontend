import { expect, test, type Page } from '@playwright/test';

/**
 * Agenda: selector «Por evento» / «Más recientes». La API va simulada (no necesita backend ni
 * reinicia los datos demo), con fechas de creación y de evento en órdenes distintos.
 */

const iso = (dias: number) => {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const cotizacion = (id: number, creada: number, evento: number, estado: string, clienteTelefono: string) => ({
  id, numeroCotizacion: `COT-2026-000${id}`, clienteTelefono, fechaCreacion: `${iso(creada)}T10:0${id}:00`,
  fechaEvento: iso(evento), tipoEvento: 'Cumpleaños', lugarEvento: `Av. Prueba ${id}`,
  subtotal: 100, descuento: 0, movilidad: 0, total: 100, estado,
});

// De la más nueva a la más antigua, como las envía el backend.
const COTIZACIONES = [
  cotizacion(4, 0, 40, 'BORRADOR', '911111111'),
  cotizacion(3, -1, 5, 'ENVIADA', '922222222'),
  cotizacion(2, -1, -1, 'ACEPTADA', '911111111'),
  cotizacion(1, -20, 2, 'ENVIADA', '933333333'),
];

async function abrirAgenda(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('abylu_token', `x.${btoa(JSON.stringify({ exp: 4102444800 }))}.y`);
    localStorage.setItem('abylu_rol', 'CLIENTE');
  });
  await page.route(/\/api\//, route => {
    const id = /\/cotizaciones\/(\d+)$/.exec(new URL(route.request().url()).pathname)?.[1];
    const json = id
      ? { ...COTIZACIONES.find(c => c.id === Number(id)), detalles: [], notas: '' }
      : { content: COTIZACIONES, totalElements: COTIZACIONES.length, totalPages: 1, number: 0, size: 100, first: true, last: true };
    return route.fulfill({ json, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
  });
  await page.goto('/historial');
  await expect(page.getByTestId('orden-evento')).toHaveAttribute('aria-pressed', 'true');
}

const enOrden = (page: Page) => page.locator('.ag-main[data-row-id]')
  .evaluateAll(filas => filas.map(f => Number((f as HTMLElement).dataset['rowId'])));

test.describe('Agenda - orden de la lista', () => {

  test('AG-001 - «Más recientes» pone primero la última creada y oculta el calendario', async ({ page }) => {
    await abrirAgenda(page);
    await expect(page.locator('.week')).toBeVisible();

    await page.getByTestId('orden-recientes').click();

    await expect.poll(() => enOrden(page)).toEqual([4, 3, 2, 1]);
    await expect(page.locator('.week')).toHaveCount(0);
    await expect(page.locator('.pend-card')).toHaveCount(0);
    await expect(page.locator('.day-lbl').first()).toHaveText('Hoy');
    await expect(page.locator('.day-lbl').nth(1)).toHaveText('Ayer');
  });

  test('AG-002 - el filtro y la búsqueda respetan el orden, que se recuerda al recargar', async ({ page }) => {
    await abrirAgenda(page);
    await page.getByTestId('orden-recientes').click();

    await page.getByRole('button', { name: /^Pendientes/ }).click();
    await expect.poll(() => enOrden(page)).toEqual([3, 1]);
    await page.getByRole('button', { name: /^Todas/ }).click();
    await page.getByLabel('Buscar por teléfono del cliente').fill('911111111');
    await expect.poll(() => enOrden(page)).toEqual([4, 2]);

    await page.reload();
    await expect(page.getByTestId('orden-recientes')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => enOrden(page)).toEqual([4, 2]);
  });

  test('AG-003 - «Por evento» vuelve al calendario y a las pendientes', async ({ page }) => {
    await abrirAgenda(page);
    await page.getByTestId('orden-recientes').click();
    await page.getByTestId('orden-evento').click();

    await expect(page.locator('.week')).toBeVisible();
    await expect(page.locator('.pend-card')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Próximos' })).toBeVisible();
  });
});
