-- v4: remember which chat message shows a vs lobby, so joining or starting
-- from the pop-up board can update it.
ALTER TABLE games ADD COLUMN message_id TEXT;
