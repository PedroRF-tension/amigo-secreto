import QRCode from "qrcode";
import type { EventRow } from "@/domain/events/queries";
import { whatsappJoinUrl } from "@/domain/people/join-code";
import { whatsappDisplayNumber } from "@/whatsapp/config";
import { JoinLinkCard } from "../_components/join-link-card";

/** Only while people can still join: in a draft they wait for the form, while collecting they get it at once. */
export async function JoinLink({ event }: { event: EventRow }) {
  if (event.stage !== "draft" && event.stage !== "collecting") return null;
  const number = whatsappDisplayNumber();
  // Straight to WhatsApp: the link and the QR code open the chat with the join message typed in.
  const url = event.joinCode && number ? whatsappJoinUrl(number, event.name, event.joinCode) : null;
  // A PNG, so it can be downloaded, copied and pasted into a chat as it is. Big enough to print.
  const qrCode = url ? await QRCode.toDataURL(url, { width: 720, margin: 2, errorCorrectionLevel: "M" }) : null;
  return (
    <JoinLinkCard
      eventId={event.id}
      eventName={event.name}
      hasNumber={number !== null}
      qrCode={qrCode}
      url={url}
    />
  );
}
