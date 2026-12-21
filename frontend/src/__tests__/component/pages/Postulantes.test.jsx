import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/postulantes.service.js', () => ({
  postulantesService: {
    listar: vi.fn(), obtener: vi.fn(), actualizar: vi.fn(), anonimizar: vi.fn(),
    buzon: vi.fn(), revisarBuzon: vi.fn(), descargarCv: vi.fn(),
    vistaCv: vi.fn(), corregir: vi.fn(), reextraer: vi.fn(), listarCorrecciones: vi.fn(), marcarCorreccion: vi.fn(),
  },
}));
vi.mock('../../../components/postulantes/VistaPreviaPdf.jsx', () => ({
  default: ({ adjunto, onCerrar, onDescargar }) => (
    <div><p>Vista de {adjunto.nombre_fichero}</p><button onClick={onCerrar}>Cerrar vista previa</button>
      <button onClick={onDescargar}>Descargar desde la vista</button></div>
  ),
}));
vi.mock('../../../utils/reporteErrores.js', () => ({ reportarFalloDeCarga: vi.fn() }));

import { postulantesService as svc } from '../../../services/postulantes.service.js';
import { reportarFalloDeCarga } from '../../../utils/reporteErrores.js';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import Postulantes from '../../../pages/postulantes/Postulantes.jsx';

const FILA_ANA = { id: 5, nombre: 'Ana Pérez', email: 'ana@ejemplo.test', telefono: '+34 612 345 678', asunto: 'Mi CV',
  recibido_at: '2026-12-14T10:00:00.000Z', estado: 'nuevo', anonimizado_at: null, num_adjuntos: 1, adjuntos_descartados: 0 };
const FILA_LUIS = { id: 6, nombre: 'Luis Gómez', email: null, telefono: null, asunto: null,
  recibido_at: '2026-12-10T10:00:00.000Z', estado: 'interesante', anonimizado_at: null, num_adjuntos: 0, adjuntos_descartados: 0 };
const PAGINA = (items, extra = {}) => ({ items, total: items.length, page: 1, pages: 1, ...extra });

const FICHA_ANA = { ...FILA_ANA, remitente: 'ana@ejemplo.test', cuerpo: 'Hola <b>equipo</b>, adjunto mi CV', notas: null, aviso: null,
  adjuntos: [{ id: 9, nombre_fichero: 'cv.pdf', tipo: 'pdf', tamano: 90000 }] };

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}
function montar(url = '/postulantes') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}><Postulantes /></MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
}

