// Reparto de permisos por rol que se espera tras la v55. Mismo que
// backend/src/__tests__/helpers/permisosPorRol.js, escrito a mano a propósito
// (si alguien toca uno y no el otro, los tests de matriz lo cantan).
const V4 = ['manage_vehicles', 'manage_users', 'manage_trabajos', 'view_all_trabajos', 'manage_incidencias'];
const SOLO_ADMIN = ['administrar_usuarios', 'borrar_registros', 'ver_alertas', 'ver_informes', 'ver_facturas',
  'gestionar_almacen', 'ver_mapa_flota', 'inicio_en_trabajos', 'gestionar_presupuestos', 'ver_postulantes',
  'omitir_fotos_vehiculo'];
const GESTION = ['ver_panel_gestion', 'reponer_material', 'chat_administracion', 'revisar_fin_evento', 'gestionar_botiquines'];

export const PERMISOS_POR_ROL = {
  superadmin: [...V4, ...SOLO_ADMIN, ...GESTION],
  administrador: [...V4, ...SOLO_ADMIN, ...GESTION],
  gestor: [...V4, ...GESTION],
  tecnico: ['trabajo_de_campo'],
  enfermero: ['trabajo_de_campo'],
  medico: ['trabajo_de_campo'],
  tes_conductor: ['trabajo_de_campo'],
};

export const permisosDe = (roles) => [...new Set((roles || []).flatMap((r) => PERMISOS_POR_ROL[r] || []))];

/** Perfiles de la matriz rol × pantalla (los mismos que en el backend). */
export const PERFILES = ['', 'tecnico', 'enfermero', 'medico', 'tes_conductor', 'rol_inventado', 'gestor',
  'gestor,tecnico', 'administrador', 'administrador,tecnico', 'administrador,superadmin', 'superadmin'];
export const rolesDePerfil = (perfil) => perfil.split(',').filter(Boolean);
