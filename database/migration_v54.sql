-- v54: Fuera el modelo v25 de trabajos. Copia legible; la que se aplica es
-- `v54_retirar_v25` de backend/src/config/migrations.js (idempotente). Allí las
-- FK se buscan por nombre en information_schema, porque una es autogenerada.
--
-- Comprobado en PRO el 2026-12-06 (solo lectura): todo lo de abajo a 0 filas / NULL.
-- En MySQL cada ALTER/DROP hace commit implícito, así que SE COMPRUEBA TODO
-- ANTES del primer DROP. Si alguna de estas consultas devuelve algo distinto
-- de 0, no sigas: hay datos del modelo v25 sin migrar.

SELECT COUNT(*) FROM trabajo_vehiculo_responsables;
SELECT COUNT(*) FROM trabajo_vehiculos;
SELECT COUNT(*) FROM trabajos             WHERE activado_por IS NOT NULL;
SELECT COUNT(*) FROM trabajos             WHERE motivo_finalizacion_anticipada IS NOT NULL;
SELECT COUNT(*) FROM vehicle_images       WHERE trabajo_id IS NOT NULL;
SELECT COUNT(*) FROM vehicle_incidencias  WHERE trabajo_id IS NOT NULL;

-- Tablas (este orden: la primera apunta a la segunda). Se llevan sus FK
-- (fk_tvr_*, fk_tv_*) y el índice uq_tv_trabajo_vehicle.
DROP TABLE IF EXISTS trabajo_vehiculo_responsables;
DROP TABLE IF EXISTS trabajo_vehiculos;

-- Columnas: primero la FK, luego el índice que era solo de esa columna, luego
-- la columna. Los nombres son los de PRO.
ALTER TABLE trabajos DROP FOREIGN KEY fk_trabajos_activado_por;
ALTER TABLE trabajos DROP INDEX fk_trabajos_activado_por;
ALTER TABLE trabajos DROP COLUMN activado_por;
ALTER TABLE trabajos DROP COLUMN motivo_finalizacion_anticipada;

ALTER TABLE vehicle_images DROP FOREIGN KEY fk_vi_trabajo;
ALTER TABLE vehicle_images DROP INDEX idx_vi_trabajo;
ALTER TABLE vehicle_images DROP COLUMN trabajo_id;

-- La FK de vehicle_incidencias.trabajo_id es autogenerada
-- (vehicle_incidencias_ibfk_2 en PRO): mira el nombre con
--   SHOW CREATE TABLE vehicle_incidencias;
-- y su índice automático lleva el mismo nombre que la FK.
ALTER TABLE vehicle_incidencias DROP FOREIGN KEY vehicle_incidencias_ibfk_2;
ALTER TABLE vehicle_incidencias DROP INDEX vehicle_incidencias_ibfk_2;
ALTER TABLE vehicle_incidencias DROP COLUMN trabajo_id;
