-- Users domain schema.
CREATE TABLE users (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username VARCHAR(100) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  email VARCHAR(255),
  holyname VARCHAR(255),
  fullname VARCHAR(255) NOT NULL,
  phone_number VARCHAR(32),
  birthday DATE,
  holy_birthday DATE,
  type VARCHAR(50) NOT NULL DEFAULT 'Member',
  class VARCHAR(100),
  avatar TEXT NOT NULL DEFAULT '',
  avatar_mime_type VARCHAR(100) NOT NULL DEFAULT '',
  avatar_location TEXT NOT NULL DEFAULT '',
  notifications JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX users_class_idx ON users (class);
CREATE INDEX users_type_idx ON users (type);
CREATE INDEX users_email_idx ON users (email);
