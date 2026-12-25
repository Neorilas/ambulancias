import React from 'react';

/**
 * Vista previa del presupuesto: copia la maqueta aprobada
 * (docs/planes/presupuestos/presupuesto-maqueta.html) y pinta EL MISMO objeto
 * que el PDF, `documentoPresupuesto()`, así que no pueden diferir.
 *
 * A escala: la hoja mide 180 mm y su `font-size` (9 pt = 3,175 mm) es el
 * ancho del contenedor entre 56,7; todas las medidas van en `em` (1 mm =
 * 0,315 em), así que todo crece y encoge con el ancho disponible.
 */

const NAVY = '#1E2A4A';
const ROJO = '#DC2626';
const GRIS = '#6B7280';
const LINEA = '#D9DEE7';
const FONDO = '#F4F6FA';
const ALTO_LOGO_MM = 20; // el mismo alto que en el PDF
const ALTO_SELLO_MM = 24;
const mm = (n) => `${(n * 0.315).toFixed(3)}em`;

const etq = { fontSize: '0.83em', textTransform: 'uppercase', letterSpacing: '0.1em', color: GRIS, fontWeight: 600, marginBottom: mm(1) };
const h2 = { fontSize: '0.89em', textTransform: 'uppercase', letterSpacing: '0.1em', color: NAVY, fontWeight: 700,
  margin: `${mm(4.5)} 0 ${mm(1.5)}`, paddingBottom: mm(1), borderBottom: `1px solid ${LINEA}` };

function Parte({ titulo, parte }) {
  return (
    <div style={{ border: `1px solid ${LINEA}`, borderRadius: mm(2), padding: `${mm(2.5)} ${mm(3.5)}` }}>
      <div style={etq}>{titulo}</div>
      <p style={{ margin: 0, fontWeight: 700, fontSize: '1.17em', color: NAVY }}>{parte.nombre}</p>
      {parte.lineas.map((l, i) => <p key={i} style={{ margin: 0 }}>{l}</p>)}
    </div>
  );
}

