import { Alert, Button } from "@heroui/react";
import { whatsappConfig } from "@/whatsapp/config";
import type { GlobalCategory } from "@/whatsapp/errors";
import { getMessagingPause } from "@/whatsapp/pause";
import { resumeSends } from "../actions";

const PAUSE_REASON: Record<GlobalCategory, string> = {
  auth: "A Meta recusou o acesso ao WhatsApp. Confira o token.",
  payment: "A Meta apontou um problema de pagamento na conta do WhatsApp.",
  account: "A conta ou o número do WhatsApp estão restritos.",
  flow: "A Meta bloqueou ou limitou o formulário.",
  template: "A Meta pausou o modelo da mensagem ou não o encontrou.",
};

/** A problem no person's row can explain: nothing can go out until someone deals with it. */
export async function WhatsappBanner() {
  if (!whatsappConfig()) {
    return (
      <Alert className="mb-5" status="warning">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>WhatsApp não configurado</Alert.Title>
          <Alert.Description>Os envios ficam bloqueados até a configuração. O resto do painel funciona.</Alert.Description>
        </Alert.Content>
      </Alert>
    );
  }

  const pause = await getMessagingPause();
  if (!pause) return null;
  return (
    <Alert className="mb-5" status="danger">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Envios pausados</Alert.Title>
        <Alert.Description>{PAUSE_REASON[pause.category]} As mensagens seguem na fila.</Alert.Description>
        <form action={resumeSends} className="mt-2">
          <Button type="submit" variant="outline">
            Retomar envios
          </Button>
        </form>
      </Alert.Content>
    </Alert>
  );
}
