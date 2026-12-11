import { expect, test, type Page } from '@playwright/test';

// La app no acepta fechas pasadas para un evento nuevo: la del test va siempre 30 días adelante.
const fechaEvento = new Date();
fechaEvento.setDate(fechaEvento.getDate() + 30);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const datosCotizacion = {
  telefono: '987654321',
  telefonoLegible: '987 654 321',
  lugar: 'Av. Principal 123',
  fechaEvento: [
    fechaEvento.getFullYear(),
    String(fechaEvento.getMonth() + 1).padStart(2, '0'),
    String(fechaEvento.getDate()).padStart(2, '0'),
  ].join('-'),
  // Como la muestra la confirmación: «… 2 de enero de 2027».
  fechaLegible: `${fechaEvento.getDate()} de ${MESES[fechaEvento.getMonth()]} de ${fechaEvento.getFullYear()}`,
  horasServicio: '4',
};

// /cotizacion tiene authGuard: sin sesión redirige a /login. El invitado no necesita
// credenciales y sus datos demo se restauran en cada login. Tras entrar la app abre la
// agenda; estos tests trabajan en el compositor.
async function entrarComoInvitado(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar como invitado' }).click();
  await page.waitForURL('**/historial');
  await page.goto('/cotizacion');
}

async function irACotizacion(page: Page) {
  await entrarComoInvitado(page);
  await expect(page.getByRole('heading', { name: 'Nueva cotización' })).toBeVisible();
}

async function llenarDatosObligatorios(page: Page) {
  await page.getByTestId('cliente-telefono').fill(datosCotizacion.telefono);
  await page.getByTestId('lugar-evento').fill(datosCotizacion.lugar);
  await page.getByTestId('fecha-evento').fill(datosCotizacion.fechaEvento);
  await page.getByTestId('horas-servicio').fill(datosCotizacion.horasServicio);
}

async function agregarPrimerProducto(page: Page) {
  await page.getByRole('button', { name: 'Agregar del catálogo' }).click();
  await expect(page.getByRole('heading', { name: 'Catálogo' })).toBeVisible();
  await page.getByTestId('product-tile').first().click();
  // El catálogo queda abierto para seguir agregando; «Listo» lo cierra.
  await page.getByTestId('picker-listo').click();
  await expect(page.getByText('1 producto', { exact: true })).toBeVisible();
}

test.describe('Cotizacion - generacion de PDF', () => {
  test('CP-001 - muestra validacion si faltan campos obligatorios', async ({ page }) => {
    // Objetivo: evitar que el usuario avance sin completar los datos minimos.
    await irACotizacion(page);

    await page.getByRole('button', { name: 'Generar PDF' }).click();

    // Lo que falta se resume junto al total y cada campo dice qué le falta.
    await expect(page.getByTestId('bar-resumen')).toHaveText('Faltan 4 datos');
    await expect(page.getByText('Falta el teléfono del cliente')).toBeVisible();
    await expect(page.getByTestId('falta-producto')).toBeVisible();
    await expect(page.getByTestId('confirm-dialog')).toBeHidden();
  });

  test('CP-002 - prepara una cotizacion valida y abre la confirmacion', async ({ page }) => {
    // Objetivo: comprobar el flujo normal hasta antes de crear la cotizacion real.
    await irACotizacion(page);
    await llenarDatosObligatorios(page);
    await agregarPrimerProducto(page);

    await page.getByRole('button', { name: 'Generar PDF' }).click();

    const dialogo = page.getByTestId('confirm-dialog');
    await expect(dialogo).toBeVisible();
    await expect(dialogo.getByText(`+51 ${datosCotizacion.telefonoLegible}`)).toBeVisible();
    await expect(dialogo.getByText(datosCotizacion.fechaLegible)).toBeVisible();
    await expect(page.getByTestId('confirm-generate-pdf')).toBeVisible();
  });

  const testConEscritura = process.env['RUN_E2E_WRITE'] === 'true' ? test : test.skip;
  testConEscritura('CP-003 - genera y descarga el PDF con backend real', async ({ page }) => {
    // Objetivo: probar el flujo completo. Crea datos reales; requiere RUN_E2E_WRITE=true.
    await irACotizacion(page);
    await llenarDatosObligatorios(page);
    await agregarPrimerProducto(page);
    await page.getByRole('button', { name: 'Generar PDF' }).click();

    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('confirm-generate-pdf').click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toContain('Cotizacion ABYLU');
  });
});

