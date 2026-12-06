-- v56: Fuera de app_features los flags que ya no deciden nada. Copia legible;
-- la que se aplica es `v56_retirar_flags_decididos` de
-- backend/src/config/migrations.js (idempotente). Queda solo `menu_chat`.
--
-- Va en dos tandas (PENDIENTES_DE_TANDA): no se aplica hasta que no quede
-- ninguna PWA anterior a 10.1.3 en uso, porque la vieja lee estos flags y, sin
-- ellos, el personal se queda sin menú.

SELECT feature_key, enabled FROM app_features;

DELETE FROM app_features WHERE feature_key IN (
  'menu_dashboard', 'menu_trabajos', 'menu_mis_trabajos', 'menu_asignaciones',
  'menu_mis_asignaciones', 'menu_vehiculos', 'menu_usuarios', 'menu_alertas',
  'menu_informes', 'menu_facturas', 'menu_almacen', 'menu_reposicion', 'menu_flota'
);
