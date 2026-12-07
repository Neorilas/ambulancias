-- v59: «Descartar» en la pantalla de Reposición (copia legible; la que se
-- aplica es `v59_reposicion_descartar` de backend/src/config/migrations.js,
-- idempotente). Descartar usa las mismas columnas _at/_por que «Repuesto»;
-- esta marca solo dice que no se repuso nada.

ALTER TABLE asignaciones_libres
  ADD COLUMN material_descartado TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '1 = la alerta de reposición se descartó (no se repuso nada)';

ALTER TABLE asignacion_revisiones_material
  ADD COLUMN descartado TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '1 = la falta se descartó (no se repuso nada)';
