import { handleUpdate, validWebhookSecret, type TgUpdate } from "@rastreador/db/telegram";
import { saveTraffic } from "@rastreador/db/usage";
import { after, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { deliveryConfig } from "@/lib/notify";

export const dynamic = "force-dynamic";
/** /buscar trabaja después de responder (after) y tarda cerca de un minuto. */
export const maxDuration = 60;

const MAX_BODY = 256_000;

/**
 * Mensajes del bot de Telegram, al instante. Solo acepta llamadas con el secreto que se le dio a Telegram al
 * registrar el webhook (derivado del token). Se responde 200 enseguida y se procesa después.
 */
export async function POST(req: Request) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !validWebhookSecret(token, req.headers.get("x-telegram-bot-api-secret-token"))) return new NextResponse(null, { status: 401 });
  const body = await req.text();
  if (body.length > MAX_BODY) return new NextResponse(null, { status: 413 });
  let update: TgUpdate;
  try {
    update = JSON.parse(body) as TgUpdate;
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  // Un cuerpo vacío es la comprobación del worker antes de registrar el webhook.
  if (typeof update?.update_id === "number") after(async () => {
    await handleUpdate(db(), { token, appUrl: deliveryConfig().appUrl }, update);
    await saveTraffic(db(), "bot", 50_000);
  });
  return NextResponse.json({ ok: true });
}
