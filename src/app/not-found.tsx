import { buttonVariants } from "@heroui/styles";
import Link from "next/link";
import { BrandScreen } from "./(panel)/_components/brand-screen";

export default function NotFound() {
  return (
    <BrandScreen description="O endereço pode estar errado, ou o evento foi excluído." title="Página não encontrada">
      <Link className={`${buttonVariants()} no-underline`} href="/">
        Voltar para os eventos
      </Link>
    </BrandScreen>
  );
}
