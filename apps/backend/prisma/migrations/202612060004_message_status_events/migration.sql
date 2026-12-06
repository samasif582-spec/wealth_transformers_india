-- CreateTable: message_status_events (single source of truth for WhatsApp status timeline; zero PII)
CREATE TABLE IF NOT EXISTS "message_status_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "wamid" VARCHAR(255) NOT NULL,
    "client_id" UUID,
    "message_log_id" UUID,
    "status" "DeliveryStatus" NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "error_code" VARCHAR(64),
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_status_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "message_status_events_wamid_occurred_at_idx" ON "message_status_events"("wamid", "occurred_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "message_status_events_client_id_occurred_at_idx" ON "message_status_events"("client_id", "occurred_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "message_status_events_occurred_at_idx" ON "message_status_events"("occurred_at");