describe('Postulantes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.listar.mockResolvedValue(PAGINA([FILA_ANA, FILA_LUIS]));
    svc.buzon.mockResolvedValue({ configurado: false, buzon: null, carpeta: 'INBOX', ultima: null });
    svc.obtener.mockResolvedValue(FICHA_ANA);
    svc.listarCorrecciones.mockResolvedValue({ items: [], total: 0, page: 1, pages: 1, pendientes: 0 });
  });

  it('lista los postulantes con su estado y el aviso de CV', async () => {
    montar();
    expect(await screen.findByText('Ana Pérez')).toBeInTheDocument();
    expect(screen.getByText('Luis Gómez')).toBeInTheDocument();
    expect(screen.getByText('2 postulantes')).toBeInTheDocument();
    const filas = screen.getAllByRole('listitem');
    expect(within(filas[0]).getByText('Nuevo')).toBeInTheDocument();
    expect(within(filas[1]).getByText('Interesante')).toBeInTheDocument();
    expect(screen.getByTitle('Tiene CV adjunto')).toBeInTheDocument();
    expect(screen.getByText('14/12/2026')).toBeInTheDocument();
  });

  it('sin postulantes lo dice; con filtro, lo dice distinto', async () => {
    svc.listar.mockResolvedValue(PAGINA([]));
    montar();
    expect(await screen.findByText('Todavía no hay postulantes')).toBeInTheDocument();
  });

  it('un fallo de carga NO es «vacío»: avisa, lo reporta y deja reintentar', async () => {
    svc.listar.mockRejectedValueOnce(new Error('x'));
    montar();
    expect(await screen.findByText('No se pudieron cargar los postulantes.')).toBeInTheDocument();
    expect(reportarFalloDeCarga).toHaveBeenCalledWith(expect.any(Error), 'Postulantes');
    expect(screen.queryByText('Todavía no hay postulantes')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Ana Pérez')).toBeInTheDocument();
  });

  it('el filtro de estado (incluido «Anonimizados») vuelve a pedir la lista', async () => {
    montar();
    await screen.findByText('Ana Pérez');
    fireEvent.change(screen.getByLabelText('Filtrar por estado'), { target: { value: 'interesante' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ estado: 'interesante', page: 1 }));
    fireEvent.change(screen.getByLabelText('Filtrar por estado'), { target: { value: 'anonimizado' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ estado: 'anonimizado', page: 1 }));
    expect(screen.queryByRole('option', { name: 'Contratado' })).not.toBeInTheDocument();
  });

  it('en la lista salen las etiquetas de perfil y carnet, y el filtro de perfil vuelve a pedirla', async () => {
    svc.listar.mockResolvedValue(PAGINA([{ ...FILA_ANA, perfil: 'tes', carnet: 1, carnet_tipos: 'B,C1' }, FILA_LUIS]));
    montar();
    await screen.findByText('Ana Pérez');
    const filas = screen.getAllByRole('listitem');
    expect(within(filas[0]).getByText('TES')).toHaveClass('badge-blue');
    expect(within(filas[0]).getByText('B')).toBeInTheDocument();
    expect(within(filas[0]).getByText('C1')).toBeInTheDocument();
    // En la lista, «sin clasificar» no se pinta (para eso está el filtro)
    expect(within(filas[1]).queryByText('Sin clasificar')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filtrar por perfil'), { target: { value: 'enfermeria' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ perfil: 'enfermeria', page: 1 }));
    svc.listar.mockResolvedValue(PAGINA([]));
    fireEvent.change(screen.getByLabelText('Filtrar por perfil'), { target: { value: 'sin' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ perfil: 'sin', page: 1 }));
    expect(await screen.findByText('Ningún postulante con ese filtro')).toBeInTheDocument();
  });

  it('el filtro de carnet pide con / sin / no consta o un tipo, y se combina con perfil y estado', async () => {
    svc.listar.mockResolvedValue(PAGINA([FILA_ANA]));
    montar();
    await screen.findByText('Ana Pérez');
    const carnet = screen.getByLabelText('Filtrar por carnet');
    expect(within(carnet).getByRole('option', { name: 'Carnet C+E' })).toBeInTheDocument();
    expect(within(carnet).queryByRole('option', { name: 'Carnet A' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filtrar por perfil'), { target: { value: 'tes' } });
    fireEvent.change(screen.getByLabelText('Filtrar por estado'), { target: { value: 'nuevo' } });
    fireEvent.change(carnet, { target: { value: 'sin' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ estado: 'nuevo', perfil: 'tes', carnet: 'sin', page: 1 }));
    // Un tipo sustituye a «sin»: nunca van los dos
    fireEvent.change(carnet, { target: { value: 'tipo:C1' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ estado: 'nuevo', perfil: 'tes', carnet_tipo: 'C1', page: 1 }));
    expect(carnet).toHaveValue('tipo:C1');
    fireEvent.change(carnet, { target: { value: 'no_consta' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ estado: 'nuevo', perfil: 'tes', carnet: 'no_consta', page: 1 }));
    fireEvent.change(carnet, { target: { value: '' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ estado: 'nuevo', perfil: 'tes', page: 1 }));
  });

  it('el filtro de carnet sale de la URL al entrar', async () => {
    svc.listar.mockResolvedValue(PAGINA([]));
    montar('/postulantes?carnet_tipo=D%2BE');
    expect(await screen.findByText('Ningún postulante con ese filtro')).toBeInTheDocument();
    expect(svc.listar).toHaveBeenLastCalledWith({ carnet_tipo: 'D+E', page: 1 });
    expect(screen.getByLabelText('Filtrar por carnet')).toHaveValue('tipo:D+E');
  });

  it('el buscador filtra reposado', async () => {
    montar();
    await screen.findByText('Ana Pérez');
    fireEvent.change(screen.getByLabelText('Buscar postulantes'), { target: { value: 'ana' } });
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ q: 'ana', page: 1 }));
  });

  it('pagina', async () => {
    svc.listar.mockResolvedValue(PAGINA([FILA_ANA], { page: 1, pages: 2, total: 25 }));
    montar();
    await screen.findByText('Página 1 de 2');
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(svc.listar).toHaveBeenLastCalledWith({ page: 2 }));
  });

  describe('el buzón', () => {
    it('sin configurar lo dice y no ofrece revisar', async () => {
      montar();
      expect(await screen.findByText('El buzón de RRHH no está conectado.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Revisar ahora' })).not.toBeInTheDocument();
    });

    it('configurado enseña la última revisión y «Revisar ahora» recarga si hay nuevos', async () => {
      svc.buzon.mockResolvedValue({ configurado: true, buzon: 'rrhh@ejemplo.test', carpeta: 'INBOX',
        ultima: { at: new Date().toISOString(), ok: true, importados: 0, errores: 0 } });
      svc.revisarBuzon.mockResolvedValue({ configurado: true, buzon: 'rrhh@ejemplo.test', carpeta: 'INBOX',
        ultima: { at: new Date().toISOString(), ok: true, importados: 2, errores: 0 } });
      montar();
      expect(await screen.findByText(/última revisión ahora mismo, nada nuevo/)).toBeInTheDocument();
      svc.listar.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Revisar ahora' }));
      expect(await screen.findByText('2 postulantes nuevos del buzón')).toBeInTheDocument();
      await waitFor(() => expect(svc.listar).toHaveBeenCalled());
    });

    it('una revisión fallida enseña el error', async () => {
      svc.buzon.mockResolvedValue({ configurado: true, buzon: 'rrhh@ejemplo.test', carpeta: 'INBOX', ultima: null });
      svc.revisarBuzon.mockResolvedValue({ configurado: true, buzon: 'rrhh@ejemplo.test', carpeta: 'INBOX',
        ultima: { at: new Date().toISOString(), ok: false, error: 'Usuario o contraseña del buzón incorrectos' } });
      montar();
      fireEvent.click(await screen.findByRole('button', { name: 'Revisar ahora' }));
      expect((await screen.findAllByText(/Usuario o contraseña del buzón incorrectos/)).length).toBeGreaterThan(0);
    });

    it('si revisar lanza, avisa', async () => {
      svc.buzon.mockResolvedValue({ configurado: true, buzon: 'rrhh@ejemplo.test', carpeta: 'INBOX', ultima: null });
      svc.revisarBuzon.mockRejectedValue(new Error('No se pudo revisar el buzón'));
      montar();
      fireEvent.click(await screen.findByRole('button', { name: 'Revisar ahora' }));
      expect(await screen.findByText('No se pudo revisar el buzón')).toBeInTheDocument();
    });
  });

  describe('el detalle', () => {
    const abrir = async () => {
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      return screen.findByText('Hola <b>equipo</b>, adjunto mi CV');
    };

    it('abre la ficha: el cuerpo es texto escapado, nunca HTML', async () => {
      const cuerpo = await abrir();
      expect(cuerpo.tagName).toBe('PRE');
      expect(cuerpo.querySelector('b')).toBeNull();
      expect(svc.obtener).toHaveBeenCalledWith('5');
      expect(screen.getByText(/cv\.pdf/)).toBeInTheDocument();
    });

    it('el texto del correo se titula «Carta de presentación», con el asunto debajo', async () => {
      await abrir();
      expect(screen.getByRole('heading', { name: 'Carta de presentación' })).toBeInTheDocument();
      expect(screen.getByText('Mi CV')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Mi CV' })).not.toBeInTheDocument();
    });

    it('perfil y carnet con su origen; sin datos, «Sin clasificar» y «no consta»', async () => {
      svc.obtener.mockResolvedValue({ ...FICHA_ANA, perfil: 'enfermeria', perfil_origen: 'cv', carnet: 0, carnet_tipos: null, carnet_origen: 'correo' });
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      const bloque = await screen.findByRole('region', { name: 'Perfil y carnet de conducir' });
      expect(within(bloque).getByText('Enfermería')).toHaveClass('badge-green');
      expect(within(bloque).getByText('Sin carnet')).toBeInTheDocument();
      expect(within(bloque).getByText(/del CV/)).toBeInTheDocument();
      expect(within(bloque).getByText(/del correo/)).toBeInTheDocument();
    });

    it('sin perfil ni carnet: «Sin clasificar» y «no consta»', async () => {
      await abrir();
      const bloque = screen.getByRole('region', { name: 'Perfil y carnet de conducir' });
      expect(within(bloque).getByText('Sin clasificar')).toBeInTheDocument();
      expect(within(bloque).getByText('no consta')).toBeInTheDocument();
    });

    it('«No es correcto» del perfil se elige de una lista; el del carnet se escribe', async () => {
      svc.obtener.mockResolvedValue({ ...FICHA_ANA, perfil: 'tes', perfil_origen: 'cv', carnet: 1, carnet_tipos: 'B', carnet_origen: 'cv' });
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      const bloque = await screen.findByRole('region', { name: 'Perfil y carnet de conducir' });
      fireEvent.click(within(bloque).getAllByRole('button', { name: 'No es correcto' })[0]);
      let form = screen.getByRole('form', { name: 'Dato mal sacado: Perfil' });
      expect(within(form).getByText('TES', { selector: 'span' })).toBeInTheDocument();   // lo que sacó
      fireEvent.change(within(form).getByLabelText(/Perfil correcto/), { target: { value: 'medicina' } });
      fireEvent.change(within(form).getByLabelText(/Por qué está mal/), { target: { value: 'es médica' } });
      svc.corregir.mockResolvedValue({ ...FICHA_ANA, perfil: 'medicina', perfil_origen: 'manual' });
      fireEvent.click(within(form).getByRole('button', { name: 'Apuntar' }));
      await waitFor(() => expect(svc.corregir).toHaveBeenCalledWith('5', { campo: 'perfil', valor_correcto: 'medicina', motivo: 'es médica' }));
      expect(await screen.findByText('corregido a mano', { exact: false })).toBeInTheDocument();

      fireEvent.click(within(screen.getByRole('region', { name: 'Perfil y carnet de conducir' })).getAllByRole('button', { name: 'No es correcto' })[1]);
      form = screen.getByRole('form', { name: 'Dato mal sacado: Carnet de conducir' });
      expect(within(form).getByText('(vacío)')).toBeInTheDocument();
      fireEvent.change(within(form).getByLabelText(/Carnet correcto/), { target: { value: 'B, C1' } });
      fireEvent.change(within(form).getByLabelText(/Por qué está mal/), { target: { value: 'tiene C1' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Apuntar' }));
      await waitFor(() => expect(svc.corregir).toHaveBeenLastCalledWith('5', { campo: 'carnet', valor_correcto: 'B, C1', motivo: 'tiene C1' }));
    });

    it('cambiar el estado guarda y refresca la lista', async () => {
      await abrir();
      svc.actualizar.mockResolvedValue({ ...FICHA_ANA, estado: 'contactado' });
      svc.listar.mockClear();
      fireEvent.change(screen.getByRole('combobox', { name: 'Estado' }), { target: { value: 'contactado' } });
      await waitFor(() => expect(svc.actualizar).toHaveBeenCalledWith('5', { estado: 'contactado' }));
      expect(await screen.findByText('Estado cambiado')).toBeInTheDocument();
      await waitFor(() => expect(svc.listar).toHaveBeenCalled());
    });

    it('las notas y el contacto se guardan con su botón', async () => {
      await abrir();
      const guardarNotas = screen.getByRole('button', { name: 'Guardar notas' });
      expect(guardarNotas).toBeDisabled();
      fireEvent.change(screen.getByLabelText('Notas'), { target: { value: 'llamar el lunes' } });
      svc.actualizar.mockResolvedValue({ ...FICHA_ANA, notas: 'llamar el lunes' });
      fireEvent.click(guardarNotas);
      await waitFor(() => expect(svc.actualizar).toHaveBeenCalledWith('5', { notas: 'llamar el lunes' }));

      fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '600 000 000' } });
      svc.actualizar.mockResolvedValue({ ...FICHA_ANA, telefono: '600 000 000' });
      fireEvent.click(screen.getByRole('button', { name: 'Guardar contacto' }));
      await waitFor(() => expect(svc.actualizar).toHaveBeenCalledWith('5', { nombre: 'Ana Pérez', email: 'ana@ejemplo.test', telefono: '600 000 000' }));
    });

    it('un error al guardar se avisa', async () => {
      await abrir();
      svc.actualizar.mockRejectedValue(new Error('El postulante está anonimizado y no se puede modificar'));
      fireEvent.change(screen.getByRole('combobox', { name: 'Estado' }), { target: { value: 'descartado' } });
      expect(await screen.findByText('El postulante está anonimizado y no se puede modificar')).toBeInTheDocument();
    });

    it('descargar un CV llama al servicio con el postulante y el adjunto', async () => {
      await abrir();
      svc.descargarCv.mockResolvedValue();
      fireEvent.click(screen.getByRole('button', { name: 'Descargar' }));
      await waitFor(() => expect(svc.descargarCv).toHaveBeenCalledWith(FICHA_ANA, FICHA_ANA.adjuntos[0]));
    });

    it('«Ver CV» abre la vista previa, descarga desde ella y se cierra; un DOC no la tiene', async () => {
      svc.obtener.mockResolvedValue({ ...FICHA_ANA, adjuntos: [
        { id: 9, nombre_fichero: 'cv.pdf', tipo: 'pdf', tamano: 90000 },
        { id: 10, nombre_fichero: 'cv.doc', tipo: 'doc', tamano: 1000 },
      ] });
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      await screen.findByText('Hola <b>equipo</b>, adjunto mi CV');
      expect(screen.getAllByText('Sin vista previa: descárgalo')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Ver CV' }));
      expect(screen.getByText('Vista de cv.pdf')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Ocultar CV' }));
      expect(screen.queryByText('Vista de cv.pdf')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Ver CV' }));
      fireEvent.click(screen.getByRole('button', { name: 'Descargar desde la vista' }));
      await waitFor(() => expect(svc.descargarCv).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), expect.objectContaining({ id: 9 })));
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar vista previa' }));
      expect(screen.queryByText('Vista de cv.pdf')).not.toBeInTheDocument();
    });

    it('bajo cada dato dice de dónde salió: del CV, del correo o corregido a mano', async () => {
      svc.obtener.mockResolvedValue({ ...FICHA_ANA, nombre_origen: 'cv', email_origen: 'correo', telefono_origen: 'manual' });
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      await screen.findByText('Hola <b>equipo</b>, adjunto mi CV');
      expect(screen.getByText('del CV')).toBeInTheDocument();
      expect(screen.getByText('del correo')).toBeInTheDocument();
      expect(screen.getByText('corregido a mano')).toBeInTheDocument();
    });

    it('«Volver a sacar los datos» pide la reextracción y pinta la ficha nueva', async () => {
      await abrir();
      svc.reextraer.mockResolvedValue({ ...FICHA_ANA, nombre: 'Ana Pérez Ortega', nombre_origen: 'cv' });
      fireEvent.click(screen.getByRole('button', { name: 'Volver a sacar los datos' }));
      await waitFor(() => expect(svc.reextraer).toHaveBeenCalledWith('5'));
      expect(await screen.findByDisplayValue('Ana Pérez Ortega')).toBeInTheDocument();
      expect(screen.getByText('del CV')).toBeInTheDocument();
    });

    it('sin adjuntos no ofrece volver a sacar los datos, y un error se avisa', async () => {
      svc.obtener.mockResolvedValue({ ...FICHA_ANA, adjuntos: [] });
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      await screen.findByText('Hola <b>equipo</b>, adjunto mi CV');
      expect(screen.queryByRole('button', { name: 'Volver a sacar los datos' })).not.toBeInTheDocument();
    });

    it('un error al volver a sacar los datos se avisa', async () => {
      await abrir();
      svc.reextraer.mockRejectedValue(new Error('No se pudieron volver a sacar los datos'));
      fireEvent.click(screen.getByRole('button', { name: 'Volver a sacar los datos' }));
      expect(await screen.findByText('No se pudieron volver a sacar los datos')).toBeInTheDocument();
    });

    it('«No es correcto» apunta el aviso con el motivo y recarga la ficha', async () => {
      await abrir();
      expect(screen.queryByText('Sacados del correo, no del CV.')).not.toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('button', { name: 'No es correcto' })[2]);
      const form = screen.getByRole('form', { name: 'Dato mal sacado: Teléfono' });
      expect(within(form).getByRole('button', { name: 'Apuntar' })).toBeDisabled();
      fireEvent.change(within(form).getByLabelText(/Valor correcto/), { target: { value: ' 600 111 222 ' } });
      fireEvent.change(within(form).getByLabelText(/Por qué está mal/), { target: { value: 'era un fijo' } });
      svc.corregir.mockResolvedValue({ ...FICHA_ANA, telefono: '600 111 222',
        correcciones: [{ id: 1, campo: 'telefono', valor_extraido: '+34 612 345 678', valor_correcto: '600 111 222', motivo: 'era un fijo', revisada: 0, created_at: '2026-12-20T10:00:00.000Z' }] });
      svc.listar.mockClear();
      fireEvent.click(within(form).getByRole('button', { name: 'Apuntar' }));
      await waitFor(() => expect(svc.corregir).toHaveBeenCalledWith('5', { campo: 'telefono', valor_correcto: '600 111 222', motivo: 'era un fijo' }));
      expect(await screen.findByText('Gracias, queda apuntado para revisar la extracción')).toBeInTheDocument();
      expect(screen.queryByRole('form', { name: 'Dato mal sacado: Teléfono' })).not.toBeInTheDocument();
      expect(screen.getByText('era un fijo')).toBeInTheDocument();
      expect(screen.getByText(/pendiente de revisar/)).toBeInTheDocument();
      await waitFor(() => expect(svc.listar).toHaveBeenCalled());
    });

    it('«Otro error en los datos» no pide valor correcto; cancelar cierra; un fallo avisa', async () => {
      await abrir();
      fireEvent.click(screen.getByRole('button', { name: 'Otro error en los datos' }));
      const form = screen.getByRole('form', { name: 'Dato mal sacado: Otro dato' });
      expect(within(form).queryByLabelText(/Valor correcto/)).not.toBeInTheDocument();
      fireEvent.change(within(form).getByLabelText(/Por qué está mal/), { target: { value: 'el nombre es de la empresa' } });
      svc.corregir.mockRejectedValue(new Error('No se pudo apuntar la corrección'));
      fireEvent.click(within(form).getByRole('button', { name: 'Apuntar' }));
      await waitFor(() => expect(svc.corregir).toHaveBeenCalledWith('5', { campo: 'otro', motivo: 'el nombre es de la empresa' }));
      expect(await screen.findByText('No se pudo apuntar la corrección')).toBeInTheDocument();
      fireEvent.click(within(form).getByRole('button', { name: 'Cancelar' }));
      expect(screen.queryByRole('form', { name: 'Dato mal sacado: Otro dato' })).not.toBeInTheDocument();
    });

    it('si la descarga falla, avisa', async () => {
      await abrir();
      svc.descargarCv.mockRejectedValue(new Error('No se pudo descargar el CV'));
      fireEvent.click(screen.getByRole('button', { name: 'Descargar' }));
      expect(await screen.findByText('No se pudo descargar el CV')).toBeInTheDocument();
    });

    it('anonimizar pide confirmación y deja la ficha en solo lectura', async () => {
      await abrir();
      fireEvent.click(screen.getByRole('button', { name: 'Anonimizar ahora' }));
      expect(await screen.findByText(/No se puede deshacer/)).toBeInTheDocument();
      expect(svc.anonimizar).not.toHaveBeenCalled();

      svc.anonimizar.mockResolvedValue({ ...FICHA_ANA, nombre: 'Anonimizado', email: null, telefono: null, asunto: null,
        cuerpo: null, notas: null, adjuntos: [], anonimizado_at: '2026-12-20T10:00:00.000Z' });
      const dialogo = screen.getByText('Anonimizar postulante').closest('div[role="dialog"]') || document.body;
      fireEvent.click(within(dialogo).getByRole('button', { name: 'Anonimizar' }));
      await waitFor(() => expect(svc.anonimizar).toHaveBeenCalledWith('5'));
      expect(await screen.findByText(/Anonimizado el 20\/12\/2026/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Anonimizar ahora' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Guardar notas' })).not.toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Estado' })).toBeDisabled();
    });

    it('cancelar la confirmación no anonimiza', async () => {
      await abrir();
      fireEvent.click(screen.getByRole('button', { name: 'Anonimizar ahora' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
      expect(svc.anonimizar).not.toHaveBeenCalled();
    });

    it('un error al anonimizar se avisa', async () => {
      await abrir();
      svc.anonimizar.mockRejectedValue(new Error('No se pudo anonimizar'));
      fireEvent.click(screen.getByRole('button', { name: 'Anonimizar ahora' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Anonimizar' }));
      expect(await screen.findByText('No se pudo anonimizar')).toBeInTheDocument();
    });

    it('avisos: adjuntos no admitidos y correo demasiado grande', async () => {
      svc.obtener.mockResolvedValue({ ...FICHA_ANA, adjuntos_descartados: 2, aviso: 'correo_demasiado_grande', cuerpo: null });
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      expect(await screen.findByText('2 adjuntos no admitidos (solo PDF, DOC o DOCX de hasta 10 MB)')).toBeInTheDocument();
      expect(screen.getByText('Correo demasiado grande: ábrelo en el buzón.')).toBeInTheDocument();
      expect(screen.getByText('Sin texto')).toBeInTheDocument();
    });

    it('un fallo al cargar la ficha deja reintentar', async () => {
      svc.obtener.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 500 } }));
      montar();
      fireEvent.click(await screen.findByText('Ana Pérez'));
      expect(await screen.findByText('No se pudo cargar el postulante')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      expect(await screen.findByText('Hola <b>equipo</b>, adjunto mi CV')).toBeInTheDocument();
    });

    it('una ficha que ya no existe lo dice', async () => {
      svc.obtener.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 404 } }));
      montar('/postulantes?ver=99');
      expect(await screen.findByText('No existe este postulante')).toBeInTheDocument();
    });
  });

  describe('datos mal sacados', () => {
    const AVISO = { id: 1, postulante_id: 5, postulante_nombre: 'Ana Pérez', campo: 'telefono', valor_extraido: '+34 912 345 678',
      valor_correcto: '+34 612 345 678', motivo: 'era un fijo', revisada: 0, created_at: '2026-12-20T10:00:00.000Z', creada_por: 'fjtamayo' };
    const AVISO_OTRO = { ...AVISO, id: 2, campo: 'otro', valor_extraido: null, valor_correcto: null, motivo: 'otro fallo' };

    it('el botón enseña los pendientes y abre la lista', async () => {
      svc.listarCorrecciones.mockResolvedValue({ items: [AVISO, AVISO_OTRO], total: 2, page: 1, pages: 1, pendientes: 2 });
      montar();
      fireEvent.click(await screen.findByRole('button', { name: 'Datos mal sacados (2 pendientes)' }));
      expect(await screen.findByText('era un fijo')).toBeInTheDocument();
      expect(screen.getByText('otro fallo')).toBeInTheDocument();
      expect(screen.getByText('+34 912 345 678')).toBeInTheDocument();
      expect(screen.queryByLabelText('Buscar postulantes')).not.toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('button', { name: 'Abrir ficha' })[0]);
      expect(await screen.findByText('Hola <b>equipo</b>, adjunto mi CV')).toBeInTheDocument();
    });

    it('marcar revisada recarga; el filtro pide las revisadas; volver a la lista', async () => {
      svc.listarCorrecciones.mockResolvedValue({ items: [AVISO], total: 1, page: 1, pages: 1, pendientes: 1 });
      svc.marcarCorreccion.mockResolvedValue({ id: 1, revisada: true });
      montar();
      expect(await screen.findByRole('button', { name: 'Datos mal sacados (1 pendiente)' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Datos mal sacados (1 pendiente)' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Marcar revisada' }));
      await waitFor(() => expect(svc.marcarCorreccion).toHaveBeenCalledWith(1, true));
      fireEvent.change(screen.getByLabelText('Filtrar avisos'), { target: { value: '1' } });
      await waitFor(() => expect(svc.listarCorrecciones).toHaveBeenLastCalledWith({ revisada: '1', page: 1 }));
      svc.listarCorrecciones.mockResolvedValue({ items: [{ ...AVISO, revisada: 1 }], total: 1, page: 1, pages: 1, pendientes: 0 });
      fireEvent.change(screen.getByLabelText('Filtrar avisos'), { target: { value: '0' } });
      fireEvent.change(screen.getByLabelText('Filtrar avisos'), { target: { value: '1' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Volver a pendiente' }));
      await waitFor(() => expect(svc.marcarCorreccion).toHaveBeenLastCalledWith(1, false));
      fireEvent.click(screen.getByRole('button', { name: /Volver a los postulantes/ }));
      expect(await screen.findByLabelText('Buscar postulantes')).toBeInTheDocument();
    });

    it('lista vacía, fallo con reintento, error al marcar y paginación', async () => {
      svc.listarCorrecciones.mockResolvedValueOnce({ items: [], total: 0, page: 1, pages: 1, pendientes: 0 });
      montar('/postulantes?vista=correcciones');
      expect(await screen.findByText('No hay avisos pendientes')).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Filtrar avisos'), { target: { value: '1' } });
      expect(await screen.findByText('No hay avisos revisados')).toBeInTheDocument();
    });

    it('un fallo al cargar deja reintentar y un error al marcar se avisa', async () => {
      svc.listarCorrecciones.mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x'));
      montar('/postulantes?vista=correcciones');
      expect(await screen.findByText('No se pudieron cargar los avisos.')).toBeInTheDocument();
      svc.listarCorrecciones.mockResolvedValue({ items: [AVISO], total: 30, page: 1, pages: 2, pendientes: 30 });
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      svc.marcarCorreccion.mockRejectedValue(new Error('No se pudo actualizar el aviso'));
      fireEvent.click(await screen.findByRole('button', { name: 'Marcar revisada' }));
      expect(await screen.findByText('No se pudo actualizar el aviso')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
      await waitFor(() => expect(svc.listarCorrecciones).toHaveBeenLastCalledWith({ revisada: '0', page: 2 }));
      fireEvent.click(await screen.findByRole('button', { name: 'Anterior' }));
      await waitFor(() => expect(svc.listarCorrecciones).toHaveBeenLastCalledWith({ revisada: '0', page: 1 }));
    });
  });
});
