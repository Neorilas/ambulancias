'use strict';

/**
 * Reparto de permisos por rol que se espera tras la v55, escrito a mano (no se
 * lee de migrations.js): si alguien cambia el reparto, este fichero y el
 * test de coherencia de migrations.test.js lo cantan.
 */
const V4 = ['manage_vehicles', 'manage_users', 'manage_trabajos', 'view_all_trabajos', 'manage_incidencias'];
const SOLO_ADMIN = ['administrar_usuarios', 'borrar_registros', 'ver_alertas', 'ver_informes', 'ver_facturas',
  'gestionar_almacen', 'ver_mapa_flota', 'inicio_en_trabajos', 'gestionar_presupuestos', 'ver_postulantes',
  'omitir_fotos_vehiculo'];
const GESTION = ['ver_panel_gestion', 'reponer_material', 'chat_administracion', 'revisar_fin_evento', 'gestionar_botiquines'];

const PERMISOS_POR_ROL = {
  superadmin: [...V4, ...SOLO_ADMIN, ...GESTION],
  administrador: [...V4, ...SOLO_ADMIN, ...GESTION],
  gestor: [...V4, ...GESTION],
  tecnico: ['trabajo_de_campo'],
  enfermero: ['trabajo_de_campo'],
  medico: ['trabajo_de_campo'],
  tes_conductor: ['trabajo_de_campo'],
};

const permisosDe = (roles) => [...new Set(roles.flatMap((r) => PERMISOS_POR_ROL[r] || []))];

module.exports = { PERMISOS_POR_ROL, permisosDe, V4, SOLO_ADMIN, GESTION };
