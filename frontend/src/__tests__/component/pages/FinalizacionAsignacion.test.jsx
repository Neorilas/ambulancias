import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: {
    uploadEvidencia: vi.fn(), finalizar: vi.fn(), gasto: vi.fn(() => Promise.resolve({ tandas: [], abierta: true, puede_apuntar: true })),
    medicacionDisponible: vi.fn(() => Promise.resolve({ lotes: [], motivo: 'sin_cargar' })),
    productosRevision: vi.fn(() => Promise.resolve([{ id: 1, nombre: 'Pulsi' }, { id: 2, nombre: 'DESA' }])),
  },
}));

vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { get: vi.fn(), cerrar: vi.fn() },
}));

// La cámara real usa getUserMedia; aquí basta con un botón que complete de
// golpe todos los tipos que le pidan, sin pasar por vídeo de verdad.
vi.mock('../../../components/camera/CameraCapture.jsx', () => ({
  default: ({ tipos, onComplete }) => (
    <button onClick={() => onComplete(tipos.map(t => ({ tipo: t.key, file: new File(['x'], `${t.key}.jpg`) })))}>
      completar cámara
    </button>
  ),
}));

import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import FinalizacionAsignacion    from '../../../pages/asignaciones/FinalizacionAsignacion.jsx';
import { asignacionesService }  from '../../../services/asignaciones.service.js';
import { trabajosService }      from '../../../services/trabajos.service.js';

const ASIGNACION = {
  id: 5, vehiculo_alias: 'Ambulancia 3', km_inicio: 1000,
  fecha_fin: '2000-01-01T00:00:00.000Z',
  progreso: { inicio: { completo: true, completado: 7, total: 7 } },
};

// El provider guarda los avisos pero no los pinta (eso lo hace el Layout).
function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}

function montar(onCancel = () => {}) {
  return render(
    <NotificationProvider>
      <FinalizacionAsignacion asignacion={ASIGNACION} onDone={() => {}} onCancel={onCancel} />
      <Avisos />
    </NotificationProvider>
  );
}

