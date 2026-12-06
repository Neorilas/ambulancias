-- v51: «Falta material» de la revisión de las ambulancias: marca de repuesto
-- por revisión (copia legible; la que se aplica es
-- `v51_revision_material_repuesto` de backend/src/config/migrations.js, que
-- es idempotente: mira information_schema antes de cada ALTER).

ALTER TABLE asignacion_revisiones_material
  ADD COLUMN repuesto_at DATETIME NULL DEFAULT NULL
    COMMENT 'UTC. Cuándo se repuso lo que faltaba; NULL = pendiente';

ALTER TABLE asignacion_revisiones_material
  ADD COLUMN repuesto_por INT UNSIGNED NULL DEFAULT NULL,
  ADD CONSTRAINT fk_rev_mat_repuesto_por FOREIGN KEY (repuesto_por)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE asignacion_revisiones_material
  ADD INDEX idx_rev_mat_pendiente (faltan, repuesto_at);
