-- Destructive rollback for 0001_create_users.sql.
-- Run only with explicit authorization after backing up the users table.
DROP TABLE IF EXISTS users;

