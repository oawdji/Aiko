CREATE TABLE `dreams` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`dream_date` text NOT NULL,
	`content` text NOT NULL,
	`mood` text NOT NULL,
	`source_memory_ids` text NOT NULL DEFAULT '[]',
	`surfaced_at` text,
	`created_at` text NOT NULL,
	CONSTRAINT `dreams_agent_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `dreams_agent_date_unique` UNIQUE(`agent_id`,`dream_date`)
);
--> statement-breakpoint
CREATE INDEX `dreams_agent_date_idx` ON `dreams` (`agent_id`,`dream_date`);