describe('FinalizacionAsignacion — orden de pasos', () => {
  it('el material utilizado es el primer paso, antes de las fotos de fin', () => {
    const onCancel = vi.fn();
    montar(onCancel);

    expect(screen.getByRole('heading', { name: 'Material utilizado' })).toBeInTheDocument();
    expect(screen.getByText(/Paso 1 de/)).toBeInTheDocument();

    // En el primer paso el botón izquierdo sale del asistente
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('sin material no se avanza; con material se pasa a las fotos exteriores', () => {
    montar();

    const siguiente = screen.getByRole('button', { name: /Siguiente/ });
    expect(siguiente).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(siguiente);

    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
    // Desde las fotos se vuelve al material, no se sale
    fireEvent.click(screen.getByRole('button', { name: /Atrás/ }));
    expect(screen.getByRole('heading', { name: 'Material utilizado' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
  });
});

// El motivo de fin anticipado se pide en «Fin evento/servicio»; el asistente
// de cierre solo lo pide si ese botón se olvidó.
describe('FinalizacionAsignacion — motivo de fin anticipado', () => {
  const FUTURO = new Date(Date.now() + 3600000).toISOString();
  const pintar = (asig) => render(
    <NotificationProvider>
      <FinalizacionAsignacion asignacion={asig} onDone={() => {}} onCancel={() => {}} />
    </NotificationProvider>
  );

  it('antes de la hora prevista y sin motivo guardado añade el paso del motivo', () => {
    pintar({ ...ASIGNACION, fecha_fin: FUTURO, fin_servicio_at: null });
    expect(screen.getByText(/Paso 1 de 7/)).toBeInTheDocument();
  });

  it('con el motivo ya dejado en «Fin evento/servicio» no lo pide', () => {
    pintar({ ...ASIGNACION, fecha_fin: FUTURO, fin_servicio_at: '2026-10-04T08:00:00.000Z', motivo_fin: 'Traslado cancelado' });
    expect(screen.getByText(/Paso 1 de 6/)).toBeInTheDocument();
  });

  it('pasada la hora prevista no lo pide', () => {
    pintar(ASIGNACION);
    expect(screen.getByText(/Paso 1 de 6/)).toBeInTheDocument();
  });

  // v42: con evento en el trabajo, la hora es su fin, no la vuelta a base
  it('con el evento del trabajo ya acabado no lo pide, aunque la vuelta a base sea después', () => {
    pintar({ ...ASIGNACION, fecha_fin: FUTURO, fin_servicio_at: null,
      trabajo: { evento_fin: new Date(Date.now() - 60000).toISOString() } });
    expect(screen.getByText(/Paso 1 de 6/)).toBeInTheDocument();
  });
});

// Paso «Al dejar la ambulancia» (v62): todo marcado, aparcada en la nave
function comprobar() {
  for (const n of ['Basura retirada', 'Luces de cruce y de la cabina asistencial apagadas', 'A/A o calefacción apagada']) {
    fireEvent.click(screen.getByRole('checkbox', { name: n }));
  }
  fireEvent.click(screen.getByRole('button', { name: 'En la nave' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Enchufada' }));
  fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
}

// Avanza desde el paso 0 (material) hasta dejar el wizard en el paso de
// kilometraje, con las 4 fotos exteriores ya completadas por la cámara mock.
function irAPasoKm() {
  fireEvent.click(screen.getByRole('button', { name: 'No' }));
  fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
  fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
  fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
  expect(screen.getByRole('heading', { name: 'Kilometraje' })).toBeInTheDocument();

  // La foto del cuadro de km también es obligatoria en este paso: sin ella
  // "Siguiente" queda deshabilitado aunque el número sea válido.
  fireEvent.click(screen.getByText('Fotografía el cuadro de instrumentos mostrando los km'));
  fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
}

describe('FinalizacionAsignacion — mínimo de kilometraje', () => {
  // El vehículo puede haber avanzado por otra asignación desde que empezó
  // ésta: el mínimo real es el mayor entre km_inicio y el km actual del
  // vehículo, no solo km_inicio.
  const ASIGNACION_CON_VEHICULO_ADELANTADO = {
    ...ASIGNACION, km_inicio: 1000, vehiculo_km_actual: 5000,
  };

  it('rechaza un km_fin por debajo del km actual del vehículo aunque supere km_inicio', () => {
    render(
      <NotificationProvider>
        <FinalizacionAsignacion asignacion={ASIGNACION_CON_VEHICULO_ADELANTADO} onDone={() => {}} onCancel={() => {}} />
      </NotificationProvider>
    );
    irAPasoKm();

    const input = screen.getByPlaceholderText('Mín. 5000');
    fireEvent.change(input, { target: { value: '2000' } }); // > km_inicio, < vehiculo_km_actual

    expect(screen.getByText(/No puede ser menor que los km actuales del vehículo/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Siguiente/ })).toBeDisabled();
  });

  it('quita el punto de miles antes de comparar: "5.500" no es 5', () => {
    render(
      <NotificationProvider>
        <FinalizacionAsignacion asignacion={ASIGNACION_CON_VEHICULO_ADELANTADO} onDone={() => {}} onCancel={() => {}} />
      </NotificationProvider>
    );
    irAPasoKm();

    const input = screen.getByPlaceholderText('Mín. 5000');
    fireEvent.change(input, { target: { value: '5.500' } });

    expect(screen.queryByText(/No puede ser menor que los km actuales del vehículo/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Siguiente/ })).not.toBeDisabled();

    // El resumen final confirma que se guardó 5500, no 5 (parseInt("5.500")
    // cortaría en el punto sin la limpieza previa). El separador de miles del
    // texto depende del locale del entorno, así que solo se comprueba el
    // número en sí.
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    comprobar(); // al dejar la ambulancia (v62)
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ })); // incidencias
    expect(screen.getByText(/^5[.,]?500 km$/)).toBeInTheDocument();
  });
});

// Incidente 2026-10-03: con mala cobertura la subida de una foto agotó el
// timeout y la pantalla enseñó «timeout of 30000ms exceeded». Ahora explica
// qué se ha subido y deja reintentar sin repetir lo que ya está arriba.
describe('FinalizacionAsignacion — sin cobertura al enviar', () => {
  beforeEach(() => {
    asignacionesService.uploadEvidencia.mockReset();
    asignacionesService.finalizar.mockReset();
  });

  function irAlResumen() {
    montar();
    irAPasoKm();
    fireEvent.change(screen.getByPlaceholderText('Mín. 1000'), { target: { value: '1200' } });
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));    // Incidencias: ninguna nueva
    comprobar(); // al dejar la ambulancia (v62)
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
  }

  const timeout = () => Object.assign(new Error('timeout of 120000ms exceeded'), {
    code: 'ECONNABORTED', request: {},
  });

  it('dice cuántas fotos han subido y en español, y no intenta cerrar', async () => {
    asignacionesService.uploadEvidencia
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(timeout());
    irAlResumen();

    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));

    expect(await screen.findByText(/falta de cobertura \(1 de 5 subidas\)/)).toBeInTheDocument();
    expect(screen.queryByText(/timeout of/)).not.toBeInTheDocument();
    expect(asignacionesService.finalizar).not.toHaveBeenCalled();
  });

  it('al volver a pulsar no repite las fotos ya subidas y cierra', async () => {
    asignacionesService.uploadEvidencia
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(timeout())
      .mockResolvedValue({});
    asignacionesService.finalizar.mockResolvedValue({});
    irAlResumen();

    const boton = screen.getByRole('button', { name: 'Finalizar asignación' });
    fireEvent.click(boton);
    await screen.findByText(/falta de cobertura/);
    await waitFor(() => expect(boton).not.toBeDisabled());

    fireEvent.click(boton);
    await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalled());
    // 2 del primer intento + las 4 que faltaban (la que falló, otra vez)
    expect(asignacionesService.uploadEvidencia).toHaveBeenCalledTimes(6);
  });

  it('si las fotos suben y lo que falla es el cierre, lo dice', async () => {
    asignacionesService.uploadEvidencia.mockResolvedValue({});
    asignacionesService.finalizar.mockRejectedValueOnce(timeout());
    irAlResumen();

    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));

    expect(await screen.findByText(/Las fotos ya están subidas, pero no se ha podido terminar/)).toBeInTheDocument();
  });

  it('un rechazo del servidor (4xx) se enseña tal cual', async () => {
    asignacionesService.uploadEvidencia.mockResolvedValue({});
    asignacionesService.finalizar.mockRejectedValueOnce({
      response: { status: 400, data: { message: 'La asignación ya está finalizada' } },
    });
    irAlResumen();

    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));

    expect(await screen.findByText('La asignación ya está finalizada')).toBeInTheDocument();
  });
});

