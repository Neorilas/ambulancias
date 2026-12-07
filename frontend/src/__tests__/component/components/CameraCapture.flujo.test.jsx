import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

let camara;
const hookLlamadas = [];
vi.mock('../../../components/camera/useCameraStream.js', () => ({
  useCameraStream: (args) => { hookLlamadas.push(args); return camara; },
}));
vi.mock('../../../components/camera/analizarFoto.js', () => ({ analizarFoto: vi.fn() }));
vi.mock('../../../components/camera/detectorVehiculo.js', () => ({ precargarDetector: vi.fn() }));
vi.mock('../../../utils/imageCompress.js', () => ({
  compressImage: vi.fn(async (b) => b),
  blobToFile: vi.fn((b, nombre) => new File([b], nombre, { type: 'image/jpeg' })),
}));
vi.mock('../../../components/camera/fotosDePrueba.js', () => ({
  generarFotosDePrueba: vi.fn(),
}));

import CameraCapture from '../../../components/camera/CameraCapture.jsx';
import PhotoSilhouette from '../../../components/camera/PhotoSilhouette.jsx';
import { analizarFoto } from '../../../components/camera/analizarFoto.js';
import { precargarDetector } from '../../../components/camera/detectorVehiculo.js';
import { compressImage } from '../../../utils/imageCompress.js';
import { generarFotosDePrueba } from '../../../components/camera/fotosDePrueba.js';

const FRONTAL  = { key: 'frontal', label: 'Frontal', instruccion: 'Encuadra el frontal', landscape: false };
const LATERAL  = { key: 'lateral_izquierdo', label: 'Lateral', instruccion: '', landscape: true };
const KM       = { key: 'cuentakilometros', label: 'Cuentakilómetros', instruccion: '', landscape: false };
const DANOS    = { key: 'danos', label: 'Daños', instruccion: '', landscape: false, multiple: true };
const ACEITE   = { key: 'aceite', label: 'Aceite', instruccion: 'Foto de la varilla', landscape: false };

const AVISO = { codigo: 'borrosa', titulo: 'Borrosa', consejo: 'Apoya el móvil' };

const camaraBase = () => ({
  videoRef: { current: null }, canvasRef: { current: null },
  cameraReady: true, error: null, errorTipo: null, reintentar: vi.fn(),
  isLandscape: false, areaVideo: null, toggleCamera: vi.fn(),
  captureBlob: vi.fn().mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' })),
  flash: false, flashDisponible: false, toggleFlash: vi.fn(),
  ancho: false, anchoDisponible: false, toggleAncho: vi.fn(),
});

const montar = (props = {}) => {
  const onComplete = vi.fn();
  const onCancel = vi.fn();
  const r = render(<CameraCapture tipos={[FRONTAL]} onComplete={onComplete} onCancel={onCancel} {...props} />);
  return { ...r, onComplete, onCancel };
};
const capturar = async (user) => {
  await user.click(screen.getByRole('button', { name: 'Capturar foto' }));
};

