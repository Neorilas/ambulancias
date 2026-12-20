import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/postulantes.service.js', () => ({ postulantesService: { vistaCv: vi.fn() } }));

const pagina = { getViewport: vi.fn(({ scale }) => ({ width: 600 * scale, height: 800 * scale })), render: vi.fn() };
const doc = { numPages: 3, getPage: vi.fn(), destroy: vi.fn() };
const getDocument = vi.fn();
const GlobalWorkerOptions = {};

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ getDocument: (...a) => getDocument(...a), GlobalWorkerOptions }));
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/pdf.worker.min.mjs' }));

import { postulantesService as svc } from '../../../services/postulantes.service.js';
import VistaPreviaPdf from '../../../components/postulantes/VistaPreviaPdf.jsx';

const P = { id: 4 };
const A = { id: 9, nombre_fichero: 'cv.pdf', tipo: 'pdf' };

describe('VistaPreviaPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.vistaCv.mockResolvedValue(new ArrayBuffer(8));
    getDocument.mockReturnValue({ promise: Promise.resolve(doc) });
    doc.getPage.mockResolvedValue(pagina);
    pagina.render.mockReturnValue({ promise: Promise.resolve(), cancel: vi.fn() });
  });

  it('carga el PDF con pdf.js (worker propio, sin eval) y pinta la primera página en un canvas', async () => {
    render(<VistaPreviaPdf postulante={P} adjunto={A} onCerrar={() => {}} />);
    expect(screen.getByText('Cargando el CV…')).toBeInTheDocument();
    expect(await screen.findByText('Página 1 de 3')).toBeInTheDocument();
    expect(svc.vistaCv).toHaveBeenCalledWith(P, A);
    expect(GlobalWorkerOptions.workerSrc).toBe('/assets/pdf.worker.min.mjs');
    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({ isEvalSupported: false, data: expect.any(Uint8Array) }));
    await waitFor(() => expect(pagina.render).toHaveBeenCalledWith(expect.objectContaining({ canvas: expect.any(HTMLCanvasElement) })));
    expect(doc.getPage).toHaveBeenCalledWith(1);
  });

  it('pasa de página con Anterior / Siguiente y respeta los extremos', async () => {
    render(<VistaPreviaPdf postulante={P} adjunto={A} onCerrar={() => {}} />);
    await screen.findByText('Página 1 de 3');
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(doc.getPage).toHaveBeenLastCalledWith(2));
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('Página 3 de 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    await waitFor(() => expect(doc.getPage).toHaveBeenLastCalledWith(2));
  });

  it('si no se puede descargar o pdf.js falla, avisa y deja reintentar sin romper', async () => {
    svc.vistaCv.mockRejectedValueOnce(new Error('x'));
    render(<VistaPreviaPdf postulante={P} adjunto={A} onCerrar={() => {}} />);
    expect(await screen.findByText('No se pudo mostrar el CV. Puedes descargarlo.')).toBeInTheDocument();
    getDocument.mockReturnValueOnce({ promise: Promise.reject(new Error('PDF roto')) });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(svc.vistaCv).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('No se pudo mostrar el CV. Puedes descargarlo.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Página 1 de 3')).toBeInTheDocument();
  });

  it('un fallo al pintar la página se avisa; cancelar un pintado anterior no', async () => {
    pagina.render.mockReturnValueOnce({ promise: Promise.reject(Object.assign(new Error('c'), { name: 'RenderingCancelledException' })), cancel: vi.fn() });
    render(<VistaPreviaPdf postulante={P} adjunto={A} onCerrar={() => {}} />);
    await screen.findByText('Página 1 de 3');
    await waitFor(() => expect(pagina.render).toHaveBeenCalled());
    expect(screen.queryByText(/No se pudo mostrar/)).not.toBeInTheDocument();
    pagina.render.mockReturnValueOnce({ promise: Promise.reject(new Error('imagen')), cancel: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('No se pudo mostrar el CV. Puedes descargarlo.')).toBeInTheDocument();
  });

  it('al cerrar o desmontar libera el documento; «Cerrar vista previa» avisa', async () => {
    const cerrar = vi.fn();
    const { unmount } = render(<VistaPreviaPdf postulante={P} adjunto={A} onCerrar={cerrar} />);
    await screen.findByText('Página 1 de 3');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar vista previa' }));
    expect(cerrar).toHaveBeenCalled();
    unmount();
    expect(doc.destroy).toHaveBeenCalled();
  });

  it('si se desmonta antes de que pdf.js responda, destruye el documento', async () => {
    let resolver;
    getDocument.mockReturnValue({ promise: new Promise(r => { resolver = r; }) });
    const { unmount } = render(<VistaPreviaPdf postulante={P} adjunto={A} onCerrar={() => {}} />);
    await waitFor(() => expect(getDocument).toHaveBeenCalled());
    unmount();
    resolver(doc);
    await waitFor(() => expect(doc.destroy).toHaveBeenCalled());
  });
});
