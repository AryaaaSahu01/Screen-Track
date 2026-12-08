-- Durable bounded orphan cleanup attempts; prior applied migrations immutable.
ALTER TABLE screen_track.media_orphans
 ADD COLUMN cleanup_attempts integer NOT NULL DEFAULT 0 CHECK(cleanup_attempts BETWEEN 0 AND 32),
 ADD COLUMN cleanup_blocked boolean NOT NULL DEFAULT false;
