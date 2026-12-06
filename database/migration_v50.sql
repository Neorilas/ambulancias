-- v50: revisión obligatoria del material de la ambulancia al iniciar y al
-- finalizar una asignación con ambulancia (copia legible; la que se aplica es
-- `v50_revision_material` de backend/src/config/migrations.js).

CREATE TABLE IF NOT EXISTS revision_material_productos (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  nombre     VARCHAR(100) NOT NULL,
  orden      SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  activo     TINYINT(1)   NOT NULL DEFAULT 1,
  created_at DATETIME     NOT NULL COMMENT 'UTC',
  PRIMARY KEY (id),
  UNIQUE KEY uq_rev_mat_nombre (nombre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO revision_material_productos (nombre, orden, activo, created_at) VALUES
  ('Pulsi', 10, 1, UTC_TIMESTAMP()), ('Termómetro infrarrojo', 20, 1, UTC_TIMESTAMP()),
  ('Termómetro digital', 30, 1, UTC_TIMESTAMP()), ('Tensiómetro manual', 40, 1, UTC_TIMESTAMP()),
  ('Tensiómetro automático', 50, 1, UTC_TIMESTAMP()), ('Fonendo', 60, 1, UTC_TIMESTAMP()),
  ('Tijeras corta ropa', 70, 1, UTC_TIMESTAMP()), ('Linterna pupilar', 80, 1, UTC_TIMESTAMP()),
  ('Glucómetro', 90, 1, UTC_TIMESTAMP()), ('Monitor desfibrilador', 100, 1, UTC_TIMESTAMP()),
  ('DESA', 110, 1, UTC_TIMESTAMP()), ('Aspirador de secreciones', 120, 1, UTC_TIMESTAMP()),
  ('Respirador', 130, 1, UTC_TIMESTAMP()), ('Monitor de constantes', 140, 1, UTC_TIMESTAMP()),
  ('Bomba de infusión', 150, 1, UTC_TIMESTAMP());

CREATE TABLE IF NOT EXISTS asignacion_revisiones_material (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  asignacion_id INT UNSIGNED NOT NULL,
  momento       ENUM('inicio','fin') NOT NULL,
  faltan        SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  nota          TEXT NULL,
  user_id       INT UNSIGNED NULL DEFAULT NULL,
  created_at    DATETIME NOT NULL COMMENT 'UTC',
  PRIMARY KEY (id),
  UNIQUE KEY uq_rev_mat_asig_momento (asignacion_id, momento),
  INDEX idx_rev_mat_faltan (faltan),
  CONSTRAINT fk_rev_mat_asignacion FOREIGN KEY (asignacion_id)
    REFERENCES asignaciones_libres (id) ON DELETE CASCADE,
  CONSTRAINT fk_rev_mat_usuario FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS asignacion_revision_material_items (
  revision_id INT UNSIGNED NOT NULL,
  producto_id INT UNSIGNED NOT NULL,
  nombre      VARCHAR(100) NOT NULL COMMENT 'Copia: renombrar el producto no reescribe el histórico',
  presente    TINYINT(1)   NOT NULL,
  PRIMARY KEY (revision_id, producto_id),
  CONSTRAINT fk_rev_mat_item_revision FOREIGN KEY (revision_id)
    REFERENCES asignacion_revisiones_material (id) ON DELETE CASCADE,
  CONSTRAINT fk_rev_mat_item_producto FOREIGN KEY (producto_id)
    REFERENCES revision_material_productos (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Solo si la columna es nueva (el runner lo comprueba): las ya iniciadas al
-- desplegar no llevan revisión de inicio.
ALTER TABLE asignaciones_libres
  ADD COLUMN revision_material_exenta TINYINT(1) NOT NULL DEFAULT 0;
UPDATE asignaciones_libres SET revision_material_exenta = 1
 WHERE inicio_real_at IS NOT NULL AND estado IN ('programada','activa') AND deleted_at IS NULL;
