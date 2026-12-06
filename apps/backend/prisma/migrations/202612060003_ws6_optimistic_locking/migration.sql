-- WS6: Optimistic Locking version columns for Client, Campaign, and ApplicationSetting
ALTER TABLE "clients" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "campaigns" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "application_settings" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
