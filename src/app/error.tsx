"use client";

import { Button } from "@heroui/react";
import { BrandScreen } from "./(panel)/_components/brand-screen";

/** Below the root layout, so it also catches the panel's own layout when the database is unreachable. */
export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <BrandScreen
      description="Algo falhou aqui do nosso lado. Nada se perdeu: tente de novo em instantes."
      title="Não deu para abrir esta página"
    >
      <Button onPress={() => retry()}>Tentar de novo</Button>
    </BrandScreen>
  );
}
