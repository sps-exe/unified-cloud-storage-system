-- Sign-out ends the session on the server: refresh tokens carry this number.
ALTER TABLE "users" ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;
