"use client";

import { Copy } from "@gravity-ui/icons";
import { Button, Card, Disclosure, InputGroup, Label, TextField, Tooltip } from "@heroui/react";
import { buttonVariants } from "@heroui/styles";
import { useState, useSyncExternalStore, useTransition } from "react";
import { FormMessage } from "../_settings/details-form";
import { disableJoinLinkAction, enableJoinLinkAction } from "../setup-actions";

const canShare = () => typeof navigator !== "undefined" && typeof navigator.share === "function";
const noSubscription = () => () => {};

/**
 * The Join link: a WhatsApp link, and its QR code, that opens a chat with us and the join message typed in.
 * Sending it adds the person. "Gerar novo link" retires the old one, for a link that reached the wrong group.
 */
export function JoinLinkCard({
  eventId,
  eventName,
  url,
  qrCode,
  hasNumber,
}: {
  eventId: string;
  eventName: string;
  /** Null while the link is off. */
  url: string | null;
  /** The link as a QR code, a PNG data URL. */
  qrCode: string | null;
  /** Without our WhatsApp number the page has nowhere to send people. */
  hasNumber: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const shareable = useSyncExternalStore(noSubscription, canShare, () => false);

  function run(action: (id: string) => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    setCopy("idle");
    startTransition(async () => {
      const result = await action(eventId);
      if (!result.ok) setError(result.error ?? "Não deu certo. Tente de novo.");
    });
  }

  async function copyUrl() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  async function share() {
    if (!url) return;
    // A dismissed share sheet rejects too, which needs no message.
    await navigator.share({ title: eventName, text: `Entre no amigo secreto ${eventName}`, url }).catch(() => {});
  }

  return (
    <Card className="gap-4 p-4">
      <Card.Header className="gap-1">
        <Card.Title>Link de entrada</Card.Title>
        <Card.Description>
          {url
            ? "O link e o QR code abrem o WhatsApp com uma mensagem pronta. Quem enviar entra no evento e recebe o formulário na hora. Num rascunho, a primeira pessoa já abre as respostas."
            : "Compartilhe um link ou QR code no grupo, e cada pessoa entra sozinha pelo WhatsApp, sem você digitar números."}
        </Card.Description>
      </Card.Header>
      {error && <FormMessage status="danger">{error}</FormMessage>}
      {!hasNumber && !url && (
        <p className="text-muted text-sm">O número do WhatsApp ainda não foi configurado, então o link não pode ser criado.</p>
      )}
      {url && (
        <Card.Content className="flex flex-col gap-2">
          <TextField isReadOnly value={url} variant="secondary">
            <Label className="sr-only">Link de entrada</Label>
            <InputGroup>
              <InputGroup.Input className="w-full" onFocus={(event) => event.currentTarget.select()} />
              <InputGroup.Suffix className="pe-0">
                <Tooltip>
                  <Button aria-label="Copiar link" isIconOnly onPress={copyUrl} size="sm" variant="ghost">
                    <Copy className="size-4" />
                  </Button>
                  <Tooltip.Content>{copy === "copied" ? "Copiado" : "Copiar link"}</Tooltip.Content>
                </Tooltip>
              </InputGroup.Suffix>
            </InputGroup>
          </TextField>
          {copy === "copied" && (
            <p className="text-muted text-sm" role="status">
              Link copiado.
            </p>
          )}
          {copy === "failed" && <p className="text-danger text-sm">Não deu para copiar. Selecione o link acima.</p>}
          {qrCode && <QrCode eventName={eventName} image={qrCode} />}
        </Card.Content>
      )}
      <Card.Footer className="flex flex-wrap gap-2">
        {url ? (
          <>
            {shareable && <Button onPress={share}>Compartilhar</Button>}
            <Button isPending={pending} onPress={() => run(enableJoinLinkAction)} variant="outline">
              Gerar novo link
            </Button>
            <Button isDisabled={pending} onPress={() => run(disableJoinLinkAction)} variant="ghost">
              Desativar
            </Button>
          </>
        ) : (
          <Button isDisabled={!hasNumber} isPending={pending} onPress={() => run(enableJoinLinkAction)} variant="outline">
            Criar link de entrada
          </Button>
        )}
      </Card.Footer>
    </Card>
  );
}

/** A file name people recognize in their downloads: the Event's name, plain. */
function fileName(eventName: string): string {
  const slug = eventName
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `amigo-secreto-${slug || "link"}.png`;
}

/** The link as an image, for a group chat or a printed sheet at the party. */
function QrCode({ image, eventName }: { image: string; eventName: string }) {
  return (
    <Disclosure>
      <Disclosure.Heading>
        <Button className="text-foreground w-full justify-between bg-transparent px-0 font-medium" slot="trigger" variant="ghost">
          QR code
          <Disclosure.Indicator className="text-muted" />
        </Button>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body className="p-[3px]">
          <QrCodeImage eventName={eventName} image={image} />
        </Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  );
}

/** Downloaded as a file, or copied to paste straight into a chat. */
function QrCodeImage({ image, eventName }: { image: string; eventName: string }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");

  async function copyImage() {
    try {
      // A promise inside the item keeps Safari's user-gesture check happy.
      const png = fetch(image).then((response) => response.blob());
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <div className="flex flex-col items-center gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- a data URL, nothing for next/image to optimize */}
      <img alt="QR code do link de entrada" className="size-44 rounded-xl bg-white" height={176} src={image} width={176} />
      <div className="flex flex-wrap justify-center gap-2">
        <a className={`${buttonVariants({ variant: "outline" })} no-underline`} download={fileName(eventName)} href={image}>
          Baixar QR code
        </a>
        <Button onPress={copyImage} variant="outline">
          {copied === "copied" ? "Imagem copiada" : "Copiar imagem"}
        </Button>
      </div>
      {copied === "failed" && (
        <p className="text-danger text-center text-sm">Este navegador não copia imagens. Use &quot;Baixar QR code&quot;.</p>
      )}
    </div>
  );
}
