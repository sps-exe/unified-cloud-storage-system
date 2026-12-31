-- Which drives the person has let UCSS read in full (needed to list and bin files UCSS did not upload)
ALTER TABLE "drive_accounts" ADD COLUMN "full_access" BOOLEAN NOT NULL DEFAULT false;