test.describe('Cotizacion - estado inicial (modo invitado)', () => {
  test('CP-004 - "Guardar borrador" crea la cotizacion en estado BORRADOR', async ({ page }) => {
    // Objetivo: el backend crea ENVIADA por defecto; el boton de borrador debe pedir
    // BORRADOR explicitamente. Usa el invitado: sus datos demo se restauran en cada login.
    await entrarComoInvitado(page);
    await llenarDatosObligatorios(page);
    await agregarPrimerProducto(page);

    // Guardar un borrador es reversible: se guarda directo, sin diálogo.
    await page.getByTestId('guardar-borrador').click();

    await page.waitForURL(/\/historial\/\d+$/);
    await expect(page.locator('.estado-badge')).toHaveText('BORRADOR');
  });
});

test.describe('Cotizacion - tope de filas del PDF (modo invitado)', () => {
  // Una cotización admite 8 líneas (el PDF es de una página); con descuento la movilidad ocupa una más.
  async function agregarPersonalizados(page: Page, n: number) {
    for (let i = 0; i < n; i++) {
      await page.getByRole('button', { name: 'Agregar producto a medida' }).click();
    }
  }

  test('CP-005 - al llegar a 8 productos avisa y no deja agregar más', async ({ page }) => {
    await entrarComoInvitado(page);
    await llenarDatosObligatorios(page);
    await agregarPersonalizados(page, 8);

    await expect(page.getByTestId('nota-tope')).toContainText('Llegaste al máximo de 8 por cotización');
    await expect(page.getByRole('button', { name: 'Agregar producto a medida' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Agregar del catálogo' })).toBeDisabled();
    await expect(page.getByTestId('aviso-filas-pdf')).toBeHidden();

    // Al quitar uno se puede volver a agregar.
    await page.getByRole('button', { name: 'Eliminar' }).first().click();
    await expect(page.getByRole('button', { name: 'Agregar producto a medida' })).toBeEnabled();
  });

  test('CP-006 - con descuento la movilidad cuenta como fila y se explica', async ({ page }) => {
    await entrarComoInvitado(page);
    await llenarDatosObligatorios(page);
    await agregarPersonalizados(page, 8);
    await expect(page.getByTestId('aviso-filas-pdf')).toBeHidden();
    // Un descuento solo cuenta (y suma la fila de movilidad) si cabe en el subtotal: un producto con precio.
    const primera = page.locator('.cart .it').first();
    await page.getByRole('textbox', { name: 'Descripción del producto a medida, línea 1' }).fill('Torta');
    await primera.getByRole('spinbutton', { name: /^Cantidad de/ }).fill('1');
    await primera.getByRole('spinbutton', { name: /^Precio unitario de/ }).fill('100');

    await page.locator('input[formcontrolname="movilidad"]').fill('30');
    await page.locator('input[formcontrolname="descuento"]').fill('50');
    const mensaje = 'Una cotización admite como máximo 8 líneas y esta ocupa 9: 8 productos + la movilidad, '
      + 'que cuenta como una línea cuando hay descuento. Quita 1 producto o quita el descuento para continuar.';
    await expect(page.getByTestId('aviso-filas-pdf')).toHaveText(mensaje);

    // Con el aviso a la vista no deja generar (ni lo repite en la barra).
    await page.getByRole('button', { name: 'Generar PDF' }).click();
    await expect(page.getByTestId('confirm-dialog')).toBeHidden();
    await expect(page.getByTestId('aviso-filas-pdf')).toHaveText(mensaje);

    await page.locator('input[formcontrolname="descuento"]').fill('0');
    await expect(page.getByTestId('aviso-filas-pdf')).toBeHidden();
  });

  test('CP-007 - muestra el motivo que devuelve el backend en un 400', async ({ page }) => {
    const motivo = 'Mensaje de validación del backend';
    await page.route('**/api/cotizaciones', route =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ status: 400, message: motivo }) })
        : route.continue());

    await entrarComoInvitado(page);
    await llenarDatosObligatorios(page);
    await agregarPrimerProducto(page);
    await page.getByRole('button', { name: 'Generar PDF' }).click();
    await page.getByTestId('confirm-generate-pdf').click();

    await expect(page.getByTestId('error-banner')).toHaveText(motivo);
  });
});
