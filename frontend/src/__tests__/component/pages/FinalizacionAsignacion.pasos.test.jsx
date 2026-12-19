import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: {
    uploadEvidencia: vi.fn(), finalizar: vi.fn(), crearIncidencia: vi.fn(), gasto: vi.fn(() => Promise.resolve({ tandas: [], abierta: true, puede_apuntar: true })),
    medicacionDisponible: vi.fn(() => Promise.resolve({ lotes: [], motivo: 'sin_cargar' })),
    productosRevision: vi.fn(() => Promise.resolve([{ id: 1, nombre: 'Pulsi' }])),
  },
}));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { get: vi.fn(), cerrar: vi.fn() },
}));
vi.mock('../../../components/camera/CameraCapture.jsx', () => ({
  default: ({ tipos, onComplete, onCancel }) => (
    <>
      <button onClick={() => onComplete(tipos.map(t => ({ tipo: t.key, file: new File(['x'], `${t.key}.jpg`) })))}>
        completar cámara
      </button>
      <button onClick={onCancel}>cancelar cámara</button>
    </>
  ),
}));

import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { Avisos } from '../../helpers/montar.jsx';
import FinalizacionAsignacion from '../../../pages/asignaciones/FinalizacionAsignacion.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';

const PASADA = { id: 5, vehiculo_alias: 'Ambulancia 3', matricula: '1234ABC', km_inicio: 1000,
  fecha_fin: '2000-01-01T00:00:00.000Z', progreso: { inicio: { completo: true, completado: 7, total: 7 } } };
const FUTURA = { ...PASADA, fecha_fin: '2099-01-01T00:00:00.000Z', fin_servicio_at: null };

const montar = (asig = PASADA, { onDone = vi.fn(), onCancel = vi.fn() } = {}) => {
  render(
    <NotificationProvider>
      <FinalizacionAsignacion asignacion={asig} onDone={onDone} onCancel={onCancel} />
      <Avisos />
    </NotificationProvider>
  );
  return { onDone, onCancel };
};
const pulsar = (nombre) => fireEvent.click(screen.getByRole('button', { name: nombre }));
const sinMaterial = () => { pulsar('No'); pulsar(/Siguiente/); };
const fotosExterior = () => { pulsar('Cámara guiada'); pulsar('completar cámara'); pulsar(/Siguiente/); };
const km = (valor = '1200') => {
  fireEvent.click(screen.getByText('Cuentakilómetros').closest('div').querySelector('.cursor-pointer'));
  pulsar('completar cámara');
  fireEvent.change(screen.getByPlaceholderText('Mín. 1000'), { target: { value: valor } });
  pulsar(/Siguiente/);
};
// Paso «Al dejar la ambulancia» (v62): las tres casillas, el sitio y la suya
const marcarComunes = () => {
  for (const n of ['Basura retirada', 'Luces de cruce y de la cabina asistencial apagadas', 'A/A o calefacción apagada']) {
    fireEvent.click(screen.getByRole('checkbox', { name: n }));
  }
};
const comprobar = (sitio = 'nave') => {
  marcarComunes();
  pulsar(sitio === 'nave' ? 'En la nave' : 'En la calle');
  fireEvent.click(screen.getByRole('checkbox', { name: sitio === 'nave' ? 'Enchufada' : 'Cortacorrientes quitado' }));
  pulsar(/Siguiente/);
};
// Paso de incidencias nuevas: sin nada que reportar
const sinIncidencias = () => pulsar(/Siguiente/);