// ── v43: solo personal, sin ambulancia ──────────────────────
describe('FinalizacionAsignacion — solo personal (v43)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('del material pasa directo a confirmar: sin fotos ni km, y no manda km', async () => {
    asignacionesService.finalizar.mockResolvedValue({});
    render(
      <NotificationProvider>
        <FinalizacionAsignacion onDone={() => {}} onCancel={() => {}} asignacion={{
          ...ASIGNACION, solo_personal: true, vehiculo_alias: null, km_inicio: null, motivo_fin: 'x',
          progreso: { inicio: { completo: true, completado: 0, total: 0 } },
        }} />
      </NotificationProvider>
    );

    expect(screen.getByText(/Paso 1 de 2 — Solo personal/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    expect(screen.getByTestId('cierre-solo-personal')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));

    await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalledWith(5, expect.objectContaining({
      km_fin: null, material_usado: 'Sin gasto de material' })));
    expect(asignacionesService.uploadEvidencia).not.toHaveBeenCalled();
  });
});

// ── v67: material apuntado durante el servicio, por tandas ──
describe('FinalizacionAsignacion — material apuntado durante el servicio (v67)', () => {
  const SOLO_PERSONAL = {
    ...ASIGNACION, solo_personal: true, vehiculo_alias: null, km_inicio: null, motivo_fin: 'x',
    progreso: { inicio: { completo: true, completado: 0, total: 0 } },
  };
  const TANDAS = [
    { id: 10, usuario: 'Ana Gómez', apuntado_at: '2026-12-19T09:15:00Z', momento: 'servicio',
      material: '4 pares de guantes M', medicacion: [
        { id: 1, lote_id: 30, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 1, quitada_at: null }] },
  ];
  const pintar = () => render(
    <NotificationProvider>
      <FinalizacionAsignacion asignacion={SOLO_PERSONAL} onDone={() => {}} onCancel={() => {}} />
      <Avisos />
    </NotificationProvider>
  );
  beforeEach(() => {
    vi.clearAllMocks();
    asignacionesService.finalizar.mockResolvedValue({});
    asignacionesService.gasto.mockResolvedValue({ tandas: TANDAS, abierta: true, puede_apuntar: true });
  });
  afterEach(() => asignacionesService.gasto.mockResolvedValue({ tandas: [], abierta: true, puede_apuntar: true }));

  it('enseña lo apuntado, pide la casilla y manda gasto_revisado sin texto', async () => {
    pintar();
    expect(await screen.findByText('4 pares de guantes M')).toBeInTheDocument();
    expect(screen.getByText(/ADRENALINA/)).toBeInTheDocument();
    const siguiente = screen.getByRole('button', { name: /Siguiente/ });
    expect(siguiente).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /He revisado el material/ }));
    fireEvent.click(siguiente);
    expect(screen.getByTestId('resumen-material').textContent)
      .toBe('4 pares de guantes M\nMedicación:\n1 × ADRENALINA (cad. 03/2027)');
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
    await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalled());
    const cuerpo = asignacionesService.finalizar.mock.calls[0][1];
    expect(cuerpo.gasto_revisado).toBe(true);
    expect(cuerpo).not.toHaveProperty('material_usado');
  });

  it('sin tandas, «No» manda el texto de siempre con gasto_revisado en falso', async () => {
    asignacionesService.gasto.mockResolvedValue({ tandas: [], abierta: true, puede_apuntar: true });
    pintar();
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
    await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalledWith(5, expect.objectContaining({
      gasto_revisado: false, material_usado: 'Sin gasto de material' })));
  });

  it('si al finalizar resulta que alguien apuntó material, vuelve al paso y lo recarga', async () => {
    asignacionesService.gasto.mockResolvedValueOnce({ tandas: [], abierta: true, puede_apuntar: true });
    asignacionesService.finalizar.mockRejectedValueOnce({ response: { status: 409, data: {
      message: 'Hay material gastado apuntado durante el servicio: revísalo y marca «He revisado…» antes de finalizar' } } });
    pintar();
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
    expect(await screen.findByText(/Hay material gastado apuntado/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Material utilizado' })).toBeInTheDocument();
    expect(await screen.findByText('4 pares de guantes M')).toBeInTheDocument();
  });
});

