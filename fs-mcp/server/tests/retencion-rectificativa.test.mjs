/**
 * Pruebas de la retención por línea (codretencion) en la creación de documentos y
 * de create_factura_rectificativa_cliente: qué campos llegan a la API y qué
 * entradas se rechazan antes de llamarla, porque la API las tomaría por una
 * rectificación de la factura completa.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { arrancarFsDePega, usarConexiones } from './fake-fs.mjs';

const fs = await arrancarFsDePega(() => ({ doc: {}, lines: [] }));
const borrar = usarConexiones({
  default: 'pega',
  connections: { pega: { name: 'Pega', url: fs.url, token: 't' } },
});
const ventas = await import('../build/modules/sales-orders/index.js');
const compras = await import('../build/modules/purchasing/index.js');

test.after(async () => {
  await fs.cerrar();
  borrar();
});

/** Ejecuta la tool y devuelve el resultado (o el error lanzado) y las peticiones que llegan a la API. */
async function llamar(handler, name, args) {
  const desde = fs.peticiones.length;
  let texto;
  let error = false;
  try {
    const result = await handler(name, { connection: 'pega', ...args });
    texto = result.content[0].text;
    error = result.isError === true;
  } catch (e) {
    texto = e.message;
    error = true;
  }
  return { texto, error, peticiones: fs.peticiones.slice(desde) };
}

const documentos = ['factura', 'albaran', 'pedido', 'presupuesto'];
for (const [sujeto, tools, handler] of [
  ['cliente', ventas.salesOrdersWriteTools, ventas.handleSalesOrdersTool],
  ['proveedor', compras.purchasingWriteTools, compras.handlePurchasingTool],
]) {
  for (const documento of documentos) {
    const name = `create_${documento}_${sujeto}`;
    test(`${name} declara codretencion en las líneas y lo envía`, async () => {
      const tool = tools.find((t) => t.name === name);
      assert.equal(tool.inputSchema.properties.lineas.items.properties.codretencion.type, 'string');

      const lineas = [{ descripcion: 'Servicio', pvpunitario: 100, codretencion: 'IRPF15' }];
      const { peticiones } = await llamar(handler, name, { [`cod${sujeto}`]: '1', lineas });
      assert.equal(peticiones.length, 1);
      assert.deepEqual(JSON.parse(new URLSearchParams(peticiones[0].body).get('lineas')), lineas);
    });
  }
}

const RECTIFICATIVA = 'create_factura_rectificativa_cliente';

test('la rectificativa envía cada línea como refund_<idlinea> y el motivo', async () => {
  const { error, peticiones } = await llamar(ventas.handleSalesOrdersTool, RECTIFICATIVA, {
    idfactura: 7,
    fecha: '2026-12-31',
    motivorect: 'ES_80_1_2_6',
    lineas: [{ idlinea: 12, cantidad: 2 }, { idlinea: 13, cantidad: 0.5 }],
  });
  assert.equal(error, false);
  assert.equal(peticiones.length, 1);
  assert.equal(`${peticiones[0].method} ${peticiones[0].path}`, 'POST /api/3/crearFacturaRectificativaCliente');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(peticiones[0].body)), {
    idfactura: '7',
    fecha: '2026-12-31',
    motivorect: 'ES_80_1_2_6',
    refund_12: '2',
    refund_13: '0.5',
  });
});

test('sin líneas se rectifica la factura completa', async () => {
  const { peticiones } = await llamar(ventas.handleSalesOrdersTool, RECTIFICATIVA, { idfactura: 7, fecha: '2026-12-31' });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(peticiones[0].body)), { idfactura: '7', fecha: '2026-12-31' });
});

for (const [caso, lineas, mensaje] of [
  ['una lista vacía', [], /está vacío/],
  ['una cantidad 0', [{ idlinea: 12, cantidad: 0 }], /distinta de 0/],
  ['una línea sin idlinea', [{ cantidad: 1 }], /idlinea/],
  ['una línea repetida', [{ idlinea: 12, cantidad: 1 }, { idlinea: 12, cantidad: 2 }], /repetida/],
]) {
  test(`la rectificativa rechaza ${caso} sin llamar a la API`, async () => {
    const { texto, error, peticiones } = await llamar(ventas.handleSalesOrdersTool, RECTIFICATIVA, { idfactura: 7, fecha: '2026-12-31', lineas });
    assert.equal(error, true);
    assert.match(texto, mensaje);
    assert.deepEqual(peticiones, []);
  });
}