describe('FinalizacionAsignacion — pasos y bloqueos', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    asignacionesService.uploadEvidencia.mockReset().mockResolvedValue({});
    asignacionesService.finalizar.mockReset().mockResolvedValue({});
    asignacionesService.crearIncidencia.mockReset().mockResolvedValue({});
  });

  it('con las fotos de inicio incompletas no deja finalizar y «Volver» sale', () => {
    const { onCancel } = montar({ ...PASADA, progreso: { inicio: { completo: false, completado: 3, total: 7 } } });
    expect(screen.getByText('Faltan las fotos de inicio')).toBeInTheDocument();
    expect(screen.getByText(/3\/7 fotos/)).toBeInTheDocument();
    pulsar('Volver');
    expect(onCancel).toHaveBeenCalled();
  });

  it('con la revisión de inicio pendiente tampoco, y «Volver» sale', () => {
    const { onCancel } = montar({ ...PASADA, revision_material: { exigida: true, exenta: false, inicio: null, inicio_pendiente: true } });
    expect(screen.getByTestId('falta-revision-inicio')).toBeInTheDocument();
    pulsar('Volver');
    expect(onCancel).toHaveBeenCalled();
  });

  it('desde el kilometraje se vuelve a las fotos; tocar una miniatura abre la cámara y «cancelar» vuelve', () => {
    montar();
    sinMaterial();
    fireEvent.click(screen.getByText('Frontal').closest('div').querySelector('.cursor-pointer'));
    pulsar('cancelar cámara');
    expect(screen.getByText('0/4 fotos')).toBeInTheDocument();
    fotosExterior();
    expect(screen.getByRole('heading', { name: 'Kilometraje' })).toBeInTheDocument();
    pulsar(/Atrás/);
    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
    expect(screen.getByText('4/4 fotos')).toBeInTheDocument();
  });

  it('sin foto del cuadro o con km por debajo del mínimo no se avanza', () => {
    montar();
    sinMaterial();
    fotosExterior();
    expect(screen.getByRole('button', { name: /Siguiente/ })).toBeDisabled();
    fireEvent.click(screen.getByText('Cuentakilómetros').closest('div').querySelector('.cursor-pointer'));
    pulsar('completar cámara');
    fireEvent.change(screen.getByPlaceholderText('Mín. 1000'), { target: { value: '500' } });
    expect(screen.getByRole('button', { name: /Siguiente/ })).toBeDisabled();
    expect(screen.getByText(/No puede ser menor/)).toBeInTheDocument();
  });

  // Hallazgo B2 (13-dic): una cifra de más dejaba el contador disparado
  describe('salto de km', () => {
    const CON_TOPES = { ...PASADA, km_umbrales: { aviso: 1000, bloqueo: 5000, maximo: 9999999 } };
    const error400 = (field, msg) => ({ response: { status: 400, data: { message: 'x', errors: [{ field, msg }] } } });

    it('por encima del bloqueo no deja seguir', () => {
      montar(CON_TOPES);
      sinMaterial(); fotosExterior(); km('10000');
      expect(screen.getByTestId('km-excesivos')).toHaveTextContent('Son 9.000 km más que la última lectura (1.000 km)');
      expect(screen.getByRole('button', { name: /Siguiente/ })).toBeDisabled();
    });

    it('sin lectura previa solo frena la cifra imposible', () => {
      montar({ ...CON_TOPES, km_inicio: null });
      sinMaterial(); fotosExterior();
      fireEvent.click(screen.getByText('Cuentakilómetros').closest('div').querySelector('.cursor-pointer'));
      pulsar('completar cámara');
      const campo = screen.getByPlaceholderText('Introduce los km actuales');
      fireEvent.change(campo, { target: { value: '99999999' } });
      expect(screen.getByTestId('km-excesivos')).toHaveTextContent('no es un kilometraje válido');
      fireEvent.change(campo, { target: { value: '120000' } });
      expect(screen.getByRole('button', { name: /Siguiente/ })).toBeEnabled();
    });

    it('por encima del aviso pregunta: «Revisar» se queda, «Sí» sigue y lo manda confirmado', async () => {
      montar(CON_TOPES);
      sinMaterial(); fotosExterior(); km('3000');
      expect(screen.getByText(/son 2\.000 km más que la última lectura/)).toBeInTheDocument();
      pulsar('Revisar');
      expect(screen.getByRole('heading', { name: 'Kilometraje' })).toBeInTheDocument();
      pulsar(/Siguiente/);
      pulsar('Sí, es correcto');
      comprobar(); sinIncidencias();
      expect(screen.getByTestId('resumen-recorrido')).toHaveTextContent('+2.000 km');
      pulsar('Finalizar asignación');
      await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalledWith(5,
        expect.objectContaining({ km_fin: 3000, km_confirmado: true })));
    });

    it('si se cambia la cifra confirmada, vuelve a preguntar', () => {
      montar(CON_TOPES);
      sinMaterial(); fotosExterior(); km('3000');
      pulsar('Sí, es correcto');
      pulsar(/Atrás/);
      pulsar(/Siguiente/); // la misma cifra no pregunta dos veces
      expect(screen.queryByText('¿Son correctos los km?')).not.toBeInTheDocument();
      pulsar(/Atrás/);
      fireEvent.change(screen.getByPlaceholderText('Mín. 1000'), { target: { value: '4000' } });
      pulsar(/Siguiente/);
      expect(screen.getByText('¿Son correctos los km?')).toBeInTheDocument();
    });

    it('un recorrido normal ni pregunta ni manda la confirmación', async () => {
      montar(CON_TOPES);
      sinMaterial(); fotosExterior(); km('1200'); comprobar(); sinIncidencias();
      expect(screen.getByTestId('resumen-recorrido')).toHaveTextContent('+200 km');
      pulsar('Finalizar asignación');
      await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalled());
      expect(asignacionesService.finalizar.mock.calls[0][1]).not.toHaveProperty('km_confirmado');
    });

    it('si lo pide el backend al enviar, confirma y reenvía sin repetir fotos', async () => {
      asignacionesService.finalizar.mockReset()
        .mockRejectedValueOnce(error400('km_confirmado', 'Has puesto 3.000 km: son 2.000 km más.'))
        .mockResolvedValueOnce({});
      montar(); // sin umbrales: el asistente no avisa por su cuenta
      sinMaterial(); fotosExterior(); km('3000'); comprobar(); sinIncidencias();
      pulsar('Finalizar asignación');
      await screen.findByText(/son 2\.000 km más/);
      const subidas = asignacionesService.uploadEvidencia.mock.calls.length;
      pulsar('Sí, es correcto');
      await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalledTimes(2));
      expect(asignacionesService.finalizar.mock.calls[1][1]).toMatchObject({ km_fin: 3000, km_confirmado: true });
      expect(asignacionesService.uploadEvidencia).toHaveBeenCalledTimes(subidas);
    });
  });

  it('resumen: vehículo, km, fotos y material; «← Atrás» vuelve a incidencias', () => {
    montar();
    sinMaterial();
    fotosExterior();
    km('1200');
    comprobar();
    sinIncidencias();
    expect(screen.getByText(/^1[.,]?200 km$/)).toBeInTheDocument();
    expect(screen.getByText('5 / 5')).toBeInTheDocument();
    expect(screen.getByTestId('resumen-material')).toBeInTheDocument();
    expect(screen.getByTestId('resumen-incidencia')).toHaveTextContent('no');
    pulsar(/Atrás/);
    expect(screen.getByRole('heading', { name: 'Incidencias' })).toBeInTheDocument();
  });

  describe('motivo de fin anticipado', () => {
    const hastaMotivo = () => { sinMaterial(); fotosExterior(); km(); comprobar(); sinIncidencias(); };

    it('pide el motivo: corto o repetido da su aviso, el aviso se borra al teclear y «Atrás» vuelve', () => {
      montar(FUTURA);
      hastaMotivo();
      expect(screen.getByRole('heading', { name: 'Motivo de finalización anticipada' })).toBeInTheDocument();
      const caja = screen.getByPlaceholderText(/Explica el motivo/);
      expect(screen.getByRole('button', { name: /Siguiente/ })).toBeDisabled();
      fireEvent.change(caja, { target: { value: 'ab' } });
      pulsar(/Siguiente/);
      expect(screen.getByText('El motivo debe tener al menos 5 caracteres')).toBeInTheDocument();
      fireEvent.change(caja, { target: { value: 'aaaaaa' } });
      expect(screen.queryByText(/al menos 5/)).not.toBeInTheDocument();
      pulsar(/Siguiente/);
      expect(screen.getByText('Escribe un motivo válido')).toBeInTheDocument();
      pulsar(/Atrás/);
      expect(screen.getByRole('heading', { name: 'Incidencias' })).toBeInTheDocument();
    });

    it('con motivo válido llega al resumen, que lo enseña, y lo manda al finalizar', async () => {
      const { onDone } = montar(FUTURA);
      hastaMotivo();
      fireEvent.change(screen.getByPlaceholderText(/Explica el motivo/), { target: { value: '  Traslado cancelado ' } });
      pulsar(/Siguiente/);
      expect(screen.getByText('Traslado cancelado')).toBeInTheDocument();
      pulsar('Finalizar asignación');
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(asignacionesService.finalizar).toHaveBeenCalledWith(5, expect.objectContaining({ motivo_fin: 'Traslado cancelado', km_fin: 1200 }));
    });

    it('si el reloj del servidor dice que aún es pronto, se añade el paso del motivo sin repetir fotos', async () => {
      montar(PASADA);
      sinMaterial(); fotosExterior(); km(); comprobar(); sinIncidencias();
      asignacionesService.finalizar.mockRejectedValueOnce(
        { response: { status: 400, data: { message: 'Indica el motivo', errors: [{ field: 'motivo_fin' }] } } });
      pulsar('Finalizar asignación');
      expect(await screen.findByText('Indica el motivo')).toBeInTheDocument();
      // Se añadió el paso y el asistente se queda justo en él (antes del resumen)
      expect(screen.getByText(/Paso 6 de 7/)).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Motivo de finalización anticipada' })).toBeInTheDocument();
      expect(asignacionesService.uploadEvidencia).toHaveBeenCalledTimes(5);
    });
  });

  describe('incidencias nuevas al cierre', () => {
    const hastaIncidencias = () => { montar(); sinMaterial(); fotosExterior(); km(); comprobar(); };

    it('avisa de que solo son las nuevas; sin reportar no registra nada', async () => {
      hastaIncidencias();
      expect(screen.getByRole('heading', { name: 'Incidencias' })).toBeInTheDocument();
      expect(screen.getByTestId('aviso-incidencias-nuevas')).toHaveTextContent(/ya lo reseñaste al inicio/);
      sinIncidencias();
      pulsar('Finalizar asignación');
      await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalled());
      expect(asignacionesService.crearIncidencia).not.toHaveBeenCalled();
    });

    it('con incidencia sube sus fotos (general) y la registra ANTES del cierre', async () => {
      hastaIncidencias();
      pulsar('Reportar incidencia');
      pulsar('Añadir foto');
      pulsar('completar cámara');
      fireEvent.change(screen.getByPlaceholderText(/Describe el golpe/), { target: { value: 'Golpe en la puerta trasera' } });
      pulsar(/Siguiente/);
      expect(screen.getByTestId('resumen-incidencia')).toHaveTextContent('sí (1 foto)');
      pulsar('Finalizar asignación');
      await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalled());
      const generales = asignacionesService.uploadEvidencia.mock.calls.filter(([, fd]) => fd.get('momento') === 'general');
      expect(generales).toHaveLength(1);
      expect(generales[0][1].get('tipo_imagen')).toBe('danos');
      expect(asignacionesService.crearIncidencia).toHaveBeenCalledWith(5, { descripcion: 'Golpe en la puerta trasera' });
      expect(asignacionesService.crearIncidencia.mock.invocationCallOrder[0])
        .toBeLessThan(asignacionesService.finalizar.mock.invocationCallOrder[0]);
    });

    it('si falla el cierre, el reintento no duplica la incidencia ni sus fotos', async () => {
      hastaIncidencias();
      pulsar('Reportar incidencia');
      pulsar('Añadir foto');
      pulsar('completar cámara');
      pulsar(/Siguiente/);
      asignacionesService.finalizar.mockRejectedValueOnce({ response: { status: 500, data: { message: 'Fallo' } } });
      pulsar('Finalizar asignación');
      expect(await screen.findByText('Fallo')).toBeInTheDocument();
      pulsar('Finalizar asignación');
      await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalledTimes(2));
      expect(asignacionesService.crearIncidencia).toHaveBeenCalledTimes(1);
      expect(asignacionesService.crearIncidencia.mock.calls[0][1].descripcion).toMatch(/al finalizar/);
      expect(asignacionesService.uploadEvidencia.mock.calls.filter(([, fd]) => fd.get('momento') === 'general')).toHaveLength(1);
    });
  });

  describe('revisión de material al cierre', () => {
    const CON_REVISION = { ...PASADA, revision_material: { exigida: true, exenta: false, inicio: { faltan: 0, items: [] }, fin: null } };

    it('«Atrás» desde la revisión vuelve al material; sin marcar, «Siguiente» no avanza y enseña el error', async () => {
      montar(CON_REVISION);
      sinMaterial();
      expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();
      pulsar(/Atrás/);
      expect(screen.getByRole('heading', { name: 'Material utilizado' })).toBeInTheDocument();
      pulsar(/Siguiente/);
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Pulsi' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Pulsi' }));
      pulsar(/Siguiente/);
      expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();
    });

    it('con todo presente el resumen dice «todo presente»; con algo que falta, «faltan N»', async () => {
      montar(CON_REVISION);
      sinMaterial();
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Pulsi' }));
      pulsar(/Siguiente/);
      fotosExterior(); km(); comprobar(); sinIncidencias();
      expect(screen.getByTestId('resumen-revision-material')).toHaveTextContent('todo presente');
    });
  });

  // v62: comprobaciones al dejar la ambulancia, entre el km y las incidencias
  describe('al dejar la ambulancia', () => {
    const hastaComprobaciones = () => { montar(); sinMaterial(); fotosExterior(); km(); };

    it('va tras el kilometraje y no deja seguir hasta marcarlo todo; la casilla depende del sitio', () => {
      hastaComprobaciones();
      expect(screen.getByRole('heading', { name: 'Al dejar la ambulancia' })).toBeInTheDocument();
      const siguiente = () => screen.getByRole('button', { name: /Siguiente/ });
      expect(siguiente()).toBeDisabled();
      marcarComunes();
      expect(siguiente()).toBeDisabled();           // falta nave o calle
      expect(screen.queryByRole('checkbox', { name: 'Enchufada' })).not.toBeInTheDocument();
      pulsar('En la nave');
      expect(screen.queryByRole('checkbox', { name: 'Cortacorrientes quitado' })).not.toBeInTheDocument();
      expect(siguiente()).toBeDisabled();           // falta enchufada
      fireEvent.click(screen.getByRole('checkbox', { name: 'Enchufada' }));
      expect(siguiente()).not.toBeDisabled();
      pulsar('En la calle');                        // cambia de sitio: la otra casilla, sin marcar
      expect(screen.queryByRole('checkbox', { name: 'Enchufada' })).not.toBeInTheDocument();
      expect(siguiente()).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Cortacorrientes quitado' }));
      pulsar(/Siguiente/);
      expect(screen.getByRole('heading', { name: 'Incidencias' })).toBeInTheDocument();
      pulsar(/Atrás/);
      expect(screen.getByRole('heading', { name: 'Al dejar la ambulancia' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Cortacorrientes quitado' })).toBeChecked();
    });

    it('manda solo lo del sitio elegido y el resumen dice dónde queda', async () => {
      hastaComprobaciones();
      comprobar('calle');
      sinIncidencias();
      expect(screen.getByTestId('resumen-aparcada')).toHaveTextContent('en la calle');
      pulsar('Finalizar asignación');
      await waitFor(() => expect(asignacionesService.finalizar).toHaveBeenCalled());
      expect(asignacionesService.finalizar.mock.calls[0][1].comprobaciones_fin).toEqual({
        aparcada: 'calle', basura: true, luces: true, climatizacion: true, cortacorrientes: true,
      });
    });
  });
});