// ── 2026-11-22: cerrar el trabajo ahí mismo ─────────────────
describe('FinalizacionAsignacion — cerrar el trabajo tras la última ambulancia', () => {
  const EN_TRABAJO = {
    ...ASIGNACION, trabajo_id: 40, solo_personal: true, vehiculo_alias: null, km_inicio: null, motivo_fin: 'x',
    progreso: { inicio: { completo: true, completado: 0, total: 0 } },
  };
  const finalizarHastaElFinal = (onDone) => {
    render(
      <NotificationProvider>
        <FinalizacionAsignacion asignacion={EN_TRABAJO} onDone={onDone} onCancel={() => {}} />
        <Avisos />
      </NotificationProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
  };
  beforeEach(() => {
    vi.clearAllMocks();
    asignacionesService.finalizar.mockResolvedValue({});
  });

  it('si queda pendiente de cierre y puede cerrarlo, ofrece «Cerrar trabajo» y lo cierra', async () => {
    trabajosService.get.mockResolvedValue({ id: 40, nombre: 'Maratón', estado: 'pendiente_cierre', puede_cerrar: true });
    trabajosService.cerrar.mockResolvedValue({ id: 40, estado: 'finalizado' });
    const onDone = vi.fn();
    finalizarHastaElFinal(onDone);

    expect(await screen.findByTestId('cerrar-trabajo-tras-fin')).toBeInTheDocument();
    expect(screen.getByText(/«Maratón» han terminado/)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar trabajo' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(trabajosService.cerrar).toHaveBeenCalledWith(40);
    expect(screen.getByText('Trabajo cerrado')).toBeInTheDocument();
  });

  it('«Ahora no» sale sin cerrarlo', async () => {
    trabajosService.get.mockResolvedValue({ id: 40, nombre: 'Maratón', estado: 'pendiente_cierre', puede_cerrar: true });
    const onDone = vi.fn();
    finalizarHastaElFinal(onDone);

    fireEvent.click(await screen.findByRole('button', { name: 'Ahora no' }));
    expect(onDone).toHaveBeenCalled();
    expect(trabajosService.cerrar).not.toHaveBeenCalled();
  });

  it('si el cierre falla, avisa y se queda en la pantalla', async () => {
    trabajosService.get.mockResolvedValue({ id: 40, nombre: 'Maratón', estado: 'pendiente_cierre', puede_cerrar: true });
    trabajosService.cerrar.mockRejectedValue({ response: { data: { message: 'Hay una ambulancia sin finalizar' } } });
    const onDone = vi.fn();
    finalizarHastaElFinal(onDone);

    fireEvent.click(await screen.findByRole('button', { name: 'Cerrar trabajo' }));
    expect(await screen.findByText('Hay una ambulancia sin finalizar')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByTestId('cerrar-trabajo-tras-fin')).toBeInTheDocument();
  });

  it.each([
    ['quedan ambulancias abiertas', { estado: 'activo', puede_cerrar: false }],
    ['no puede cerrarlo (no es coordinador)', { estado: 'pendiente_cierre', puede_cerrar: false }],
  ])('si %s, sale como siempre', async (_, trabajo) => {
    trabajosService.get.mockResolvedValue({ id: 40, nombre: 'Maratón', ...trabajo });
    const onDone = vi.fn();
    finalizarHastaElFinal(onDone);

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(screen.queryByTestId('cerrar-trabajo-tras-fin')).not.toBeInTheDocument();
  });

  it('si no se puede leer el trabajo, sale como siempre: la asignación ya está cerrada', async () => {
    trabajosService.get.mockRejectedValue(new Error('sin red'));
    const onDone = vi.fn();
    finalizarHastaElFinal(onDone);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('sin trabajo no lo consulta', async () => {
    const onDone = vi.fn();
    render(
      <NotificationProvider>
        <FinalizacionAsignacion asignacion={{ ...EN_TRABAJO, trabajo_id: null }} onDone={onDone} onCancel={() => {}} />
      </NotificationProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(trabajosService.get).not.toHaveBeenCalled();
  });
});

// Revisión de material (v50): paso tras «Material utilizado»
describe('FinalizacionAsignacion — revisión de material', () => {
  const CON = {
    ...ASIGNACION,
    revision_material: { exigida: true, exenta: false, inicio: { faltan: 0 }, fin: null, inicio_pendiente: false },
  };
  const pintar = (asig) => render(
    <NotificationProvider>
      <FinalizacionAsignacion asignacion={asig} onDone={() => {}} onCancel={() => {}} />
    </NotificationProvider>
  );

  it('añade el paso tras el material y bloquea «Siguiente» hasta tenerla completa', async () => {
    pintar(CON);
    expect(screen.getByText(/Paso 1 de 7/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));

    expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();
    await screen.findByRole('checkbox', { name: 'Pulsi' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pulsi' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    // Falta DESA y no hay nota: no avanza
    expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'DESA' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
  });

  it('finalizar manda revision_material en el cuerpo', async () => {
    asignacionesService.finalizar.mockReset();
    asignacionesService.finalizar.mockResolvedValue({});
    asignacionesService.uploadEvidencia.mockResolvedValue({});
    pintar(CON);
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    await screen.findByRole('checkbox', { name: 'Pulsi' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pulsi' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'DESA' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    // Exterior
    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    // Km
    fireEvent.click(screen.getByText('Kilómetros finales').closest('div').parentElement.querySelector('[class*=aspect]'));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.change(screen.getByPlaceholderText(/Mín\. 1000/), { target: { value: '1200' } });
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    comprobar(); // al dejar la ambulancia (v62)
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ })); // incidencias
    expect(screen.getByTestId('resumen-revision-material')).toHaveTextContent('todo presente');
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));

    await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalled());
    expect(asignacionesService.finalizar.mock.calls[0][1].revision_material).toEqual({
      items: [{ producto_id: 1, presente: true }, { producto_id: 2, presente: true }], nota: '',
    });
  });

  it('si falta la revisión de inicio, no deja finalizar (y no ofrece hacerla aquí)', () => {
    pintar({ ...CON, revision_material: { ...CON.revision_material, inicio: null, inicio_pendiente: true } });
    expect(screen.getByTestId('falta-revision-inicio')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Material utilizado' })).not.toBeInTheDocument();
  });

  it('solo personal o sin «exigida»: sin paso', () => {
    pintar({ ...ASIGNACION, solo_personal: true, revision_material: { exigida: false, inicio_pendiente: false } });
    expect(screen.getByText(/Paso 1 de 2/)).toBeInTheDocument();
  });
});

describe('FinalizacionAsignacion — continuar sin fotos (v77)', () => {
  beforeEach(() => {
    asignacionesService.uploadEvidencia.mockReset();
    asignacionesService.finalizar.mockReset();
    asignacionesService.finalizar.mockResolvedValue({});
  });

  const irAExterior = () => {
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
  };

  it('sin permiso no hay botón', () => {
    montar();
    irAExterior();
    expect(screen.queryByRole('button', { name: 'Continuar sin fotos' })).not.toBeInTheDocument();
  });

  it('confirmar en exterior y poner los km llega al final y manda omitir_fotos_fin', async () => {
    render(
      <NotificationProvider>
        <FinalizacionAsignacion asignacion={ASIGNACION} puedeOmitirFotos onDone={() => {}} onCancel={() => {}} />
      </NotificationProvider>
    );
    irAExterior();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar sin fotos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, continuar sin fotos' }));
    expect(await screen.findByText('Foto omitida')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Kilometraje' })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Mín. 1000'), { target: { value: '1200' } });
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    comprobar();
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    expect(screen.getByText('Omitidas (0 / 5)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
    await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalledWith(5,
      expect.objectContaining({ omitir_fotos_fin: true, km_fin: 1200 })));
    expect(asignacionesService.uploadEvidencia).not.toHaveBeenCalled();
  });

  it('omitiendo en el paso de km no se avanza: siguen haciendo falta', async () => {
    render(
      <NotificationProvider>
        <FinalizacionAsignacion asignacion={ASIGNACION} puedeOmitirFotos onDone={() => {}} onCancel={() => {}} />
      </NotificationProvider>
    );
    irAExterior();
    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar sin fotos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, continuar sin fotos' }));
    expect(await screen.findByText('Foto omitida')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Kilometraje' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Siguiente/ })).toBeDisabled();
  });
});