export default function PresupuestoVista({ documento: d }) {
  const num = { fontVariantNumeric: 'tabular-nums' };
  return (
    <div data-testid="vista-presupuesto" className="rounded-lg border border-neutral-200 bg-white shadow-sm"
      style={{ containerType: 'inline-size' }}>
      <div style={{ fontSize: 'calc(100cqw / 60)', color: '#1F2937', lineHeight: 1.35, padding: mm(4) }}>
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: mm(3), borderBottom: `2.5px solid ${NAVY}` }}>
          <img src={`${import.meta.env.BASE_URL}${d.logo.fichero}`} alt={d.logo.etiqueta} style={{ height: mm(ALTO_LOGO_MM) }} />
          <div style={{ display: 'flex', flexShrink: 0, gap: mm(6) }}>
            {d.sellos.map(s => (
              <img key={s.clave} src={`${import.meta.env.BASE_URL}${s.fichero}`} alt={s.etiqueta} style={{ height: mm(ALTO_SELLO_MM) }} />
            ))}
          </div>
          <div style={{ textAlign: 'right' }}>
            <h1 style={{ margin: 0, fontSize: '2.2em', letterSpacing: '0.15em', color: NAVY, fontWeight: 800 }}>PRESUPUESTO</h1>
            <dl style={{ margin: `${mm(2)} 0 0`, display: 'grid', gridTemplateColumns: 'auto auto', gap: `${mm(0.6)} ${mm(4)}`, justifyContent: 'end' }}>
              <dt style={{ color: GRIS }}>Número</dt><dd style={{ margin: 0, fontWeight: 600, ...num }}>{d.numero}</dd>
              <dt style={{ color: GRIS }}>Fecha</dt><dd style={{ margin: 0, fontWeight: 600, ...num }}>{d.fecha}</dd>
              <dt style={{ color: GRIS }}>Válido hasta</dt><dd style={{ margin: 0, fontWeight: 600, color: ROJO, ...num }}>{d.validoHasta}</dd>
            </dl>
          </div>
        </header>

        <section style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: mm(4), marginTop: mm(4) }}>
          <Parte titulo="Emisor" parte={d.emisor} />
          <Parte titulo="Cliente" parte={d.cliente} />
        </section>

        {d.resumen && (
          <section style={{ display: 'flex', marginTop: mm(3.5), background: FONDO, borderRadius: mm(2) }}>
            {d.resumen.map((r, i) => (
              <div key={r.etiqueta} style={{ flex: r.etiqueta === 'Servicio' ? 2.2 : r.etiqueta === 'Lugar' ? 1.6 : 1, padding: `${mm(2)} ${mm(3.5)}`, borderLeft: i ? `1px solid ${LINEA}` : 'none' }}>
                <span style={{ ...etq, display: 'block' }}>{r.etiqueta}</span>
                <b style={{ display: 'block', fontSize: '1.11em', color: NAVY, ...num }}>{r.valor}</b>
              </div>
            ))}
          </section>
        )}

        {d.descripcion && (
          <>
            <h2 style={h2}>Descripción del servicio</h2>
            <p style={{ whiteSpace: 'pre-line', margin: `0 0 ${mm(2.5)}` }}>{d.descripcion}</p>
          </>
        )}

        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: d.descripcion ? 0 : mm(4) }}>
          <thead>
            <tr style={{ background: NAVY, color: '#fff', fontSize: '0.83em', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              <th style={{ padding: `${mm(2)} ${mm(3)}`, textAlign: 'left', fontWeight: 600 }}>Concepto</th>
              <th style={{ padding: `${mm(2)} ${mm(3)}`, textAlign: 'right', width: mm(14), fontWeight: 600 }}>Uds.</th>
              <th style={{ padding: `${mm(2)} ${mm(3)}`, textAlign: 'right', width: mm(14), fontWeight: 600 }}>Horas</th>
              <th style={{ padding: `${mm(2)} ${mm(3)}`, textAlign: 'right', width: mm(28), fontWeight: 600 }}>Importe</th>
            </tr>
          </thead>
          <tbody>
            {d.lineas.map((l, i) => (
              <tr key={i} style={{ background: i % 2 ? '#FAFBFD' : 'transparent' }}>
                <td style={{ padding: `${mm(1.5)} ${mm(3)}`, borderBottom: `1px solid ${LINEA}`, verticalAlign: 'top' }}>
                  <div style={{ fontWeight: 600 }}>{l.concepto}</div>
                  {l.detalle && <div style={{ color: GRIS, fontSize: '0.94em', whiteSpace: 'pre-line' }}>{l.detalle}</div>}
                </td>
                <td style={{ padding: `${mm(1.5)} ${mm(3)}`, borderBottom: `1px solid ${LINEA}`, textAlign: 'right', verticalAlign: 'top', ...num }}>{l.unidades}</td>
                <td style={{ padding: `${mm(1.5)} ${mm(3)}`, borderBottom: `1px solid ${LINEA}`, textAlign: 'right', verticalAlign: 'top', ...num }}>{l.horas}</td>
                <td style={{ padding: `${mm(1.5)} ${mm(3)}`, borderBottom: `1px solid ${LINEA}`, textAlign: 'right', verticalAlign: 'top', whiteSpace: 'nowrap', ...num }}>{l.importe}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: mm(2) }}>
          <table style={{ width: mm(72), borderCollapse: 'collapse' }}>
            <tbody>
              <tr><td style={{ padding: `${mm(1)} ${mm(3)}` }}>Base imponible</td><td style={{ padding: `${mm(1)} ${mm(3)}`, textAlign: 'right', ...num }}>{d.totales.base}</td></tr>
              <tr><td style={{ padding: `${mm(1)} ${mm(3)}` }}>{d.totales.ivaEtiqueta}</td><td style={{ padding: `${mm(1)} ${mm(3)}`, textAlign: 'right', ...num }}>{d.totales.iva}</td></tr>
              <tr style={{ background: NAVY, color: '#fff', fontWeight: 700, fontSize: '1.28em' }}>
                <td style={{ padding: `${mm(2)} ${mm(3)}` }}>TOTAL</td>
                <td style={{ padding: `${mm(2)} ${mm(3)}`, textAlign: 'right', ...num }}>{d.totales.total}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <section style={{ display: 'grid', gridTemplateColumns: d.pago ? '1fr 1.45fr' : '1fr', gap: mm(6), marginTop: mm(4.5) }}>
          {d.pago && (
            <div>
              <h2 style={{ ...h2, marginTop: 0 }}>Forma de pago</h2>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: `${mm(1)} ${mm(3)}` }}>
                {d.pago.map(f => (
                  <React.Fragment key={f.etiqueta}>
                    <dt style={{ color: GRIS }}>{f.etiqueta}</dt>
                    <dd style={{ margin: 0, fontWeight: 600, ...(f.mono ? { fontFamily: 'Consolas, "Courier New", monospace', whiteSpace: 'nowrap', fontSize: '0.94em' } : num) }}>{f.valor}</dd>
                  </React.Fragment>
                ))}
              </dl>
            </div>
          )}
          {d.condiciones.length > 0 && (
            <div>
              <h2 style={{ ...h2, marginTop: 0 }}>Condiciones</h2>
              <ol style={{ margin: 0, paddingLeft: mm(4.5) }}>
                {d.condiciones.map((c, i) => (
                  <li key={i} style={{ marginBottom: mm(0.6) }}>{c.titulo && <b style={{ color: NAVY }}>{c.titulo}: </b>}{c.texto}</li>
                ))}
              </ol>
            </div>
          )}
        </section>

        <section style={{ marginTop: mm(4.5), border: `1.5px dashed ${NAVY}`, borderRadius: mm(2), padding: `${mm(3)} ${mm(4)}` }}>
          <div style={etq}>Aceptación del cliente</div>
          <p style={{ margin: `0 0 ${mm(1.5)}`, fontSize: '0.94em' }}>{d.aceptacion}</p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: `${mm(2.5)} ${mm(6)}` }}>
            {[['Nombre y apellidos', 7.5, 1], ['Cargo', 7.5, 1], ['Fecha', 7.5, 1], ['Firma', 13, 2], ['Sello', 13, 1]].map(([t, alto, span]) => (
              <div key={t} style={{ borderBottom: '1px solid #9CA3AF', height: mm(alto), fontSize: '0.83em', color: GRIS, gridColumn: `span ${span}` }}>{t}</div>
            ))}
          </div>
        </section>

        {d.proteccionDatos && (
          <section style={{ marginTop: mm(3), fontSize: '0.78em', color: GRIS }}>
            <b style={{ display: 'block' }}>PROTECCIÓN DE DATOS</b>
            {d.proteccionDatos}
          </section>
        )}

        <footer style={{ marginTop: mm(3), paddingTop: mm(2), borderTop: `1px solid ${LINEA}`, fontSize: '0.83em', color: GRIS, display: 'flex', justifyContent: 'space-between', gap: mm(4) }}>
          <span>{d.pie}</span>
          <span style={{ whiteSpace: 'nowrap' }}>{d.numero}</span>
        </footer>
      </div>
    </div>
  );
}
