CREATE TABLE `pond_rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`state` text NOT NULL,
	`secret` text NOT NULL,
	`create_key` text,
	`join_key` text,
	`white_seen` integer,
	`black_seen` integer,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pond_rooms_create_key_idx` ON `pond_rooms` (`create_key`);--> statement-breakpoint
CREATE INDEX `pond_rooms_expiry_idx` ON `pond_rooms` (`expires_at`);