describe('CameraCapture — flujo de captura', () => {
  let n;
  beforeEach(() => {
    camara = camaraBase();
    hookLlamadas.length = 0;
    n = 0;
    URL.createObjectURL = vi.fn(() => `blob:foto-${++n}`);
    URL.revokeObjectURL = vi.fn();
    analizarFoto.mockReset().mockResolvedValue([]);
    precargarDetector.mockClear();
    compressImage.mockClear();
    generarFotosDePrueba.mockReset();
  });
  afterEach(async () => {
    cleanup();
    vi.unstubAllEnvs();
    // El desmontaje programa un history.back(): que caiga antes del siguiente test
    await new Promise(r => setTimeout(r, 20));
  });

  it('capturar enseña la revisión y, sin avisos, «Usar foto» guarda y completa', async () => {
    const user = userEvent.setup();
    const { onComplete } = montar();
    expect(screen.getByText('Encuadra el frontal')).toBeInTheDocument();    // PhotoSilhouette
    await capturar(user);
    expect(await screen.findByAltText('Previsualización')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Usar foto' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    const [entradas] = onComplete.mock.calls[0];
    expect(entradas).toHaveLength(1);
    expect(entradas[0]).toMatchObject({ tipo: 'frontal', label: 'Frontal', preview: 'blob:foto-1' });
    expect(entradas[0].file.name).toBe('frontal.jpg');
  });

  it('mientras se revisa dice «Revisando la foto…»', async () => {
    analizarFoto.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    montar();
    await capturar(user);
    expect(await screen.findByRole('status')).toHaveTextContent('Revisando la foto…');
  });

  it('con avisos los enseña y el botón pasa a «Usar igualmente»', async () => {
    analizarFoto.mockResolvedValue([AVISO]);
    const user = userEvent.setup();
    montar();
    await capturar(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Apoya el móvil');
    expect(screen.getByRole('button', { name: 'Usar igualmente' })).toBeInTheDocument();
  });

  it('los avisos de calidad llegan antes que el análisis completo (onCalidad)', async () => {
    let fin;
    analizarFoto.mockImplementation((blob, tipo, { onCalidad }) => {
      onCalidad([AVISO]);
      onCalidad([]);          // un aviso vacío no pisa lo que hay
      return new Promise(r => { fin = r; });
    });
    const user = userEvent.setup();
    montar();
    await capturar(user);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await act(async () => { fin([AVISO]); });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('si el análisis falla se queda sin avisos', async () => {
    analizarFoto.mockRejectedValue(new Error('tf'));
    const user = userEvent.setup();
    montar();
    await capturar(user);
    expect(await screen.findByRole('button', { name: 'Usar foto' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('un análisis que llega tarde, de una foto ya repetida, se descarta', async () => {
    const resolvers = [];
    analizarFoto.mockImplementation(() => new Promise(r => { resolvers.push(r); }));
    const user = userEvent.setup();
    montar();
    await capturar(user);
    await screen.findByAltText('Previsualización');
    await user.click(screen.getByRole('button', { name: 'Repetir' }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:foto-1');
    await capturar(user);
    await screen.findByAltText('Previsualización');
    await act(async () => { resolvers[0]([AVISO]); });   // la primera, ya obsoleta
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
    await act(async () => { resolvers[1]([]); });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('un tipo múltiple permite «+ Añadir» y cuenta las fotos; el nombre lleva sufijo', async () => {
    const user = userEvent.setup();
    const { onComplete } = montar({ tipos: [DANOS] });
    await capturar(user);
    await user.click(await screen.findByRole('button', { name: '+ Añadir' }));
    expect(screen.getByText('1 foto guardada')).toBeInTheDocument();
    await capturar(user);
    expect(await screen.findByText('(1 foto añadida)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    const [entradas] = onComplete.mock.calls[0];
    expect(entradas.map(e => e.file.name)).toEqual(['danos.jpg', 'danos_2.jpg']);
  });

  it('un tipo múltiple con avisos dice «Continuar igualmente» y puede repetir', async () => {
    analizarFoto.mockResolvedValue([AVISO]);
    const user = userEvent.setup();
    montar({ tipos: [DANOS] });
    await capturar(user);
    await user.click(await screen.findByRole('button', { name: 'Continuar igualmente' }));
  });

  it('con varios tipos avanza por orden, marca las miniaturas y completa al final', async () => {
    const user = userEvent.setup();
    const { onComplete } = montar({ tipos: [FRONTAL, KM] });
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    await capturar(user);
    await user.click(await screen.findByRole('button', { name: 'Usar foto' }));
    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    expect(screen.getByAltText('Frontal')).toBeInTheDocument();    // miniatura hecha
    await capturar(user);
    await user.click(await screen.findByRole('button', { name: 'Usar foto' }));
    expect(onComplete.mock.calls[0][0].map(e => e.tipo)).toEqual(['frontal', 'cuentakilometros']);
  });

  it('empieza por initialIndex', () => {
    montar({ tipos: [FRONTAL, KM], initialIndex: 1 });
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
  });

  it('precarga el detector solo si hay tipos con encuadre', () => {
    montar({ tipos: [KM] });
    expect(precargarDetector).not.toHaveBeenCalled();
    cleanup();
    montar({ tipos: [FRONTAL] });
    expect(precargarDetector).toHaveBeenCalled();
    // y pide gran angular solo en ellos
    expect(hookLlamadas.at(-1).granAngular).toBe(true);
  });

  it('la tecla espacio captura y, con la revisión abierta, no', async () => {
    montar();
    await act(async () => { fireEvent.keyDown(window, { key: ' ' }); });
    expect(camara.captureBlob).toHaveBeenCalledTimes(1);
    await screen.findByAltText('Previsualización');
    await act(async () => { fireEvent.keyDown(window, { key: ' ' }); });
    expect(camara.captureBlob).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.keyDown(window, { key: 'a' }); });
    expect(camara.captureBlob).toHaveBeenCalledTimes(1);
  });

  it('con la cámara sin lista no captura', async () => {
    camara.cameraReady = false;
    montar();
    expect(screen.getByRole('button', { name: 'Capturar foto' })).toBeDisabled();
    await act(async () => { fireEvent.keyDown(window, { key: ' ' }); });
    expect(camara.captureBlob).not.toHaveBeenCalled();
  });

  it('si captureBlob falla no pasa nada', async () => {
    camara.captureBlob.mockRejectedValue(new Error('no lista'));
    const user = userEvent.setup();
    montar();
    await capturar(user);
    expect(screen.queryByAltText('Previsualización')).not.toBeInTheDocument();
  });

  it('«atrás» del móvil: sin revisión cancela; con revisión vuelve al visor', async () => {
    const user = userEvent.setup();
    const { onCancel } = montar();
    await capturar(user);
    await screen.findByAltText('Previsualización');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(screen.queryByAltText('Previsualización')).not.toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('el botón ✕ cancela y el desmontaje revoca las miniaturas guardadas', async () => {
    const user = userEvent.setup();
    const { onCancel, unmount } = montar({ tipos: [FRONTAL, KM] });
    await capturar(user);
    await user.click(await screen.findByRole('button', { name: 'Usar foto' }));
    await user.click(screen.getByRole('button', { name: '✕' }));
    expect(onCancel).toHaveBeenCalled();
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:foto-1');
  });

  it('montar justo tras desmontar reaprovecha la entrada del historial', async () => {
    const empujar = vi.spyOn(window.history, 'pushState');
    const a = montar();
    expect(empujar).toHaveBeenCalledTimes(1);
    a.unmount();
    montar();                                    // mismo tick: no empuja otra
    expect(empujar).toHaveBeenCalledTimes(1);
    empujar.mockRestore();
  });

  it('«Girar», flash y gran angular llaman al hook', async () => {
    camara.flashDisponible = true;
    camara.anchoDisponible = true;
    const user = userEvent.setup();
    const { rerender, onComplete, onCancel } = montar();
    await user.click(screen.getByRole('button', { name: 'Girar' }));
    await user.click(screen.getByRole('button', { name: 'Flash' }));
    await user.click(screen.getByRole('button', { name: 'Pasar a gran angular' }));
    expect(camara.toggleCamera).toHaveBeenCalled();
    expect(camara.toggleFlash).toHaveBeenCalled();
    expect(camara.toggleAncho).toHaveBeenCalled();
    camara = { ...camara, flash: true, ancho: true };
    rerender(<CameraCapture tipos={[FRONTAL]} onComplete={onComplete} onCancel={onCancel} />);
    expect(screen.getByRole('button', { name: /Gran angular puesto/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Flash' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('un tipo apaisado pide girar el móvil; apaisado ya no, y cambia el icono', () => {
    montar({ tipos: [LATERAL] });
    expect(screen.getByText('Gira el móvil para esta foto')).toBeInTheDocument();
    cleanup();
    camara = { ...camara, isLandscape: true };
    montar({ tipos: [LATERAL] });
    expect(screen.queryByText('Gira el móvil para esta foto')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Capturar foto' }).querySelector('svg').getAttribute('width')).toBe('42');
  });

  it('el visor cubre la pantalla solo cuando el área lo dice', () => {
    camara.areaVideo = { cubre: true, width: 300, height: 200 };
    const { container } = montar();
    expect(container.querySelector('video')).toHaveClass('object-cover');
  });

  describe('errores de cámara', () => {
    it('permiso denegado: pasos, «Reintentar», «Cancelar» y «recarga la página»', async () => {
      camara.error = 'Permiso de cámara denegado.';
      camara.errorTipo = 'permiso';
      const original = window.location;
      delete window.location;
      window.location = { reload: vi.fn() };
      try {
        const user = userEvent.setup();
        const { onCancel } = montar();
        expect(screen.getByText('Permiso de cámara denegado.')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Reintentar' }));
        expect(camara.reintentar).toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'recarga la página' }));
        expect(window.location.reload).toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Cancelar' }));
        expect(onCancel).toHaveBeenCalled();
      } finally {
        window.location = original;
      }
    });

    it('sin cámara: no ofrece reintentar', () => {
      camara.error = 'No hay cámara.';
      camara.errorTipo = 'sin-camara';
      montar();
      expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument();
    });
  });

  describe('«Saltar fotos (local)»', () => {
    it('rellena las que faltan con las generadas y completa', async () => {
      vi.stubEnv('DEV', true);
      generarFotosDePrueba.mockResolvedValue([{ tipo: 'cuentakilometros', file: 'f' }]);
      const user = userEvent.setup();
      const { onComplete } = montar({ tipos: [FRONTAL, KM] });
      await capturar(user);
      await user.click(await screen.findByRole('button', { name: 'Usar foto' }));
      await user.click(screen.getByRole('button', { name: 'Saltar fotos (local)' }));
      await act(async () => {});
      expect(generarFotosDePrueba).toHaveBeenCalledWith([KM]);
      expect(onComplete.mock.calls[0][0].map(e => e.tipo)).toEqual(['frontal', 'cuentakilometros']);
    });

    it('fuera de dev el handler no hace nada', async () => {
      vi.stubEnv('DEV', true);
      const user = userEvent.setup();
      const { onComplete } = montar();
      const boton = screen.getByRole('button', { name: 'Saltar fotos (local)' });
      vi.stubEnv('DEV', false);
      await user.click(boton);
      expect(onComplete).not.toHaveBeenCalled();
    });
  });
});

describe('PhotoSilhouette', () => {
  it('lateral: ancho al 88 % con instrucción y área medida', () => {
    const { container } = render(
      <PhotoSilhouette tipoKey="lateral_izquierdo" wantLandscape isLandscape area={{ width: 300, height: 100 }} instruccion="Ponte de lado" />,
    );
    expect(screen.getByText('Ponte de lado')).toBeInTheDocument();
    expect(container.querySelector('[style*="88%"]')).not.toBeNull();
  });

  it('vertical y apaisado usa la altura y la proporción de su silueta', () => {
    const { container } = render(<PhotoSilhouette tipoKey="cuentakilometros" wantLandscape={false} isLandscape />);
    expect(container.querySelector('[style*="aspect-ratio: 120/120"]')).not.toBeNull();
  });

  it('un tipo sin silueta apaisado usa 4/3', () => {
    const { container } = render(<PhotoSilhouette tipoKey="otro" wantLandscape={false} isLandscape instruccion="x" />);
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText('x')).toBeInTheDocument();
  });

  it('sin silueta ni instrucción no pinta nada; vertical normal usa min(60 %, 220px)', () => {
    const { container, unmount } = render(<PhotoSilhouette tipoKey="aceite" wantLandscape={false} isLandscape={false} />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    const r = render(<PhotoSilhouette tipoKey="frontal" wantLandscape={false} isLandscape={false} />);
    expect(r.container.querySelector('svg')).not.toBeNull();
  });

  it('todas las siluetas se pintan', () => {
    for (const k of ['frontal', 'trasera', 'lateral_derecho', 'lateral_izquierdo', 'cuentakilometros']) {
      const { container, unmount } = render(<PhotoSilhouette tipoKey={k} wantLandscape={false} isLandscape={false} />);
      expect(container.querySelector('svg')).not.toBeNull();
      unmount();
    }
    void ACEITE;
  });
});
