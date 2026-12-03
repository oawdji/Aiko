PRAGMA foreign_keys = OFF;
--> statement-breakpoint
CREATE TABLE `state_events__chapter_finished` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`trigger_message_id` text,
	`source` text NOT NULL,
	`rule_version` text NOT NULL,
	`before_valence` real NOT NULL,
	`before_arousal` real NOT NULL,
	`before_dominance` real NOT NULL DEFAULT 0,
	`delta_valence` real NOT NULL,
	`delta_arousal` real NOT NULL,
	`delta_dominance` real NOT NULL DEFAULT 0,
	`after_valence` real NOT NULL,
	`after_arousal` real NOT NULL,
	`after_dominance` real NOT NULL DEFAULT 0,
	`discrete_tag` text NOT NULL,
	`reason` text NOT NULL,
	`evidence_text` text NOT NULL,
	`confidence` real NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `state_events_source_enum` CHECK(`state_events__chapter_finished`.`source` IN ('user_message', 'assistant_message', 'time_decay', 'manual', 'chapter_finished')),
	CONSTRAINT `state_events_before_valence_range` CHECK(`state_events__chapter_finished`.`before_valence` >= -1 AND `state_events__chapter_finished`.`before_valence` <= 1),
	CONSTRAINT `state_events_before_arousal_range` CHECK(`state_events__chapter_finished`.`before_arousal` >= -1 AND `state_events__chapter_finished`.`before_arousal` <= 1),
	CONSTRAINT `state_events_before_dominance_range` CHECK(`state_events__chapter_finished`.`before_dominance` >= -1 AND `state_events__chapter_finished`.`before_dominance` <= 1),
	CONSTRAINT `state_events_delta_valence_range` CHECK(`state_events__chapter_finished`.`delta_valence` >= -1 AND `state_events__chapter_finished`.`delta_valence` <= 1),
	CONSTRAINT `state_events_delta_arousal_range` CHECK(`state_events__chapter_finished`.`delta_arousal` >= -1 AND `state_events__chapter_finished`.`delta_arousal` <= 1),
	CONSTRAINT `state_events_delta_dominance_range` CHECK(`state_events__chapter_finished`.`delta_dominance` >= -1 AND `state_events__chapter_finished`.`delta_dominance` <= 1),
	CONSTRAINT `state_events_after_valence_range` CHECK(`state_events__chapter_finished`.`after_valence` >= -1 AND `state_events__chapter_finished`.`after_valence` <= 1),
	CONSTRAINT `state_events_after_arousal_range` CHECK(`state_events__chapter_finished`.`after_arousal` >= -1 AND `state_events__chapter_finished`.`after_arousal` <= 1),
	CONSTRAINT `state_events_after_dominance_range` CHECK(`state_events__chapter_finished`.`after_dominance` >= -1 AND `state_events__chapter_finished`.`after_dominance` <= 1),
	CONSTRAINT `state_events_confidence_range` CHECK(`state_events__chapter_finished`.`confidence` >= 0 AND `state_events__chapter_finished`.`confidence` <= 1),
	CONSTRAINT `state_events_discrete_tag_enum` CHECK(`state_events__chapter_finished`.`discrete_tag` IN ('calm', 'curious', 'happy', 'low', 'tense', 'neutral')),
	CONSTRAINT `state_events_message_trigger_required` CHECK(`state_events__chapter_finished`.`source` NOT IN ('user_message', 'assistant_message') OR `state_events__chapter_finished`.`trigger_message_id` IS NOT NULL),
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`trigger_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
INSERT INTO `state_events__chapter_finished` SELECT * FROM `state_events`;
--> statement-breakpoint
DROP TABLE `state_events`;
--> statement-breakpoint
ALTER TABLE `state_events__chapter_finished` RENAME TO `state_events`;
--> statement-breakpoint
CREATE INDEX `state_events_agent_created_idx` ON `state_events` (`agent_id`,`created_at` DESC);
--> statement-breakpoint
CREATE INDEX `state_events_conversation_created_idx` ON `state_events` (`conversation_id`,`created_at` DESC);
--> statement-breakpoint
CREATE INDEX `state_events_trigger_idx` ON `state_events` (`trigger_message_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `state_events_trigger_source_rule_unique` ON `state_events` (`trigger_message_id`,`source`,`rule_version`);
--> statement-breakpoint
PRAGMA foreign_keys = ON;
