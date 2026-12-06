-- v53: Chat (por trabajo y con Administración). Copia legible; la que se
-- aplica es `v53_chat` de backend/src/config/migrations.js (idempotente).
-- Las tablas chat_* NO van en los backups (scripts/backup/backup-ambulancia.sh
-- solo guarda su estructura).

CREATE TABLE IF NOT EXISTS chat_conversaciones (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tipo               ENUM('trabajo','administracion') NOT NULL,
  trabajo_id         INT UNSIGNED NULL DEFAULT NULL,
  empleado_id        INT UNSIGNED NULL DEFAULT NULL,
  ultimo_mensaje_id  INT UNSIGNED NULL DEFAULT NULL,
  ultimo_mensaje_at  DATETIME NULL DEFAULT NULL COMMENT 'UTC',
  archivada_at       DATETIME NULL DEFAULT NULL COMMENT 'UTC',
  created_at         DATETIME NOT NULL COMMENT 'UTC',
  PRIMARY KEY (id),
  UNIQUE KEY uq_chat_trabajo (trabajo_id),
  UNIQUE KEY uq_chat_empleado (empleado_id),
  KEY idx_chat_archivada (archivada_at),
  CONSTRAINT fk_chat_conv_trabajo FOREIGN KEY (trabajo_id) REFERENCES trabajos (id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_conv_empleado FOREIGN KEY (empleado_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_difusiones (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  autor_id       INT UNSIGNED NULL DEFAULT NULL,
  texto          VARCHAR(2000) NOT NULL,
  destinatarios  INT UNSIGNED NOT NULL,
  created_at     DATETIME NOT NULL COMMENT 'UTC',
  PRIMARY KEY (id),
  CONSTRAINT fk_chat_dif_autor FOREIGN KEY (autor_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_mensajes (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  conversacion_id      INT UNSIGNED NOT NULL,
  autor_id             INT UNSIGNED NULL DEFAULT NULL,
  como_administracion  TINYINT(1) NOT NULL DEFAULT 0,
  difusion_id          INT UNSIGNED NULL DEFAULT NULL,
  texto                VARCHAR(2000) NOT NULL,
  created_at           DATETIME NOT NULL COMMENT 'UTC',
  PRIMARY KEY (id),
  KEY idx_chat_msg_conv (conversacion_id, id),
  CONSTRAINT fk_chat_msg_conv FOREIGN KEY (conversacion_id) REFERENCES chat_conversaciones (id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_msg_autor FOREIGN KEY (autor_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_chat_msg_dif FOREIGN KEY (difusion_id) REFERENCES chat_difusiones (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_lecturas (
  conversacion_id  INT UNSIGNED NOT NULL,
  user_id          INT UNSIGNED NOT NULL,
  ultimo_leido_id  INT UNSIGNED NOT NULL DEFAULT 0,
  push_at          DATETIME NULL DEFAULT NULL COMMENT 'UTC',
  updated_at       DATETIME NOT NULL COMMENT 'UTC',
  PRIMARY KEY (conversacion_id, user_id),
  CONSTRAINT fk_chat_lec_conv FOREIGN KEY (conversacion_id) REFERENCES chat_conversaciones (id) ON DELETE CASCADE,
  CONSTRAINT fk_chat_lec_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO app_features (feature_key, label, description, category, enabled, display_order)
VALUES ('menu_chat', 'Chat', 'Chat de los trabajos y con Administración', 'menu', 1, 99);
